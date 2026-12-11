// SPDX-License-Identifier: GPL-3.0-or-later
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, RwLock};
use std::time::UNIX_EPOCH;

use globset::{GlobBuilder, GlobSet, GlobSetBuilder};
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

mod extract;
mod meta;

use extract::{ExtractResult, extract, is_pdf, pdftotext_available, reset_pdftotext_probe};
use meta::{MetaEntry, encode_meta, load_meta, meta_path};

#[cfg(test)]
mod tests;

const INDEX_DIR: &str = "content-v1";
const MIN_NEEDLE_CHARS: usize = 3;
const WRITER_MEMORY_BYTES: usize = 32_000_000;
const READER_CACHE_BLOCKS: usize = 8;
const COMMIT_EVERY: usize = 1000;
const SNIPPET_BEFORE: usize = 40;
const SNIPPET_AFTER: usize = 80;
// Reading a large media file just to discover it is not UTF-8 is the most
// expensive part of the first build.
// Generated or secret files stay in name search; only their contents are
// skipped. The list is intentionally small: users add their own in Preferences.
const DEFAULT_EXCLUDE_FILES: &[&str] = &[
    "*.min.js",
    "*.min.css",
    "*.map",
    "*.tmp",
    "*.swp",
    "*.bak",
    "*~",
    "*.part",
    "*.crdownload",
    "package-lock.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "*.pem",
    "*.key",
    "*.p12",
    "*.pfx",
    "*.kdbx",
    "id_rsa*",
    "id_dsa*",
    "id_ecdsa*",
    "id_ed25519*",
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
        let meta = meta.unwrap_or_default();
        let content_bytes = meta.values().map(|entry| entry.text_bytes).sum();
        let content_files = meta.values().filter(|entry| entry.text_bytes > 0).count();
        let enabled = Arc::new(AtomicBool::new(false));
        let (jobs, receiver) = mpsc::channel();
        let worker = Worker {
            index: index.clone(),
            reader: reader.clone(),
            fields,
            meta,
            content_bytes,
            content_files,
            truncated: false,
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
    content_bytes: u64,
    content_files: usize,
    truncated: bool,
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
        // Re-probe once per refresh so installing pdftotext does not require a
        // daemon restart.
        reset_pdftotext_probe();
        self.status
            .update(|status| status.content = "indexing".to_owned());
        self.truncated = false;
        self.recount();

        if self.reset {
            let cleared = self
                .writer()
                .is_some_and(|writer| writer.delete_all_documents().is_ok());
            if !cleared {
                self.fail();
                return;
            }
            self.meta.clear();
            self.content_bytes = 0;
            self.content_files = 0;
            if !self.commit() {
                self.fail();
                return;
            }
            self.reset = false;
        }

        let config = self.config.read().unwrap().clone();
        let unavailable = index::unavailable_roots(&config);
        let filter = file_filter(&config);
        let (max_text, max_files) = config.content_budget.limits();
        let mut budget_full = !has_room(
            self.content_bytes,
            self.content_files,
            max_text,
            max_files,
            0,
        );
        let mut seen = HashSet::new();
        let mut work = 0usize;
        let mut removed = 0usize;

        for root in &config.roots {
            if unavailable.contains(root) {
                continue;
            }
            let mut builder = index::walk_builder(&config, root, root, true);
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
                if excluded_file(&filter, path) || index::content_skip_path(root, path) {
                    continue;
                }
                let Ok(metadata) = entry.metadata() else {
                    continue;
                };
                seen.insert(path.to_path_buf());
                if self.is_current(path, &metadata) {
                    continue;
                }
                let known = self.meta.contains_key(path);
                if !known && budget_full {
                    self.truncated = true;
                    continue;
                }
                if self.index_file(path, &metadata, (max_text, max_files)) {
                    work += 1;
                }
                if self.truncated
                    || (!known
                        && !has_room(
                            self.content_bytes,
                            self.content_files,
                            max_text,
                            max_files,
                            0,
                        ))
                {
                    budget_full = true;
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
            .filter(|path| {
                !seen.contains(*path) && !unavailable.iter().any(|root| path.starts_with(root))
            })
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
        let filter = file_filter(&config);
        let (max_text, max_files) = config.content_budget.limits();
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
                for entry in index::walk_builder(&config, root, &path, true)
                    .build()
                    .flatten()
                {
                    if !self.enabled.load(Ordering::SeqCst) {
                        self.persist(work);
                        return;
                    }
                    if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                        continue;
                    }
                    let child = entry.path();
                    if excluded_file(&filter, child) || index::content_skip_path(root, child) {
                        continue;
                    }
                    let Ok(child_metadata) = entry.metadata() else {
                        continue;
                    };
                    seen.insert(child.to_path_buf());
                    if self.is_current(child, &child_metadata) {
                        continue;
                    }
                    let known = self.meta.contains_key(child);
                    if !known
                        && !has_room(
                            self.content_bytes,
                            self.content_files,
                            max_text,
                            max_files,
                            0,
                        )
                    {
                        self.truncated = true;
                        continue;
                    }
                    if self.index_file(child, &child_metadata, (max_text, max_files)) {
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
                if excluded_file(&filter, &path) || index::content_skip_path(root, &path) {
                    if self.remove_path(&path) {
                        work += 1;
                    }
                    continue;
                }
                let known = self.meta.contains_key(&path);
                if !known
                    && !has_room(
                        self.content_bytes,
                        self.content_files,
                        max_text,
                        max_files,
                        0,
                    )
                {
                    self.truncated = true;
                    continue;
                }
                if !self.is_current(&path, &metadata)
                    && self.index_file(&path, &metadata, (max_text, max_files))
                {
                    work += 1;
                }
            }
        }

        if work > 0 && self.persist(work) {
            self.publish();
        }
    }

    fn is_current(&self, path: &Path, metadata: &fs::Metadata) -> bool {
        self.meta.get(path).is_some_and(|entry| {
            entry.mtime == modified_nanos(metadata) && entry.size == metadata.len()
        })
    }

    fn index_file(&mut self, path: &Path, metadata: &fs::Metadata, limits: (u64, usize)) -> bool {
        // Without the extractor a PDF must stay pending so installing
        // pdftotext later picks it up on the next refresh.
        if is_pdf(path) && !pdftotext_available() {
            return self.remove_path(path);
        }

        let (max_text, max_files) = limits;
        let known = self.meta.contains_key(path);
        let extracted = extract(path, metadata.len());
        if matches!(&extracted, ExtractResult::Failed) {
            // Leave the file unrecorded so a transient read/parse failure (or a
            // missing pdftotext) is retried on the next refresh.
            return self.remove_path(path);
        }
        let text = match extracted {
            ExtractResult::Text(text) => Some(text),
            ExtractResult::Empty | ExtractResult::Failed => None,
        };
        let text_bytes = text.as_ref().map_or(0, |text| text.len() as u64);
        // Existing files are always updated; only new ones can be turned away.
        if !known
            && text_bytes > 0
            && !has_room(
                self.content_bytes,
                self.content_files,
                max_text,
                max_files,
                text_bytes,
            )
        {
            self.truncated = true;
            return false;
        }

        let fields = self.fields;
        let Some(writer) = self.writer() else {
            return false;
        };
        writer.delete_term(path_term(fields, path));
        if let Some(text) = text {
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
        let previous = self.meta.insert(
            path.to_path_buf(),
            MetaEntry {
                mtime: modified_nanos(metadata),
                size: metadata.len(),
                text_bytes,
            },
        );
        if let Some(previous) = previous {
            self.content_bytes = self.content_bytes.saturating_sub(previous.text_bytes);
            if previous.text_bytes > 0 {
                self.content_files = self.content_files.saturating_sub(1);
            }
        }
        self.content_bytes += text_bytes;
        if text_bytes > 0 {
            self.content_files += 1;
        }
        true
    }

    fn remove_path(&mut self, path: &Path) -> bool {
        let Some(entry) = self.meta.remove(path) else {
            return false;
        };
        self.content_bytes = self.content_bytes.saturating_sub(entry.text_bytes);
        if entry.text_bytes > 0 {
            self.content_files = self.content_files.saturating_sub(1);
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
        self.content_bytes = 0;
        self.content_files = 0;
        self.truncated = false;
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
        let path = meta_path(&self.directory);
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
        self.publish();
        self.status
            .update(|status| status.content = state.to_owned());
    }

    fn publish(&self) {
        let (max_text, max_files) = self.config.read().unwrap().content_budget.limits();
        self.status.update(|status| {
            status.content_bytes = self.content_bytes;
            status.content_files = self.content_files;
            status.content_limit_bytes = max_text;
            status.content_limit_files = max_files;
            status.content_truncated = self.truncated;
        });
    }

    fn recount(&mut self) {
        self.content_bytes = self.meta.values().map(|entry| entry.text_bytes).sum();
        self.content_files = self
            .meta
            .values()
            .filter(|entry| entry.text_bytes > 0)
            .count();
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

fn has_room(
    content_bytes: u64,
    content_files: usize,
    max_text: u64,
    max_files: usize,
    add_bytes: u64,
) -> bool {
    content_files < max_files
        && content_bytes < max_text
        && content_bytes.saturating_add(add_bytes) <= max_text
}

fn file_filter(config: &Config) -> GlobSet {
    let mut builder = GlobSetBuilder::new();
    for pattern in DEFAULT_EXCLUDE_FILES
        .iter()
        .copied()
        .chain(config.exclude_files.iter().map(String::as_str))
    {
        if let Ok(glob) = GlobBuilder::new(pattern).case_insensitive(true).build() {
            builder.add(glob);
        }
    }
    builder.build().unwrap_or_else(|_| GlobSet::empty())
}

fn excluded_file(filter: &GlobSet, path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| filter.is_match(name))
}
