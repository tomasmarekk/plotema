//! Personal templates belong to an authenticated workspace principal. Extracting
//! a project is a separate, project-authorized read of its current saved head.
use super::{Options, build, decode, extract, import, validate};
use crate::{
    Caller,
    Error::{Conflict, Corrupt, Invalid, NotFound},
    Result, Store,
    model::Scene,
    parse, scene_insert,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json, value::RawValue};
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

const LIMIT: i64 = 64;

// Keep only the selected source fields while visiting immutable scene records.
// A label in the playback index is only a preview, limited to 120 characters.
pub(crate) struct Projection {
    pub storylines: bool,
    pub links: bool,
    labels: bool,
    remaining: usize,
    bytes: usize,
}

impl Projection {
    pub(crate) fn choices(&mut self, scene: &mut Scene, raw: &RawValue) -> Result<()> {
        #[derive(Deserialize)]
        struct Link<'a> {
            target: String,
            #[serde(borrow)]
            label: &'a RawValue,
        }
        let links: Vec<Link> = serde_json::from_str(raw.get()).map_err(|_| Corrupt)?;
        self.remaining = self
            .remaining
            .checked_sub(links.len())
            .ok_or(Invalid("Too many template choices"))?;
        for link in links {
            let mut choice = scene_insert::continuation(String::new(), link.target);
            if self.labels {
                choice.label = serde_json::from_str(link.label.get()).map_err(|_| Corrupt)?;
                self.bytes = self
                    .bytes
                    .checked_sub(choice.label.len())
                    .ok_or(Invalid(super::TOO_LARGE))?;
            }
            scene.choices.push(choice);
        }
        Ok(())
    }
}

pub(crate) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS project_templates (
            owner TEXT NOT NULL,
            id TEXT NOT NULL,
            version INTEGER NOT NULL CHECK (version > 0),
            updated_at INTEGER NOT NULL,
            name TEXT NOT NULL,
            name_key TEXT NOT NULL,
            description TEXT NOT NULL,
            document TEXT NOT NULL,
            PRIMARY KEY (owner, id),
            UNIQUE (owner, name_key)
         ) WITHOUT ROWID;",
    )?;
    Ok(())
}

// These actions cannot read any project. In particular, keep templateExtract
// out of this list so that it always goes through the project membership gate.
pub(crate) fn personal(action: &str) -> bool {
    matches!(
        action,
        "templateList"
            | "templateGet"
            | "templateSave"
            | "templateDelete"
            | "templateImport"
            | "templateBuild"
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Get {
    id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Existing {
    id: String,
    version: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Build {
    template: Value,
    title: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Import {
    text: String,
}

fn name_key(name: &str) -> String {
    name.trim().nfc().collect::<String>().to_lowercase()
}

fn list(db: &Connection, owner: &str) -> Result<Value> {
    let mut statement = db.prepare_cached(
        "SELECT id, version, updated_at, name, description FROM project_templates
         WHERE owner=?1 ORDER BY updated_at DESC, id",
    )?;
    let rows = statement.query_map([owner], |row| {
        Ok(json!({
            "id":row.get::<_, String>(0)?, "version":row.get::<_, i64>(1)?,
            "updatedAt":row.get::<_, i64>(2)?, "name":row.get::<_, String>(3)?,
            "description":row.get::<_, String>(4)?,
        }))
    })?;
    Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
}

fn get(db: &Connection, owner: &str, id: &str) -> Result<Value> {
    let (version, updated_at, document): (i64, i64, String) = db
        .query_row(
            "SELECT version, updated_at, document FROM project_templates WHERE owner=?1 AND id=?2",
            params![owner, id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .ok_or(NotFound)?;
    let template = import(&document).map_err(|_| Corrupt)?;
    Ok(json!({"id":id, "version":version, "updatedAt":updated_at, "template":template}))
}

// Both mutations hold an immediate transaction from the command boundary.
// Check ownership before version so a foreign ID reveals no information.
fn check_version(db: &Connection, owner: &str, request: &Existing) -> Result<()> {
    if !(1..i64::MAX).contains(&request.version) {
        return Err(Invalid("Invalid template version"));
    }
    let actual: i64 = db
        .query_row(
            "SELECT version FROM project_templates WHERE owner=?1 AND id=?2",
            params![owner, request.id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or(NotFound)?;
    if actual != request.version {
        return Err(Conflict);
    }
    Ok(())
}

fn save(db: &Connection, owner: &str, mut payload: Value) -> Result<Value> {
    let fields = payload
        .as_object_mut()
        .ok_or(Invalid("Expected a template request"))?;
    let template = decode(
        fields
            .remove("template")
            .ok_or(Invalid("Missing template"))?,
    )?;
    // Missing both fields creates a new entry. Nulls and half-specified edits
    // must not accidentally create a second record.
    let (id, version) = if fields.is_empty() {
        (Uuid::new_v4().to_string(), 1)
    } else {
        let existing: Existing = parse(payload)?;
        check_version(db, owner, &existing)?;
        (existing.id, existing.version + 1)
    };
    validate(&template)?;
    let key = name_key(&template.name);
    // A strict per-library timestamp order also separates writes in one millisecond.
    let (count, updated_at): (i64, i64) = db.query_row(
        "SELECT count(*), max(CAST(unixepoch('subsec') * 1000 AS INTEGER), COALESCE(max(updated_at)+1,0))
         FROM project_templates WHERE owner=?1",
        [owner],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if version == 1 && count >= LIMIT {
        return Err(Invalid("Too many personal templates"));
    }
    if db
        .prepare_cached(
            "SELECT 1 FROM project_templates WHERE owner=?1 AND name_key=?2 AND id<>?3",
        )?
        .exists(params![owner, key, id])?
    {
        return Err(Invalid("A template with this name already exists"));
    }
    let document = serde_json::to_string(&template).map_err(|_| Invalid("Invalid template"))?;
    let sql = if version == 1 {
        "INSERT INTO project_templates (owner,id,version,updated_at,name,name_key,description,document)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8)"
    } else {
        "UPDATE project_templates SET version=?3,updated_at=?4,name=?5,name_key=?6,description=?7,document=?8
         WHERE owner=?1 AND id=?2 AND version=?3-1"
    };
    if db.execute(
        sql,
        params![
            owner,
            id,
            version,
            updated_at,
            template.name,
            key,
            template.description,
            document
        ],
    )? != 1
    {
        return Err(Conflict);
    }
    Ok(json!({"id":id,"version":version,"updatedAt":updated_at,"template":template}))
}

impl Store {
    pub(crate) fn project_template(
        &self,
        action: &str,
        mut payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let fields = payload
            .as_object_mut()
            .ok_or(Invalid("Expected a template request"))?;
        let db = &self.0;
        let (owner, _) = caller.principal();
        match action {
            "templateList" if fields.is_empty() => list(db, &owner),
            "templateGet" => {
                let Get { id } = parse(payload)?;
                get(db, &owner, &id)
            }
            "templateSave" => save(db, &owner, payload),
            "templateDelete" => {
                let request: Existing = parse(payload)?;
                check_version(db, &owner, &request)?;
                db.execute(
                    "DELETE FROM project_templates WHERE owner=?1 AND id=?2 AND version=?3",
                    params![owner, request.id, request.version],
                )?;
                Ok(json!({}))
            }
            "templateBuild" => {
                let Build { template, title } = parse(payload)?;
                Ok(json!(build(decode(template)?, title)?))
            }
            "templateImport" => {
                let Import { text } = parse(payload)?;
                Ok(json!(import(&text)?))
            }
            "templateExtract" => {
                let Some(Value::String(id)) = fields.remove("id") else {
                    return Err(Invalid("Missing source project ID"));
                };
                let revision = fields
                    .remove("revision")
                    .and_then(|v| v.as_i64())
                    .filter(|&n| n > 0)
                    .ok_or(Invalid("Expected a saved revision"))?;
                let options: Options = parse(payload)?;
                let outline = options.outline.then_some(Projection {
                    storylines: options.storylines,
                    links: options.links,
                    labels: options.labels,
                    remaining: super::MAX_LINKS,
                    bytes: super::LIMIT,
                });
                let project = self.template_source(&id, revision, outline)?;
                Ok(json!(extract(&project, options)?))
            }
            _ => Err(Invalid("Invalid template request")),
        }
    }
}
