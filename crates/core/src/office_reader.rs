//! Bounded ZIP32 reader shared by the Word and worksheet importers.
//! All names identify in-memory parts. Never extract paths or follow links.
use crate::{Error::Invalid, Result};
use miniz_oxide::inflate::{
    TINFLStatus,
    core::{
        DecompressorOxide, decompress, inflate_flags::TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF,
    },
};
use std::collections::{HashMap, HashSet};

pub(crate) const PACKAGE: usize = 8 * 1024 * 1024;
pub(crate) const XML: usize = 32 * 1024 * 1024;
const BAD_ZIP: &str = "Invalid or unsupported Office package";

// Offsets below are relative to records whose fixed-size headers we already
// checked. Variable-length reads are always bounded by the containing record.
fn short(record: &[u8], at: usize) -> usize {
    u16::from_le_bytes([record[at], record[at + 1]]) as usize
}

pub(crate) fn long(record: &[u8], at: usize) -> usize {
    u32::from_le_bytes(record[at..at + 4].try_into().unwrap()) as usize
}

#[derive(Clone, Copy)]
pub(crate) struct Part<'a> {
    compressed: &'a [u8],
    deflated: bool,
    size: usize,
    crc: u32,
}

impl Part<'_> {
    pub(crate) fn read(self) -> Result<Vec<u8>> {
        if self.size == 0 || self.size > XML {
            return Err(Invalid(BAD_ZIP));
        }
        let bytes = if self.deflated {
            // One spare byte distinguishes an exact fit from a stream that
            // would continue expanding beyond the declared size.
            let mut out = vec![0; self.size + 1];
            let (status, used, written) = decompress(
                &mut DecompressorOxide::new(),
                self.compressed,
                &mut out,
                0,
                TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF,
            );
            if status != TINFLStatus::Done || used != self.compressed.len() || written != self.size
            {
                return Err(Invalid(BAD_ZIP));
            }
            out.truncate(self.size);
            out
        } else {
            self.compressed.to_vec()
        };
        if crc32fast::hash(&bytes) != self.crc {
            return Err(Invalid(BAD_ZIP));
        }
        Ok(bytes)
    }
}

// ZIP32 only. Match every central entry to its local record. Unused content
// (images, styles, comments, etc.) is never inflated, even for validation.
pub(crate) fn parts(archive: &[u8]) -> Result<HashMap<&[u8], Part<'_>>> {
    if !(22..=PACKAGE).contains(&archive.len()) {
        return Err(Invalid(BAD_ZIP));
    }
    let last = archive.len() - 22;
    let pos = (last.saturating_sub(65535)..=last)
        .rev()
        .find(|&at| {
            archive[at..].starts_with(b"PK\x05\x06") && short(archive, at + 20) == last - at
        })
        .ok_or(Invalid(BAD_ZIP))?;
    let end = &archive[pos..];
    let entries = short(end, 10);
    let start = long(end, 16);
    if long(end, 4) != 0
        || !(1..=4096).contains(&entries)
        || entries != short(end, 8)
        || start > pos
        || long(end, 12) != pos - start
    {
        return Err(Invalid(BAD_ZIP));
    }
    let local = &archive[..start];
    let mut directory = &archive[start..pos];
    let mut names = HashSet::new();
    let mut records = Vec::with_capacity(entries);
    let mut parts = HashMap::with_capacity(entries);
    for _ in 0..entries {
        if directory.len() < 46
            || !directory.starts_with(b"PK\x01\x02")
            || short(directory, 34) != 0
        {
            return Err(Invalid(BAD_ZIP));
        }
        let length = short(directory, 28);
        let name = directory.get(46..46 + length).ok_or(Invalid(BAD_ZIP))?;
        if name.is_empty()
            || name.starts_with(b"/")
            || name.contains(&b'\\')
            || name.contains(&0)
            || name
                .split(|&v| v == b'/')
                .any(|v| matches!(v, b".." | b"."))
            || !names.insert(name.to_ascii_lowercase())
        {
            return Err(Invalid(BAD_ZIP));
        }
        let at = long(directory, 42);
        let bytes = local.get(at..).ok_or(Invalid(BAD_ZIP))?;
        let (part, size) = local_part(bytes, directory, name)?;
        records.push((at, at + size));
        parts.insert(name, part);
        let skip = 46 + length + short(directory, 30) + short(directory, 32);
        directory = directory.get(skip..).ok_or(Invalid(BAD_ZIP))?;
    }
    records.sort_unstable();
    let mut next = 0;
    for (at, end) in records {
        if at != next {
            return Err(Invalid(BAD_ZIP));
        }
        next = end;
    }
    if next != start || !directory.is_empty() {
        return Err(Invalid(BAD_ZIP));
    }
    Ok(parts)
}

fn local_part<'a>(local: &'a [u8], entry: &[u8], name: &[u8]) -> Result<(Part<'a>, usize)> {
    let flags = short(entry, 8);
    let method = short(entry, 10);
    let packed = long(entry, 20);
    let size = long(entry, 24);
    let descriptor = flags & 8 != 0;
    if local.len() < 30
        || !local.starts_with(b"PK\x03\x04")
        || flags & !0x80e != 0
        || !matches!(method, 0 | 8)
        || (method == 0 && packed != size)
        || size == u32::MAX as usize
        || short(local, 6) != flags
        || short(local, 8) != method
        || local.get(30..30 + short(local, 26)) != Some(name)
    {
        return Err(Invalid(BAD_ZIP));
    }
    for i in [14, 18, 22] {
        let value = long(local, i);
        if !(descriptor && value == 0) && value != long(entry, i + 2) {
            return Err(Invalid(BAD_ZIP));
        }
    }
    let start = 30 + name.len() + short(local, 28);
    let compressed = local
        .get(start..)
        .and_then(|b| b.get(..packed))
        .ok_or(Invalid(BAD_ZIP))?;
    let mut end = start + packed;
    if descriptor {
        // Streaming ZIP writers can omit the descriptor signature.
        let tail = &local[end..];
        if tail.starts_with(b"PK\x07\x08") && tail[4..].starts_with(&entry[16..28]) {
            end += 16;
        } else if tail.starts_with(&entry[16..28]) {
            end += 12;
        } else {
            return Err(Invalid(BAD_ZIP));
        }
    }
    Ok((
        Part {
            compressed,
            deflated: method == 8,
            size,
            crc: long(entry, 16) as u32,
        },
        end,
    ))
}
