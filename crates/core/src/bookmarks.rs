//! A private, ordered collection per project and authenticated principal.
//! Its version advances independently of script saves, including on clear.
use crate::{
    Caller,
    Error::{BookmarkConflict, Conflict, Corrupt, Invalid, NotFound},
    Result, Store,
    model::{OutlineItem, Project, check_id},
    parse,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

const MAX_FOLDERS: usize = 128;
const MAX_ITEMS: usize = 1_000;
const MAX_BYTES: usize = 2 * 1024 * 1024;

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS bookmarks (
            project_id TEXT NOT NULL REFERENCES projects(id),
            owner TEXT NOT NULL,
            version INTEGER NOT NULL,
            collection TEXT NOT NULL,
            PRIMARY KEY (project_id,owner)
        ) WITHOUT ROWID;",
    )?;
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Folder {
    id: String,
    name: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Scene,
    Block,
    Choice,
    Character,
    Location,
    Storyline,
    Beat,
    Objective,
    Stage,
    Event,
    Variable,
    Entry,
    Asset,
    Relationship,
    Turn,
    Group,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Item {
    id: String,
    kind: Kind,
    target_id: String,
    folder_id: String,
    label: String,
    note: String,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct Collection {
    folders: Vec<Folder>,
    items: Vec<Item>,
}

impl Collection {
    fn validate(&mut self) -> Result<()> {
        if self.folders.len() > MAX_FOLDERS || self.items.len() > MAX_ITEMS {
            return Err(Invalid("Expected at most 128 folders and 1,000 bookmarks"));
        }
        let mut ids = HashSet::new();
        let mut names = HashSet::new();
        for folder in &mut self.folders {
            check_id(&mut ids, &folder.id)?;
            let name = folder.name.trim();
            if name.is_empty()
                || name.chars().count() > 64
                || folder.name.contains(char::is_control)
            {
                return Err(Invalid(
                    "A bookmark folder needs 1–64 characters on one line",
                ));
            }
            if !names.insert(name.to_lowercase()) {
                return Err(Invalid("Duplicate bookmark folder name"));
            }
            folder.name = name.to_owned();
        }
        let folders = ids.clone();
        let mut targets = HashSet::new();
        for item in &mut self.items {
            check_id(&mut ids, &item.id)?;
            if !item.folder_id.is_empty() && !folders.contains(item.folder_id.as_str()) {
                return Err(Invalid("Unknown bookmark folder"));
            }
            if !targets.insert((item.kind, &item.target_id)) {
                return Err(Invalid("Duplicate bookmark target"));
            }
            if item.label.trim().chars().count() > 128 || item.label.contains(char::is_control) {
                return Err(Invalid(
                    "A bookmark label accepts up to 128 characters on one line",
                ));
            }
            item.label = item.label.trim().to_owned();
            if item.note.chars().count() > 4_096
                || item
                    .note
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
            {
                return Err(Invalid(
                    "Invalid bookmark note or more than 4,096 characters",
                ));
            }
        }
        Ok(())
    }

    fn response(&self, revision: i64, version: i64) -> Value {
        json!({"revision":revision, "version":version, "folders":self.folders, "items":self.items})
    }

    // Unchanged anchors remain editable after deletion. A new anchor must
    // resolve in the saved project, even when replacing a dangling one.
    fn added<'a>(&'a self, old: &Self) -> HashSet<(Kind, &'a str)> {
        let previous: HashSet<_> = old
            .items
            .iter()
            .map(|item| (&item.id, item.kind, &item.target_id))
            .collect();
        self.items
            .iter()
            .filter(|item| !previous.contains(&(&item.id, item.kind, &item.target_id)))
            .map(|item| (item.kind, item.target_id.as_str()))
            .collect()
    }
}

fn resolve_groups<'a>(items: &'a [OutlineItem], pending: &mut HashSet<(Kind, &'a str)>) {
    for item in items {
        if let OutlineItem::Group { id, children, .. } = item {
            pending.remove(&(Kind::Group, id));
            resolve_groups(children, pending);
        }
    }
}

// Keep only the requested keys in memory. A block or choice can move to a
// different scene, so its containing scene is never part of its identity.
fn resolve<'a>(p: &'a Project, mut pending: HashSet<(Kind, &'a str)>) -> Result<()> {
    for scene in &p.scenes {
        pending.remove(&(Kind::Scene, &scene.id));
        for line in &scene.blocks {
            pending.remove(&(Kind::Block, &line.id));
        }
        for choice in &scene.choices {
            pending.remove(&(Kind::Choice, &choice.id));
        }
    }
    if let Some(tree) = &p.outline {
        resolve_groups(tree, &mut pending);
    }
    for character in &p.characters {
        pending.remove(&(Kind::Character, &character.id));
    }
    for location in p.locations.iter().flatten() {
        pending.remove(&(Kind::Location, &location.id));
    }
    for storyline in p.storylines.iter().flatten() {
        pending.remove(&(Kind::Storyline, &storyline.id));
        for beat in &storyline.beats {
            pending.remove(&(Kind::Beat, &beat.id));
        }
    }
    for objective in p.objectives.iter().flatten() {
        pending.remove(&(Kind::Objective, &objective.id));
        for stage in &objective.stages {
            pending.remove(&(Kind::Stage, &stage.id));
        }
    }
    for event in p.events.iter().flatten() {
        pending.remove(&(Kind::Event, &event.id));
    }
    for variable in p.variables.iter().flatten() {
        pending.remove(&(Kind::Variable, &variable.id));
    }
    if let Some(world) = &p.world {
        for entry in &world.entries {
            pending.remove(&(Kind::Entry, &entry.id));
        }
    }
    for asset in p.assets.iter().flatten() {
        pending.remove(&(Kind::Asset, &asset.id));
    }
    for relationship in p.relationships.iter().flatten() {
        pending.remove(&(Kind::Relationship, &relationship.id));
        for turn in relationship.turns.iter().flatten() {
            pending.remove(&(Kind::Turn, &turn.id));
        }
    }
    if !pending.is_empty() {
        return Err(Invalid("Unknown bookmark target"));
    }
    Ok(())
}

impl Store {
    pub(super) fn bookmarks(
        &self,
        action: &str,
        mut payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let fields = payload
            .as_object_mut()
            .ok_or(Invalid("Expected a bookmark request"))?;
        let Some(Value::String(id)) = fields.remove("id") else {
            return Err(Invalid("Missing project ID"));
        };
        let (owner, _) = caller.principal();
        let (revision, version, data): (i64, i64, Option<String>) = self
            .0
            .query_row(
                "SELECT p.revision,COALESCE(b.version,0),b.collection FROM projects p
                 LEFT JOIN bookmarks b ON p.id=b.project_id AND b.owner=?2
                 WHERE p.id=?1 AND p.archived=0",
                params![id, owner],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?
            .ok_or(NotFound)?;
        let current = if let Some(data) = data {
            if version < 1 || data.len() > MAX_BYTES {
                return Err(Corrupt);
            }
            let mut current: Collection = serde_json::from_str(&data).map_err(|_| Corrupt)?;
            current.validate().map_err(|_| Corrupt)?;
            current
        } else {
            Collection::default()
        };
        if action == "bookmarkList" {
            if !fields.is_empty() {
                return Err(Invalid("Unexpected bookmark list parameters"));
            }
            return Ok(current.response(revision, version));
        }
        let expected = fields
            .remove("revision")
            .and_then(|v| v.as_i64())
            .filter(|n| *n > 0)
            .ok_or(Invalid("Expected a saved revision"))?;
        let base = fields
            .remove("version")
            .and_then(|v| v.as_i64())
            .filter(|n| (0..i64::MAX).contains(n))
            .ok_or(Invalid("Expected a bookmark version"))?;
        // Serde also accepts positional arrays for structs; require the
        // named shape at the API boundary before allocating nested records.
        for (key, limit) in [("folders", MAX_FOLDERS), ("items", MAX_ITEMS)] {
            if !fields
                .get(key)
                .and_then(Value::as_array)
                .is_some_and(|rows| rows.len() <= limit && rows.iter().all(Value::is_object))
            {
                return Err(Invalid("Invalid bookmark list or too many records"));
            }
        }
        let mut next: Collection = parse(payload)?;
        if revision != expected {
            return Err(Conflict);
        }
        if version != base {
            return Err(BookmarkConflict);
        }
        next.validate()?;
        let data = serde_json::to_string(&next).map_err(|_| Invalid("Cannot encode bookmarks"))?;
        if data.len() > MAX_BYTES {
            return Err(Invalid("Bookmarks exceed 2 MiB"));
        }
        let pending = next.added(&current);
        if !pending.is_empty() {
            resolve(&self.snapshot(&id, None, true)?, pending)?;
        }
        // Authorization, both version checks and this write are protected by
        // the command's IMMEDIATE transaction, including across connections.
        self.0.execute(
            "INSERT INTO bookmarks(project_id,owner,version,collection) VALUES (?1,?2,?3,?4)
             ON CONFLICT(project_id,owner) DO UPDATE SET
               version=excluded.version,collection=excluded.collection",
            params![id, owner, version + 1, data],
        )?;
        Ok(next.response(revision, version + 1))
    }
}
