// SPDX-License-Identifier: GPL-3.0-or-later
use std::cmp::Ordering;
use std::path::{Path, PathBuf};

use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Matcher, Utf32Str};

use crate::index::{Entry, EntryKind};

const MAX_LIMIT: usize = 50;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Match {
    pub path: PathBuf,
    pub name: String,
    pub kind: EntryKind,
    pub score: u32,
}

pub fn query(entries: &[Entry], text: &str, limit: usize) -> Vec<Match> {
    let text = text.trim();
    if text.is_empty() {
        return Vec::new();
    }

    let limit = limit.clamp(1, MAX_LIMIT);
    let needle = text.to_lowercase();
    let pattern = Pattern::parse(text, CaseMatching::Ignore, Normalization::Smart);
    if pattern.atoms.is_empty() {
        return Vec::new();
    }

    // ASCII bytes never occur inside a multibyte UTF-8 character, so a byte
    // subsequence check is safe for every name and much cheaper than decoding.
    let needle_is_ascii = needle.is_ascii();
    let simple = needle_is_ascii
        && !needle.chars().any(|character| {
            character.is_whitespace() || matches!(character, '^' | '!' | '$' | '\'' | '\\')
        });

    let threads = std::thread::available_parallelism()
        .map(|count| count.get())
        .unwrap_or(1)
        .min(MAX_QUERY_THREADS);
    let mut candidates = if entries.len() >= PARALLEL_THRESHOLD && threads > 1 {
        let chunk = entries.len().div_ceil(threads);
        let needle = &needle;
        let pattern = &pattern;
        std::thread::scope(|scope| {
            let handles: Vec<_> = entries
                .chunks(chunk)
                .map(|slice| scope.spawn(move || query_chunk(slice, needle, simple, pattern)))
                .collect();
            let mut all = Vec::new();
            for handle in handles {
                all.extend(handle.join().expect("query worker panicked"));
            }
            all
        })
    } else {
        query_chunk(entries, &needle, simple, &pattern)
    };

    if candidates.len() > limit {
        candidates.select_nth_unstable_by(limit - 1, compare_candidates);
        candidates.truncate(limit);
    }
    candidates.sort_unstable_by(compare_candidates);

    candidates
        .into_iter()
        .map(|(score, _, entry)| Match {
            path: entry.path.to_path_buf(),
            name: display_name(&entry.path),
            kind: entry.kind,
            score,
        })
        .collect()
}

type Candidate<'a> = (u32, usize, &'a Entry);

const PARALLEL_THRESHOLD: usize = 50_000;
const MAX_QUERY_THREADS: usize = 4;

fn query_chunk<'a>(
    entries: &'a [Entry],
    needle: &str,
    simple: bool,
    pattern: &Pattern,
) -> Vec<Candidate<'a>> {
    let mut matcher = Matcher::default();
    let mut buffer = Vec::new();
    let mut candidates = Vec::new();

    for entry in entries {
        if simple && !is_subsequence_bytes(needle.as_bytes(), entry.name_lower.as_bytes()) {
            continue;
        }

        let Some(score) =
            pattern.score(Utf32Str::new(&entry.name_lower, &mut buffer), &mut matcher)
        else {
            continue;
        };

        candidates.push((score, path_depth(&entry.path), entry));
    }

    candidates
}

fn compare_candidates(
    (score_a, depth_a, entry_a): &Candidate<'_>,
    (score_b, depth_b, entry_b): &Candidate<'_>,
) -> Ordering {
    score_b
        .cmp(score_a)
        .then_with(|| entry_a.name_lower.len().cmp(&entry_b.name_lower.len()))
        .then_with(|| depth_a.cmp(depth_b))
        .then_with(|| entry_a.path.cmp(&entry_b.path))
}

fn is_subsequence_bytes(needle: &[u8], haystack: &[u8]) -> bool {
    let mut start = 0;
    for &byte in needle {
        let Some(offset) = haystack[start..]
            .iter()
            .position(|candidate| *candidate == byte)
        else {
            return false;
        };
        start += offset + 1;
    }
    true
}

fn path_depth(path: &Path) -> usize {
    path.as_os_str()
        .as_encoded_bytes()
        .iter()
        .filter(|byte| **byte == b'/')
        .count()
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(path: &str, kind: EntryKind) -> Entry {
        let path = PathBuf::from(path);
        let name_lower = path
            .file_name()
            .map(|name| name.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        Entry {
            path: path.into(),
            name_lower: name_lower.into_boxed_str(),
            kind,
        }
    }

    #[test]
    fn ranks_exact_prefix_substring_and_subsequence() {
        let entries = vec![
            entry("/h/report.pdf", EntryKind::File),
            entry("/h/report2.pdf", EntryKind::File),
            entry("/h/my-report.pdf", EntryKind::File),
            entry("/h/r-e-p-o-r-t.txt", EntryKind::File),
        ];

        let got = query(&entries, "report", 10);
        assert_eq!(got[0].name, "report.pdf");
        assert_eq!(got[1].name, "report2.pdf");
        assert_eq!(got.last().unwrap().name, "r-e-p-o-r-t.txt");
    }

    #[test]
    fn is_case_insensitive_and_trims() {
        let entries = vec![entry("/h/ÄRGER.TXT", EntryKind::File)];
        assert_eq!(query(&entries, "  ärger ", 10).len(), 1);
    }

    #[test]
    fn clamps_limit_and_handles_empty() {
        let entries = vec![entry("/h/a.txt", EntryKind::File); 10];
        assert_eq!(query(&entries, "a", 500).len(), 10);
        assert!(query(&entries, "   ", 10).is_empty());
        assert_eq!(query(&entries, "a", 0).len(), 1);
    }

    #[test]
    fn byte_subsequence_handles_ascii_and_utf8_haystacks() {
        assert!(is_subsequence_bytes(b"report", b"my-report.txt"));
        assert!(!is_subsequence_bytes(b"report", b"my-reporx.bin"));
        // ASCII bytes never appear inside a multibyte character.
        assert!(!is_subsequence_bytes(b"a", "é".as_bytes()));
        assert!(!is_subsequence_bytes(b"e", "é".as_bytes()));
    }

    #[test]
    fn parallel_path_keeps_the_best_matches() {
        let entries: Vec<Entry> = (0..60_000)
            .map(|index| entry(&format!("/h/match-{index:05}.txt"), EntryKind::File))
            .collect();

        let got = query(&entries, "match", 5);
        assert_eq!(got.len(), 5);
        for (index, matched) in got.iter().enumerate() {
            assert_eq!(matched.name, format!("match-{index:05}.txt"));
        }
    }

    #[test]
    fn answers_from_a_quarter_million_entries() {
        let entries: Vec<Entry> = (0..250_000)
            .map(|index| entry(&format!("/h/file-{index:06}.txt"), EntryKind::File))
            .collect();

        let got = query(&entries, "file-249999", 10);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].name, "file-249999.txt");
    }

    #[test]
    #[ignore = "performance benchmark; run with make perf"]
    fn benchmark_query_latency() {
        use std::time::Instant;

        // The default cap is 250k entries, so measure the worst realistic size.
        let entries: Vec<Entry> = (0..250_000)
            .map(|index| {
                entry(
                    &format!("/h/project-{:04}/file-{index:06}.txt", index % 2000),
                    EntryKind::File,
                )
            })
            .collect();

        for (label, text) in [
            ("exact", "file-249999"),
            ("prefix", "file-24"),
            ("fuzzy", "projfile"),
            ("multi-word", "project 0421 file"),
        ] {
            query(&entries, text, 20);
            let runs = 100;
            let mut times = Vec::with_capacity(runs);
            for _ in 0..runs {
                let start = Instant::now();
                let _ = query(&entries, text, 20);
                times.push(start.elapsed().as_secs_f64() * 1000.0);
            }
            times.sort_by(|left, right| left.total_cmp(right));
            let mean = times.iter().sum::<f64>() / runs as f64;
            println!(
                "query {label:<10} p50 {:>6.2}ms p95 {:>6.2}ms mean {:>6.2}ms",
                times[runs / 2],
                times[(runs * 95 / 100).min(runs - 1)],
                mean
            );
        }
    }

    #[test]
    fn keeps_only_the_best_of_many_matches() {
        let entries: Vec<Entry> = (0..1_000)
            .map(|index| {
                entry(
                    &format!("/h/dir-{index:03}/match-{index:03}.txt"),
                    EntryKind::File,
                )
            })
            .collect();

        let got = query(&entries, "match", 5);
        assert_eq!(got.len(), 5);
        assert_eq!(got[0].name, "match-000.txt");
        assert_eq!(got[4].name, "match-004.txt");
    }

    #[test]
    fn ties_prefer_the_shorter_name_then_the_shallower_path() {
        let entries = vec![
            entry("/h/alphabeta.txt", EntryKind::File),
            entry("/h/deep/alpha.txt", EntryKind::File),
            entry("/h/alpha.txt", EntryKind::File),
        ];

        let got = query(&entries, "alpha", 10);
        assert_eq!(got[0].name, "alpha.txt");
        assert_eq!(got[0].path, PathBuf::from("/h/alpha.txt"));
        assert_eq!(got[1].name, "alpha.txt");
        assert_eq!(got[1].path, PathBuf::from("/h/deep/alpha.txt"));
        assert_eq!(got[2].name, "alphabeta.txt");
    }
}
