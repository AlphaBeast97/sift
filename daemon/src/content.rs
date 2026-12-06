// SPDX-License-Identifier: GPL-3.0-or-later
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, OnceLock, RwLock};
use std::time::UNIX_EPOCH;

use tantivy::collector::TopDocs;
use tantivy::indexer::IndexWriterOptions;
use tantivy::query::{BooleanQuery, Query, RegexQuery, TermQuery};
use tantivy::schema::{
    Field, IndexRecordOption, STORED, STRING, Schema, TextFieldIndexing, TextOptions, Value,
};
use tantivy::{Index as TantivyIndex, IndexReader, IndexWriter, TantivyDocument, Term, doc};

use crate::config::Config;
use crate::index;
use crate::status::StatusModel;

const INDEX_DIR: &str = "content-v1";
const META_FILE: &str = "sift-meta.bin";
const META_MAGIC: &[u8; 8] = b"SIFTCNT1";
const META_VERSION: u32 = 1;
const MAX_META_PATH: u32 = 4096;
const MAX_META_ENTRIES: u64 = 1_000_000;
const MIN_NEEDLE_CHARS: usize = 3;
const MAX_SOURCE_BYTES: u64 = 20_000_000;
const MAX_TEXT_BYTES: usize = 8_000_000;
const SNIFF_BYTES: usize = 8192;
const WRITER_MEMORY_BYTES: usize = 32_000_000;
const READER_CACHE_BLOCKS: usize = 8;
const COMMIT_EVERY: usize = 1000;
const SNIPPET_BEFORE: usize = 40;
const SNIPPET_AFTER: usize = 80;
// Reading a large media file just to discover it is not UTF-8 is the most
// expensive part of the first build.
const BINARY_EXTENSIONS: &[&str] = &[
    "7z", "a", "appimage", "avi", "bin", "bmp", "bz2", "class", "db", "dll", "dmg", "doc", "exe",
    "flac", "gif", "gz", "ico", "iso", "jar", "jpeg", "jpg", "m4a", "mkv", "mov", "mp3", "mp4",
    "o", "ogg", "otf", "pcap", "png", "pth", "pyc", "rar", "so", "sqlite", "sqlite3", "tar", "tif",
    "tiff", "ttf", "vmdk", "wav", "webm", "webp", "woff", "woff2", "xz", "zip",
];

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

#[derive(Clone, Copy)]
struct Fields {
    path: Field,
    name: Field,
    body: Field,
}

#[derive(Clone, Copy)]
struct MetaEntry {
    mtime: u64,
    size: u64,
}

enum Job {
    Refresh(Option<Sender<()>>),
    Update(Vec<PathBuf>),
    Clear(Option<Sender<()>>),
    Disable,
}

pub struct Content {
    jobs: Sender<Job>,
    reader: IndexReader,
    fields: Fields,
    enabled: Arc<AtomicBool>,
    status: Arc<StatusModel>,
}

impl Content {
    pub fn open(
        cache_path: &Path,
        config: Arc<RwLock<Config>>,
        status: Arc<StatusModel>,
    ) -> io::Result<Self> {
        let directory = cache_path
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join(INDEX_DIR);
        Self::open_in(directory, config, status)
    }

    fn open_in(
        directory: PathBuf,
        config: Arc<RwLock<Config>>,
        status: Arc<StatusModel>,
    ) -> io::Result<Self> {
        fs::create_dir_all(&directory)?;
        let index = match TantivyIndex::open_in_dir(&directory) {
            Ok(index) if index.schema() == schema() => index,
            _ => {
                fs::remove_dir_all(&directory)?;
                fs::create_dir_all(&directory)?;
                TantivyIndex::create_in_dir(&directory, schema()).map_err(io::Error::other)?
            }
        };
        let reader: IndexReader = index
            .reader_builder()
            .doc_store_cache_num_blocks(READER_CACHE_BLOCKS)
            .try_into()
            .map_err(io::Error::other)?;
        let fields = fields(&index.schema())
            .ok_or_else(|| io::Error::other("content index schema is missing fields"))?;

        // Without a metadata file the index cannot be trusted to match what is
        // on disk, so the next full refresh starts it over.
        let meta = load_meta(&directory);
        let reset = meta.is_none() && reader.searcher().num_docs() > 0;
        let enabled = Arc::new(AtomicBool::new(false));
        let (jobs, receiver) = mpsc::channel();
        let worker = Worker {
            index: index.clone(),
            reader: reader.clone(),
            fields,
            meta: meta.unwrap_or_default(),
            directory,
            config,
            status: Arc::clone(&status),
            enabled: Arc::clone(&enabled),
            writer: None,
            reset,
        };
        std::thread::Builder::new()
            .name("sift-content".to_owned())
            .spawn(move || worker.run(receiver))?;

        Ok(Self {
            jobs,
            reader,
            fields,
            enabled,
            status,
        })
    }

    pub fn set_enabled(&self, enabled: bool) {
        self.enabled.store(enabled, Ordering::SeqCst);
        let job = if enabled {
            Job::Refresh(None)
        } else {
            Job::Disable
        };
        if self.jobs.send(job).is_err() {
            self.enabled.store(false, Ordering::SeqCst);
            self.status
                .update(|status| status.content = "unavailable".to_owned());
        }
    }

    pub fn clear(&self) {
        // Stop an in-progress build at the next file, then wipe what is left.
        self.enabled.store(false, Ordering::SeqCst);
        if self.jobs.send(Job::Clear(None)).is_err() {
            self.status
                .update(|status| status.content = "unavailable".to_owned());
        }
    }

    pub fn update(&self, paths: Vec<PathBuf>) {
        if paths.is_empty() || !self.enabled.load(Ordering::SeqCst) {
            return;
        }
        let _ = self.jobs.send(Job::Update(paths));
    }

    pub fn refresh(&self) {
        if self.enabled.load(Ordering::SeqCst) {
            let _ = self.jobs.send(Job::Refresh(None));
        }
    }

    pub fn search(&self, needle: &str, limit: usize, files: &index::Index) -> Vec<Hit> {
        if !self.enabled.load(Ordering::SeqCst) {
            return Vec::new();
        }

        let searcher = self.reader.searcher();
        let Some((query, terms)) = build_query(&searcher, self.fields.body, needle) else {
            return Vec::new();
        };
        let Some(first_term) = terms.first() else {
            return Vec::new();
        };

        let limit = limit.clamp(1, 50);
        let fetch = (limit * 4).min(200);
        let Ok(top) = searcher.search(&*query, &TopDocs::with_limit(fetch).order_by_score()) else {
            return Vec::new();
        };

        let mut seen = HashSet::new();
        let mut hits = Vec::new();
        for (_score, address) in top {
            let Ok(document) = searcher.doc::<TantivyDocument>(address) else {
                continue;
            };
            let Some(path) = document
                .get_first(self.fields.path)
                .and_then(|value| value.as_str())
                .map(PathBuf::from)
            else {
                continue;
            };
            // The name index owns excludes, deletions and the entry cap.
            if !files.has_path(&path) || !seen.insert(path.clone()) {
                continue;
            }
            let Some(name) = document
                .get_first(self.fields.name)
                .and_then(|value| value.as_str())
                .map(str::to_owned)
                .or_else(|| {
                    path.file_name()
                        .map(|name| name.to_string_lossy().into_owned())
                })
            else {
                continue;
            };
            let snippet = document
                .get_first(self.fields.body)
                .and_then(|value| value.as_str())
                .and_then(|body| snippet(body, first_term))
                .unwrap_or_default();

            hits.push(Hit {
                path,
                name,
                snippet,
            });
            if hits.len() >= limit {
                break;
            }
        }

        hits
    }

    #[cfg(test)]
    fn refresh_blocking(&self) {
        let (done, wait) = mpsc::channel();
        self.jobs.send(Job::Refresh(Some(done))).unwrap();
        wait.recv_timeout(std::time::Duration::from_secs(20))
            .expect("content refresh timed out");
    }

    #[cfg(test)]
    fn clear_blocking(&self) {
        let (done, wait) = mpsc::channel();
        self.jobs.send(Job::Clear(Some(done))).unwrap();
        wait.recv_timeout(std::time::Duration::from_secs(20))
            .expect("content clear timed out");
    }
}

struct Worker {
    index: TantivyIndex,
    reader: IndexReader,
    fields: Fields,
    meta: HashMap<PathBuf, MetaEntry>,
    directory: PathBuf,
    config: Arc<RwLock<Config>>,
    status: Arc<StatusModel>,
    enabled: Arc<AtomicBool>,
    writer: Option<IndexWriter>,
    reset: bool,
}

impl Worker {
    fn run(mut self, jobs: Receiver<Job>) {
        while let Ok(job) = jobs.recv() {
            match job {
                Job::Refresh(done) => {
                    self.refresh_all();
                    if let Some(done) = done {
                        let _ = done.send(());
                    }
                }
                Job::Update(paths) => self.update(paths),
                Job::Clear(done) => {
                    self.clear_all();
                    if let Some(done) = done {
                        let _ = done.send(());
                    }
                }
                Job::Disable => {
                    self.writer = None;
                    self.status
                        .update(|status| status.content = "off".to_owned());
                }
            }
            trim_memory();
        }
    }

    fn refresh_all(&mut self) {
        if !self.enabled.load(Ordering::SeqCst) {
            self.finish();
            return;
        }
        self.status
            .update(|status| status.content = "indexing".to_owned());

        if self.reset {
            let cleared = self
                .writer()
                .is_some_and(|writer| writer.delete_all_documents().is_ok());
            if !cleared {
                self.fail();
                return;
            }
            self.meta.clear();
            if !self.commit() {
                self.fail();
                return;
            }
            self.reset = false;
        }

        let config = self.config.read().unwrap().clone();
        let mut seen = HashSet::new();
        let mut work = 0usize;
        let mut removed = 0usize;

        for root in &config.roots {
            let mut builder = index::walk_builder(&config, root, root);
            builder.threads(2);
            for entry in builder.build().flatten() {
                if !self.enabled.load(Ordering::SeqCst) {
                    if self.persist(work) {
                        self.finish();
                    }
                    return;
                }
                if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                    continue;
                }
                let path = entry.path();
                let Ok(metadata) = entry.metadata() else {
                    continue;
                };
                seen.insert(path.to_path_buf());
                if self.is_current(path, &metadata) {
                    continue;
                }
                if self.index_file(path, &metadata) {
                    work += 1;
                }
                if work > 0 && work.is_multiple_of(COMMIT_EVERY) && !self.commit() {
                    self.fail();
                    return;
                }
            }
        }

        let stale: Vec<PathBuf> = self
            .meta
            .keys()
            .filter(|path| !seen.contains(*path))
            .cloned()
            .collect();
        for path in stale {
            if self.remove_path(&path) {
                work += 1;
                removed += 1;
            }
        }

        if !self.persist(work) {
            return;
        }
        if removed > 0 {
            self.compact();
        }
        self.finish();
    }

    fn update(&mut self, paths: Vec<PathBuf>) {
        if !self.enabled.load(Ordering::SeqCst) {
            return;
        }
        let config = self.config.read().unwrap().clone();
        let mut work = 0usize;

        for path in paths {
            if !self.enabled.load(Ordering::SeqCst) {
                return;
            }
            let Ok(metadata) = fs::symlink_metadata(&path) else {
                if self.remove_subtree(&path) {
                    work += 1;
                }
                continue;
            };
            if metadata.file_type().is_symlink() {
                continue;
            }
            if metadata.is_dir() {
                let Some(root) = index::containing_root(&config.roots, &path) else {
                    if self.remove_subtree(&path) {
                        work += 1;
                    }
                    continue;
                };
                if !index::is_indexable(&config, root, &path, true) {
                    if self.remove_subtree(&path) {
                        work += 1;
                    }
                    continue;
                }

                let mut seen = HashSet::new();
                for entry in index::walk_builder(&config, root, &path).build().flatten() {
                    if !self.enabled.load(Ordering::SeqCst) {
                        self.persist(work);
                        return;
                    }
                    if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                        continue;
                    }
                    let child = entry.path();
                    let Ok(child_metadata) = entry.metadata() else {
                        continue;
                    };
                    seen.insert(child.to_path_buf());
                    if self.is_current(child, &child_metadata) {
                        continue;
                    }
                    if self.index_file(child, &child_metadata) {
                        work += 1;
                    }
                }

                let stale: Vec<PathBuf> = self
                    .meta
                    .keys()
                    .filter(|key| key.starts_with(&path) && !seen.contains(*key))
                    .cloned()
                    .collect();
                for stale_path in stale {
                    if self.remove_path(&stale_path) {
                        work += 1;
                    }
                }
            } else if metadata.is_file() {
                let Some(root) = index::containing_root(&config.roots, &path) else {
                    if self.remove_path(&path) {
                        work += 1;
                    }
                    continue;
                };
                if !index::is_indexable(&config, root, &path, false) {
                    if self.remove_path(&path) {
                        work += 1;
                    }
                    continue;
                }
                if !self.is_current(&path, &metadata) && self.index_file(&path, &metadata) {
                    work += 1;
                }
            }
        }

        if work > 0 {
            self.persist(work);
        }
    }

    fn is_current(&self, path: &Path, metadata: &fs::Metadata) -> bool {
        self.meta.get(path).is_some_and(|entry| {
            entry.mtime == modified_nanos(metadata) && entry.size == metadata.len()
        })
    }

    fn index_file(&mut self, path: &Path, metadata: &fs::Metadata) -> bool {
        // Without the extractor a PDF must stay pending so installing
        // pdftotext later picks it up on the next refresh.
        if is_pdf(path) && !pdftotext_available() {
            return self.remove_path(path);
        }

        let fields = self.fields;
        let Some(writer) = self.writer() else {
            return false;
        };
        writer.delete_term(path_term(fields, path));
        if let Some(text) = extract(path) {
            let name = path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default();
            let document = doc!(
                fields.path => path_string(path),
                fields.name => name,
                fields.body => text,
            );
            if let Err(error) = writer.add_document(document) {
                eprintln!("siftd: cannot index {}: {error}", path.display());
                self.fail();
                return false;
            }
        }
        self.meta.insert(
            path.to_path_buf(),
            MetaEntry {
                mtime: modified_nanos(metadata),
                size: metadata.len(),
            },
        );
        true
    }

    fn remove_path(&mut self, path: &Path) -> bool {
        if self.meta.remove(path).is_none() {
            return false;
        }
        let fields = self.fields;
        if let Some(writer) = self.writer() {
            writer.delete_term(path_term(fields, path));
        }
        true
    }

    fn remove_subtree(&mut self, path: &Path) -> bool {
        let removed: Vec<PathBuf> = self
            .meta
            .keys()
            .filter(|key| key.starts_with(path))
            .cloned()
            .collect();
        let mut any = false;
        for key in removed {
            any |= self.remove_path(&key);
        }
        any
    }

    fn writer(&mut self) -> Option<&mut IndexWriter> {
        if self.writer.is_none() {
            // One worker and one merge thread keep a background index from
            // competing with the rest of the session for CPU and memory.
            let options = IndexWriterOptions::builder()
                .num_worker_threads(1)
                .num_merge_threads(1)
                .memory_budget_per_thread(WRITER_MEMORY_BYTES)
                .build();
            match self.index.writer_with_options(options) {
                Ok(writer) => self.writer = Some(writer),
                Err(error) => {
                    eprintln!("siftd: cannot open the content index writer: {error}");
                    self.fail();
                    return None;
                }
            }
        }
        self.writer.as_mut()
    }

    fn clear_all(&mut self) {
        let cleared = match self.writer() {
            Some(writer) => writer.delete_all_documents().is_ok() && writer.commit().is_ok(),
            None => false,
        };
        if !cleared {
            self.fail();
            return;
        }

        // delete_all_documents removes the segments, but only garbage
        // collection actually unlinks their files.
        if let Some(writer) = self.writer.as_mut()
            && let Err(error) = writer.garbage_collect_files().wait()
        {
            eprintln!("siftd: cannot clean the content index files: {error}");
        }
        self.writer = None;
        let _ = self.reader.reload();
        self.meta.clear();
        self.save_meta();
        self.status
            .update(|status| status.content = "off".to_owned());
    }

    fn compact(&mut self) {
        let ids = match self.index.searchable_segment_ids() {
            Ok(ids) => ids,
            Err(error) => {
                eprintln!("siftd: cannot list the content index segments: {error}");
                return;
            }
        };
        if ids.is_empty() {
            return;
        }

        let merged = {
            let Some(writer) = self.writer.as_mut() else {
                return;
            };
            writer.merge(&ids).wait()
        };
        if let Err(error) = merged {
            eprintln!("siftd: cannot compact the content index: {error}");
            return;
        }
        if let Some(writer) = self.writer.as_mut()
            && let Err(error) = writer.garbage_collect_files().wait()
        {
            eprintln!("siftd: cannot clean the content index files: {error}");
        }
        let _ = self.reader.reload();
    }

    fn commit(&mut self) -> bool {
        let Some(writer) = self.writer.as_mut() else {
            return false;
        };
        match writer.commit() {
            Ok(_) => {
                let _ = self.reader.reload();
                true
            }
            Err(error) => {
                eprintln!("siftd: cannot commit the content index: {error}");
                false
            }
        }
    }

    // Commit before dropping work on a disable or an interrupted walk; metadata
    // only ever describes what is already in the index.
    fn persist(&mut self, work: usize) -> bool {
        if work == 0 {
            return true;
        }
        if self.commit() {
            self.save_meta();
            true
        } else {
            self.fail();
            false
        }
    }

    fn save_meta(&self) {
        let path = self.directory.join(META_FILE);
        if let Err(error) = crate::cache::write_atomic(&path, &encode_meta(&self.meta)) {
            eprintln!("siftd: cannot write the content index metadata: {error}");
        }
    }

    fn finish(&self) {
        let state = if self.enabled.load(Ordering::SeqCst) {
            "ready"
        } else {
            "off"
        };
        self.status
            .update(|status| status.content = state.to_owned());
    }

    fn fail(&self) {
        self.status
            .update(|status| status.content = "unavailable".to_owned());
    }
}

// glibc keeps freed indexing buffers in per-thread arenas; hand them back.
#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn trim_memory() {
    unsafe extern "C" {
        fn malloc_trim(pad: usize) -> i32;
    }
    unsafe {
        malloc_trim(0);
    }
}

#[cfg(not(all(target_os = "linux", target_env = "gnu")))]
fn trim_memory() {}

fn schema() -> Schema {
    let mut builder = Schema::builder();
    builder.add_text_field("path", STRING | STORED);
    builder.add_text_field("name", STRING | STORED);
    // Snippets only need frequencies; positions roughly double the index size.
    let body = TextOptions::default()
        .set_indexing_options(
            TextFieldIndexing::default()
                .set_tokenizer("default")
                .set_index_option(IndexRecordOption::WithFreqs),
        )
        .set_stored();
    builder.add_text_field("body", body);
    builder.build()
}

fn fields(schema: &Schema) -> Option<Fields> {
    Some(Fields {
        path: schema.get_field("path").ok()?,
        name: schema.get_field("name").ok()?,
        body: schema.get_field("body").ok()?,
    })
}

fn build_query(
    searcher: &tantivy::Searcher,
    body: Field,
    needle: &str,
) -> Option<(Box<dyn Query>, Vec<String>)> {
    let mut analyzer = searcher.index().tokenizer_for_field(body).ok()?;
    let mut stream = analyzer.token_stream(needle);
    let mut terms = Vec::new();
    stream.process(&mut |token| terms.push(token.text.clone()));
    if terms.is_empty() {
        return None;
    }

    let mut queries: Vec<Box<dyn Query>> = Vec::with_capacity(terms.len());
    for (position, term) in terms.iter().enumerate() {
        let prefix = position + 1 == terms.len() && term.chars().count() >= 2;
        queries.push(if prefix {
            // Default analyzer tokens are alphanumeric, so no escaping needed.
            Box::new(RegexQuery::from_pattern(&format!("{term}.*"), body).ok()?)
        } else {
            Box::new(TermQuery::new(
                Term::from_field_text(body, term),
                IndexRecordOption::WithFreqs,
            ))
        });
    }

    let query: Box<dyn Query> = if queries.len() == 1 {
        queries.pop()?
    } else {
        Box::new(BooleanQuery::intersection(queries))
    };
    Some((query, terms))
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn path_term(fields: Fields, path: &Path) -> Term {
    Term::from_field_text(fields.path, &path_string(path))
}

fn modified_nanos(metadata: &fs::Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos() as u64)
        .unwrap_or(0)
}

fn snippet(text: &str, needle: &str) -> Option<String> {
    if needle.is_empty() {
        return None;
    }
    if let Some(position) = text.find(needle) {
        return Some(window(text, position, needle.len()));
    }

    // Lowercasing is only used to locate the match; the exact search above
    // keeps the original casing whenever the two agree.
    let lower = text.to_lowercase();
    let needle = needle.to_lowercase();
    let position = lower.find(&needle)?;
    // Unicode case mapping can change byte lengths; slice the original only
    // when the offsets still line up.
    let source = if lower.len() == text.len() {
        text
    } else {
        &lower
    };
    Some(window(source, position, needle.len()))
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
    // The row is one line; paragraph breaks inside the window would grow it.
    snippet.push_str(
        &line[start..end]
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" "),
    );
    if end < line.len() {
        snippet.push('…');
    }
    snippet
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

fn is_pdf(path: &Path) -> bool {
    extension(path) == "pdf"
}

fn pdftotext_available() -> bool {
    static AVAILABLE: OnceLock<bool> = OnceLock::new();
    *AVAILABLE.get_or_init(|| {
        Command::new("pdftotext")
            .arg("-v")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok()
    })
}

fn extract(path: &Path) -> Option<String> {
    let extension = extension(path);
    let text = match extension.as_str() {
        "pdf" => pdf_text(path)?,
        "docx" => archive_text(path, "word/document.xml", &["/w:p"])?,
        "odt" => archive_text(path, "content.xml", &["/text:p", "/text:h"])?,
        "pptx" => pptx_text(path)?,
        "xlsx" => archive_text(path, "xl/sharedStrings.xml", &["/t"])?,
        _ => read_text(path)?,
    };
    let text = truncate(text.trim());
    (!text.is_empty()).then_some(text)
}

fn read_text(path: &Path) -> Option<String> {
    if BINARY_EXTENSIONS.contains(&extension(path).as_str()) {
        return None;
    }
    let metadata = fs::metadata(path).ok()?;
    if metadata.len() > MAX_SOURCE_BYTES {
        return None;
    }

    let mut file = File::open(path).ok()?;
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.by_ref()
        .take(SNIFF_BYTES as u64)
        .read_to_end(&mut bytes)
        .ok()?;
    if !looks_like_text(&bytes) {
        return None;
    }
    let remaining = MAX_SOURCE_BYTES.saturating_sub(bytes.len() as u64);
    file.take(remaining).read_to_end(&mut bytes).ok()?;
    text_from_bytes(bytes)
}

fn looks_like_text(head: &[u8]) -> bool {
    let mut control = 0usize;
    for &byte in head {
        if byte == 0 {
            return false;
        }
        if byte < 0x20 && !matches!(byte, b'\n' | b'\r' | b'\t') {
            control += 1;
        }
    }
    control * 20 <= head.len()
}

fn text_from_bytes(bytes: Vec<u8>) -> Option<String> {
    let text = String::from_utf8(bytes).ok()?;
    let mut inspected = 0usize;
    let mut control = 0usize;
    for character in text.chars().take(8192) {
        inspected += 1;
        if character.is_control() && !matches!(character, '\n' | '\r' | '\t') {
            control += 1;
        }
    }
    // Binary files without a NUL can still be valid UTF-8.
    if control * 20 > inspected {
        return None;
    }
    Some(text)
}

fn pdf_text(path: &Path) -> Option<String> {
    let output = Command::new("pdftotext")
        .args(["-q", "-enc", "UTF-8"])
        .arg(path)
        .arg("-")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn archive_text(path: &Path, name: &str, breaks: &[&str]) -> Option<String> {
    let file = File::open(path).ok()?;
    let mut archive = zip::ZipArchive::new(file).ok()?;
    archive_entry(&mut archive, name, breaks)
}

fn pptx_text(path: &Path) -> Option<String> {
    let file = File::open(path).ok()?;
    let mut archive = zip::ZipArchive::new(file).ok()?;
    let mut names: Vec<String> = archive
        .file_names()
        .filter_map(|name| name.ok())
        .filter(|name| name.starts_with("ppt/slides/slide") && name.ends_with(".xml"))
        .map(|name| name.into_owned())
        .collect();
    names.sort();

    let mut text = String::new();
    for name in names {
        if let Some(part) = archive_entry(&mut archive, &name, &["/a:p"]) {
            text.push_str(&part);
            text.push('\n');
        }
        if text.len() >= MAX_TEXT_BYTES {
            break;
        }
    }
    Some(text)
}

fn archive_entry(
    archive: &mut zip::ZipArchive<File>,
    name: &str,
    breaks: &[&str],
) -> Option<String> {
    let entry = archive.by_name(name).ok()?;
    let mut bytes = Vec::new();
    entry
        .take(MAX_TEXT_BYTES as u64)
        .read_to_end(&mut bytes)
        .ok()?;
    let xml = String::from_utf8_lossy(&bytes);
    Some(xml_text(&xml, breaks))
}

fn xml_text(xml: &str, breaks: &[&str]) -> String {
    let mut text = String::with_capacity(xml.len());
    let mut tag = String::new();
    let mut in_tag = false;

    for character in xml.chars() {
        if in_tag {
            if character == '>' {
                in_tag = false;
                let name = tag.split_whitespace().next().unwrap_or_default();
                if breaks.contains(&name) {
                    text.push('\n');
                } else if matches!(name, "w:tab/" | "text:tab/") {
                    text.push('\t');
                } else if matches!(name, "w:br/" | "w:cr/") {
                    text.push('\n');
                }
            } else {
                tag.push(character);
            }
        } else if character == '<' {
            in_tag = true;
            tag.clear();
        } else {
            text.push(character);
        }
    }

    text.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

fn truncate(text: &str) -> String {
    if text.len() <= MAX_TEXT_BYTES {
        return text.to_owned();
    }
    let mut end = MAX_TEXT_BYTES;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_owned()
}

fn meta_path(directory: &Path) -> PathBuf {
    directory.join(META_FILE)
}

fn encode_meta(meta: &HashMap<PathBuf, MetaEntry>) -> Vec<u8> {
    let mut entries: Vec<_> = meta.iter().collect();
    entries.sort_by(|left, right| left.0.cmp(right.0));

    let mut bytes = Vec::with_capacity(20 + entries.len() * 48);
    bytes.extend_from_slice(META_MAGIC);
    bytes.extend_from_slice(&META_VERSION.to_le_bytes());
    bytes.extend_from_slice(&(entries.len() as u64).to_le_bytes());
    for (path, entry) in entries {
        let path = path.as_os_str().as_bytes();
        bytes.extend_from_slice(&(path.len() as u32).to_le_bytes());
        bytes.extend_from_slice(path);
        bytes.extend_from_slice(&entry.mtime.to_le_bytes());
        bytes.extend_from_slice(&entry.size.to_le_bytes());
    }
    bytes
}

fn load_meta(directory: &Path) -> Option<HashMap<PathBuf, MetaEntry>> {
    let bytes = fs::read(meta_path(directory)).ok()?;
    if bytes.len() < 20 || &bytes[..8] != META_MAGIC {
        return None;
    }

    let mut cursor = io::Cursor::new(&bytes[8..]);
    let mut word = [0u8; 4];
    cursor.read_exact(&mut word).ok()?;
    if u32::from_le_bytes(word) != META_VERSION {
        return None;
    }

    let mut wide = [0u8; 8];
    cursor.read_exact(&mut wide).ok()?;
    let count = u64::from_le_bytes(wide);
    if count > MAX_META_ENTRIES {
        return None;
    }

    let mut meta = HashMap::with_capacity(count as usize);
    for _ in 0..count {
        cursor.read_exact(&mut word).ok()?;
        let length = u32::from_le_bytes(word);
        if length == 0 || length > MAX_META_PATH {
            return None;
        }
        let mut path = vec![0u8; length as usize];
        cursor.read_exact(&mut path).ok()?;
        let mut time = [0u8; 8];
        cursor.read_exact(&mut time).ok()?;
        let mut size = [0u8; 8];
        cursor.read_exact(&mut size).ok()?;

        meta.insert(
            PathBuf::from(std::ffi::OsStr::from_bytes(&path)),
            MetaEntry {
                mtime: u64::from_le_bytes(time),
                size: u64::from_le_bytes(size),
            },
        );
    }
    Some(meta)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn test_content() -> (tempfile::TempDir, Content, Arc<RwLock<Config>>) {
        let directory = tempfile::tempdir().unwrap();
        let config = Arc::new(RwLock::new(crate::config::default_config(directory.path())));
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
            !directory.path().join("index").join(META_FILE).exists()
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
}
