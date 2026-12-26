//! Immutable workspace media. Revisions hold file metadata, never binary data.
use crate::{Error, Error::Invalid, Result, Store, model::check_name};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fmt::Write;

const MAX_FILE: usize = 6 * 1024 * 1024;
const MAX_BASE64: usize = MAX_FILE.div_ceil(3) * 4;

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Asset {
    pub id: String,
    pub(super) name: String,
    pub mime: String,
    pub(super) bytes: usize,
    pub(super) hash: String,
    pub(super) description: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Upload {
    mime: String,
    base64: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Download {
    pub(super) hash: String,
    #[serde(default)]
    waveform: bool,
}

fn check_hash(hash: &str) -> Result<()> {
    if hash.len() != 64
        || !hash
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    {
        return Err(Invalid("Expected a lowercase SHA-256 hash"));
    }
    Ok(())
}

fn check_type(mime: &str) -> Result<()> {
    match mime {
        "image/png" | "image/jpeg" | "image/webp" | "audio/mpeg" | "audio/wav" | "audio/ogg"
        | "text/plain" | "application/pdf" => Ok(()),
        _ => Err(Invalid("Unsupported media type")),
    }
}

impl Asset {
    // All stored assets have passed check_type. Document formats can replace
    // each other, but cannot take the place of a portrait or a voice clip.
    pub(crate) fn kind(&self) -> &'static str {
        match self.mime.as_str() {
            "text/plain" | "application/pdf" => "document",
            mime if mime.starts_with("image/") => "image",
            _ => "audio",
        }
    }

    pub(super) fn validate(&self) -> Result<()> {
        check_name(&self.name)?;
        check_hash(&self.hash)?;
        check_type(&self.mime)?;
        if !(1..=MAX_FILE).contains(&self.bytes) {
            return Err(Invalid("Expected a nonempty media file up to 6 MiB"));
        }
        Ok(())
    }
}

// Check the first Ogg packet, not just the container shared with video.
fn ogg_audio(data: &[u8]) -> bool {
    if !data.starts_with(b"OggS\0") || data.len() < 28 || data[26] == 0 {
        return false;
    }
    let start = 27 + usize::from(data[26]);
    let Some(packet) = data.get(start..start + usize::from(data[27])) else {
        return false;
    };
    packet.starts_with(b"OpusHead")
        || packet.starts_with(b"\x01vorbis")
        || packet.starts_with(b"Speex   ")
        || packet.starts_with(b"\x7fFLAC")
}

// Accept ID3v2 or an untagged MPEG frame with valid version, layer and rate bits.
fn mpeg_audio(data: &[u8]) -> bool {
    if data.starts_with(b"ID3") {
        if data.len() < 10 || !(2..=4).contains(&data[3]) || data[6..10].iter().any(|b| *b >= 128) {
            return false;
        }
        let size = data[6..10]
            .iter()
            .fold(0usize, |n, b| n * 128 + usize::from(*b));
        return size + 10 < data.len();
    }
    data.len() >= 4
        && data[0] == 0xff
        && data[1] & 0xe0 == 0xe0
        && data[1] & 0x18 != 0x08
        && data[1] & 0x06 != 0
        && data[2] & 0xf0 != 0xf0
        && data[2] & 0x0c != 0x0c
}

// Signature checks only. Decoding and playback remain the webview's responsibility.
fn signature(mime: &str, data: &[u8]) -> bool {
    match mime {
        "image/png" => data.starts_with(b"\x89PNG\r\n\x1a\n") && data.get(12..16) == Some(b"IHDR"),
        "image/jpeg" => data.starts_with(b"\xff\xd8\xff") && data.len() >= 4,
        "image/webp" => {
            data.starts_with(b"RIFF")
                && matches!(
                    data.get(8..16),
                    Some(b"WEBPVP8 " | b"WEBPVP8L" | b"WEBPVP8X")
                )
        }
        "audio/mpeg" => mpeg_audio(data),
        "audio/wav" => data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WAVE"),
        "audio/ogg" => ogg_audio(data),
        "text/plain" => {
            !data.is_empty()
                && std::str::from_utf8(data).is_ok_and(|text| {
                    !text.trim_start_matches('\u{feff}').starts_with("%PDF-")
                        && !text
                            .bytes()
                            .any(|b| matches!(b, 0..=8 | 11..=12 | 14..=31 | 127))
                })
        }
        // These are opaque downloads. Check the file envelope, never execute
        // or embed PDF content in the application.
        "application/pdf" => {
            matches!(
                data,
                [
                    b'%',
                    b'P',
                    b'D',
                    b'F',
                    b'-',
                    b'1' | b'2',
                    b'.',
                    b'0'..=b'9',
                    ..
                ]
            ) && data.trim_ascii_end().ends_with(b"%%EOF")
        }
        _ => false,
    }
}

pub(super) fn hash_of(data: &[u8]) -> String {
    let mut hash = String::with_capacity(64);
    for byte in Sha256::digest(data) {
        write!(&mut hash, "{byte:02x}").expect("writing to a string cannot fail");
    }
    hash
}

impl Store {
    pub(super) fn put_asset(&self, upload: Upload) -> Result<Value> {
        check_type(&upload.mime)?;
        if upload.base64.len() > MAX_BASE64 {
            return Err(Invalid("Media exceeds 6 MiB"));
        }
        let data = STANDARD
            .decode(upload.base64)
            .map_err(|_| Invalid("Invalid base64 media"))?;
        let hash = self.store_file(&upload.mime, &data)?;
        Ok(json!({"hash":hash, "mime":upload.mime, "bytes":data.len()}))
    }

    pub(super) fn store_wav(&self, name: String, data: &[u8]) -> Result<Asset> {
        let mime = "audio/wav";
        Ok(Asset {
            id: uuid::Uuid::new_v4().to_string(),
            name,
            mime: mime.into(),
            bytes: data.len(),
            hash: self.store_file(mime, data)?,
            description: String::new(),
        })
    }

    fn store_file(&self, mime: &str, data: &[u8]) -> Result<String> {
        if data.len() > MAX_FILE || !signature(mime, data) {
            return Err(Invalid("Media signature does not match the declared type"));
        }
        let hash = hash_of(data);
        self.insert_file(&hash, mime, data)?;
        Ok(hash)
    }

    fn insert_file(&self, hash: &str, mime: &str, data: &[u8]) -> Result<bool> {
        Ok(self.0.execute(
            "INSERT INTO media(hash, mime, data) VALUES (?1, ?2, ?3) ON CONFLICT(hash) DO NOTHING",
            params![hash, mime, data],
        )? == 1)
    }

    // The transfer already verified the file against the catalog. A duplicate
    // key must also match the stored bytes, even after on-disk corruption.
    pub(super) fn import_media(&self, asset: &Asset, data: &[u8]) -> Result<()> {
        if !self.insert_file(&asset.hash, &asset.mime, data)?
            && !self.0.query_row(
                "SELECT mime = ?2 AND data = ?3 FROM media WHERE hash = ?1",
                params![asset.hash, asset.mime, data],
                |row| row.get::<_, bool>(0),
            )?
        {
            return Err(Error::CorruptMedia);
        }
        Ok(())
    }

    pub(super) fn get_asset(&self, download: Download) -> Result<Value> {
        check_hash(&download.hash)?;
        let (mime, data) = self.verified_media(&download.hash)?;
        let mut value = json!({"mime":mime, "base64":STANDARD.encode(&data)});
        if download.waveform
            && mime == "audio/wav"
            && let Some(info) = crate::recording::asset_waveform(&data)
        {
            value["waveform"] = info;
        }
        Ok(value)
    }

    pub(super) fn verified_media(&self, hash: &str) -> Result<(String, Vec<u8>)> {
        let (mime, data): (String, Vec<u8>) = self
            .0
            .query_row(
                "SELECT mime, data FROM media WHERE hash = ?1",
                [hash],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or(Error::MissingAsset)?;
        verify_bytes(hash, &mime, &data)?;
        Ok((mime, data))
    }
}

pub(super) fn verify_bytes(hash: &str, mime: &str, data: &[u8]) -> Result<()> {
    if data.len() > MAX_FILE || !signature(mime, data) || hash_of(data) != hash {
        return Err(Error::CorruptMedia);
    }
    Ok(())
}

// Only run during backup inspection or one-time enrollment. Read each
// stored file once, even if hundreds of revisions reference the same hash.
// A damaged file can still have the expected length and a valid signature.
pub(super) fn verify_library(db: &Connection) -> Result<()> {
    let mut files =
        db.prepare("SELECT hash, mime, CASE WHEN length(data) <= ?1 THEN data END FROM media")?;
    let mut rows = files.query([MAX_FILE as i64])?;
    while let Some(row) = rows.next()? {
        let hash = row.get_ref(0)?.as_str().map_err(|_| Error::CorruptMedia)?;
        let mime = row.get_ref(1)?.as_str().map_err(|_| Error::CorruptMedia)?;
        let data = row.get_ref(2)?.as_blob().map_err(|_| Error::CorruptMedia)?;
        verify_bytes(hash, mime, data)?;
    }
    Ok(())
}

// Check within the revision transaction. SQLite can answer length(BLOB) without
// fetching all the referenced media into memory on each keystroke.
pub(super) fn require_files(db: &Connection, assets: &[Asset]) -> Result<()> {
    if assets.is_empty() {
        return Ok(());
    }
    let mut lookup = db.prepare_cached(
        "SELECT 1 FROM media WHERE hash = ?1 AND mime = ?2 AND length(data) = ?3",
    )?;
    for asset in assets {
        if !lookup.exists(params![asset.hash, asset.mime, asset.bytes as i64])? {
            return Err(Invalid("Media is missing or does not match the project"));
        }
    }
    Ok(())
}
