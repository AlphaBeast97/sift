use super::*;
use std::fs::File;
use std::io::Write;

fn test_content() -> (tempfile::TempDir, Content, Arc<RwLock<Config>>) {
    let directory = tempfile::tempdir().unwrap();
    let mut config = crate::config::default_config(directory.path());
    // The test index lives under the root; keep the walk out of it.
    config.exclude_dirs.push("index".to_owned());
    let config = Arc::new(RwLock::new(config));
    let status = StatusModel::new(vec![directory.path().to_string_lossy().into_owned()]);
    let content =
        Content::open_in(directory.path().join("index"), Arc::clone(&config), status).unwrap();
    (directory, content, config)
}

fn file_index(paths: &[PathBuf]) -> index::Index {
    let mut entries: Vec<_> = paths
        .iter()
        .map(|path| index::Entry {
            path: path.clone().into(),
            name_lower: path
                .file_name()
                .unwrap()
                .to_string_lossy()
                .to_lowercase()
                .into(),
            kind: index::EntryKind::File,
        })
        .collect();
    entries.sort_by(|left, right| left.path.cmp(&right.path));
    index::Index::new(entries, false)
}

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
fn finds_unicode_terms_and_requires_every_word() {
    let (directory, content, _config) = test_content();
    let notes = directory.path().join("notes.txt");
    fs::write(&notes, "the NAÏVEBENCH uppercase case\n").unwrap();
    let both = directory.path().join("both.txt");
    fs::write(&both, "progressive enhancement notes\n").unwrap();
    fs::write(directory.path().join("binary.bin"), b"\0\x01\x02").unwrap();

    content.set_enabled(true);
    content.refresh_blocking();
    let files = file_index(&[notes.clone(), both]);

    let hits = content.search("naïvebench", 10, &files);
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].path, notes);
    assert!(hits[0].snippet.contains("NAÏVEBENCH"));

    assert_eq!(content.search("progress", 10, &files).len(), 1);
    assert_eq!(
        content.search("progressive enhancement", 10, &files).len(),
        1
    );
    assert_eq!(content.search("progressive missing", 10, &files).len(), 0);
    assert_eq!(content.search("\0", 10, &files).len(), 0);
}

#[test]
fn extracts_docx_paragraphs() {
    let (directory, content, _config) = test_content();
    let docx = directory.path().join("notes.docx");
    let file = File::create(&docx).unwrap();
    let mut archive = zip::ZipWriter::new(file);
    archive
        .start_file(
            "word/document.xml",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
    archive
        .write_all(
            b"<w:document><w:body><w:p><w:r><w:t>Needle inside</w:t></w:r></w:p><w:p><w:r><w:t>a DOCX</w:t></w:r></w:p></w:body></w:document>",
        )
        .unwrap();
    archive.finish().unwrap();

    content.set_enabled(true);
    content.refresh_blocking();
    let files = file_index(&[docx]);

    assert_eq!(content.search("inside", 10, &files).len(), 1);
    assert_eq!(content.search("docx", 10, &files).len(), 1);
}

#[test]
fn failed_extraction_is_retried() {
    let (directory, content, _config) = test_content();
    let docx = directory.path().join("broken.docx");
    fs::write(&docx, b"not a zip").unwrap();

    content.set_enabled(true);
    content.refresh_blocking();
    let files = file_index(std::slice::from_ref(&docx));
    assert!(content.search("retried", 10, &files).is_empty());

    let file = File::create(&docx).unwrap();
    let mut archive = zip::ZipWriter::new(file);
    archive
        .start_file(
            "word/document.xml",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
    archive
        .write_all(b"<w:document><w:body><w:p><w:r><w:t>retried text</w:t></w:r></w:p></w:body></w:document>")
        .unwrap();
    archive.finish().unwrap();

    content.refresh_blocking();
    assert_eq!(content.search("retried", 10, &files).len(), 1);
}

#[test]
fn keeps_content_for_an_unreadable_root() {
    let (directory, content, config) = test_content();
    let root = directory.path().join("mounted");
    fs::create_dir_all(&root).unwrap();
    let notes = root.join("notes.txt");
    fs::write(&notes, "keepmarker\n").unwrap();
    config.write().unwrap().roots = vec![root.clone()];

    content.set_enabled(true);
    content.refresh_blocking();
    let files = file_index(&[notes]);
    assert_eq!(content.search("keepmarker", 10, &files).len(), 1);

    // The same root is still configured but no longer readable.
    fs::rename(&root, directory.path().join("gone")).unwrap();
    content.refresh_blocking();
    assert_eq!(content.search("keepmarker", 10, &files).len(), 1);
}

#[test]
fn leaves_an_unenabled_index_empty() {
    let (directory, content, _config) = test_content();
    let notes = directory.path().join("notes.txt");
    fs::write(&notes, "needle\n").unwrap();
    let files = file_index(&[notes]);

    assert!(content.search("needle", 10, &files).is_empty());
}

#[test]
fn clear_removes_the_index_and_can_rebuild() {
    let (directory, content, _config) = test_content();
    let notes = directory.path().join("notes.txt");
    fs::write(&notes, "needle in the haystack\n").unwrap();
    let files = file_index(&[notes]);

    content.set_enabled(true);
    content.refresh_blocking();
    assert_eq!(content.search("needle", 10, &files).len(), 1);

    content.clear_blocking();
    // A second clear finds no writer and must still succeed.
    content.clear_blocking();
    assert!(content.search("needle", 10, &files).is_empty());
    assert!(
        !meta_path(&directory.path().join("index")).exists()
            || load_meta(&directory.path().join("index")).is_some_and(|meta| meta.is_empty())
    );

    content.set_enabled(true);
    content.refresh_blocking();
    assert_eq!(content.search("needle", 10, &files).len(), 1);
}

#[test]
fn removing_a_root_drops_its_content() {
    let (directory, content, config) = test_content();
    let keep = directory.path().join("keep");
    let drop = directory.path().join("drop");
    fs::create_dir_all(&keep).unwrap();
    fs::create_dir_all(&drop).unwrap();
    let keep_file = keep.join("keep.txt");
    let drop_file = drop.join("drop.txt");
    fs::write(&keep_file, "keepmarker\n").unwrap();
    fs::write(&drop_file, "dropmarker\n").unwrap();

    content.set_enabled(true);
    content.refresh_blocking();
    let all = file_index(&[keep_file.clone(), drop_file]);
    assert_eq!(content.search("keepmarker", 10, &all).len(), 1);
    assert_eq!(content.search("dropmarker", 10, &all).len(), 1);

    config.write().unwrap().roots = vec![keep];
    content.refresh_blocking();
    let remaining = file_index(&[keep_file]);
    assert_eq!(content.search("keepmarker", 10, &remaining).len(), 1);
    assert_eq!(content.search("dropmarker", 10, &all).len(), 0);
}

#[test]
fn filters_content_only_files_and_folders() {
    let (directory, content, _config) = test_content();
    let notes = directory.path().join("notes.txt");
    let secret = directory.path().join("server.key");
    let dist = directory.path().join("dist");
    fs::create_dir_all(&dist).unwrap();
    let built = dist.join("bundle.txt");
    fs::write(&notes, "visiblemarker\n").unwrap();
    fs::write(&secret, "secretmarker\n").unwrap();
    fs::write(&built, "buildmarker\n").unwrap();

    content.set_enabled(true);
    content.refresh_blocking();
    let files = file_index(&[notes, secret, built]);

    assert_eq!(content.search("visiblemarker", 10, &files).len(), 1);
    assert_eq!(content.search("secretmarker", 10, &files).len(), 0);
    assert_eq!(content.search("buildmarker", 10, &files).len(), 0);
}

#[test]
fn adding_a_file_filter_removes_existing_content() {
    let (directory, content, config) = test_content();
    let notes = directory.path().join("notes.txt");
    let log = directory.path().join("trace.log");
    fs::write(&notes, "keepmarker\n").unwrap();
    fs::write(&log, "dropmarker\n").unwrap();

    content.set_enabled(true);
    content.refresh_blocking();
    let files = file_index(&[notes.clone(), log]);
    assert_eq!(content.search("dropmarker", 10, &files).len(), 1);

    config
        .write()
        .unwrap()
        .exclude_files
        .push("*.log".to_owned());
    content.refresh_blocking();
    assert_eq!(content.search("dropmarker", 10, &files).len(), 0);
    assert_eq!(content.search("keepmarker", 10, &files).len(), 1);
}

#[test]
fn file_filters_match_names_case_insensitively() {
    let config = crate::config::default_config(Path::new("/home/alice"));
    let filter = file_filter(&config);
    assert!(excluded_file(&filter, Path::new("/x/app.min.js")));
    assert!(excluded_file(&filter, Path::new("/x/server.PEM")));
    assert!(excluded_file(&filter, Path::new("/x/notes.txt~")));
    assert!(!excluded_file(&filter, Path::new("/x/notes.txt")));
}

#[test]
fn status_reports_content_usage_and_removals() {
    let (directory, content, config) = test_content();
    let notes = directory.path().join("notes.txt");
    let log = directory.path().join("trace.log");
    fs::write(&notes, "keepmarker\n").unwrap();
    fs::write(&log, "dropmarker\n").unwrap();

    content.set_enabled(true);
    content.refresh_blocking();
    let status = content.status.snapshot();
    assert_eq!(status.content, "ready");
    assert_eq!(status.content_files, 2);
    assert_eq!(status.content_bytes, 20);
    assert_eq!(status.content_limit_bytes, 512_000_000);
    assert_eq!(status.content_limit_files, 150_000);
    assert!(!status.content_truncated);

    config
        .write()
        .unwrap()
        .exclude_files
        .push("*.log".to_owned());
    content.refresh_blocking();
    let status = content.status.snapshot();
    assert_eq!(status.content_files, 1);
    assert_eq!(status.content_bytes, 10);
}

#[test]
fn budget_leaves_room_for_existing_files_only() {
    assert!(has_room(0, 0, 100, 10, 100));
    assert!(!has_room(0, 0, 100, 10, 101));
    assert!(!has_room(100, 0, 100, 10, 0));
    assert!(!has_room(0, 10, 100, 10, 0));
}
