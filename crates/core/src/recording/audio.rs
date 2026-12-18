//! Private studio originals. They become project media only through an
//! explicit link. All changes share the take log's transaction and version.
use super::{
    Corrupt, Invalid, Logs, MAX_WAVE, NotFound, RecordingConflict, Result, Session, Store, compact,
    logs, uuid, wave,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

const PROJECT_LIMIT: i64 = 4 * 1024 * 1024 * 1024;
const WORKSPACE_LIMIT: i64 = 32 * 1024 * 1024 * 1024;

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS recording_audio (
            project_id TEXT NOT NULL,
            session_id TEXT NOT NULL,
            take_id TEXT NOT NULL,
            read_id TEXT NOT NULL,
            version INTEGER NOT NULL,
            hash TEXT NOT NULL,
            metadata TEXT NOT NULL,
            bytes INTEGER NOT NULL CHECK(bytes=length(data)),
            data BLOB NOT NULL,
            PRIMARY KEY(project_id,session_id,take_id),
            UNIQUE(project_id,session_id,read_id,hash),
            FOREIGN KEY(project_id,session_id,take_id)
                REFERENCES recording_takes(project_id,session_id,take_id)
         );
         CREATE INDEX IF NOT EXISTS recording_audio_sizes ON recording_audio(project_id,bytes);",
    )?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Add {
    pub(super) session_id: String,
    version: i64,
    read_id: String,
    take_id: String,
    base64: String,
    actual: Option<String>,
    note: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Format {
    Original,
    Clean,
    Preview,
}

fn decode(base64: String) -> Result<(Vec<u8>, wave::Audio)> {
    if base64.len() > MAX_WAVE.div_ceil(3) * 4 {
        return Err(Invalid("WAV exceeds 6 MiB"));
    }
    let data = STANDARD
        .decode(base64)
        .map_err(|_| Invalid("Invalid base64 recording"))?;
    let mut audio = wave::analyze(&data)?;
    // Project media strips metadata. Cache its digest at ingest so confirming
    // a session does not have to read every original recording again.
    audio.clean_hash = Some(crate::assets::hash_of(&wave::clean(&data)?));
    Ok((data, audio))
}

pub(super) fn check(base64: String) -> Result<Value> {
    let (_, audio) = decode(base64)?;
    Ok(json!(audio))
}

// Checking the hash on every file read also covers a corrupted data chunk
// that would still play. No client-supplied path or global hash is accepted.
fn original(db: &Connection, id: &str, key: &str, take_id: &str) -> Result<(Vec<u8>, wave::Audio)> {
    let (hash, data): (String, Vec<u8>) = db
        .query_row(
            "SELECT hash,data FROM recording_audio
             WHERE project_id=?1 AND session_id=?2 AND take_id=?3",
            params![id, key, take_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or(NotFound)?;
    let audio = wave::analyze(&data).map_err(|_| Corrupt)?;
    if audio.hash != hash {
        return Err(Corrupt);
    }
    Ok((data, audio))
}

pub(super) fn clean(db: &Connection, id: &str, key: &str, take_id: &str) -> Result<Vec<u8>> {
    let (data, _) = original(db, id, key, take_id)?;
    wave::clean(&data)
}

pub(super) fn matches_linked(
    db: &Connection,
    id: &str,
    key: &str,
    linked: &str,
    choices: Vec<(&str, &wave::Audio)>,
) -> Result<bool> {
    for (take, audio) in choices {
        if audio.hash == linked || audio.clean_hash.as_deref() == Some(linked) {
            return Ok(true);
        }
        // Older sessions only stored the digest of the original WAV.
        if audio.clean_hash.is_none()
            && crate::assets::hash_of(&clean(db, id, key, take)?) == linked
        {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(super) fn get(
    db: &Connection,
    id: &str,
    key: &str,
    take_id: &str,
    format: Format,
) -> Result<Value> {
    let (data, audio) = original(db, id, key, take_id)?;
    let output = match format {
        Format::Original => data,
        Format::Clean => wave::clean(&data)?,
        Format::Preview => wave::preview(&data)?,
    };
    Ok(json!({"base64":STANDARD.encode(output),"peaks":audio.peaks}))
}

// A covering index keeps the check independent of the total BLOB size.
fn quota(db: &Connection, id: &str, additional: i64) -> Result<()> {
    let project: i64 = db.query_row(
        "SELECT COALESCE(SUM(bytes),0) FROM recording_audio WHERE project_id=?1",
        [id],
        |r| r.get(0),
    )?;
    let workspace: i64 = db.query_row(
        "SELECT COALESCE(SUM(bytes),0) FROM recording_audio",
        [],
        |r| r.get(0),
    )?;
    if project + additional > PROJECT_LIMIT || workspace + additional > WORKSPACE_LIMIT {
        return Err(Invalid("Recording audio storage limit reached"));
    }
    Ok(())
}

impl Session {
    pub(super) fn add_audio(&mut self, store: &Store, id: &str, request: Add) -> Result<Logs> {
        let db = &store.0;
        let Add {
            version,
            read_id,
            take_id,
            base64,
            actual,
            note,
            ..
        } = request;
        let key = &self.summary.session_id;
        self.check_read(&read_id)?;
        let take_id = uuid(&take_id)?;
        let existing = db
            .query_row(
                "SELECT t.read_id=?4 AND (?5 IS NULL OR t.actual=?5) AND (?6 IS NULL OR t.note=?6),
                    a.version,a.hash
             FROM recording_takes t LEFT JOIN recording_audio a USING(project_id,session_id,take_id)
             WHERE t.project_id=?1 AND t.session_id=?2 AND t.take_id=?3",
                params![id, key, take_id, read_id, actual, note],
                |r| {
                    Ok((
                        r.get::<_, bool>(0)?,
                        r.get::<_, Option<i64>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()?;
        // A retry acknowledges only that exact attachment. In particular, a
        // delayed request cannot put back a file someone subsequently removed.
        if let Some((matches, attached, hash)) = &existing {
            if !matches {
                return Err(RecordingConflict);
            }
            if let Some(attached) = attached {
                return if *attached == version && hash.as_ref() == Some(&decode(base64)?.1.hash) {
                    logs(db, id, key)
                } else {
                    Err(RecordingConflict)
                };
            }
        }
        if version != self.summary.version {
            return Err(RecordingConflict);
        }
        let (data, mut audio) = decode(base64)?;
        if db
            .prepare(
                "SELECT 1 FROM recording_audio
             WHERE project_id=?1 AND session_id=?2 AND read_id=?3 AND hash=?4",
            )?
            .exists(params![id, key, read_id, audio.hash])?
        {
            return Err(Invalid("This read already has that recording"));
        }
        quota(db, id, data.len() as i64)?;
        if existing.is_none() {
            self.append_take(
                store,
                id,
                &read_id,
                &take_id,
                actual.as_deref().unwrap_or_default(),
                note.as_deref().unwrap_or_default(),
            )?;
        }
        // The envelope can be recreated on demand. Keep it out of the
        // ordinary session log and its byte budget.
        audio.peaks.clear();
        store.recording_row(
            "INSERT INTO recording_audio(project_id,session_id,take_id,read_id,version,hash,metadata,bytes,data)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![id,key,take_id,read_id,version,audio.hash,compact(&audio)?,data.len() as i64,data],
        )?;
        self.changed(store, id)
    }

    pub(super) fn remove_audio(
        &mut self,
        store: &Store,
        id: &str,
        version: i64,
        take_id: &str,
        hash: &str,
    ) -> Result<Logs> {
        let key = &self.summary.session_id;
        if version != self.summary.version
            || store.recording_row(
                "DELETE FROM recording_audio
             WHERE project_id=?1 AND session_id=?2 AND take_id=?3 AND hash=?4",
                params![id, key, take_id, hash],
            )? != 1
        {
            return Err(RecordingConflict);
        }
        store.recording_row(
            "UPDATE recording_marks SET chosen=NULL
             WHERE project_id=?1 AND session_id=?2 AND chosen=?3",
            params![id, key, take_id],
        )?;
        self.changed(store, id)
    }
}
