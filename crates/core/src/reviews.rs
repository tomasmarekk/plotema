//! Editorial threads live in the workspace, outside authors' revision history.
use crate::{
    Error::{Conflict, CorruptReview, Invalid, NotFound, ReviewConflict},
    Result, Store,
    model::Project,
    parse,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use uuid::Uuid;

const MAX_THREADS: i64 = 10_000;
const MAX_EVENTS: i64 = 50_000;
const MAX_BYTES: i64 = 32 * 1024 * 1024;
const MAX_BODY: usize = 16 * 1024;
const MAX_TEXT: usize = 256 * 1024;

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS review_state (
            project_id TEXT PRIMARY KEY NOT NULL REFERENCES projects(id),
            version INTEGER NOT NULL,
            threads INTEGER NOT NULL,
            bytes INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS review_threads (
            project_id TEXT NOT NULL,
            thread_id INTEGER NOT NULL,
            revision INTEGER NOT NULL,
            updated INTEGER NOT NULL,
            header TEXT NOT NULL,
            PRIMARY KEY (project_id, thread_id),
            FOREIGN KEY (project_id, revision) REFERENCES revisions(id, revision)
         );
         CREATE INDEX IF NOT EXISTS review_activity ON review_threads(project_id, updated DESC);
         CREATE TABLE IF NOT EXISTS review_events (
            project_id TEXT NOT NULL,
            version INTEGER NOT NULL,
            thread_id INTEGER NOT NULL,
            request_id TEXT NOT NULL,
            digest BLOB NOT NULL,
            event TEXT NOT NULL,
            PRIMARY KEY (project_id, version),
            UNIQUE (project_id, request_id),
            FOREIGN KEY (project_id, thread_id) REFERENCES review_threads(project_id, thread_id)
         );",
    )?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct List {
    id: String,
    since: Option<i64>,
}

struct State {
    revision: i64,
    version: i64,
    threads: i64,
    bytes: i64,
}

fn state(db: &Connection, id: &str) -> Result<State> {
    db.query_row(
        "SELECT p.revision, COALESCE(s.version, 0), COALESCE(s.threads, 0), COALESCE(s.bytes, 0)
         FROM projects p LEFT JOIN review_state s ON p.id = s.project_id
         WHERE p.id = ?1 AND p.archived = 0",
        [id],
        |r| {
            Ok(State {
                revision: r.get(0)?,
                version: r.get(1)?,
                threads: r.get(2)?,
                bytes: r.get(3)?,
            })
        },
    )
    .optional()?
    .ok_or(NotFound)
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Scene,
    Block,
    Choice,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AnchorInput {
    revision: i64,
    scene_id: String,
    kind: Kind,
    target_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    start: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    end: Option<usize>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Anchor {
    #[serde(flatten)]
    input: AnchorInput,
    scene_title: String,
    speaker: String,
    text: String,
}

// Browser selections count UTF-16 code units. A boundary inside a surrogate
// pair cannot be represented as a Rust string slice and is never rounded.
fn valid_quote(text: &str, start: usize, end: usize) -> bool {
    if start >= end || end > text.len() {
        return false;
    }
    let mut offset = 0;
    let mut first = None;
    for (byte, ch) in text.char_indices() {
        if offset == start {
            first = Some(byte);
        }
        offset += ch.len_utf16();
        if offset >= end {
            return offset == end
                && first.is_some_and(|i| !text[i..byte + ch.len_utf8()].trim().is_empty());
        }
    }
    false
}

impl AnchorInput {
    fn resolve(self, project: &Project) -> Result<Anchor> {
        if self.revision != project.revision {
            return Err(Conflict);
        }
        let scene = project
            .scenes
            .iter()
            .find(|s| s.id == self.scene_id)
            .ok_or(Invalid("Unknown review scene"))?;
        let mut speaker = "";
        let text = match self.kind {
            Kind::Scene if self.scene_id == self.target_id => &scene.title,
            Kind::Scene => return Err(Invalid("Invalid scene anchor")),
            Kind::Block => {
                let block = scene
                    .blocks
                    .iter()
                    .find(|b| b.id == self.target_id)
                    .ok_or(Invalid("Unknown review block"))?;
                if let Some(character) = project.characters.iter().find(|c| c.id == block.speaker) {
                    speaker = &character.name;
                }
                &block.text
            }
            Kind::Choice => {
                &scene
                    .choices
                    .iter()
                    .find(|c| c.id == self.target_id)
                    .ok_or(Invalid("Unknown review choice"))?
                    .label
            }
        };
        if text.len() > MAX_TEXT {
            return Err(Invalid("Review target exceeds 256 KiB"));
        }
        match (&self.kind, self.start, self.end) {
            (_, None, None) => {}
            (Kind::Block, Some(a), Some(b)) if valid_quote(text, a, b) => {}
            _ => return Err(Invalid("Invalid review selection")),
        }
        Ok(Anchor {
            input: self,
            scene_title: scene.title.clone(),
            speaker: speaker.to_owned(),
            text: text.clone(),
        })
    }
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Priority {
    Normal,
    High,
}

#[derive(Serialize, Deserialize)]
struct Thread {
    id: i64,
    version: i64,
    anchor: Anchor,
    priority: Priority,
    assignee: String,
    resolved: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Event {
    action: &'static str,
    author: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    author_id: Option<String>,
    created_at: i64,
    body: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    previous_anchor: Option<Anchor>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    id: String,
    request_id: String,
    author: String,
    author_id: Option<String>,
    #[serde(flatten)]
    change: Change,
}

#[derive(Serialize, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Change {
    Create {
        anchor: AnchorInput,
        body: String,
        #[serde(default)]
        assignee: String,
        priority: Priority,
    },
    Reply {
        thread_id: i64,
        body: String,
    },
    Resolve {
        thread_id: i64,
        version: i64,
    },
    Reopen {
        thread_id: i64,
        version: i64,
    },
    Assign {
        thread_id: i64,
        version: i64,
        assignee: String,
    },
    Prioritize {
        thread_id: i64,
        version: i64,
        priority: Priority,
    },
    Reattach {
        thread_id: i64,
        version: i64,
        anchor: AnchorInput,
    },
}

fn label(value: &mut String, required: bool) -> Result<()> {
    if value.contains(char::is_control)
        || value.trim().len() > 128
        || (required && value.trim().is_empty())
    {
        return Err(Invalid("Invalid review name"));
    }
    *value = value.trim().to_owned();
    Ok(())
}

impl Request {
    fn parse(action: &str, mut payload: Value) -> Result<Self> {
        // Only the update endpoint accepts an action from the caller.
        let fields = payload
            .as_object_mut()
            .ok_or(Invalid("Invalid review request"))?;
        match (action, fields.get("action")) {
            ("reviewCreate", None) => {
                fields.insert("action".into(), json!("create"));
            }
            ("reviewReply", None) => {
                fields.insert("action".into(), json!("reply"));
            }
            ("reviewUpdate", Some(Value::String(s))) if s != "create" && s != "reply" => {}
            _ => return Err(Invalid("Invalid review action")),
        }
        let mut request: Self = parse(payload)?;
        let uuid =
            Uuid::parse_str(&request.request_id).map_err(|_| Invalid("Invalid request ID"))?;
        if uuid.is_nil() || request.request_id.len() != 36 {
            return Err(Invalid("Invalid request ID"));
        }
        request.request_id = uuid.to_string();
        label(&mut request.author, true)?;
        if request.author_id.as_ref().is_some_and(|id| {
            id.is_empty()
                || id.len() > 64
                || !id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        }) {
            return Err(Invalid("Invalid reviewer ID"));
        }
        if let Change::Create { assignee, .. } | Change::Assign { assignee, .. } =
            &mut request.change
        {
            label(assignee, false)?;
        }
        if let Change::Create { body, .. } | Change::Reply { body, .. } = &mut request.change {
            if body.trim().is_empty()
                || body.trim().len() > MAX_BODY
                || body
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
            {
                return Err(Invalid("Invalid review message"));
            }
            *body = body.trim().to_owned();
        }
        Ok(request)
    }
}

fn load_thread(
    db: &Connection,
    project_id: &str,
    thread_id: i64,
    expected: Option<i64>,
) -> Result<(Thread, i64)> {
    if thread_id < 1 || expected.is_some_and(|v| v < 1) {
        return Err(Invalid("Invalid review thread or version"));
    }
    let data: String = db
        .query_row(
            "SELECT header FROM review_threads WHERE project_id = ?1 AND thread_id = ?2",
            params![project_id, thread_id],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(NotFound)?;
    let thread: Thread = serde_json::from_str(&data).map_err(|_| CorruptReview)?;
    if expected.is_some_and(|v| v != thread.version) {
        return Err(ReviewConflict);
    }
    Ok((thread, data.len() as i64))
}

fn list_threads(db: &Connection, id: &str) -> Result<Value> {
    // Two indexed scans, irrespective of how many replies each thread has.
    // The global event sequence breaks ties between same-millisecond changes.
    let mut headers = db.prepare(
        "SELECT thread_id, header FROM review_threads WHERE project_id = ?1 ORDER BY updated DESC",
    )?;
    let mut rows = headers.query([id])?;
    let mut threads: Vec<Value> = Vec::new();
    let mut positions = HashMap::new();
    while let Some(row) = rows.next()? {
        let mut header: Value =
            serde_json::from_str(row.get_ref(1)?.as_str().map_err(|_| CorruptReview)?)
                .map_err(|_| CorruptReview)?;
        header
            .as_object_mut()
            .ok_or(CorruptReview)?
            .insert("events".into(), json!([]));
        positions.insert(row.get::<_, i64>(0)?, threads.len());
        threads.push(header);
    }
    let mut events = db.prepare(
        "SELECT thread_id, event FROM review_events WHERE project_id = ?1 ORDER BY version",
    )?;
    let mut rows = events.query([id])?;
    while let Some(row) = rows.next()? {
        let index = *positions.get(&row.get::<_, i64>(0)?).ok_or(CorruptReview)?;
        let event = serde_json::from_str(row.get_ref(1)?.as_str().map_err(|_| CorruptReview)?)
            .map_err(|_| CorruptReview)?;
        threads[index]["events"]
            .as_array_mut()
            .ok_or(CorruptReview)?
            .push(event);
    }
    Ok(Value::Array(threads))
}

impl Store {
    pub(super) fn review_list(&mut self, request: List) -> Result<Value> {
        if request.since.is_some_and(|v| v < 0) {
            return Err(Invalid("Invalid review cursor"));
        }
        let tx = self.0.transaction()?;
        let state = state(&tx, &request.id)?;
        let mut response = json!({"revision": state.revision, "version": state.version});
        if request.since != Some(state.version) {
            response["threads"] = list_threads(&tx, &request.id)?;
        }
        tx.commit()?;
        Ok(response)
    }

    pub(super) fn review_change(&mut self, action: &str, payload: Value) -> Result<Value> {
        let request = Request::parse(action, payload)?;
        let digest =
            Sha256::digest(serde_json::to_vec(&request).map_err(|_| Invalid("Invalid request"))?);
        let Request {
            id,
            request_id,
            author,
            author_id,
            change,
        } = request;

        // Decompress and validate the script before taking the write lock.
        // Defer a stale-anchor error until after checking for a committed retry.
        let prepared = match &change {
            Change::Create { anchor, .. } | Change::Reattach { anchor, .. } => self
                .snapshot(&id, None, true)
                .and_then(|p| anchor.clone().resolve(&p))
                .map(Some),
            _ => Ok(None),
        };
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut current = state(&tx, &id)?;
        let receipt: Option<(i64, Vec<u8>)> = tx.query_row(
            "SELECT thread_id, digest FROM review_events WHERE project_id = ?1 AND request_id = ?2",
            params![id, request_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        ).optional()?;
        if let Some((thread_id, stored)) = receipt {
            if stored != digest[..] {
                return Err(ReviewConflict);
            }
            return Ok(json!({"threadId": thread_id}));
        }
        let mut prepared = prepared?;
        if prepared
            .as_ref()
            .is_some_and(|a| a.input.revision != current.revision)
        {
            return Err(Conflict);
        }
        let (mut thread, old_bytes) = match &change {
            Change::Create {
                priority, assignee, ..
            } => {
                current.threads += 1;
                (
                    Thread {
                        id: current.threads,
                        version: 0,
                        priority: *priority,
                        assignee: assignee.clone(),
                        anchor: prepared.take().ok_or(CorruptReview)?,
                        resolved: false,
                    },
                    0,
                )
            }
            Change::Reply { thread_id, .. } => load_thread(&tx, &id, *thread_id, None)?,
            Change::Resolve { thread_id, version }
            | Change::Reopen { thread_id, version }
            | Change::Assign {
                thread_id, version, ..
            }
            | Change::Prioritize {
                thread_id, version, ..
            }
            | Change::Reattach {
                thread_id, version, ..
            } => load_thread(&tx, &id, *thread_id, Some(*version))?,
        };
        let mut previous_anchor = None;
        let (action, body) = match change {
            Change::Create { body, .. } => ("create", body),
            Change::Reply { body, .. } if !thread.resolved => ("reply", body),
            Change::Resolve { .. } if !thread.resolved => {
                thread.resolved = true;
                ("resolve", String::new())
            }
            Change::Reopen { .. } if thread.resolved => {
                thread.resolved = false;
                ("reopen", String::new())
            }
            Change::Assign { assignee, .. } => {
                thread.assignee.clone_from(&assignee);
                ("assign", assignee)
            }
            Change::Prioritize { priority, .. } => {
                thread.priority = priority;
                (
                    "prioritize",
                    match priority {
                        Priority::Normal => "normal",
                        Priority::High => "high",
                    }
                    .into(),
                )
            }
            Change::Reattach { .. } => {
                previous_anchor = Some(thread.anchor);
                thread.anchor = prepared.ok_or(CorruptReview)?;
                ("reattach", String::new())
            }
            _ => return Err(ReviewConflict),
        };
        let event = Event {
            action,
            author,
            author_id,
            body,
            previous_anchor,
            created_at: tx.query_row(
                "SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER)",
                [],
                |r| r.get(0),
            )?,
        };
        current.version += 1;
        thread.version += 1;
        let header = serde_json::to_string(&thread).map_err(|_| CorruptReview)?;
        let event = serde_json::to_string(&event).map_err(|_| CorruptReview)?;
        current.bytes += (header.len() + event.len()) as i64 - old_bytes;
        if current.threads > MAX_THREADS
            || current.version > MAX_EVENTS
            || current.bytes > MAX_BYTES
        {
            return Err(Invalid("Project review limit reached"));
        }

        // Replace only the header. Each event and its idempotency receipt are
        // immutable and share a single transaction with both version counters.
        tx.execute(
            "INSERT INTO review_threads(project_id, thread_id, revision, updated, header)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(project_id, thread_id) DO UPDATE SET
               revision = excluded.revision, updated = excluded.updated, header = excluded.header",
            params![
                id,
                thread.id,
                thread.anchor.input.revision,
                current.version,
                header
            ],
        )?;
        tx.execute(
            "INSERT INTO review_events(project_id, version, thread_id, request_id, digest, event)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                id,
                current.version,
                thread.id,
                request_id,
                &digest[..],
                event
            ],
        )?;
        tx.execute(
            "INSERT INTO review_state(project_id, version, threads, bytes) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(project_id) DO UPDATE SET
               version = excluded.version, threads = excluded.threads, bytes = excluded.bytes",
            params![id, current.version, current.threads, current.bytes],
        )?;
        tx.commit()?;
        Ok(json!({"threadId": thread.id}))
    }
}
