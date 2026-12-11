// SPDX-License-Identifier: GPL-3.0-or-later
use std::collections::HashMap;
use std::fs;
use std::io::{self, Read};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};

const META_FILE: &str = "sift-meta.bin";
const META_MAGIC: &[u8; 8] = b"SIFTCNT1";
const META_VERSION: u32 = 2;
const MAX_META_PATH: u32 = 4096;
const MAX_META_ENTRIES: u64 = 1_000_000;

#[derive(Clone, Copy)]
pub(crate) struct MetaEntry {
    pub(crate) mtime: u64,
    pub(crate) size: u64,
    pub(crate) text_bytes: u64,
}

pub(crate) fn meta_path(directory: &Path) -> PathBuf {
    directory.join(META_FILE)
}

pub(crate) fn encode_meta(meta: &HashMap<PathBuf, MetaEntry>) -> Vec<u8> {
    let mut entries: Vec<_> = meta.iter().collect();
    entries.sort_by(|left, right| left.0.cmp(right.0));

    let mut bytes = Vec::with_capacity(20 + entries.len() * 56);
    bytes.extend_from_slice(META_MAGIC);
    bytes.extend_from_slice(&META_VERSION.to_le_bytes());
    bytes.extend_from_slice(&(entries.len() as u64).to_le_bytes());
    for (path, entry) in entries {
        let path = path.as_os_str().as_bytes();
        bytes.extend_from_slice(&(path.len() as u32).to_le_bytes());
        bytes.extend_from_slice(path);
        bytes.extend_from_slice(&entry.mtime.to_le_bytes());
        bytes.extend_from_slice(&entry.size.to_le_bytes());
        bytes.extend_from_slice(&entry.text_bytes.to_le_bytes());
    }
    bytes
}

pub(crate) fn load_meta(directory: &Path) -> Option<HashMap<PathBuf, MetaEntry>> {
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
        let mut text = [0u8; 8];
        cursor.read_exact(&mut text).ok()?;

        meta.insert(
            PathBuf::from(std::ffi::OsStr::from_bytes(&path)),
            MetaEntry {
                mtime: u64::from_le_bytes(time),
                size: u64::from_le_bytes(size),
                text_bytes: u64::from_le_bytes(text),
            },
        );
    }
    Some(meta)
}
