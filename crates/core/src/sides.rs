//! Actor sides reference the saved screenplay. Workspace drafts never become
//! part of the project, a review payload or its exports.
mod source;

use crate::{
    Error::{Conflict, Corrupt, Invalid, NotFound},
    Result, Store,
    model::Project,
    pagination, parse, pdf,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashMap, ops::Range};
use uuid::Uuid;

const MAX_EXCERPTS: usize = 200;
const MAX_BLOCKS: usize = 20_000;
const MAX_DRAFTS: i64 = 256;
const MAX_PLAN: usize = 1024 * 1024;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Plan {
    pub(crate) character_id: String,
    pub(crate) title: String,
    pub(crate) role: String,
    pub(crate) recipient: String,
    pub(crate) paper: String,
    pub(crate) include_headings: bool,
    pub(crate) reveal_cast: bool,
    pub(crate) highlight: bool,
    pub(crate) excerpts: Vec<Excerpt>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Excerpt {
    pub(crate) scene_id: String,
    pub(crate) first_id: String,
    pub(crate) last_id: String,
    pub(crate) direction: String,
}

fn single_line(text: &str, limit: usize) -> bool {
    text.len() <= limit
        && !text.contains(|c: char| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
}

/// Keep the operator's ordering. Only the overlap check uses script order.
pub(crate) fn ranges(project: &Project, plan: &Plan) -> Result<Vec<(usize, Range<usize>)>> {
    if plan.title.trim().is_empty()
        || plan.role.trim().is_empty()
        || !single_line(&plan.title, 64)
        || !single_line(&plan.role, 64)
        || !single_line(&plan.recipient, 96)
        || !matches!(plan.paper.as_str(), "a4" | "letter")
        || !(1..=MAX_EXCERPTS).contains(&plan.excerpts.len())
        || !project.characters.iter().any(|c| c.id == plan.character_id)
    {
        return Err(Invalid("Invalid actor sides plan"));
    }

    // Index only requested endpoints, even for long, sparsely sampled scripts.
    let mut endpoints = HashMap::new();
    for excerpt in &plan.excerpts {
        if !single_line(&excerpt.direction, 400) {
            return Err(Invalid("Invalid excerpt direction"));
        }
        endpoints.insert(excerpt.first_id.as_str(), None);
        endpoints.insert(excerpt.last_id.as_str(), None);
    }
    for (scene_index, scene) in project
        .scenes
        .iter()
        .enumerate()
        .filter(|(_, s)| !s.omitted)
    {
        for (index, block) in scene.blocks.iter().enumerate() {
            if let Some(position) = endpoints.get_mut(block.id.as_str()) {
                *position = Some((scene_index, index));
            }
        }
    }
    let mut result = Vec::with_capacity(plan.excerpts.len());
    let mut total = 0;
    for excerpt in &plan.excerpts {
        let endpoint = |id: &str| {
            endpoints
                .get(id)
                .copied()
                .flatten()
                .ok_or(Invalid("Missing excerpt endpoint"))
        };
        let (scene, start) = endpoint(&excerpt.first_id)?;
        let (last_scene, last) = endpoint(&excerpt.last_id)?;
        if scene != last_scene || project.scenes[scene].id != excerpt.scene_id || start > last {
            return Err(Invalid("Invalid excerpt range"));
        }
        let range = start..last + 1;
        total += range.len();
        if total > MAX_BLOCKS {
            return Err(Invalid("Actor sides exceed 20,000 paragraphs"));
        }
        if project.scenes[scene].blocks[range.clone()]
            .iter()
            .all(|block| block.text.trim().is_empty())
        {
            return Err(Invalid(
                "Each excerpt needs at least one nonblank paragraph",
            ));
        }
        result.push((scene, range));
    }
    let mut sorted = result.clone();
    sorted.sort_unstable_by_key(|(scene, range)| (*scene, range.start));
    if sorted
        .windows(2)
        .any(|p| p[0].0 == p[1].0 && p[0].1.end > p[1].1.start)
    {
        return Err(Invalid("Excerpts may not overlap"));
    }
    Ok(result)
}

pub(super) fn init(db: &Connection) -> Result<()> {
    // Reserve the UUID even after deletion. A delayed create cannot revive
    // an old draft or give an earlier editor a matching version number.
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS sides_keys (
            project_id TEXT NOT NULL REFERENCES projects(id),
            draft_key TEXT NOT NULL,
            PRIMARY KEY (project_id, draft_key)
         ) WITHOUT ROWID;
         CREATE TABLE IF NOT EXISTS sides_drafts (
            project_id TEXT NOT NULL,
            draft_key TEXT NOT NULL,
            name TEXT NOT NULL,
            character_id TEXT NOT NULL,
            excerpt_count INTEGER NOT NULL,
            plan TEXT NOT NULL,
            revision INTEGER NOT NULL,
            version INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (project_id, draft_key),
            FOREIGN KEY (project_id, draft_key) REFERENCES sides_keys(project_id, draft_key),
            FOREIGN KEY (project_id, revision) REFERENCES revisions(id, revision)
         ) WITHOUT ROWID;",
    )?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Get {
    key: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Delete {
    key: String,
    version: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    key: String,
    version: i64,
    name: String,
    plan: Plan,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Render {
    plan: Plan,
}

fn draft_key(value: &str) -> Result<String> {
    Uuid::parse_str(value)
        .ok()
        .filter(|id| !id.is_nil() && value.len() == 36)
        .map(|id| id.to_string())
        .ok_or(Invalid("Invalid sides draft key"))
}

fn list(db: &Connection, id: &str) -> Result<Value> {
    let mut query = db.prepare_cached(
        "SELECT draft_key, name, character_id, excerpt_count, version, revision, updated_at
         FROM sides_drafts WHERE project_id=?1 ORDER BY updated_at DESC, draft_key",
    )?;
    let rows = query.query_map([id], |r| {
        Ok(json!({
            "key":r.get::<_, String>(0)?, "name":r.get::<_, String>(1)?,
            "characterId":r.get::<_, String>(2)?, "count":r.get::<_, i64>(3)?,
            "version":r.get::<_, i64>(4)?, "revision":r.get::<_, i64>(5)?,
            "updatedAt":r.get::<_, i64>(6)?,
        }))
    })?;
    Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
}

fn get(db: &Connection, id: &str, key: &str) -> Result<Value> {
    let (mut draft, text): (Value, String) = db
        .query_row(
            "SELECT name, version, revision, updated_at, plan
             FROM sides_drafts WHERE project_id=?1 AND draft_key=?2",
            params![id, key],
            |r| {
                Ok((
                    json!({
                        "key":key, "name":r.get::<_, String>(0)?, "version":r.get::<_, i64>(1)?,
                        "revision":r.get::<_, i64>(2)?, "updatedAt":r.get::<_, i64>(3)?,
                    }),
                    r.get(4)?,
                ))
            },
        )
        .optional()?
        .ok_or(NotFound)?;
    if text.len() > MAX_PLAN {
        return Err(Corrupt);
    }
    let plan: Plan = serde_json::from_str(&text).map_err(|_| Corrupt)?;
    draft["plan"] = json!(plan);
    Ok(draft)
}

fn save(db: &Connection, project: &Project, request: Save) -> Result<Value> {
    let id = &project.id;
    let key = draft_key(&request.key)?;
    let name = request.name.trim();
    if name.is_empty()
        || !single_line(&request.name, 96)
        || !(0..i64::MAX).contains(&request.version)
    {
        return Err(Invalid("Invalid sides draft name or version"));
    }
    if request.version == 0 {
        if db.execute(
            "INSERT INTO sides_keys(project_id,draft_key) VALUES (?1,?2) ON CONFLICT DO NOTHING",
            params![id, key],
        )? == 0
        {
            return Err(Conflict);
        }
        let count: i64 = db.query_row(
            "SELECT count(*) FROM sides_drafts WHERE project_id=?1",
            [id],
            |r| r.get(0),
        )?;
        if count >= MAX_DRAFTS {
            return Err(Invalid("Too many sides drafts"));
        }
    } else if !db
        .prepare_cached(
            "SELECT 1 FROM sides_drafts WHERE project_id=?1 AND draft_key=?2 AND version=?3",
        )?
        .exists(params![id, key, request.version])?
    {
        return Err(Conflict);
    }
    ranges(project, &request.plan)?;
    let text = serde_json::to_string(&request.plan).map_err(|_| Invalid("Invalid sides plan"))?;
    if text.len() > MAX_PLAN {
        return Err(Invalid("Sides draft exceeds 1 MiB"));
    }
    db.execute(
        "INSERT INTO sides_drafts
         (project_id,draft_key,name,character_id,excerpt_count,plan,revision,version,updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,CAST(unixepoch('subsec') * 1000 AS INTEGER))
         ON CONFLICT(project_id,draft_key) DO UPDATE SET
           name=excluded.name,character_id=excluded.character_id,excerpt_count=excluded.excerpt_count,
           plan=excluded.plan,revision=excluded.revision,version=excluded.version,updated_at=excluded.updated_at",
        params![
            id, key, name, request.plan.character_id, request.plan.excerpts.len() as i64,
            text, project.revision, request.version + 1
        ],
    )?;
    get(db, id, &key)
}

pub(super) fn handles(action: &str) -> bool {
    matches!(
        action,
        "sidesList"
            | "sidesCatalog"
            | "sidesSearch"
            | "sidesScene"
            | "sidesCompare"
            | "sidesGet"
            | "sidesSave"
            | "sidesDelete"
            | "sidesPreview"
            | "sidesPdf"
            | "sidesText"
    )
}

impl Store {
    pub(super) fn sides(&self, action: &str, mut payload: Value) -> Result<Value> {
        let fields = payload
            .as_object_mut()
            .ok_or(Invalid("Expected a sides request"))?;
        let Some(Value::String(id)) = fields.remove("id") else {
            return Err(Invalid("Missing project ID"));
        };
        let db = &self.0;
        // Even old drafts are inspectable. Only render or revise against an
        // explicitly supplied, current revision within this same transaction.
        let head: i64 = db
            .query_row(
                "SELECT revision FROM projects WHERE id=?1 AND archived=0",
                [&id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(NotFound)?;
        match action {
            "sidesCatalog" | "sidesSearch" | "sidesScene" | "sidesCompare" => {
                source::query(self, &id, head, action, payload)
            }
            "sidesList" if fields.is_empty() => list(db, &id),
            "sidesGet" => {
                let Get { key } = parse(payload)?;
                get(db, &id, &draft_key(&key)?)
            }
            "sidesDelete" => {
                let Delete { key, version } = parse(payload)?;
                if version < 1 {
                    return Err(Invalid("Expected a saved sides draft version"));
                }
                let changed = db.execute(
                    "DELETE FROM sides_drafts WHERE project_id=?1 AND draft_key=?2 AND version=?3",
                    params![id, draft_key(&key)?, version],
                )?;
                if changed == 0 {
                    return Err(Conflict);
                }
                Ok(json!({}))
            }
            "sidesSave" | "sidesPreview" | "sidesPdf" | "sidesText" => {
                let revision = fields
                    .remove("revision")
                    .and_then(|v| v.as_i64())
                    .ok_or(Invalid("Expected a project revision"))?;
                if revision != head {
                    return Err(Conflict);
                }
                let project = self.print_source(&id, None)?;
                if action == "sidesSave" {
                    return save(db, &project, parse(payload)?);
                }
                let Render { plan } = parse(payload)?;
                if action == "sidesText" {
                    return pagination::sides_text(&project, &plan).map(Value::String);
                }
                let layout = pagination::sides(&project, &plan)?;
                if action == "sidesPreview" {
                    Ok(json!(layout))
                } else {
                    pdf::sides(layout).map(Value::String)
                }
            }
            _ => Err(Invalid("Invalid sides request")),
        }
    }
}
