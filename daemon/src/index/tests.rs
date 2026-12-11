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
