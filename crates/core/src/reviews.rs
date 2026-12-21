//! Editorial threads live in the workspace, outside authors' revision history.
mod context;
mod edited;
mod overview;
mod suggestion;

use crate::{
    Caller,
    Error::{Conflict, CorruptReview, Invalid, NotFound, ReviewConflict},
    Result, Store,
    model::{Kind as BlockKind, Project, Scene, valid_id},
    parse,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, ops::Range};
use suggestion::{Batch, Selection, Status, Suggestion};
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
         );
         CREATE INDEX IF NOT EXISTS review_by_scene
           ON review_threads(project_id, json_extract(header, '$.anchor.sceneId'), updated DESC);
         CREATE INDEX IF NOT EXISTS review_by_thread
           ON review_events(project_id, thread_id, version);",
    )?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct List {
    id: String,
    #[serde(rename = "sceneId")]
    scene_id: Option<String>,
    overview: Option<overview::Query>,
    proposals: Option<overview::Query>,
    #[serde(rename = "includeThread")]
    include_thread: Option<i64>,
    since: Option<i64>,
}

pub(crate) struct ReviewRoute {
    pub scene_id: String,
    pub title: Option<String>,
    pub position: Option<usize>,
    pub removed: bool,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    position: Option<usize>,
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
    // Suggestions expose the original identities for display. Acceptance
    // still checks the saved revision, including for older anchors.
    #[serde(skip_serializing_if = "Option::is_none")]
    speaker_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    block_kind: Option<BlockKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    destination: Option<String>,
}

// Browser selections count UTF-16 code units. A boundary inside a surrogate
// pair cannot be represented as a Rust string slice and is never rounded.
fn quote_range(text: &str, start: usize, end: usize) -> Option<Range<usize>> {
    if start >= end || end > text.len() {
        return None;
    }
    let mut offset = 0;
    let mut first = None;
    for (byte, ch) in text.char_indices() {
        if offset == start {
            first = Some(byte);
        }
        offset += ch.len_utf16();
        if offset >= end {
            let range = first?..byte + ch.len_utf8();
            return (offset == end && !text[range.clone()].trim().is_empty()).then_some(range);
        }
    }
    None
}

impl AnchorInput {
    fn resolve(self, project: &Project, suggestion: bool) -> Result<Anchor> {
        if self.revision != project.revision {
            return Err(Conflict);
        }
        let scene = project
            .scenes
            .iter()
            .find(|s| s.id == self.scene_id)
            .ok_or(Invalid("Unknown review scene"))?;
        self.at_scene(scene, project, suggestion)
    }

    fn at_scene(self, scene: &Scene, project: &Project, suggestion: bool) -> Result<Anchor> {
        let mut speaker = "";
        let mut speaker_id = None;
        let mut block_kind = None;
        let mut destination = None;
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
                if suggestion {
                    speaker_id = Some(block.speaker.clone());
                    block_kind = Some(block.kind);
                }
                &block.text
            }
            Kind::Choice => {
                let choice = scene
                    .choices
                    .iter()
                    .find(|c| c.id == self.target_id)
                    .ok_or(Invalid("Unknown review choice"))?;
                if suggestion {
                    destination = Some(choice.target.clone());
                }
                &choice.label
            }
        };
        if text.len() > MAX_TEXT {
            return Err(Invalid("Review target exceeds 256 KiB"));
        }
        match (&self.kind, self.start, self.end) {
            (_, None, None) => {}
            (Kind::Block, Some(a), Some(b)) if quote_range(text, a, b).is_some() => {}
            _ => return Err(Invalid("Invalid review selection")),
        }
        Ok(Anchor {
            input: self,
            scene_title: scene.title.clone(),
            speaker: speaker.to_owned(),
            text: text.clone(),
            speaker_id,
            block_kind,
            destination,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    suggestion: Option<Suggestion>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    word_author: Option<String>,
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
        // Request serialization is also the receipt digest for existing clients.
        #[serde(skip_serializing_if = "Option::is_none")]
        suggestion: Option<String>,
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
    Accept {
        thread_id: i64,
        version: i64,
        revision: i64,
    },
    #[serde(rename = "acceptBatch")]
    AcceptBatch {
        revision: i64,
        items: Vec<Selection>,
    },
    Decline {
        thread_id: i64,
        version: i64,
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
                if fields.get("suggestion").is_some_and(|s| !s.is_string()) {
                    return Err(Invalid("Expected replacement text"));
                }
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
        let suggested = matches!(
            &request.change,
            Change::Create {
                suggestion: Some(_),
                ..
            }
        );
        if let Change::Create { body, .. } | Change::Reply { body, .. } = &mut request.change {
            if (!suggested && body.trim().is_empty())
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

fn list_threads(
    db: &Connection,
    id: &str,
    scene: Option<&str>,
    selected: Option<&str>,
) -> Result<Value> {
    // Two indexed scans, irrespective of how many replies each thread has.
    // The global event sequence breaks ties between same-millisecond changes.
    let (headers, events) = if selected.is_some() {
        (
            "SELECT thread_id, header FROM review_threads WHERE project_id = ?1
             AND thread_id IN (SELECT value FROM json_each(?2)) ORDER BY updated DESC",
            "SELECT thread_id, event FROM review_events WHERE project_id = ?1
             AND thread_id IN (SELECT value FROM json_each(?2)) ORDER BY thread_id, version",
        )
    } else if scene.is_some() {
        (
            "SELECT thread_id, header FROM review_threads WHERE project_id = ?1
          AND json_extract(header, '$.anchor.sceneId') = ?2 ORDER BY updated DESC",
            "SELECT thread_id, event FROM review_events WHERE project_id = ?1
          AND thread_id IN (SELECT thread_id FROM review_threads WHERE project_id = ?1
            AND json_extract(header, '$.anchor.sceneId') = ?2) ORDER BY thread_id, version",
        )
    } else {
        (
            "SELECT thread_id, header FROM review_threads WHERE project_id = ?1 ORDER BY updated DESC",
            "SELECT thread_id, event FROM review_events WHERE project_id = ?1 ORDER BY version",
        )
    };
    let args = || rusqlite::params_from_iter(std::iter::once(id).chain(selected.or(scene)));
    let mut headers = db.prepare(headers)?;
    let mut rows = headers.query(args())?;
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
    let mut events = db.prepare(events)?;
    let mut rows = events.query(args())?;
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
    pub(super) fn review_list(&self, request: List) -> Result<Value> {
        if request.since.is_some_and(|v| v < 0) {
            return Err(Invalid("Invalid review cursor"));
        }
        if let Some(id) = &request.scene_id {
            valid_id(id)?;
        }
        if usize::from(request.scene_id.is_some())
            + usize::from(request.overview.is_some())
            + usize::from(request.proposals.is_some())
            > 1
        {
            return Err(Invalid("Use one comment scope"));
        }
        if request
            .include_thread
            .is_some_and(|n| n <= 0 || request.scene_id.is_none())
        {
            return Err(Invalid("A thread requires a scene"));
        }
        if let Some(query) = request.overview.as_ref().or(request.proposals.as_ref()) {
            query.validate()?;
        }
        let state = state(&self.0, &request.id)?;
        let mut response = json!({"revision": state.revision, "version": state.version});
        if request.since != Some(state.version) {
            let routes = if state.threads > 0
                && (request.overview.is_some()
                    || request.proposals.is_some()
                    || request.scene_id.is_some())
            {
                self.review_routes(&request.id, state.revision)?
            } else {
                None
            };
            if let Some(query) = request.proposals {
                let mut selected = Vec::new();
                query.page(
                    self,
                    &request.id,
                    state.revision,
                    routes.as_ref(),
                    Some(&mut selected),
                )?;
                let threads = list_threads(
                    &self.0,
                    &request.id,
                    None,
                    Some(&json!(selected).to_string()),
                )?;
                response["context"] =
                    context::context(self, &request.id, state.revision, routes.as_ref(), &threads)?;
                response["threads"] = threads;
            } else if let Some(query) = request.overview {
                response["overview"] =
                    query.page(self, &request.id, state.revision, routes.as_ref(), None)?;
            } else {
                let scene = request.scene_id.as_deref();
                let selected = scene.zip(routes.as_ref()).map(|(scene, routes)| {
                    // A deleted scene has no reader of its own. Its discussion
                    // can still be opened explicitly alongside another scene.
                    let threads: Vec<_> = routes
                        .iter()
                        .filter_map(|(&id, route)| {
                            (route.scene_id == scene
                                || (route.position.is_none() && Some(id) == request.include_thread))
                                .then_some(id)
                        })
                        .collect();
                    json!(threads).to_string()
                });
                response["threads"] =
                    list_threads(&self.0, &request.id, scene, selected.as_deref())?;
            }
        }
        Ok(response)
    }

    pub(super) fn review_change(
        &self,
        action: &str,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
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

        let tx = &self.0;
        let mut current = state(tx, &id)?;
        let receipt: Option<(i64, Vec<u8>)> = tx.query_row(
            "SELECT thread_id, digest FROM review_events WHERE project_id = ?1 AND request_id = ?2",
            params![id, request_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        ).optional()?;
        if let Some((thread_id, stored)) = receipt {
            if stored != digest[..] {
                return Err(ReviewConflict);
            }
            if matches!(change, Change::Accept { .. } | Change::AcceptBatch { .. }) {
                // Return the original response even when another edit followed.
                let (thread, _) = load_thread(tx, &id, thread_id, None)?;
                let Some(Status::Accepted { revision }) = thread.suggestion.map(|s| s.status)
                else {
                    return Err(CorruptReview);
                };
                return self.suggestion_receipt(&id, thread_id, revision);
            }
            return Ok(json!({"threadId": thread_id}));
        }
        // A single decision and a batch share target validation, the
        // manuscript write and the same atomic thread journal.
        let decision = match &change {
            Change::Accept {
                revision,
                thread_id,
                version,
            } => Some((
                *revision,
                vec![Selection {
                    thread_id: *thread_id,
                    version: *version,
                }],
                true,
            )),
            Change::AcceptBatch { revision, items } => Some((*revision, items.clone(), false)),
            _ => None,
        };
        if let Some((revision, items, single)) = decision {
            let plan = self.plan_batch(
                Batch {
                    id: id.clone(),
                    revision,
                    items,
                },
                &current,
            )?;
            let (response, threads) = plan.save(self, &id, revision, single, caller)?;
            let revision = response.get("paged").unwrap_or(&response["project"])["revision"]
                .as_i64()
                .ok_or(CorruptReview)?;
            let created_at = event_time(tx)?;
            for (i, (mut thread, old_bytes)) in threads.into_iter().enumerate() {
                thread.suggestion.as_mut().ok_or(CorruptReview)?.status =
                    Status::Accepted { revision };
                thread.resolved = true;
                // Only the first receipt can be addressed by a client UUID.
                let key = if i == 0 {
                    request_id.clone()
                } else {
                    format!("{request_id}:{i}")
                };
                current.append(
                    self,
                    &id,
                    &mut thread,
                    old_bytes,
                    Receipt {
                        request_id: &key,
                        digest: &digest,
                    },
                    Event {
                        action: "accept",
                        author: author.clone(),
                        author_id: author_id.clone(),
                        body: String::new(),
                        previous_anchor: None,
                        word_author: None,
                        created_at,
                    },
                )?;
            }
            return Ok(response);
        }
        // Check receipts before validating an anchor. A successful retry
        // must still work when the script has advanced in the meantime.
        let resolve = |anchor: AnchorInput, suggestion| {
            if let Some(position) = anchor.position {
                let scene_id = anchor.scene_id.clone();
                self.review_scene(
                    &id,
                    anchor.revision,
                    position,
                    &scene_id,
                    |scene, project| anchor.at_scene(scene, project, suggestion),
                )
            } else {
                anchor.resolve(&self.snapshot(&id, None, true)?, suggestion)
            }
        };
        let (mut thread, old_bytes) = match &change {
            Change::Create {
                priority,
                assignee,
                anchor,
                suggestion,
                ..
            } => {
                current.threads += 1;
                let anchor = resolve(anchor.clone(), suggestion.is_some())?;
                let suggestion = suggestion
                    .as_ref()
                    .map(|s| Suggestion::new(&anchor, s))
                    .transpose()?;
                (
                    Thread {
                        id: current.threads,
                        version: 0,
                        priority: *priority,
                        assignee: assignee.clone(),
                        anchor,
                        resolved: false,
                        suggestion,
                    },
                    0,
                )
            }
            Change::AcceptBatch { .. } | Change::Accept { .. } => unreachable!(),
            Change::Reply { thread_id, .. } => load_thread(tx, &id, *thread_id, None)?,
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
            }
            | Change::Decline { thread_id, version } => {
                load_thread(tx, &id, *thread_id, Some(*version))?
            }
        };
        // A proposal always refers to its original anchor. Decisions are
        // terminal and must not be bypassed by ordinary thread controls.
        if let Some(s) = &thread.suggestion
            && (thread.resolved
                || !matches!(s.status, Status::Pending)
                || matches!(
                    change,
                    Change::Resolve { .. } | Change::Reopen { .. } | Change::Reattach { .. }
                ))
        {
            return Err(ReviewConflict);
        }
        let mut previous_anchor = None;
        let response = json!({"threadId": thread.id});
        let (action, body) = match change {
            Change::Create { body, .. } => ("create", body),
            Change::Decline { .. } => {
                thread.suggestion.as_mut().ok_or(ReviewConflict)?.status = Status::Declined;
                thread.resolved = true;
                ("decline", String::new())
            }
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
            Change::Reattach { anchor, .. } => {
                previous_anchor = Some(thread.anchor);
                thread.anchor = resolve(anchor, false)?;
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
            word_author: None,
            created_at: event_time(tx)?,
        };
        current.append(
            self,
            &id,
            &mut thread,
            old_bytes,
            Receipt {
                request_id: &request_id,
                digest: &digest,
            },
            event,
        )?;
        Ok(response)
    }

    pub(crate) fn word_receipt(&self, id: &str, key: &str) -> Result<Option<i64>> {
        Ok(self
            .0
            .query_row(
                "SELECT thread_id FROM review_events WHERE project_id=?1 AND request_id=?2",
                params![id, key],
                |r| r.get(0),
            )
            .optional()?)
    }

    pub(crate) fn import_word_threads(
        &self,
        project: &Project,
        rows: &[&crate::word_review::Note],
        caller: Caller<'_>,
        author: Option<String>,
    ) -> Result<Value> {
        let (mut author, author_id) = match caller {
            Caller::Managed(user) | Caller::Named(user) => {
                (user.display_name.clone(), Some(user.username.clone()))
            }
            _ => (author.unwrap_or_default(), None),
        };
        label(&mut author, true)?;
        let tx = &self.0;
        let id = &project.id;
        let mut current = state(tx, id)?;
        let created_at = event_time(tx)?;
        let mut imported = Vec::new();
        for row in rows {
            if let Some(thread_id) = row.thread_id {
                imported.push((row.id, thread_id));
                continue;
            }
            let anchor = AnchorInput {
                revision: project.revision,
                position: None,
                kind: Kind::Block,
                target_id: row.block_id.clone(),
                scene_id: row.scene_id.clone(),
                start: row.selection.map(|s| s.0),
                end: row.selection.map(|s| s.1),
            }
            .resolve(project, false)?;
            current.threads += 1;
            let mut thread = Thread {
                id: current.threads,
                version: 0,
                anchor,
                priority: Priority::Normal,
                assignee: String::new(),
                resolved: false,
                suggestion: None,
            };
            let mut bytes = 0;
            let messages = row
                .messages
                .iter()
                .map(Some)
                .chain(row.done.then_some(None));
            for (i, message) in messages.enumerate() {
                let action = if i == 0 {
                    "create"
                } else if message.is_some() {
                    "reply"
                } else {
                    thread.resolved = true;
                    "resolve"
                };
                let event = Event {
                    action,
                    author: author.clone(),
                    author_id: author_id.clone(),
                    created_at,
                    body: message.map(|m| m.text.clone()).unwrap_or_default(),
                    previous_anchor: None,
                    word_author: message.map(|m| m.author.clone()),
                };
                let key = if i == 0 {
                    row.key.clone()
                } else {
                    format!("{}:{i}", row.key)
                };
                let digest = Sha256::digest(key.as_bytes());
                bytes = current.append(
                    self,
                    id,
                    &mut thread,
                    bytes,
                    Receipt {
                        request_id: &key,
                        digest: &digest,
                    },
                    event,
                )?;
            }
            imported.push((row.id, thread.id));
        }
        Ok(json!({"threads": imported}))
    }
}

fn event_time(tx: &Connection) -> Result<i64> {
    Ok(tx.query_row(
        "SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER)",
        [],
        |r| r.get(0),
    )?)
}
struct Receipt<'a> {
    request_id: &'a str,
    digest: &'a [u8],
}

impl State {
    fn append(
        &mut self,
        store: &Store,
        id: &str,
        thread: &mut Thread,
        old_bytes: i64,
        receipt: Receipt<'_>,
        event: Event,
    ) -> Result<i64> {
        let Receipt { request_id, digest } = receipt;
        self.version += 1;
        thread.version += 1;
        let header = serde_json::to_string(thread).map_err(|_| CorruptReview)?;
        let event = serde_json::to_string(&event).map_err(|_| CorruptReview)?;
        let header_bytes = header.len() as i64;
        self.bytes += header_bytes + event.len() as i64 - old_bytes;
        if self.threads > MAX_THREADS || self.version > MAX_EVENTS || self.bytes > MAX_BYTES {
            return Err(Invalid("Project review limit reached"));
        }

        // Replace only the header. Each event and its idempotency receipt are
        // immutable and share a single transaction with both version counters.
        store.write_review_row(
            "INSERT INTO review_threads(project_id, thread_id, revision, updated, header)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(project_id, thread_id) DO UPDATE SET
               revision = excluded.revision, updated = excluded.updated, header = excluded.header",
            params![
                id,
                thread.id,
                thread.anchor.input.revision,
                self.version,
                header
            ],
        )?;
        store.write_review_row(
            "INSERT INTO review_events(project_id, version, thread_id, request_id, digest, event)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, self.version, thread.id, request_id, digest, event],
        )?;
        store.write_review_row(
            "INSERT INTO review_state(project_id, version, threads, bytes) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(project_id) DO UPDATE SET
               version = excluded.version, threads = excluded.threads, bytes = excluded.bytes",
            params![id, self.version, self.threads, self.bytes],
        )?;
        Ok(header_bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn existing_comment_receipts_keep_their_exact_digest_input() {
        let request = Request::parse(
            "reviewCreate",
            json!({
                "id":"p","requestId":"c013f435-580a-4950-b470-1cd4384c631e",
                "author":"Lee","priority":"normal","body":"Try again",
                "anchor":{"revision":7,"sceneId":"s","kind":"block","targetId":"l"}
            }),
        )
        .unwrap();
        let legacy = concat!(
            r#"{"id":"p","requestId":"c013f435-580a-4950-b470-1cd4384c631e","author":"Lee","#,
            r#""authorId":null,"action":"create","anchor":{"revision":7,"sceneId":"s","#,
            r#""kind":"block","targetId":"l"},"body":"Try again","assignee":"","priority":"normal"}"#,
        );
        assert_eq!(serde_json::to_string(&request).unwrap(), legacy);
    }
}
