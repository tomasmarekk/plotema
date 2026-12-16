//! The production schedule lives alongside the script. Scene status and size
//! always come from the manuscript. Clearing a brief retains its version so a
//! second editor with an older copy cannot accidentally restore it.
use crate::{
    Caller,
    Error::{Conflict, Invalid},
    Result, Store,
    model::{MAX_SCENES, check_id},
    parse,
    writing_targets::date,
};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

pub(super) fn init(db: &Connection) -> Result<()> {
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
    writer: Option<String>,
    deadline: Option<String>,
    urgent: Option<bool>,
    brief: Option<String>,
}

impl Edit {
    fn validate(&self) -> Result<()> {
        if self.scenes.is_empty()
            || self.scenes.len() > MAX_SCENES
            || (self.writer.is_none()
                && self.deadline.is_none()
                && self.urgent.is_none()
                && self.brief.is_none())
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
        let Request { id, revision, edit } = parse(payload)?;
        if (action == "assignScenes") != edit.is_some() {
            return Err(Invalid("Expected scene assignments"));
        }
        if let Some(change) = &edit {
            change.validate()?;
        }
        let project = self.active_snapshot(&id, false)?;
        if project.revision != revision {
            return Err(Conflict);
        }
        // A removed or omitted scene can return through undo or restoration.
        // Keep its last assignment in storage but leave it off the active list.
        let active: HashSet<_> = project
            .scenes
            .iter()
            .filter(|s| !s.omitted)
            .map(|s| s.id.as_str())
            .collect();
        let mut entries = HashMap::new();
        {
            let mut query = self.0.prepare(
                "SELECT scene_id,version,writer,deadline,urgent,brief,author
                FROM scene_assignments WHERE project_id=?1",
            )?;
            let mut rows = query.query([&id])?;
            while let Some(row) = rows.next()? {
                let scene: String = row.get(0)?;
                if active.contains(scene.as_str()) {
                    entries.insert(
                        scene,
                        Assignment {
                            version: row.get(1)?,
                            writer: row.get(2)?,
                            deadline: row.get(3)?,
                            urgent: row.get(4)?,
                            brief: row.get(5)?,
                            author: row.get(6)?,
                        },
                    );
                }
            }
        }
        if let Some(change) = edit {
            // The command runs inside one immediate transaction. Only compare
            // selected versions so separate writers can schedule different scenes.
            for target in &change.scenes {
                if !active.contains(target.id.as_str()) {
                    return Err(Invalid("Assignment requires an active scene"));
                }
                if entries.get(&target.id).map_or(0, |row| row.version) != target.version {
                    return Err(Conflict);
                }
            }
            let mut write = self.0.prepare(
                "INSERT INTO scene_assignments
                (project_id,scene_id,version,writer,deadline,urgent,brief,author)
                VALUES (?1,?2,?3,?4,?5,?6,?7,?8)
                ON CONFLICT(project_id,scene_id) DO UPDATE SET version=excluded.version,
                writer=excluded.writer,deadline=excluded.deadline,urgent=excluded.urgent,
                brief=excluded.brief,author=excluded.author",
            )?;
            let (_, author) = caller.principal();
            for target in change.scenes {
                let entry = entries.entry(target.id.clone()).or_default();
                let writer = change
                    .writer
                    .as_deref()
                    .map(str::trim)
                    .unwrap_or(&entry.writer);
                let deadline = change.deadline.as_deref().unwrap_or(&entry.deadline);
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
                *entry = next;
            }
        }
        entries.retain(|_, r| r.version != 0);
        Ok(json!({"revision":revision,"entries":entries}))
    }
}
