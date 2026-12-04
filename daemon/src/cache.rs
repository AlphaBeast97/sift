// SPDX-License-Identifier: GPL-3.0-or-later
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, Read, Write};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use crate::index::{Entry, EntryKind};

const MAGIC: &[u8; 8] = b"SIFTIDX1";
const VERSION: u32 = 1;
const MAX_ENTRIES: u64 = 10_000_000;
const MAX_PATH_LEN: usize = 4096;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CachedIndex {
    pub entries: Vec<Entry>,
    pub truncated: bool,
}

pub fn cache_dir() -> PathBuf {
    let cache_home = std::env::var_os("XDG_CACHE_HOME")
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".cache")))
        .unwrap_or_else(|| PathBuf::from(".cache"));

    cache_home.join("sift")
}

pub fn cache_path() -> PathBuf {
    cache_dir().join("index-v1.bin")
}

pub fn load(path: &Path, fingerprint: u64) -> Option<CachedIndex> {
    load_stream(path, fingerprint).ok()
}

fn load_stream(path: &Path, fingerprint: u64) -> io::Result<CachedIndex> {
    let file = File::open(path)?;
    let length = file.metadata()?.len();
    let mut reader = BufReader::new(file);
    let mut header = [0u8; 8];
    reader.read_exact(&mut header)?;
    if &header != MAGIC {
        return Err(invalid_data("bad magic"));
    }
    if read_u32(&mut reader)? != VERSION {
        return Err(invalid_data("bad version"));
    }
    if read_u64(&mut reader)? != fingerprint {
        return Err(invalid_data("stale fingerprint"));
    }

    let count = read_u64(&mut reader)?;
    if count > MAX_ENTRIES {
        return Err(invalid_data("too many entries"));
    }
    let truncated = match read_u8(&mut reader)? {
        0 => false,
        1 => true,
        _ => return Err(invalid_data("bad truncation flag")),
    };

    // Each entry needs at least five bytes, so a corrupt count cannot make the
    // loader reserve more memory than the file can possibly contain.
    let estimate = (count as usize).min((length / 5) as usize);
    let mut entries = Vec::with_capacity(estimate);
    for _ in 0..count {
        let kind = match read_u8(&mut reader)? {
            0 => EntryKind::File,
            1 => EntryKind::Dir,
            _ => return Err(invalid_data("bad entry kind")),
        };

        let path_length = read_u32(&mut reader)? as usize;
        if path_length > MAX_PATH_LEN {
            return Err(invalid_data("path too long"));
        }
        let mut bytes = vec![0u8; path_length];
        reader.read_exact(&mut bytes)?;
        let path = PathBuf::from(OsString::from_vec(bytes));
        let name_lower = path
            .file_name()
            .map(|name| name.to_string_lossy().to_lowercase())
            .unwrap_or_default();

        if entries
            .last()
            .is_some_and(|previous: &Entry| previous.path.as_ref() >= path.as_path())
        {
            return Err(invalid_data("unsorted entries"));
        }

        entries.push(Entry {
            path: path.into(),
            name_lower: name_lower.into_boxed_str(),
            kind,
        });
    }

    let mut trailing = [0u8; 1];
    if reader.read(&mut trailing)? != 0 {
        return Err(invalid_data("trailing bytes"));
    }

    entries.shrink_to_fit();
    Ok(CachedIndex { entries, truncated })
}

fn invalid_data(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn read_u8(reader: &mut impl Read) -> io::Result<u8> {
    let mut bytes = [0u8; 1];
    reader.read_exact(&mut bytes)?;
    Ok(bytes[0])
}

fn read_u32(reader: &mut impl Read) -> io::Result<u32> {
    let mut bytes = [0u8; 4];
    reader.read_exact(&mut bytes)?;
    Ok(u32::from_le_bytes(bytes))
}

fn read_u64(reader: &mut impl Read) -> io::Result<u64> {
    let mut bytes = [0u8; 8];
    reader.read_exact(&mut bytes)?;
    Ok(u64::from_le_bytes(bytes))
}

#[cfg(test)]
pub fn store(path: &Path, fingerprint: u64, entries: &[Entry], truncated: bool) -> io::Result<()> {
    write_atomic(path, &encode(fingerprint, entries, truncated))
}

pub fn encode(fingerprint: u64, entries: &[Entry], truncated: bool) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(29 + entries.len() * 64);
    bytes.extend_from_slice(MAGIC);
    bytes.extend_from_slice(&VERSION.to_le_bytes());
    bytes.extend_from_slice(&fingerprint.to_le_bytes());
    bytes.extend_from_slice(&(entries.len() as u64).to_le_bytes());
    bytes.push(u8::from(truncated));

    for entry in entries {
        bytes.push(match entry.kind {
            EntryKind::File => 0,
            EntryKind::Dir => 1,
        });
        let path = entry.path.as_os_str().as_bytes();
        bytes.extend_from_slice(&(path.len() as u32).to_le_bytes());
        bytes.extend_from_slice(path);
    }

    bytes
}

pub fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
        fs::set_permissions(parent, fs::Permissions::from_mode(0o700))?;
    }

    let mut temporary = path.as_os_str().to_owned();
    temporary.push(".tmp");
    let temporary = PathBuf::from(temporary);
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&temporary)?;
    file.set_permissions(fs::Permissions::from_mode(0o600))?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);

    fs::rename(temporary, path)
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
    fn round_trips_entries_and_truncation() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index-v1.bin");
        let entries = vec![
            entry("/home/a/File.txt", EntryKind::File),
            entry("/home/a/dir", EntryKind::Dir),
        ];

        store(&path, 42, &entries, true).unwrap();
        let loaded = load(&path, 42).unwrap();
        assert_eq!(loaded.entries, entries);
        assert!(loaded.truncated);
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    #[test]
    fn fingerprint_and_version_mismatches_are_ignored() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index-v1.bin");
        store(&path, 1, &[], false).unwrap();
        assert!(load(&path, 2).is_none());

        let mut bytes = fs::read(&path).unwrap();
        bytes[8..12].copy_from_slice(&99u32.to_le_bytes());
        fs::write(&path, bytes).unwrap();
        assert!(load(&path, 1).is_none());
    }

    #[test]
    fn corrupt_or_missing_cache_is_none() {
        let dir = tempfile::tempdir().unwrap();
        assert!(load(&dir.path().join("missing"), 1).is_none());

        let path = dir.path().join("index-v1.bin");
        fs::write(&path, b"junk").unwrap();
        assert!(load(&path, 1).is_none());

        store(&path, 1, &[], false).unwrap();
        let mut bytes = fs::read(&path).unwrap();
        bytes.push(0);
        fs::write(&path, bytes).unwrap();
        assert!(load(&path, 1).is_none());
    }

    #[test]
    fn unsorted_cache_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index-v1.bin");
        let entries = vec![
            entry("/home/a/b.txt", EntryKind::File),
            entry("/home/a/a.txt", EntryKind::File),
        ];

        store(&path, 1, &entries, false).unwrap();
        assert!(load(&path, 1).is_none());
    }

    #[test]
    fn creates_a_private_cache_directory() {
        let dir = tempfile::tempdir().unwrap();
        let cache_dir = dir.path().join("sift");
        let path = cache_dir.join("index-v1.bin");
        store(&path, 1, &[], false).unwrap();
        assert_eq!(
            fs::metadata(&cache_dir).unwrap().permissions().mode() & 0o777,
            0o700
        );
    }
}
