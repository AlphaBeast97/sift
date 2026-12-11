// SPDX-License-Identifier: GPL-3.0-or-later
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Mutex, RwLock, RwLockReadGuard};

use ignore::{WalkBuilder, WalkState};

use crate::config::Config;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryKind {
    File,
    Dir,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    // Boxed so an entry is 40 bytes instead of 56 at a quarter million entries.
    pub path: Box<Path>,
    pub name_lower: Box<str>,
    pub kind: EntryKind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScanResult {
    pub entries: Vec<Entry>,
    pub truncated: bool,
    // Roots that could not be opened. The caller keeps the previous snapshot
    // instead of pruning entries for a disk that is merely not mounted yet.
    pub unavailable: Vec<PathBuf>,
}

pub struct Index {
    state: RwLock<IndexState>,
}

#[derive(Debug)]
pub struct IndexState {
    pub entries: Vec<Entry>,
    pub truncated: bool,
}

impl IndexState {
    pub fn new(entries: Vec<Entry>, truncated: bool) -> Self {
        Self { entries, truncated }
    }
}

impl Index {
    pub fn new(entries: Vec<Entry>, truncated: bool) -> Self {
        Self {
            state: RwLock::new(IndexState::new(entries, truncated)),
        }
    }

    pub fn read(&self) -> RwLockReadGuard<'_, IndexState> {
        self.state.read().unwrap()
    }

    pub fn replace(&self, entries: Vec<Entry>, truncated: bool) {
        // Free the old snapshot after releasing the lock; dropping a large
        // index is slow and would stall the queries waiting behind the writer.
        let mut state = self.state.write().unwrap();
        let old = std::mem::replace(&mut *state, IndexState::new(entries, truncated));
        drop(state);
        drop(old);
    }

    pub fn len(&self) -> usize {
        self.state.read().unwrap().entries.len()
    }

    pub fn has_path(&self, path: &Path) -> bool {
        self.state
            .read()
            .unwrap()
            .entries
            .binary_search_by(|entry| entry.path.as_ref().cmp(path))
            .is_ok()
    }

    pub fn apply_batch(&self, config: &Config, paths: &[PathBuf]) -> bool {
        if paths.is_empty() || config.roots.is_empty() {
            return false;
        }

        let mut paths = paths.to_vec();
        paths.sort();
        paths.dedup();

        // Classify first: removals and the entries that still exist.
        let mut removals = Vec::new();
        let mut additions = Vec::new();
        for path in paths {
            let Some(root) = containing_root(&config.roots, &path) else {
                removals.push(path);
                continue;
            };

            let Ok(metadata) = std::fs::symlink_metadata(&path) else {
                removals.push(path);
                continue;
            };
            let kind = if metadata.is_dir() {
                EntryKind::Dir
            } else if metadata.is_file() {
                EntryKind::File
            } else {
                removals.push(path);
                continue;
            };
            if metadata.file_type().is_symlink()
                || !is_indexable(config, root, &path, kind == EntryKind::Dir)
            {
                removals.push(path);
                continue;
            }

            let is_root = path == root;
            additions.push((path, root.to_path_buf(), kind, is_root));
        }

        let mut changed = false;

        // Remove first so a rename frees its slots before the new subtree is added.
        {
            let mut state = self.state.write().unwrap();
            for path in &removals {
                changed |= remove_subtree(&mut state.entries, path);
            }
        }

        let (known, length) = {
            let state = self.state.read().unwrap();
            let known = additions
                .iter()
                .map(|(path, _, _, is_root)| {
                    *is_root
                        || state
                            .entries
                            .binary_search_by(|entry| entry.path.as_ref().cmp(path))
                            .is_ok()
                })
                .collect::<Vec<_>>();
            (known, state.entries.len())
        };

        // Walk each new or replaced folder once. Nested additions are covered by
        // the top-most walk; without this a `cp -r` produces one walk per folder.
        let mut planned = length;
        let mut covered: Vec<PathBuf> = Vec::new();
        let mut walks = Vec::new();
        for ((path, root, kind, is_root), known) in additions.into_iter().zip(known) {
            if covered.iter().any(|dir| path.starts_with(dir)) {
                continue;
            }

            let mut subtree = Vec::new();
            let mut full = false;
            let mut complete = true;
            if kind == EntryKind::Dir && !is_root {
                // Replaced folders are already in the index, so using the
                // remaining capacity would skip their fresh contents entirely.
                let remaining = if known {
                    config.max_entries
                } else {
                    config.max_entries.saturating_sub(planned)
                };
                if remaining == 0 {
                    full = true;
                } else {
                    subtree = walk_subtree(config, &root, &path, remaining);
                    complete = subtree.len() < remaining;
                    planned += subtree.len();
                }
                covered.push(path.clone());
            } else if !is_root && !known {
                planned += 1;
            }

            walks.push((path, kind, is_root, subtree, full, complete));
        }

        let mut pending = Vec::new();
        {
            let mut state = self.state.write().unwrap();
            let was_truncated = state.truncated;
            for (path, kind, is_root, subtree, full, complete) in walks {
                if full {
                    state.truncated = true;
                }
                if kind == EntryKind::Dir && !is_root && !full && complete {
                    // A directory may have been replaced in place; drop
                    // children that no longer exist before merging the new tree.
                    changed |= reconcile_subtree(&mut state.entries, &path, &subtree);
                }
                if !is_root {
                    pending.push(Entry {
                        name_lower: lower_name(&path).into_boxed_str(),
                        path: path.into(),
                        kind,
                    });
                }
                pending.extend(subtree);
            }

            changed |= merge_entries(&mut state, pending, config.max_entries);
            changed |= state.truncated && !was_truncated;
        }

        changed
    }
}

fn lower_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

// Content search skips generated trees that the name index still needs.
const CONTENT_SKIP_DIRS: &[&str] = &["build", "dist", "out", "coverage"];

pub(crate) fn content_skip_path(root: &Path, path: &Path) -> bool {
    let Ok(relative) = path.strip_prefix(root) else {
        return false;
    };
    relative.components().any(|component| {
        component
            .as_os_str()
            .to_str()
            .is_some_and(|name| CONTENT_SKIP_DIRS.contains(&name))
    })
}

/// The shared walker settings: skip hidden and excluded folders, symlinks, and
/// other filesystems. Callers tune the thread count and content-only pruning.
pub(crate) fn walk_builder(
    config: &Config,
    root: &Path,
    path: &Path,
    content: bool,
) -> WalkBuilder {
    let filter_config = config.clone();
    let filter_root = root.to_path_buf();
    let mut builder = WalkBuilder::new(path);
    builder
        .hidden(true)
        .ignore(false)
        .git_ignore(false)
        .git_global(false)
        .git_exclude(false)
        .follow_links(false)
        .same_file_system(true);

    builder.filter_entry(move |entry| {
        if entry.depth() == 0 {
            return true;
        }
        if !entry.file_type().is_some_and(|kind| kind.is_dir()) {
            return true;
        }
        if content && content_skip_path(&filter_root, entry.path()) {
            return false;
        }
        is_indexable(&filter_config, &filter_root, entry.path(), true)
    });

    builder
}

pub(crate) fn containing_root<'a>(roots: &'a [PathBuf], path: &Path) -> Option<&'a Path> {
    roots
        .iter()
        .filter(|root| path.starts_with(root))
        .max_by_key(|root| root.components().count())
        .map(PathBuf::as_path)
}

/// Roots that cannot be opened right now (unplugged drive, automount not ready,
/// EACCES). Callers keep entries for these roots instead of treating them as
/// deleted.
pub(crate) fn unavailable_roots(config: &Config) -> Vec<PathBuf> {
    config
        .roots
        .iter()
        .filter(|root| std::fs::read_dir(root).is_err())
        .cloned()
        .collect()
}

pub(crate) fn is_indexable(config: &Config, root: &Path, path: &Path, is_dir: bool) -> bool {
    let Ok(relative) = path.strip_prefix(root) else {
        return false;
    };

    if relative.components().any(|component| {
        component
            .as_os_str()
            .to_str()
            .is_some_and(|name| name.starts_with('.'))
    }) {
        return false;
    }

    if config.exclude_dirs.iter().any(|pattern| {
        let pattern = Path::new(pattern);
        pattern.is_absolute() && path.starts_with(pattern)
    }) {
        return false;
    }

    // The scan filters folders only, so a file called "target" is still a file;
    // a file inside an excluded folder still goes with that folder.
    if is_dir {
        !is_excluded(relative, &config.exclude_dirs)
    } else {
        relative
            .parent()
            .is_none_or(|parent| !is_excluded(parent, &config.exclude_dirs))
    }
}

fn remove_subtree(entries: &mut Vec<Entry>, path: &Path) -> bool {
    let start = entries.partition_point(|entry| entry.path.as_ref() < path);
    let mut end = start;
    while end < entries.len() && entries[end].path.starts_with(path) {
        end += 1;
    }

    if start == end {
        return false;
    }

    entries.drain(start..end);
    true
}

fn reconcile_subtree(entries: &mut Vec<Entry>, path: &Path, fresh: &[Entry]) -> bool {
    let keep: HashSet<&Path> = fresh.iter().map(|entry| entry.path.as_ref()).collect();
    let before = entries.len();
    entries.retain(|entry| {
        entry.path.as_ref() == path
            || !entry.path.starts_with(path)
            || keep.contains(entry.path.as_ref())
    });
    entries.len() != before
}

// Merge one sorted batch into the sorted index in a single pass. Inserting
// entries one by one moved the tail of the vector for every new file.
fn merge_entries(state: &mut IndexState, mut additions: Vec<Entry>, cap: usize) -> bool {
    if additions.is_empty() {
        return false;
    }
    additions.sort_by(|left, right| left.path.cmp(&right.path));
    additions.dedup_by(|left, right| left.path == right.path);

    let old = std::mem::take(&mut state.entries);
    let mut merged = Vec::with_capacity(old.len().min(cap));
    let mut old = old.into_iter().peekable();
    let mut new = additions.into_iter().peekable();
    let mut changed = false;
    let mut truncated = false;

    loop {
        let ordering = match (old.peek(), new.peek()) {
            (Some(existing), Some(entry)) => existing.path.cmp(&entry.path),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => break,
        };
        match ordering {
            std::cmp::Ordering::Less => {
                let existing = old.next().unwrap();
                if merged.len() < cap {
                    merged.push(existing);
                } else {
                    truncated = true;
                }
            }
            std::cmp::Ordering::Greater => {
                let entry = new.next().unwrap();
                if merged.len() < cap {
                    merged.push(entry);
                    changed = true;
                } else {
                    truncated = true;
                }
            }
            std::cmp::Ordering::Equal => {
                let existing = old.next().unwrap();
                let entry = new.next().unwrap();
                if merged.len() < cap {
                    if existing == entry {
                        merged.push(existing);
                    } else {
                        merged.push(entry);
                        changed = true;
                    }
                } else {
                    truncated = true;
                }
            }
        }
    }

    state.entries = merged;
    state.truncated |= truncated;
    changed
}

fn walk_subtree(config: &Config, root: &Path, path: &Path, limit: usize) -> Vec<Entry> {
    let builder = walk_builder(config, root, path, false);

    let mut entries = Vec::new();
    for result in builder.build() {
        let Ok(entry) = result else { continue };
        if entry.depth() == 0 {
            continue;
        }
        let Some(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() || (!file_type.is_file() && !file_type.is_dir()) {
            continue;
        }

        entries.push(Entry {
            path: entry.path().into(),
            name_lower: lower_name(entry.path()).into_boxed_str(),
            kind: if file_type.is_dir() {
                EntryKind::Dir
            } else {
                EntryKind::File
            },
        });

        if entries.len() >= limit {
            break;
        }
    }

    entries
}

pub fn scan(config: &Config, cancel: &AtomicBool, progress: &AtomicUsize) -> ScanResult {
    let unavailable = unavailable_roots(config);
    if !unavailable.is_empty() {
        return ScanResult {
            entries: Vec::new(),
            truncated: false,
            unavailable,
        };
    }

    let entries = Mutex::new(Vec::new());
    let truncated = AtomicBool::new(false);
    let cap = config.max_entries;

    for config_root in &config.roots {
        if truncated.load(Ordering::Relaxed) {
            break;
        }

        let root = config_root.clone();
        let mut builder = walk_builder(config, &root, &root, false);
        builder.threads(4);

        builder.build_parallel().run(|| {
            Box::new(|result| {
                if cancel.load(Ordering::Relaxed) {
                    return WalkState::Quit;
                }

                let entry = match result {
                    Ok(entry) => entry,
                    Err(_) => return WalkState::Continue,
                };
                if entry.depth() == 0 {
                    return WalkState::Continue;
                }

                let file_type = match entry.file_type() {
                    Some(file_type) => file_type,
                    None => return WalkState::Continue,
                };
                if file_type.is_symlink() {
                    return WalkState::Continue;
                }
                if !file_type.is_file() && !file_type.is_dir() {
                    return WalkState::Continue;
                }

                if progress.fetch_add(1, Ordering::Relaxed) >= cap {
                    truncated.store(true, Ordering::Relaxed);
                    return WalkState::Quit;
                }

                let kind = if file_type.is_dir() {
                    EntryKind::Dir
                } else {
                    EntryKind::File
                };
                entries.lock().unwrap().push(Entry {
                    path: entry.path().into(),
                    name_lower: entry
                        .file_name()
                        .to_string_lossy()
                        .to_lowercase()
                        .into_boxed_str(),
                    kind,
                });

                WalkState::Continue
            })
        });
    }

    let mut entries = entries.into_inner().unwrap();
    entries.sort_by(|left, right| left.path.cmp(&right.path));
    entries.dedup_by(|left, right| left.path == right.path);

    let truncated = truncated.load(Ordering::Relaxed);
    if entries.len() > cap {
        entries.truncate(cap);
        entries.shrink_to_fit();
        return ScanResult {
            entries,
            truncated: true,
            unavailable: Vec::new(),
        };
    }

    entries.shrink_to_fit();
    ScanResult {
        entries,
        truncated,
        unavailable: Vec::new(),
    }
}

pub fn is_excluded(relative: &Path, patterns: &[String]) -> bool {
    let components: Vec<_> = relative
        .components()
        .filter_map(|component| component.as_os_str().to_str())
        .collect();

    patterns.iter().any(|pattern| {
        let pattern: Vec<_> = Path::new(pattern)
            .components()
            .filter_map(|component| component.as_os_str().to_str())
            .collect();

        match pattern.as_slice() {
            [] => false,
            [name] => components.contains(name),
            _ => components
                .windows(pattern.len())
                .any(|window| window == pattern.as_slice()),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(path: PathBuf) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"x").unwrap();
    }

    #[test]
    fn skips_hidden_excluded_symlinks_and_caps() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path().join("visible.txt"));
        write(dir.path().join("target"));
        write(dir.path().join(".hidden"));
        write(dir.path().join("node_modules/pkg.js"));
        write(dir.path().join("deep/.git/config"));
        std::os::unix::fs::symlink(dir.path().join("visible.txt"), dir.path().join("link.txt"))
            .unwrap();

        let config = crate::config::default_config(dir.path());
        let found = scan(&config, &AtomicBool::new(false), &AtomicUsize::new(0));
        let names: Vec<_> = found
            .entries
            .iter()
            .map(|entry| entry.name_lower.as_ref())
            .collect();
        assert!(names.contains(&"visible.txt"));
        assert!(names.contains(&"target"));
        assert!(!names.contains(&".hidden"));
        assert!(!names.contains(&"pkg.js"));
        assert!(!names.contains(&"config"));
        assert!(!names.contains(&"link.txt"));

        let mut capped = config.clone();
        capped.max_entries = 1;
        let found = scan(&capped, &AtomicBool::new(false), &AtomicUsize::new(0));
        assert_eq!(found.entries.len(), 1);
        assert!(found.truncated);
    }

    #[test]
    fn lowercases_unicode_names() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path().join("Ärger.TXT"));
        let found = scan(
            &crate::config::default_config(dir.path()),
            &AtomicBool::new(false),
            &AtomicUsize::new(0),
        );
        assert!(
            found
                .entries
                .iter()
                .any(|entry| entry.name_lower.as_ref() == "ärger.txt")
        );
    }

    #[test]
    fn excludes_match_names_and_paths() {
        let patterns = crate::config::default_config(Path::new("/home/alice")).exclude_dirs;
        assert!(is_excluded(Path::new("node_modules/pkg.js"), &patterns));
        assert!(is_excluded(Path::new("deep/.git/config"), &patterns));
        assert!(is_excluded(
            Path::new(".local/share/Trash/files/old"),
            &patterns
        ));
        assert!(is_excluded(Path::new("src/target/debug"), &patterns));
        assert!(!is_excluded(Path::new("src/main.rs"), &patterns));
    }

    #[test]
    fn absolute_excludes_match_paths_under_a_root() {
        let config = crate::config::Config::load_str(
            "roots = [\"~/work\"]\nexclude_dirs = [\"~/work/private\", \"go/pkg/mod\"]\n",
            Path::new("/home/alice"),
        )
        .unwrap();
        let root = Path::new("/home/alice/work");
        assert!(!is_indexable(
            &config,
            root,
            Path::new("/home/alice/work/private"),
            true
        ));
        assert!(!is_indexable(
            &config,
            root,
            Path::new("/home/alice/work/go/pkg/mod"),
            true
        ));
        assert!(is_indexable(
            &config,
            root,
            Path::new("/home/alice/work/public"),
            true
        ));
        assert!(is_indexable(
            &config,
            root,
            Path::new("/home/alice/work/target"),
            false
        ));
        assert!(!is_indexable(
            &config,
            root,
            Path::new("/home/alice/work/go/pkg/mod/cache.txt"),
            false
        ));
    }

    #[test]
    fn content_skips_generated_folders_only() {
        let root = Path::new("/home/alice");
        assert!(content_skip_path(
            root,
            Path::new("/home/alice/project/dist/app.js")
        ));
        assert!(content_skip_path(
            root,
            Path::new("/home/alice/project/build")
        ));
        assert!(!content_skip_path(
            root,
            Path::new("/home/alice/project/src/app.js")
        ));
        // A root that happens to be named build is still walked.
        assert!(!content_skip_path(
            Path::new("/home/alice/build"),
            Path::new("/home/alice/build/app.js")
        ));
    }

    #[test]
    fn reports_an_unreadable_root() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("not-mounted");
        let mut config = crate::config::default_config(dir.path());
        config.roots = vec![missing.clone()];

        let found = scan(&config, &AtomicBool::new(false), &AtomicUsize::new(0));
        assert_eq!(found.unavailable, vec![missing]);
        assert!(found.entries.is_empty());
    }

    #[test]
    fn apply_batch_handles_a_nested_tree_in_one_batch() {
        let dir = tempfile::tempdir().unwrap();
        let top = dir.path().join("top");
        std::fs::create_dir_all(top.join("a/b")).unwrap();
        std::fs::write(top.join("a/b/c.txt"), b"x").unwrap();
        std::fs::write(top.join("a/file.txt"), b"x").unwrap();
        let cfg = crate::config::default_config(dir.path());
        let index = Index::new(vec![], false);

        index.apply_batch(
            &cfg,
            &[
                top.clone(),
                top.join("a"),
                top.join("a/b"),
                top.join("a/b/c.txt"),
                top.join("a/file.txt"),
            ],
        );

        assert!(index.has_path(&top));
        assert!(index.has_path(&top.join("a")));
        assert!(index.has_path(&top.join("a/b")));
        assert!(index.has_path(&top.join("a/b/c.txt")));
        assert!(index.has_path(&top.join("a/file.txt")));
        assert_eq!(index.len(), 5);
    }

    #[test]
    fn apply_batch_reconciles_a_replaced_directory() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("pkg");
        std::fs::create_dir(&target).unwrap();
        std::fs::write(target.join("old.txt"), b"x").unwrap();
        let cfg = crate::config::default_config(dir.path());
        let index = Index::new(vec![], false);
        index.apply_batch(&cfg, std::slice::from_ref(&target));
        assert!(index.has_path(&target.join("old.txt")));

        let staging = dir.path().join("pkg.new");
        std::fs::create_dir(&staging).unwrap();
        std::fs::write(staging.join("new.txt"), b"x").unwrap();
        std::fs::remove_dir_all(&target).unwrap();
        std::fs::rename(&staging, &target).unwrap();

        index.apply_batch(&cfg, std::slice::from_ref(&target));
        assert!(!index.has_path(&target.join("old.txt")));
        assert!(index.has_path(&target.join("new.txt")));
    }

    #[test]
    fn index_swaps_snapshots() {
        let index = Index::new(Vec::new(), false);
        assert_eq!(index.len(), 0);

        index.replace(
            vec![Entry {
                path: PathBuf::from("/home/alice/a.txt").into(),
                name_lower: "a.txt".into(),
                kind: EntryKind::File,
            }],
            true,
        );
        assert_eq!(index.len(), 1);
        assert!(index.read().truncated);
    }

    #[test]
    fn apply_batch_adds_removes_and_renames() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("old");
        let new = dir.path().join("new");
        std::fs::create_dir(&old).unwrap();
        std::fs::write(old.join("a.txt"), b"x").unwrap();
        let cfg = crate::config::default_config(dir.path());
        let index = Index::new(vec![], false);
        index.apply_batch(&cfg, std::slice::from_ref(&old));
        assert!(index.has_path(&old.join("a.txt")));

        std::fs::rename(&old, &new).unwrap();
        index.apply_batch(&cfg, &[old.clone(), new.clone()]);
        assert!(!index.has_path(&old.join("a.txt")));
        assert!(index.has_path(&new.join("a.txt")));

        std::fs::remove_dir_all(&new).unwrap();
        index.apply_batch(&cfg, std::slice::from_ref(&new));
        assert_eq!(index.len(), 0);
    }

    #[test]
    fn apply_batch_ignores_hidden_excluded_and_duplicates() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(".secret"), b"x").unwrap();
        std::fs::write(dir.path().join("ok.txt"), b"x").unwrap();
        let cfg = crate::config::default_config(dir.path());
        let index = Index::new(vec![], false);
        assert!(index.apply_batch(
            &cfg,
            &[dir.path().join("ok.txt"), dir.path().join("ok.txt")]
        ));
        assert!(!index.apply_batch(&cfg, &[dir.path().join("ok.txt")]));
        index.apply_batch(&cfg, &[dir.path().join(".secret")]);
        assert_eq!(index.len(), 1);
    }

    #[test]
    fn apply_batch_keeps_files_named_like_excluded_folders() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("target");
        std::fs::write(&path, b"x").unwrap();
        let cfg = crate::config::default_config(dir.path());
        let index = Index::new(vec![], false);

        assert!(index.apply_batch(&cfg, std::slice::from_ref(&path)));
        assert!(index.has_path(&path));
        assert!(!index.apply_batch(&cfg, std::slice::from_ref(&path)));
        assert!(index.has_path(&path));
    }

    #[test]
    fn reaching_the_cap_reports_a_change() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.txt");
        let b = dir.path().join("b.txt");
        std::fs::write(&a, b"x").unwrap();
        std::fs::write(&b, b"x").unwrap();
        let mut cfg = crate::config::default_config(dir.path());
        cfg.max_entries = 1;
        let index = Index::new(
            vec![Entry {
                path: a.into(),
                name_lower: "a.txt".into(),
                kind: EntryKind::File,
            }],
            false,
        );

        // The entry cannot be inserted at the cap, but flipping `truncated`
        // must still refresh the status and schedule a cache write.
        assert!(index.apply_batch(&cfg, std::slice::from_ref(&b)));
        assert!(index.read().truncated);
        assert_eq!(index.len(), 1);
        assert!(!index.apply_batch(&cfg, std::slice::from_ref(&b)));
    }
}
