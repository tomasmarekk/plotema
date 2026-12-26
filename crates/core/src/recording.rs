//! Recording desks belong to a workspace. An issued packet is immutable, even
//! when the underlying script is changed, restored, archived or translated.
mod archive;
mod audio;
mod link;
mod wave;

use crate::{
    Caller,
    Error::{Conflict, CorruptRecording as Corrupt, Invalid, NotFound, RecordingConflict},
    Result, Store,
    interchange::{check_size, csv_cell},
    model::{Kind, MAX_BYTES, Project, Voice},
    packet::{self, Packet, Plan},
    parse,
    storage::Commit,
};
use miniz_oxide::{deflate::compress_to_vec_zlib, inflate::decompress_to_vec_zlib_with_limit};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use uuid::Uuid;

const MAX_ITEMS: i64 = 2_000;
const MAX_STORAGE: i64 = 512 * 1024 * 1024;
const MAX_TAKES: usize = 128;
const MAX_WAVE: usize = 6 * 1024 * 1024;

pub(super) fn asset_waveform(input: &[u8]) -> Option<Value> {
    let info = wave::analyze(input).ok()?;
    Some(json!({
        "durationMs":info.duration_ms,
        "sampleRate":info.sample_rate,
        "channels":info.channels,
        "peaks":info.peaks,
    }))
}

pub(super) fn handles(action: &str) -> bool {
    matches!(
        action,
        "recordingList"
            | "recordingGet"
            | "recordingPreview"
            | "recordingSource"
            | "recordingQueue"
            | "recordingIssue"
            | "recordingExport"
            | "recordingLog"
            | "recordingAudioCheck"
            | "recordingAudioAdd"
            | "recordingAudioGet"
            | "recordingAudioRemove"
            | "recordingAudioExport"
            | "recordingAudioLink"
            | "recordingApply"
            | "recordingDraftList"
            | "recordingDraftGet"
            | "recordingDraftSave"
            | "recordingDraftDelete"
    )
}

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS recording_drafts (
            project_id TEXT NOT NULL,
            draft_id TEXT NOT NULL,
            revision INTEGER NOT NULL,
            version INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            summary TEXT NOT NULL,
            body BLOB NOT NULL,
            bytes INTEGER NOT NULL,
            PRIMARY KEY(project_id, draft_id),
            FOREIGN KEY(project_id, revision) REFERENCES revisions(id, revision)
         );
         CREATE TABLE IF NOT EXISTS recording_sessions (
            project_id TEXT NOT NULL,
            session_id TEXT NOT NULL,
            revision INTEGER NOT NULL,
            summary TEXT NOT NULL,
            body BLOB NOT NULL,
            bytes INTEGER NOT NULL,
            log_bytes INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(project_id, session_id),
            FOREIGN KEY(project_id, revision) REFERENCES revisions(id, revision)
         );
         CREATE TABLE IF NOT EXISTS recording_takes (
            project_id TEXT NOT NULL,
            session_id TEXT NOT NULL,
            take_id TEXT NOT NULL,
            read_id TEXT NOT NULL,
            version INTEGER NOT NULL,
            actual TEXT NOT NULL,
            note TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY(project_id, session_id, take_id),
            UNIQUE(project_id, session_id, version),
            FOREIGN KEY(project_id, session_id) REFERENCES recording_sessions(project_id, session_id)
         );
         CREATE TABLE IF NOT EXISTS recording_marks (
            project_id TEXT NOT NULL,
            session_id TEXT NOT NULL,
            read_id TEXT NOT NULL,
            chosen TEXT,
            pickup TEXT NOT NULL,
            PRIMARY KEY(project_id, session_id, read_id),
            FOREIGN KEY(project_id, session_id) REFERENCES recording_sessions(project_id, session_id),
            FOREIGN KEY(project_id, session_id, chosen)
                REFERENCES recording_takes(project_id, session_id, take_id)
         );"
    )?;
    audio::init(db)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Queue {
    pub(crate) speaker: String,
    pub(crate) scene_id: Option<String>,
    pub(crate) locale: String,
    pub(crate) voice: Option<Voice>,
    pub(crate) query: String,
    pub(crate) offset: usize,
    pub(crate) limit: usize,
}

#[derive(Deserialize)]
#[serde(tag = "command", rename_all_fields = "camelCase", deny_unknown_fields)]
enum Request {
    List,
    Queue {
        revision: i64,
        selection: Queue,
    },
    Source {
        revision: i64,
        line_ids: Vec<String>,
        locale: String,
        speaker: Option<String>,
    },
    Preview {
        revision: i64,
        plan: Plan,
    },
    Issue {
        session_id: String,
        revision: i64,
        plan: Plan,
    },
    Get {
        session_id: String,
    },
    Export {
        session_id: String,
        format: String,
    },
    Log(LogRequest),
    AudioCheck {
        base64: String,
    },
    AudioAdd(audio::Add),
    AudioGet {
        session_id: String,
        take_id: String,
        format: audio::Format,
    },
    AudioRemove {
        session_id: String,
        version: i64,
        take_id: String,
        hash: String,
    },
    AudioExport {
        session_id: String,
        version: i64,
        revision: i64,
        read_ids: Vec<String>,
    },
    AudioLink {
        session_id: String,
        version: i64,
        revision: i64,
        read_ids: Vec<String>,
        fit: bool,
    },
    Apply {
        session_id: String,
        version: i64,
        revision: i64,
        line_ids: Vec<String>,
    },
    DraftList,
    DraftGet {
        draft_id: String,
    },
    DraftSave {
        draft_id: String,
        version: i64,
        revision: i64,
        name: String,
        speaker: String,
        plan: Plan,
    },
    DraftDelete {
        draft_id: String,
        version: i64,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LogRequest {
    session_id: String,
    version: i64,
    read_id: String,
    #[serde(flatten)]
    change: Change,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Change {
    Take {
        take_id: String,
        actual: String,
        note: String,
    },
    Choose {
        take_id: String,
    },
    Pickup {
        reason: String,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DraftSummary {
    draft_id: String,
    name: String,
    version: i64,
    revision: i64,
    updated_at: i64,
    total: usize,
}

#[derive(Serialize, Deserialize)]
struct Draft {
    summary: DraftSummary,
    plan: Plan,
    speaker: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    session_id: String,
    alias: String,
    role: String,
    locale: String,
    revision: i64,
    created_at: i64,
    version: i64,
    total: usize,
    selected: usize,
    pickups: usize,
}

// Keep the approved readings and the private source mapping together. Reading
// an old session never runs a new projection against a later version of a script.
#[derive(Serialize, Deserialize)]
struct Issue {
    speaker: String,
    plan: Plan,
    packet: Packet,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Take {
    take_id: String,
    actual: String,
    note: String,
    created_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    audio: Option<Box<wave::Audio>>,
}

#[derive(Default, Serialize)]
struct Log {
    takes: Vec<Take>,
    chosen: String,
    pickup: String,
}

type Logs = BTreeMap<String, Log>;

struct Session {
    summary: Summary,
    issue: Issue,
}

fn uuid(s: &str) -> Result<String> {
    let id = Uuid::parse_str(s).map_err(|_| Invalid("Invalid recording ID"))?;
    if id.is_nil() || s.len() != 36 {
        return Err(Invalid("Invalid recording ID"));
    }
    Ok(id.to_string())
}

fn timestamp(db: &Connection) -> Result<i64> {
    Ok(db.query_row(
        "SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER)",
        [],
        |r| r.get(0),
    )?)
}

fn compact(value: &impl Serialize) -> Result<String> {
    serde_json::to_string(value).map_err(|_| Corrupt)
}

fn decode<T: DeserializeOwned>(data: &[u8], limit: usize) -> Result<T> {
    let bytes = decompress_to_vec_zlib_with_limit(data, limit).map_err(|_| Corrupt)?;
    serde_json::from_slice(&bytes).map_err(|_| Corrupt)
}

// Issued packets and drafts have separate quotas. Count compact UTF-8 bytes,
// including logs, so compression ratios cannot bypass limits.
fn quota(db: &Connection, id: &str, drafts: bool) -> Result<()> {
    let query = if drafts {
        "SELECT COUNT(*), COALESCE(SUM(bytes),0) FROM recording_drafts WHERE project_id=?1"
    } else {
        "SELECT COUNT(*), COALESCE(SUM(bytes+log_bytes),0) FROM recording_sessions WHERE project_id=?1"
    };
    let (count, bytes): (i64, i64) = db.query_row(query, [id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    if count > MAX_ITEMS || bytes > MAX_STORAGE {
        return Err(Invalid("Project recording limit reached"));
    }
    Ok(())
}

fn list(db: &Connection, id: &str, drafts: bool) -> Result<Value> {
    let mut query = db.prepare(if drafts {
        "SELECT summary FROM recording_drafts WHERE project_id=?1 ORDER BY updated_at DESC,rowid DESC"
    } else {
        "SELECT summary FROM recording_sessions WHERE project_id=?1 ORDER BY rowid DESC"
    })?;
    let mut rows = query.query([id])?;
    let mut result = Vec::new();
    while let Some(row) = rows.next()? {
        result.push(serde_json::from_str(&row.get::<_, String>(0)?).map_err(|_| Corrupt)?);
    }
    Ok(Value::Array(result))
}

fn draft_version(db: &Connection, id: &str, key: &str) -> Result<i64> {
    Ok(db
        .query_row(
            "SELECT version FROM recording_drafts WHERE project_id=?1 AND draft_id=?2",
            params![id, key],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or(0))
}

fn save_draft(store: &Store, id: &str, draft: Draft) -> Result<Value> {
    let db = &store.0;
    let summary = &draft.summary;
    if summary.name.is_empty()
        || summary.name.contains(char::is_control)
        || summary.name.len() > 1024
    {
        return Err(Invalid("Invalid recording draft name"));
    }
    let body = compact(&draft)?;
    store.recording_row(
        "INSERT INTO recording_drafts(project_id,draft_id,revision,version,updated_at,summary,body,bytes)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8)
         ON CONFLICT(project_id,draft_id) DO UPDATE SET
            revision=excluded.revision, version=excluded.version, updated_at=excluded.updated_at,
            summary=excluded.summary, body=excluded.body, bytes=excluded.bytes",
        params![id,summary.draft_id,summary.revision,summary.version,summary.updated_at,
            compact(summary)?, compress_to_vec_zlib(body.as_bytes(),3), body.len() as i64],
    )?;
    quota(db, id, true)?;
    Ok(json!(draft))
}

fn get_draft(db: &Connection, id: &str, key: &str) -> Result<Value> {
    let (revision, version, body): (i64, i64, Vec<u8>) = db.query_row(
        "SELECT revision,version,body FROM recording_drafts WHERE project_id=?1 AND draft_id=?2",
        params![id,key], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))
    ).optional()?.ok_or(NotFound)?;
    let draft: Draft = decode(&body, MAX_BYTES + 4096)?;
    if draft.summary.draft_id != key
        || draft.summary.revision != revision
        || draft.summary.version != version
    {
        return Err(Corrupt);
    }
    Ok(json!(draft))
}

pub(crate) fn issued_plan(db: &Connection, id: &str, session: &str) -> Result<Plan> {
    Ok(load(db, id, &uuid(session)?)?.ok_or(NotFound)?.issue.plan)
}

fn load(db: &Connection, id: &str, key: &str) -> Result<Option<Session>> {
    let Some((revision, summary, body)) = db.query_row(
        "SELECT revision,summary,body FROM recording_sessions WHERE project_id=?1 AND session_id=?2",
        params![id,key], |r| Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,r.get::<_,Vec<u8>>(2)?))
    ).optional()? else {
        return Ok(None);
    };
    let summary: Summary = serde_json::from_str(&summary).map_err(|_| Corrupt)?;
    let issue: Issue = decode(&body, 2 * MAX_BYTES + 512)?;
    if summary.session_id != key
        || summary.revision != revision
        || issue.packet.revision != revision
        || summary.locale != issue.plan.locale
        || issue.packet.locale != issue.plan.locale
        || issue.plan.reads.len() != summary.total
        || issue.packet.reads.len() != summary.total
        || issue
            .plan
            .reads
            .iter()
            .zip(&issue.packet.reads)
            .any(|(a, b)| a.read_id != b.read_id)
    {
        return Err(Corrupt);
    }
    Ok(Some(Session { summary, issue }))
}

fn create(store: &Store, id: &str, key: String, issue: Issue) -> Result<Session> {
    let db = &store.0;
    let plan = &issue.plan;
    let summary = Summary {
        session_id: key,
        alias: plan.alias.clone(),
        role: plan.role.clone(),
        locale: plan.locale.clone(),
        revision: issue.packet.revision,
        created_at: timestamp(db)?,
        version: 1,
        total: plan.reads.len(),
        selected: 0,
        pickups: 0,
    };
    let body = compact(&issue)?;
    store.recording_row(
        "INSERT INTO recording_sessions(project_id,session_id,revision,summary,body,bytes)
         VALUES (?1,?2,?3,?4,?5,?6)",
        params![
            id,
            summary.session_id,
            summary.revision,
            compact(&summary)?,
            compress_to_vec_zlib(body.as_bytes(), 3),
            body.len() as i64
        ],
    )?;
    quota(db, id, false)?;
    Ok(Session { summary, issue })
}

fn logs(db: &Connection, id: &str, key: &str) -> Result<Logs> {
    let mut result = Logs::new();
    let mut query = db.prepare(
        "SELECT t.read_id,t.take_id,t.actual,t.note,t.created_at,a.metadata
         FROM recording_takes t LEFT JOIN recording_audio a USING(project_id,session_id,take_id)
         WHERE t.project_id=?1 AND t.session_id=?2 ORDER BY t.version",
    )?;
    let mut rows = query.query(params![id, key])?;
    while let Some(row) = rows.next()? {
        result.entry(row.get(0)?).or_default().takes.push(Take {
            take_id: row.get(1)?,
            actual: row.get(2)?,
            note: row.get(3)?,
            created_at: row.get(4)?,
            audio: row
                .get::<_, Option<String>>(5)?
                .map(|data| serde_json::from_str(&data).map_err(|_| Corrupt))
                .transpose()?,
        });
    }
    let mut query = db.prepare(
        "SELECT read_id,COALESCE(chosen,''),pickup FROM recording_marks
         WHERE project_id=?1 AND session_id=?2",
    )?;
    let mut rows = query.query(params![id, key])?;
    while let Some(row) = rows.next()? {
        let log = result.entry(row.get(0)?).or_default();
        log.chosen = row.get(1)?;
        log.pickup = row.get(2)?;
    }
    Ok(result)
}

fn check_text(text: &str, limit: usize) -> Result<()> {
    if text.len() > limit
        || text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
    {
        return Err(Invalid("Invalid recording log text"));
    }
    Ok(())
}

impl Session {
    fn differences(
        &self,
        store: &Store,
        head: &Project,
        positions: &[usize],
    ) -> Result<BTreeMap<String, Vec<String>>> {
        let (original, prior) =
            store.recording_script(&head.id, self.summary.revision, &self.issue.plan)?;
        packet::changes_at((&original, &prior), (head, positions), &self.issue.plan)
    }

    fn response(&self, store: &Store, id: &str, current: i64, logs: Logs) -> Result<Value> {
        let plan = &self.issue.plan;
        let changes = if self.summary.revision == current {
            plan.reads
                .iter()
                .map(|r| (r.read_id.clone(), vec![]))
                .collect()
        } else {
            let (head, positions) = store.recording_script(id, current, &self.issue.plan)?;
            self.differences(store, &head, &positions)?
        };
        Ok(json!({
            "summary":self.summary, "plan":plan, "packet":self.issue.packet, "speaker":self.issue.speaker,
            "currentRevision":current,"changes":changes,"logs":logs,
        }))
    }

    // Applying a recording status is independent of linking chosen audio.
    // The client chooses lines. All statuses come from private workspace data.
    fn apply(
        &self,
        store: &Store,
        head: &mut Project,
        positions: &[usize],
        line_ids: Vec<String>,
    ) -> Result<()> {
        struct Outcome<'a> {
            words: &'a str,
            pickup: bool,
            all_chosen: bool,
            recordings: Vec<(&'a str, &'a wave::Audio)>,
        }
        let Issue {
            speaker,
            plan,
            packet,
        } = &self.issue;
        let locale = &plan.locale;
        if line_ids.is_empty() || line_ids.len() > plan.reads.len() {
            return Err(Invalid("Select source lines in this recording session"));
        }
        let mut requested = HashSet::new();
        for id in &line_ids {
            if !requested.insert(id.as_str()) {
                return Err(Invalid("Duplicate source line"));
            }
        }
        let differences = if self.summary.revision == head.revision {
            None
        } else {
            Some(self.differences(store, head, positions)?)
        };
        let logs = logs(&store.0, &head.id, &self.summary.session_id)?;
        let mut outcomes = HashMap::new();
        for (read, row) in plan.reads.iter().zip(&packet.reads) {
            if !requested.contains(read.line_id.as_str()) {
                continue;
            }
            if let Some(changes) = &differences
                && !changes.get(&read.read_id).ok_or(Corrupt)?.is_empty()
            {
                return Err(Invalid("A selected read changed after issue"));
            }
            let outcome = outcomes.entry(read.line_id.as_str()).or_insert(Outcome {
                words: &row.text,
                pickup: false,
                all_chosen: true,
                recordings: Vec::new(),
            });
            if outcome.words != row.text {
                return Err(Corrupt);
            }
            let log = logs.get(&read.read_id);
            outcome.pickup |= log.is_some_and(|l| !l.pickup.is_empty());
            outcome.all_chosen &= log.is_some_and(|l| !l.chosen.is_empty());
            if let Some(log) = log
                && let Some(take) = log.takes.iter().find(|take| take.take_id == log.chosen)
                && let Some(audio) = take.audio.as_deref()
            {
                outcome.recordings.push((&take.take_id, audio));
            }
        }
        if requested.len() != outcomes.len() {
            return Err(Invalid("A selected line is outside the recording session"));
        }
        let assets: HashMap<_, _> = head
            .assets
            .iter()
            .flatten()
            .map(|a| (a.id.as_str(), a.hash.as_str()))
            .collect();
        for block in head.scenes.iter_mut().flat_map(|scene| &mut scene.blocks) {
            let Some(outcome) = outcomes.remove(block.id.as_str()) else {
                continue;
            };
            if block.kind != Kind::Dialogue
                || block.speaker.is_empty()
                || block.speaker != *speaker
                || block.text.trim().is_empty()
                || packet::words(block, locale)? != outcome.words
            {
                return Err(Invalid("A selected line no longer matches the recording"));
            }
            let voice = if outcome.pickup {
                Voice::Pickup
            } else if outcome.all_chosen {
                // Status-only sessions and lines awaiting a first link remain
                // valid. Never confirm an older clip against replacement WAVs.
                if let Some(id) = block.recording_audio(locale)
                    && !outcome.recordings.is_empty()
                {
                    let linked = *assets.get(id).ok_or(Corrupt)?;
                    if !audio::matches_linked(
                        &store.0,
                        &head.id,
                        &self.summary.session_id,
                        linked,
                        outcome.recordings,
                    )? {
                        return Err(Invalid(
                            "Link a chosen take before confirming the recording",
                        ));
                    }
                }
                Voice::Recorded
            } else {
                return Err(Invalid(
                    "Choose a take for every variant or request a pickup",
                ));
            };
            if block.recording_voice(locale) == Some(voice) {
                return Err(Invalid("A selected line already has this recording status"));
            }
            if locale.is_empty() {
                block.meta.get_or_insert_default().voice = Some(voice);
            } else {
                block.voice_track_mut(locale).voice = Some(voice);
            }
        }
        if !outcomes.is_empty() {
            return Err(Invalid("A selected source line is missing"));
        }
        Ok(())
    }

    fn check_read(&self, read_id: &str) -> Result<()> {
        if !self
            .issue
            .plan
            .reads
            .iter()
            .any(|read| read.read_id == read_id)
        {
            return Err(Invalid("Unknown recording read"));
        }
        Ok(())
    }

    fn append_take(
        &self,
        store: &Store,
        id: &str,
        read_id: &str,
        take_id: &str,
        actual: &str,
        note: &str,
    ) -> Result<()> {
        let db = &store.0;
        check_text(actual, 16 * 1024)?;
        check_text(note, 4096)?;
        store.recording_row(
            "INSERT INTO recording_takes(project_id,session_id,take_id,read_id,version,actual,note,created_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
            params![id,self.summary.session_id,uuid(take_id)?,read_id,self.summary.version,actual,note,timestamp(db)?],
        )?;
        Ok(())
    }

    fn change(&mut self, store: &Store, id: &str, request: LogRequest) -> Result<Logs> {
        let db = &store.0;
        let LogRequest {
            read_id,
            version,
            change,
            ..
        } = request;
        let key = &self.summary.session_id;
        self.check_read(&read_id)?;
        // A retry can only acknowledge the same append, including the version
        // from which it was made. It never repeats a selection or a pickup.
        if let Change::Take {
            take_id,
            actual,
            note,
        } = &change
        {
            let repeated: Option<bool> = db
                .query_row(
                    "SELECT version=?4 AND read_id=?5 AND actual=?6 AND note=?7
                 FROM recording_takes WHERE project_id=?1 AND session_id=?2 AND take_id=?3",
                    params![id, key, uuid(take_id)?, version, read_id, actual, note],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(repeated) = repeated {
                return if repeated {
                    logs(db, id, key)
                } else {
                    Err(RecordingConflict)
                };
            }
        }
        if version != self.summary.version {
            return Err(RecordingConflict);
        }
        match change {
            Change::Take {
                take_id,
                actual,
                note,
            } => {
                self.append_take(store, id, &read_id, &take_id, &actual, &note)?;
            }
            Change::Choose { take_id } => {
                let chosen = if take_id.is_empty() {
                    None
                } else {
                    let take_id = uuid(&take_id)?;
                    if !db.prepare(
                        "SELECT 1 FROM recording_takes WHERE project_id=?1 AND session_id=?2 AND take_id=?3 AND read_id=?4"
                    )?.exists(params![id,key,take_id,read_id])? {
                        return Err(Invalid("Choose a take for this read"));
                    }
                    Some(take_id)
                };
                store.recording_row(
                    "INSERT INTO recording_marks(project_id,session_id,read_id,chosen,pickup)
                     VALUES (?1,?2,?3,?4,'')
                     ON CONFLICT(project_id,session_id,read_id) DO UPDATE SET chosen=excluded.chosen",
                    params![id,key,read_id,chosen],
                )?;
            }
            Change::Pickup { reason } => {
                check_text(&reason, 4096)?;
                store.recording_row(
                    "INSERT INTO recording_marks(project_id,session_id,read_id,pickup)
                     VALUES (?1,?2,?3,?4)
                     ON CONFLICT(project_id,session_id,read_id) DO UPDATE SET pickup=excluded.pickup",
                    params![id,key,read_id,reason.trim()],
                )?;
            }
        }
        self.changed(store, id)
    }

    fn changed(&mut self, store: &Store, id: &str) -> Result<Logs> {
        let db = &store.0;
        let key = &self.summary.session_id;
        // Validate the resulting log before committing any change. An overflow
        // rolls back the append and its idempotency receipt in the same row.
        let logs = logs(db, id, key)?;
        if logs.values().any(|log| log.takes.len() > MAX_TAKES) {
            return Err(Invalid("A read can have up to 128 takes"));
        }
        let bytes = compact(&logs)?.len();
        if bytes > MAX_BYTES {
            return Err(Invalid("Recording logs exceed 8 MiB"));
        }
        self.summary.version += 1;
        self.summary.selected = logs.values().filter(|log| !log.chosen.is_empty()).count();
        self.summary.pickups = logs.values().filter(|log| !log.pickup.is_empty()).count();
        store.recording_row(
            "UPDATE recording_sessions SET summary=?3, log_bytes=?4 WHERE project_id=?1 AND session_id=?2",
            params![id,key,compact(&self.summary)?,bytes as i64],
        )?;
        quota(db, id, false)?;
        Ok(logs)
    }

    fn log_csv(&self, logs: &Logs) -> Result<String> {
        let mut out = String::from(
            "\u{feff}session_id,revision,read_id,line_id,filename,take_number,take_id,created_at_ms,actual,note,chosen,pickup\r\n",
        );
        let empty = Log::default();
        for (read, row) in self.issue.plan.reads.iter().zip(&self.issue.packet.reads) {
            let log = logs.get(&read.read_id).unwrap_or(&empty);
            for index in 0..log.takes.len().max(1) {
                let take = log.takes.get(index);
                let fields = [
                    self.summary.session_id.as_str(),
                    &self.summary.revision.to_string(),
                    &read.read_id,
                    &read.line_id,
                    &row.filename,
                    &take.map(|_| (index + 1).to_string()).unwrap_or_default(),
                    take.map_or("", |t| &t.take_id),
                    &take.map(|t| t.created_at.to_string()).unwrap_or_default(),
                    take.map_or("", |t| &t.actual),
                    take.map_or("", |t| &t.note),
                    if take.is_some_and(|t| t.take_id == log.chosen) {
                        "yes"
                    } else {
                        "no"
                    },
                    // This belongs to the read. Repeating a large reason on
                    // every take can make a valid log impossible to export.
                    if index == 0 { &log.pickup } else { "" },
                ];
                for (i, field) in fields.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    csv_cell(&mut out, [field])?;
                }
                out.push_str("\r\n");
                check_size(&out)?;
            }
        }
        Ok(out)
    }
}

impl Store {
    // Drafts, issued sides and takes live outside the manuscript. Account for
    // direct writes only, so a trigger changing the script still invalidates it.
    fn recording_row(&self, sql: &str, params: impl rusqlite::Params) -> Result<usize> {
        let count = self.0.execute(sql, params)?;
        self.record_non_script_rows(count);
        Ok(count)
    }

    pub(super) fn recording(
        &self,
        action: &str,
        mut payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let fields = payload
            .as_object_mut()
            .ok_or(Invalid("Invalid recording request"))?;
        let Some(Value::String(id)) = fields.remove("id") else {
            return Err(Invalid("Missing project ID"));
        };
        // Dispatch only by the authenticated RPC name, never a body property.
        if fields
            .insert("command".into(), json!(&action["recording".len()..]))
            .is_some()
        {
            return Err(Invalid("Unexpected recording command"));
        }
        let request: Request = parse(payload)?;
        let db = &self.0;
        let id = id.as_str();
        let current: i64 = db
            .query_row(
                "SELECT revision FROM projects WHERE id=?1 AND archived=0",
                [id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(NotFound)?;
        let check_revision = |revision: i64| {
            if current != revision {
                return Err(Conflict);
            }
            Ok(())
        };
        let source = |revision: i64, plan: &Plan| {
            check_revision(revision)?;
            self.recording_script(id, revision, plan)
        };
        match request {
            Request::Queue {
                revision,
                selection,
            } => {
                check_revision(revision)?;
                self.recording_queue(id, revision, &selection)
            }
            Request::Source {
                revision,
                line_ids,
                locale,
                speaker,
            } => {
                check_revision(revision)?;
                self.recording_source(id, revision, &line_ids, &locale, speaker.as_deref())
            }
            Request::List => list(db, id, false),
            Request::DraftList => list(db, id, true),
            Request::DraftGet { draft_id } => get_draft(db, id, &uuid(&draft_id)?),
            Request::DraftDelete { draft_id, version } => {
                if self.recording_row(
                    "DELETE FROM recording_drafts WHERE project_id=?1 AND draft_id=?2 AND version=?3",
                    params![id,uuid(&draft_id)?,version]
                )?!=1 {
                    return Err(RecordingConflict);
                }
                Ok(Value::Null)
            }
            Request::DraftSave {
                draft_id,
                version,
                revision,
                name,
                speaker,
                plan,
            } => {
                let draft_id = uuid(&draft_id)?;
                if draft_version(db, id, &draft_id)? != version {
                    return Err(RecordingConflict);
                }
                let (project, _) = source(revision, &plan)?;
                if !speaker.is_empty() && !project.characters.iter().any(|c| c.id == speaker) {
                    return Err(Invalid("Unknown draft speaker"));
                }
                packet::validate_draft(&project, &plan)?;
                let summary = DraftSummary {
                    draft_id,
                    name: name.trim().to_owned(),
                    version: version + 1,
                    revision,
                    updated_at: timestamp(db)?,
                    total: plan.reads.len(),
                };
                save_draft(
                    self,
                    id,
                    Draft {
                        summary,
                        speaker,
                        plan,
                    },
                )
            }
            Request::Preview { revision, plan } => {
                let (project, positions) = source(revision, &plan)?;
                Ok(json!(packet::project_at(&project, &positions, &plan)?))
            }
            Request::Issue {
                session_id,
                revision,
                plan,
            } => {
                let key = uuid(&session_id)?;
                if let Some(existing) = load(db, id, &key)? {
                    if existing.summary.revision != revision || existing.issue.plan != plan {
                        return Err(RecordingConflict);
                    }
                    return existing.response(self, id, current, logs(db, id, &key)?);
                }
                let (original, positions) = source(revision, &plan)?;
                let packet = packet::project_at(&original, &positions, &plan)?;
                let speaker = original
                    .scenes
                    .iter()
                    .flat_map(|scene| &scene.blocks)
                    .find(|block| block.id == plan.reads[0].line_id)
                    .ok_or(Corrupt)?
                    .speaker
                    .clone();
                let issue = Issue {
                    speaker,
                    plan,
                    packet,
                };
                create(self, id, key, issue)?.response(self, id, current, Logs::new())
            }
            Request::Get { session_id } => {
                let key = uuid(&session_id)?;
                load(db, id, &key)?.ok_or(NotFound)?.response(
                    self,
                    id,
                    current,
                    logs(db, id, &key)?,
                )
            }
            Request::Export { session_id, format } => {
                let key = uuid(&session_id)?;
                let session = load(db, id, &key)?.ok_or(NotFound)?;
                let text = if format == "log" {
                    session.log_csv(&logs(db, id, &key)?)?
                } else {
                    packet::export(&session.issue.packet, &format)?
                };
                Ok(Value::String(text))
            }
            Request::Log(request) => {
                let key = uuid(&request.session_id)?;
                let mut session = load(db, id, &key)?.ok_or(NotFound)?;
                let logs = session.change(self, id, request)?;
                session.response(self, id, current, logs)
            }
            Request::AudioCheck { base64 } => audio::check(base64),
            Request::AudioGet {
                session_id,
                take_id,
                format,
            } => audio::get(db, id, &uuid(&session_id)?, &uuid(&take_id)?, format),
            Request::AudioAdd(request) => {
                let mut session = load(db, id, &uuid(&request.session_id)?)?.ok_or(NotFound)?;
                let logs = session.add_audio(self, id, request)?;
                session.response(self, id, current, logs)
            }
            Request::AudioRemove {
                session_id,
                version,
                take_id,
                hash,
            } => {
                let mut session = load(db, id, &uuid(&session_id)?)?.ok_or(NotFound)?;
                let logs = session.remove_audio(self, id, version, &uuid(&take_id)?, &hash)?;
                session.response(self, id, current, logs)
            }
            Request::AudioExport {
                session_id,
                version,
                revision,
                read_ids,
            } => {
                let session = load(db, id, &uuid(&session_id)?)?.ok_or(NotFound)?;
                if session.summary.version != version {
                    return Err(RecordingConflict);
                }
                let (project, positions) = source(revision, &session.issue.plan)?;
                session.export_audio(self, &project, &positions, read_ids)
            }
            Request::AudioLink {
                session_id,
                version,
                revision,
                read_ids,
                fit,
            } => link::apply(
                self,
                id,
                &uuid(&session_id)?,
                version,
                revision,
                (read_ids, fit),
                caller,
            ),
            Request::Apply {
                session_id,
                version,
                revision,
                line_ids,
            } => {
                let session = load(db, id, &uuid(&session_id)?)?.ok_or(NotFound)?;
                if session.summary.version != version {
                    return Err(RecordingConflict);
                }
                check_revision(revision)?;
                self.edit_recording(
                    id,
                    revision,
                    &session.issue.plan,
                    Commit::Recording(session.summary.revision),
                    caller,
                    |head, positions| session.apply(self, head, positions, line_ids),
                )
            }
        }
    }
}
