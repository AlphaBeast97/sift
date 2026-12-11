// SPDX-License-Identifier: GPL-3.0-or-later
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const MAX_SOURCE_BYTES: u64 = 20_000_000;
const MAX_PDF_SOURCE_BYTES: u64 = 100_000_000;
const MAX_OFFICE_SOURCE_BYTES: u64 = 50_000_000;
const MAX_TEXT_BYTES: usize = 4_000_000;
const SNIFF_BYTES: usize = 8192;
const PDF_TIMEOUT: Duration = Duration::from_secs(60);
const BINARY_EXTENSIONS: &[&str] = &[
    "7z", "a", "appimage", "avi", "bin", "bmp", "bz2", "class", "db", "dll", "dmg", "doc", "epub",
    "exe", "flac", "gif", "gz", "ico", "iso", "jar", "jpeg", "jpg", "lz4", "m4a", "mdb", "mkv",
    "mov", "mp3", "mp4", "o", "ogg", "otf", "pcap", "png", "pth", "pyc", "qcow2", "rar", "so",
    "sqlite", "sqlite3", "tar", "tif", "tiff", "ttf", "vdi", "vhd", "vhdx", "vmdk", "wav", "webm",
    "webp", "woff", "woff2", "xz", "zip", "zst",
];

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

pub(crate) fn is_pdf(path: &Path) -> bool {
    extension(path) == "pdf"
}

static PDFTOTEXT: Mutex<Option<bool>> = Mutex::new(None);

pub(crate) fn pdftotext_available() -> bool {
    let mut cached = PDFTOTEXT.lock().unwrap();
    *cached.get_or_insert_with(|| {
        Command::new("pdftotext")
            .arg("-v")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok()
    })
}

pub(crate) fn reset_pdftotext_probe() {
    *PDFTOTEXT.lock().unwrap() = None;
}

pub(crate) enum ExtractResult {
    Text(String),
    Empty,
    Failed,
}

pub(crate) fn extract(path: &Path, source_len: u64) -> ExtractResult {
    let extension = extension(path);
    // Extraction output is capped at MAX_TEXT_BYTES regardless of source size,
    // so PDFs and Office files (whose on-disk size tracks embedded media, not
    // text) get a larger source allowance than plain text files.
    let max_source = match extension.as_str() {
        "pdf" => MAX_PDF_SOURCE_BYTES,
        "docx" | "odt" | "pptx" | "xlsx" => MAX_OFFICE_SOURCE_BYTES,
        _ => MAX_SOURCE_BYTES,
    };
    if source_len > max_source {
        return ExtractResult::Empty;
    }
    let text = match extension.as_str() {
        "pdf" => match pdf_text(path) {
            Some(text) => text,
            None => return ExtractResult::Failed,
        },
        "docx" => match archive_text(path, "word/document.xml", &["/w:p"]) {
            Some(text) => text,
            None => return ExtractResult::Failed,
        },
        "odt" => match archive_text(path, "content.xml", &["/text:p", "/text:h"]) {
            Some(text) => text,
            None => return ExtractResult::Failed,
        },
        "pptx" => match pptx_text(path) {
            Some(text) => text,
            None => return ExtractResult::Failed,
        },
        "xlsx" => match archive_text(path, "xl/sharedStrings.xml", &["/t"]) {
            Some(text) => text,
            None => return ExtractResult::Failed,
        },
        _ => match read_text(path, source_len) {
            Ok(Some(text)) => text,
            Ok(None) => return ExtractResult::Empty,
            Err(()) => return ExtractResult::Failed,
        },
    };
    let text = truncate(text.trim());
    if text.is_empty() {
        ExtractResult::Empty
    } else {
        ExtractResult::Text(text)
    }
}

// Err means the file could not be read; Ok(None) means it is deliberately not
// text (binary extension or binary content).
fn read_text(path: &Path, source_len: u64) -> Result<Option<String>, ()> {
    if BINARY_EXTENSIONS.contains(&extension(path).as_str()) {
        return Ok(None);
    }

    let mut file = File::open(path).map_err(|_| ())?;
    let mut bytes = Vec::with_capacity(source_len.min(MAX_TEXT_BYTES as u64) as usize);
    file.by_ref()
        .take(SNIFF_BYTES as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| ())?;
    if !looks_like_text(&bytes) {
        return Ok(None);
    }
    // Anything past the text cap would be truncated anyway.
    let remaining = (MAX_TEXT_BYTES as u64).saturating_sub(bytes.len() as u64);
    file.take(remaining)
        .read_to_end(&mut bytes)
        .map_err(|_| ())?;
    Ok(text_from_bytes(bytes))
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
    let mut child = Command::new("pdftotext")
        .args(["-q", "-enc", "UTF-8"])
        .arg(path)
        .arg("-")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    let stdout = child.stdout.take()?;
    let over_limit = Arc::new(AtomicBool::new(false));
    let timed_out = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&over_limit);
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let read = stdout
            .take(MAX_TEXT_BYTES as u64 + 1)
            .read_to_end(&mut bytes);
        if read.is_ok() && bytes.len() > MAX_TEXT_BYTES {
            flag.store(true, Ordering::Relaxed);
        }
        bytes
    });

    let deadline = Instant::now() + PDF_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if over_limit.load(Ordering::Relaxed) || Instant::now() >= deadline => {
                if Instant::now() >= deadline {
                    timed_out.store(true, Ordering::Relaxed);
                }
                let _ = child.kill();
                break child.wait().ok();
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let bytes = reader.join().ok()?;
    // Hitting the cap kills the extractor; keep the text we did get. A timeout
    // kill also keeps partial output: some text beats none for old/slow PDFs.
    if !over_limit.load(Ordering::Relaxed)
        && !timed_out.load(Ordering::Relaxed)
        && !status.is_some_and(|status| status.success())
    {
        return None;
    }
    let bytes = &bytes[..bytes.len().min(MAX_TEXT_BYTES)];
    Some(String::from_utf8_lossy(bytes).into_owned())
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
