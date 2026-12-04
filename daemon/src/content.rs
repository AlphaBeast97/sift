// SPDX-License-Identifier: GPL-3.0-or-later
use std::ffi::OsStr;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::index::Index;

const MAX_FILE_BYTES: u64 = 1_000_000;
const SCAN_TIMEOUT_SECONDS: &str = "1";
const SNIPPET_BEFORE: usize = 40;
const SNIPPET_AFTER: usize = 80;
const MIN_NEEDLE_CHARS: usize = 3;

pub struct Hit {
    pub path: PathBuf,
    pub name: String,
    pub snippet: String,
}

pub fn parse(text: &str) -> Option<&str> {
    let text = text.trim();
    let needle = text
        .strip_prefix("c ")
        .or_else(|| text.strip_prefix("in:"))?
        .trim();
    (needle.chars().count() >= MIN_NEEDLE_CHARS).then_some(needle)
}

pub fn search(
    roots: &[PathBuf],
    excludes: &[String],
    index: &Index,
    needle: &str,
    limit: usize,
) -> Vec<Hit> {
    let mut paths = run("rg", &rg_args(excludes, needle), roots)
        .or_else(|| run("grep", &grep_args(needle), roots))
        .unwrap_or_default();
    paths.sort();
    paths.dedup();
    paths.retain(|path| index.has_path(path));
    paths.truncate(limit.min(50));

    paths
        .into_iter()
        .filter_map(|path| {
            let snippet = snippet(&path, needle)?;
            let name = path.file_name()?.to_string_lossy().into_owned();
            Some(Hit {
                path,
                name,
                snippet,
            })
        })
        .collect()
}

fn rg_args(excludes: &[String], needle: &str) -> Vec<String> {
    let mut args = vec![
        "--files-with-matches".to_owned(),
        "--null".to_owned(),
        "--fixed-strings".to_owned(),
        "--ignore-case".to_owned(),
        "--max-count".to_owned(),
        "1".to_owned(),
        "--max-filesize".to_owned(),
        "1M".to_owned(),
        "--no-ignore".to_owned(),
    ];
    for exclude in excludes {
        args.push("--glob".to_owned());
        args.push(format!("!**/{exclude}/**"));
    }
    args.push("--".to_owned());
    args.push(needle.to_owned());
    args
}

fn grep_args(needle: &str) -> Vec<String> {
    ["-r", "-I", "-l", "-F", "-i", "-Z", "-m", "1", "--", needle]
        .iter()
        .map(|argument| (*argument).to_owned())
        .collect()
}

fn run(tool: &str, args: &[String], roots: &[PathBuf]) -> Option<Vec<PathBuf>> {
    let output = Command::new("timeout")
        .arg(SCAN_TIMEOUT_SECONDS)
        .arg(tool)
        .args(args)
        .args(roots)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if output.status.code() == Some(127) {
        return None;
    }

    Some(
        output
            .stdout
            .split(|byte| *byte == 0)
            .filter(|path| !path.is_empty())
            .map(|path| PathBuf::from(OsStr::from_bytes(path)))
            .collect(),
    )
}

fn snippet(path: &Path, needle: &str) -> Option<String> {
    let metadata = std::fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_FILE_BYTES {
        return None;
    }

    let bytes = std::fs::read(path).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let needle = needle.to_ascii_lowercase();
    for line in text.lines() {
        let lower = line.to_ascii_lowercase();
        if let Some(position) = lower.find(&needle) {
            return Some(window(line, position, needle.len()));
        }
    }
    None
}

fn window(line: &str, position: usize, length: usize) -> String {
    let mut start = position.saturating_sub(SNIPPET_BEFORE);
    while start > 0 && !line.is_char_boundary(start) {
        start -= 1;
    }
    let mut end = (position + length + SNIPPET_AFTER).min(line.len());
    while end < line.len() && !line.is_char_boundary(end) {
        end += 1;
    }

    let mut snippet = String::new();
    if start > 0 {
        snippet.push('…');
    }
    snippet.push_str(line[start..end].trim());
    if end < line.len() {
        snippet.push('…');
    }
    snippet
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_content_triggers() {
        assert_eq!(parse("c needle"), Some("needle"));
        assert_eq!(parse("in:needle"), Some("needle"));
        assert_eq!(parse("  c   needle  "), Some("needle"));
        assert_eq!(parse("c ab"), None);
        assert_eq!(parse("in:"), None);
        assert_eq!(parse("needle"), None);
        assert_eq!(parse("roll 4d6"), None);
    }

    #[test]
    fn finds_the_matching_line() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("notes.txt");
        std::fs::write(&path, "alpha\n  the needle is here  \nomega\n").unwrap();
        assert_eq!(
            snippet(&path, "NEEDLE").as_deref(),
            Some("the needle is here")
        );
    }

    #[test]
    fn misses_files_without_the_needle() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("notes.txt");
        std::fs::write(&path, "alpha\nomega\n").unwrap();
        assert_eq!(snippet(&path, "needle"), None);
    }
}
