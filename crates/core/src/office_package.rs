//! The Office exports have a fixed set of XML parts with no external links.
//! Stream each one to the ZIP so the uncompressed document never needs to
//! be resident in full.
use crate::{Error::Invalid, Result};
use miniz_oxide::deflate::core::{
    CompressorOxide, TDEFLFlush, TDEFLStatus, compress_to_output, create_comp_flags_from_zip_params,
};

#[derive(Clone, Copy)]
struct Limits {
    package: usize,
    part: usize,
    error: &'static str,
}

// ZIP32 with raw DEFLATE, fixed ASCII part names and 1980-01-01 timestamps.
// Patch local header sizes once each compressed stream finishes. Per-part and
// archive bounds keep all byte offsets well within 32 bits.
pub(crate) struct Archive {
    limits: Limits,
    bytes: Vec<u8>,
    directory: Vec<u8>,
    count: u16,
}

pub(crate) struct Part<'a> {
    limits: Limits,
    output: &'a mut Vec<u8>,
    encoder: CompressorOxide,
    crc: crc32fast::Hasher,
    size: usize,
}
impl Part<'_> {
    pub(crate) fn write(&mut self, xml: &str) -> Result<()> {
        if xml.len() > self.limits.part - self.size {
            return Err(Invalid(self.limits.error));
        }
        self.size += xml.len();
        self.crc.update(xml.as_bytes());
        self.compress(xml.as_bytes(), TDEFLFlush::None)
    }

    fn compress(&mut self, data: &[u8], flush: TDEFLFlush) -> Result<()> {
        let (status, used) = compress_to_output(&mut self.encoder, data, flush, |chunk| {
            if self.output.len() + chunk.len() > self.limits.package {
                return false;
            }
            self.output.extend_from_slice(chunk);
            true
        });
        if used != data.len()
            || !matches!(
                (status, flush),
                (TDEFLStatus::Okay, TDEFLFlush::None) | (TDEFLStatus::Done, TDEFLFlush::Finish)
            )
        {
            return Err(Invalid(self.limits.error));
        }
        Ok(())
    }
}

impl Archive {
    pub(crate) fn new(package: usize, part: usize, error: &'static str) -> Self {
        Self {
            limits: Limits {
                package,
                part,
                error,
            },
            bytes: Vec::new(),
            directory: Vec::new(),
            count: 0,
        }
    }

    pub(crate) fn part(
        &mut self,
        name: &'static str,
        emit: impl FnOnce(&mut Part) -> Result<()>,
    ) -> Result<()> {
        let offset = self.bytes.len();
        self.bytes.extend_from_slice(b"PK\x03\x04");
        // Version needed, flags, method, time, date.
        for value in [20u16, 0, 8, 0, 33] {
            self.bytes.extend_from_slice(&value.to_le_bytes());
        }
        self.bytes.extend_from_slice(&[0; 12]);
        self.bytes
            .extend_from_slice(&(name.len() as u16).to_le_bytes());
        self.bytes.extend_from_slice(&[0; 2]);
        self.bytes.extend_from_slice(name.as_bytes());
        let start = self.bytes.len();
        let mut part = Part {
            limits: self.limits,
            output: &mut self.bytes,
            encoder: CompressorOxide::new(create_comp_flags_from_zip_params(4, 0, 0)),
            crc: crc32fast::Hasher::new(),
            size: 0,
        };
        emit(&mut part)?;
        part.compress(&[], TDEFLFlush::Finish)?;
        let size = part.size as u32;
        let crc = part.crc.finalize();
        let compressed = (self.bytes.len() - start) as u32;
        let mut header = &mut self.bytes[offset + 14..offset + 26];
        for value in [crc, compressed, size] {
            header[..4].copy_from_slice(&value.to_le_bytes());
            header = &mut header[4..];
        }
        self.directory.extend_from_slice(b"PK\x01\x02");
        self.directory.extend_from_slice(&20u16.to_le_bytes());
        self.directory
            .extend_from_slice(&self.bytes[offset + 4..offset + 30]);
        self.directory.extend_from_slice(&[0; 10]); // no comments, attributes or disks
        self.directory
            .extend_from_slice(&(offset as u32).to_le_bytes());
        self.directory.extend_from_slice(name.as_bytes());
        self.count += 1;
        Ok(())
    }

    pub(crate) fn finish(mut self) -> Result<Vec<u8>> {
        let offset = self.bytes.len();
        if offset + self.directory.len() + 22 > self.limits.package {
            return Err(Invalid(self.limits.error));
        }
        self.bytes.extend_from_slice(&self.directory);
        self.bytes.extend_from_slice(b"PK\x05\x06");
        for value in [0u16, 0, self.count, self.count] {
            self.bytes.extend_from_slice(&value.to_le_bytes());
        }
        self.bytes
            .extend_from_slice(&(self.directory.len() as u32).to_le_bytes());
        self.bytes.extend_from_slice(&(offset as u32).to_le_bytes());
        self.bytes.extend_from_slice(&[0; 2]);
        Ok(self.bytes)
    }
}

#[cfg(test)]
pub(crate) fn unpack_xml(bytes: &[u8]) -> std::collections::BTreeMap<String, String> {
    let mut files = std::collections::BTreeMap::new();
    let mut rest = bytes;
    while rest.starts_with(b"PK\x03\x04") {
        let word = |n: usize| u32::from_le_bytes(rest[n..n + 4].try_into().unwrap());
        assert_eq!(rest[8], 8);
        let start = 30 + u16::from_le_bytes(rest[26..28].try_into().unwrap()) as usize;
        let name = std::str::from_utf8(&rest[30..start]).unwrap().to_string();
        let end = start + word(18) as usize;
        let content = miniz_oxide::inflate::decompress_to_vec(&rest[start..end]).unwrap();
        assert_eq!(word(14), crc32fast::hash(&content));
        assert_eq!(word(22) as usize, content.len());
        let xml = String::from_utf8(content).unwrap();
        let doc = roxmltree::Document::parse(&xml).unwrap();
        assert!(
            !doc.descendants()
                .any(|n| n.attribute("TargetMode").is_some())
        );
        assert!(files.insert(name, xml).is_none());
        rest = &rest[end..];
    }
    assert!(rest.starts_with(b"PK\x01\x02"));
    assert!(rest[rest.len() - 22..].starts_with(b"PK\x05\x06"));
    files
}
