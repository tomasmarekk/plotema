//! The production schedule lives alongside the script. Scene status and size
//! always come from the manuscript. Clearing a brief retains its version so a
//! second editor with an older copy cannot accidentally restore it.
mod deadlines;
mod inbox;
mod pages;
mod reservations;
use crate::{
    Caller,
    Error::{Conflict, Invalid},
    Result, Store,
    model::{MAX_SCENES, check_id, valid_id},
    parse,
    writing_targets::date,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

pub(super) fn init(db: &Connection) -> Result<()> {
    reservations::init(db)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS scene_assignments (
        project_id TEXT NOT NULL REFERENCES projects(id),
        scene_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        writer TEXT NOT NULL,
        deadline TEXT NOT NULL,
        urgent INTEGER NOT NULL,
        brief TEXT NOT NULL,
        author TEXT NOT NULL,
        PRIMARY KEY(project_id, scene_id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS assignment_history (
        project_id TEXT NOT NULL REFERENCES projects(id),
        scene_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        writer TEXT NOT NULL,
        deadline TEXT NOT NULL,
        urgent INTEGER NOT NULL,
        brief TEXT NOT NULL,
        author TEXT NOT NULL,
        changed_at INTEGER,
        script_revision INTEGER,
        PRIMARY KEY (project_id, scene_id, version)
    ) WITHOUT ROWID;",
    )?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    edit: Option<Edit>,
    view: Option<pages::View>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    id: String,
    version: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    scenes: Vec<Target>,
    plan: Option<deadlines::Plan>,
    writer: Option<String>,
    deadline: Option<String>,
    urgent: Option<bool>,
    brief: Option<String>,
}

impl Edit {
    fn validate(&self, preview: bool) -> Result<()> {
        let has_fields = self.writer.is_some()
            || self.deadline.is_some()
            || self.urgent.is_some()
            || self.brief.is_some();
        if let Some(plan) = &self.plan {
            plan.validate(preview)?;
        } else if preview {
            return Err(Invalid("Expected a deadline plan"));
        }
        if self.scenes.is_empty()
            || self.scenes.len() > MAX_SCENES
            || has_fields == self.plan.is_some()
            || self
                .writer
                .as_ref()
                .is_some_and(|s| s.chars().count() > 80 || s.contains(char::is_control))
            || self
                .deadline
                .as_ref()
                .is_some_and(|s| !s.is_empty() && !date(s))
            || self.brief.as_ref().is_some_and(|s| {
                s.chars().count() > 1000
                    || s.chars()
                        .any(|c| c.is_control() && !matches!(c, '\n' | '\t' | '\r'))
            })
        {
            return Err(Invalid("Invalid scene assignment"));
        }
        let mut ids = HashSet::new();
        for target in &self.scenes {
            check_id(&mut ids, &target.id)?;
            if target.version < 0 {
                return Err(Invalid("Invalid assignment version"));
            }
        }
        Ok(())
    }
}

#[derive(Default, Serialize)]
struct Assignment {
    version: i64,
    writer: String,
    deadline: String,
    urgent: bool,
    brief: String,
    author: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BriefRequest {
    id: String,
    scene_id: String,
    revision: i64,
    known_version: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HistoryRequest {
    id: String,
    scene_id: String,
    revision: i64,
    version: i64,
    before: Option<i64>,
}

impl Assignment {
    fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            version: row.get("version")?,
            writer: row.get("writer")?,
            deadline: row.get("deadline")?,
            urgent: row.get("urgent")?,
            brief: row.get("brief")?,
            author: row.get("author")?,
        })
    }
}

impl Store {
    fn require_active_scene(&self, id: &str, scene: &str, revision: i64) -> Result<()> {
        if self.paged_schedule(id, revision)? {
            return self.active_assignment_target(id, scene);
        }
        let head = self.active_snapshot(id, false)?;
        if head.revision != revision {
            return Err(Conflict);
        }
        if !head.scenes.iter().any(|s| s.id == scene && !s.omitted) {
            return Err(Invalid("Assignment requires an active scene"));
        }
        Ok(())
    }

    // Most checks do not need to decode a manuscript or fetch the other
    // writers' briefs. Verify membership before returning any scene content.
    pub(super) fn scene_brief(&self, payload: Value) -> Result<Value> {
        if !payload.is_object() {
            return Err(Invalid("Expected scene brief request"));
        }
        let BriefRequest {
            id,
            scene_id,
            revision,
            known_version,
        } = parse(payload)?;
        valid_id(&scene_id)?;
        if known_version.is_some_and(|v| v < 0) {
            return Err(Invalid("Invalid assignment version"));
        }
        let (head, entry) = self
            .0
            .query_row(
                "SELECT p.revision,a.version,a.writer,a.deadline,a.urgent,a.brief,a.author
             FROM projects p LEFT JOIN scene_assignments a ON a.project_id=p.id AND a.scene_id=?2
             WHERE p.id=?1 AND p.archived=0",
                params![id, scene_id],
                |row| {
                    let version: Option<i64> = row.get("version")?;
                    Ok((
                        row.get::<_, i64>(0)?,
                        version.map(|_| Assignment::read(row)).transpose()?,
                    ))
                },
            )
            .optional()?
            .ok_or(crate::Error::NotFound)?;
        if revision != head {
            return Err(Conflict);
        }
        if known_version == Some(entry.as_ref().map_or(0, |r| r.version)) {
            return Ok(json!({"unchanged":true}));
        }
        if entry.is_some() {
            self.require_active_scene(&id, &scene_id, revision)?;
        }
        Ok(json!({"assignment":entry}))
    }

    pub(super) fn assignment_history(&self, payload: Value) -> Result<Value> {
        const PAGE: usize = 12;
        if !payload.is_object() {
            return Err(Invalid("Expected assignment history request"));
        }
        let HistoryRequest {
            id,
            scene_id,
            revision,
            version,
            before,
        } = parse(payload)?;
        valid_id(&scene_id)?;
        let before = before.unwrap_or(version);
        if version < 1 || before < 1 || before > version {
            return Err(Invalid("Invalid assignment history cursor"));
        }
        self.require_active_scene(&id, &scene_id, revision)?;
        let current = self
            .0
            .query_row(
                "SELECT version FROM scene_assignments WHERE project_id=?1 AND scene_id=?2",
                params![id, scene_id],
                |row| row.get::<_, i64>(0),
            )
            .optional()?;
        if current != Some(version) {
            return Err(Conflict);
        }
        let mut query = self.0.prepare(
            "SELECT version,writer,deadline,urgent,brief,author,changed_at,script_revision
             FROM assignment_history WHERE project_id=?1 AND scene_id=?2 AND version<?3
             ORDER BY version DESC LIMIT ?4",
        )?;
        let mut entries = query
            .query_map(params![id, scene_id, before, PAGE as i64 + 1], |row| {
                let mut value = json!(Assignment::read(row)?);
                value["changedAt"] = json!(row.get::<_, Option<i64>>(6)?);
                value["revision"] = json!(row.get::<_, Option<i64>>(7)?);
                Ok(value)
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let more = entries.len() > PAGE;
        entries.truncate(PAGE);
        Ok(json!({"entries":entries,"more":more}))
    }
}

impl Store {
    pub(super) fn assignments(
        &self,
        action: &str,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        if !payload.is_object() {
            return Err(Invalid("Expected assignment request"));
        }
        let Request {
            id,
            revision,
            edit,
            view,
        } = parse(payload)?;
        let preview = action == "planDeadlines";
        if (action == "sceneAssignments") != edit.is_none() {
            return Err(Invalid("Expected scene assignments"));
        }
        if let Some(change) = &edit {
            change.validate(preview)?;
        }
        let paged = self.paged_schedule(&id, revision)?;
        if let Some(view) = view {
            if !paged || edit.is_some() {
                return Err(Invalid("Expected a paged schedule read"));
            }
            return self.assignment_page(&id, revision, view, caller);
        }
        // Keep removed scenes' assignments for a future restore. A paged
        // batch only needs the selected rows and returns those entries.
        let mut entries = HashMap::new();
        let project = if paged {
            let change = edit.as_ref().ok_or(Invalid("Expected a schedule page"))?;
            if change.plan.is_some() {
                return Err(Invalid("Expected assignment fields"));
            }
            let mut read = self.0.prepare_cached(
                "SELECT version,writer,deadline,urgent,brief,author FROM scene_assignments
                 WHERE project_id=?1 AND scene_id=?2",
            )?;
            for target in &change.scenes {
                self.active_assignment_target(&id, &target.id)?;
                if let Some(row) = read
                    .query_row(params![id, target.id], Assignment::read)
                    .optional()?
                {
                    entries.insert(target.id.clone(), row);
                }
            }
            None
        } else {
            let project = self.active_snapshot(&id, false)?;
            let active: HashSet<_> = project
                .scenes
                .iter()
                .filter(|s| !s.omitted)
                .map(|s| s.id.as_str())
                .collect();
            if let Some(change) = &edit {
                for target in &change.scenes {
                    if !active.contains(target.id.as_str()) {
                        return Err(Invalid("Assignment requires an active scene"));
                    }
                }
            }
            let mut query = self.0.prepare(
                "SELECT scene_id,version,writer,deadline,urgent,brief,author
                FROM scene_assignments WHERE project_id=?1",
            )?;
            let mut rows = query.query([&id])?;
            while let Some(row) = rows.next()? {
                let scene: String = row.get(0)?;
                if active.contains(scene.as_str()) {
                    entries.insert(scene, Assignment::read(row)?);
                }
            }
            Some(project)
        };
        if let Some(change) = edit {
            // The command runs inside one immediate transaction. Only compare
            // selected versions so separate writers can schedule different scenes.
            for target in &change.scenes {
                if entries.get(&target.id).map_or(0, |row| row.version) != target.version {
                    return Err(Conflict);
                }
            }
            let deadlines = if let Some(plan) = &change.plan {
                let proposed = plan.schedule(
                    project.as_ref().ok_or(Invalid("Expected a full project"))?,
                    &entries,
                    &change.scenes,
                )?;
                if preview {
                    return Ok(json!({"deadlines":proposed}));
                }
                proposed
            } else {
                HashMap::new()
            };
            let mut write = self.0.prepare(
                "INSERT INTO scene_assignments
                (project_id,scene_id,version,writer,deadline,urgent,brief,author)
                VALUES (?1,?2,?3,?4,?5,?6,?7,?8)
                ON CONFLICT(project_id,scene_id) DO UPDATE SET version=excluded.version,
                writer=excluded.writer,deadline=excluded.deadline,urgent=excluded.urgent,
                brief=excluded.brief,author=excluded.author",
            )?;
            // Preserve a current row from a pre-history workspace on its
            // first actual change. Its time and script revision are unknown.
            let mut preserve = self.0.prepare(
                "INSERT INTO assignment_history
                 SELECT project_id,scene_id,version,writer,deadline,urgent,brief,author,NULL,NULL
                 FROM scene_assignments WHERE project_id=?1 AND scene_id=?2
                 ON CONFLICT(project_id,scene_id,version) DO NOTHING",
            )?;
            let mut record = self.0.prepare(
                "INSERT INTO assignment_history
                 SELECT project_id,scene_id,version,writer,deadline,urgent,brief,author,
                 CAST(unixepoch('subsec')*1000 AS INTEGER),?3
                 FROM scene_assignments WHERE project_id=?1 AND scene_id=?2",
            )?;
            let (_, author) = caller.principal();
            for target in change.scenes {
                let entry = entries.entry(target.id.clone()).or_default();
                let writer = change
                    .writer
                    .as_deref()
                    .map(str::trim)
                    .unwrap_or(&entry.writer);
                let deadline = deadlines
                    .get(&target.id)
                    .or(change.deadline.as_ref())
                    .unwrap_or(&entry.deadline)
                    .as_str();
                let urgent = change.urgent.unwrap_or(entry.urgent);
                let brief = change
                    .brief
                    .as_deref()
                    .map(str::trim)
                    .unwrap_or(&entry.brief);
                if entry.writer == writer
                    && entry.deadline == deadline
                    && entry.urgent == urgent
                    && entry.brief == brief
                {
                    continue;
                }
                let next = Assignment {
                    version: entry.version.checked_add(1).ok_or(Conflict)?,
                    writer: writer.to_owned(),
                    deadline: deadline.to_owned(),
                    urgent,
                    brief: brief.to_owned(),
                    author: author.to_owned(),
                };
                if entry.version > 0 {
                    preserve.execute(params![id, target.id])?;
                }
                write.execute(params![
                    id,
                    target.id,
                    next.version,
                    next.writer,
                    next.deadline,
                    next.urgent,
                    next.brief,
                    next.author
                ])?;
                record.execute(params![id, target.id, revision])?;
                *entry = next;
            }
        }
        entries.retain(|_, r| r.version != 0);
        Ok(json!({"revision":revision,"entries":entries}))
    }
}
