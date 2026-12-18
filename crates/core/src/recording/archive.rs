//! A deterministic, flat ZIP of approved audio. Only the issued public
//! filenames and cleaned recordings cross this boundary.
use super::{Corrupt, Invalid, Project, Result, Session, Store, audio, packet};
use crate::model::check_locale;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use rusqlite::params;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

const MAX_BYTES: i64 = 32 * 1024 * 1024;
const MAX_FILES: usize = 2_000;

impl Session {
    // Export and script linking check the same selection in the same SQLite
    // snapshot as the version checks. Resolve the whole batch before reading
    // any wave bytes. Never silently omit a read.
    pub(super) fn selected_audio(
        &self,
        store: &Store,
        head: &Project,
        positions: &[usize],
        read_ids: Vec<String>,
    ) -> Result<Vec<(&packet::Row, String)>> {
        if read_ids.is_empty() || read_ids.len() > MAX_FILES {
            return Err(Invalid("Select 1 to 2000 reads"));
        }
        let wanted: HashSet<_> = read_ids.iter().collect();
        if wanted.len() != read_ids.len() {
            return Err(Invalid("Duplicate recording read"));
        }
        let changes = (self.summary.revision != head.revision)
            .then(|| self.differences(store, head, positions))
            .transpose()?;
        let mut query = store.0.prepare(
            "SELECT m.read_id,m.chosen,length(a.data) FROM recording_marks m
             JOIN recording_audio a USING(project_id,session_id,read_id)
             WHERE m.project_id=?1 AND m.session_id=?2 AND m.pickup='' AND a.take_id=m.chosen",
        )?;
        let mut rows = query.query(params![head.id, self.summary.session_id])?;
        let mut eligible = HashMap::<String, (String, i64)>::new();
        while let Some(row) = rows.next()? {
            eligible.insert(row.get(0)?, (row.get(1)?, row.get(2)?));
        }
        let mut selected = Vec::with_capacity(wanted.len());
        let mut bytes = 0;
        let locale = &self.issue.packet.locale;
        let suffix = if locale.is_empty() {
            String::new()
        } else {
            check_locale(locale).map_err(|_| Corrupt)?;
            format!("_{}", locale.to_ascii_lowercase())
        };
        for row in &self.issue.packet.reads {
            if !wanted.contains(&row.read_id) {
                continue;
            }
            if let Some(changes) = &changes
                && !changes.get(&row.read_id).ok_or(Corrupt)?.is_empty()
            {
                return Err(Invalid("A selected read changed after issue"));
            }
            let (take, size) = eligible.remove(&row.read_id).ok_or(Invalid(
                "Every selected read needs chosen audio and no pickup",
            ))?;
            bytes += size;
            if bytes > MAX_BYTES {
                return Err(Invalid("Selected recordings exceed 32 MiB"));
            }
            // Even a damaged stored packet must not introduce a path.
            let public_id = super::uuid(&row.read_id).map_err(|_| Corrupt)?;
            if row.filename != format!("read_{public_id}{suffix}.wav") {
                return Err(Corrupt);
            }
            selected.push((row, take));
        }
        if selected.len() != wanted.len() {
            return Err(Invalid("Unknown recording read"));
        }
        Ok(selected)
    }

    pub(super) fn export_audio(
        &self,
        store: &Store,
        head: &Project,
        positions: &[usize],
        read_ids: Vec<String>,
    ) -> Result<Value> {
        let selection = self.selected_audio(store, head, positions, read_ids)?;
        let mut zip = Archive::default();
        for (row, take) in selection {
            let data = audio::clean(&store.0, &head.id, &self.summary.session_id, &take)?;
            zip.add(&row.filename, &data);
        }
        Ok(Value::String(STANDARD.encode(zip.finish())))
    }
}

// ZIP32, method 0 (stored). The batch, per-file and ASCII filename limits
// above keep offsets and sizes well within 32 bits. The timestamp is always
// 1980-01-01. No extra fields, comments, file paths or OS attributes.
#[derive(Default)]
struct Archive {
    files: Vec<u8>,
    directory: Vec<u8>,
    count: u16,
}

impl Archive {
    fn add(&mut self, filename: &str, data: &[u8]) {
        let offset = self.files.len() as u32;
        let size = data.len() as u32;
        let crc = crc32fast::hash(data);
        self.files.extend_from_slice(b"PK\x03\x04");
        self.directory.extend_from_slice(b"PK\x01\x02");
        self.directory.extend_from_slice(&20u16.to_le_bytes()); // made by
        for out in [&mut self.files, &mut self.directory] {
            // Required version, flags, compression, time, date.
            for value in [20u16, 0, 0, 0, 33] {
                out.extend_from_slice(&value.to_le_bytes());
            }
            for value in [crc, size, size] {
                out.extend_from_slice(&value.to_le_bytes());
            }
            out.extend_from_slice(&(filename.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes()); // extra field length
        }
        self.files.extend_from_slice(filename.as_bytes());
        self.files.extend_from_slice(data);
        self.directory.extend_from_slice(&[0; 10]); // comment length, disk, attributes
        self.directory.extend_from_slice(&offset.to_le_bytes());
        self.directory.extend_from_slice(filename.as_bytes());
        self.count += 1;
    }

    fn finish(mut self) -> Vec<u8> {
        let offset = self.files.len() as u32;
        self.files.extend_from_slice(&self.directory);
        self.files.extend_from_slice(b"PK\x05\x06");
        for value in [0u16, 0, self.count, self.count] {
            self.files.extend_from_slice(&value.to_le_bytes());
        }
        self.files
            .extend_from_slice(&(self.directory.len() as u32).to_le_bytes());
        self.files.extend_from_slice(&offset.to_le_bytes());
        self.files.extend_from_slice(&0u16.to_le_bytes());
        self.files
    }
}
