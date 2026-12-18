//! Source wording proposals belong to the workspace. Only adopting wording
//! creates a script revision, and that revision contains no proposal metadata.
mod apply;
mod library;
mod read;

use crate::{
    Caller,
    Error::{AlternateConflict, AlternateLimit, Conflict, Forbidden, Invalid, NotFound},
    Result, Store,
    model::check_id,
    parse,
    storage::{Commit, scenes::directory::SceneScope},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashSet;

pub(super) fn handles(action: &str) -> bool {
    matches!(
        action,
        "alternateIndex"
            | "alternatePage"
            | "alternateTargets"
            | "alternateSave"
            | "alternateDelete"
            | "alternatePrefer"
            | "alternateApply"
    )
}

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS alternates (
            project_id TEXT NOT NULL,
            alt_id TEXT NOT NULL,
            owner TEXT NOT NULL,
            author_kind TEXT NOT NULL,
            username TEXT,
            display_name TEXT,
            line_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            revision INTEGER NOT NULL,
            shared INTEGER NOT NULL,
            version INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            wording TEXT NOT NULL,
            note TEXT NOT NULL,
            base_text TEXT NOT NULL,
            PRIMARY KEY(project_id,alt_id),
            FOREIGN KEY(project_id,revision) REFERENCES revisions(id,revision)
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS alternate_owner ON alternates(project_id,owner,line_id);
        CREATE INDEX IF NOT EXISTS alternate_shared ON alternates(project_id,line_id) WHERE shared=1;
        CREATE INDEX IF NOT EXISTS alternate_line ON alternates(project_id,line_id,alt_id);
        CREATE TABLE IF NOT EXISTS alternate_pins (
            project_id TEXT NOT NULL,
            principal TEXT NOT NULL,
            line_id TEXT NOT NULL,
            alt_id TEXT NOT NULL,
            PRIMARY KEY(project_id,principal,line_id),
            FOREIGN KEY(project_id,alt_id) REFERENCES alternates(project_id,alt_id) ON DELETE CASCADE
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS alternate_pin_target ON alternate_pins(project_id,alt_id);
        CREATE TABLE IF NOT EXISTS alternate_emphasis (
            project_id TEXT NOT NULL,
            alt_id TEXT NOT NULL,
            spans TEXT NOT NULL,
            PRIMARY KEY(project_id,alt_id),
            FOREIGN KEY(project_id,alt_id) REFERENCES alternates(project_id,alt_id) ON DELETE CASCADE
        ) WITHOUT ROWID;
        CREATE TRIGGER IF NOT EXISTS clear_alternate_emphasis AFTER UPDATE OF wording ON alternates
        WHEN OLD.wording <> NEW.wording BEGIN
            DELETE FROM alternate_emphasis WHERE project_id=OLD.project_id AND alt_id=OLD.alt_id;
        END;
        CREATE TABLE IF NOT EXISTS alternate_versions (
            project_id TEXT NOT NULL REFERENCES projects(id),
            principal TEXT NOT NULL,
            version INTEGER NOT NULL,
            PRIMARY KEY(project_id,principal)
        ) WITHOUT ROWID;"
    )?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Save {
    revision: i64,
    scope: Option<SceneScope>,
    line_id: String,
    alt_id: Option<String>,
    version: Option<i64>,
    text: String,
    note: String,
    shared: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Pick {
    alt_id: String,
    version: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Apply {
    revision: i64,
    scope: Option<SceneScope>,
    picks: Vec<Pick>,
    #[serde(default)]
    paged: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Prefer {
    line_id: String,
    // Required: only an explicit null clears the user's selection.
    alt_id: Value,
    version: Option<i64>,
}

struct Library<'a> {
    db: &'a Connection,
    id: &'a str,
    owner: &'a str,
    head: i64,
    caller: Caller<'a>,
}

fn valid_id(id: &str) -> Result<()> {
    check_id(&mut HashSet::new(), id)
}

impl Store {
    pub(super) fn alternates(
        &self,
        action: &str,
        mut payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let Some(Value::String(id)) = payload.as_object_mut().and_then(|v| v.remove("id")) else {
            return Err(Invalid("Missing project ID"));
        };
        valid_id(&id)?;
        let head = self
            .0
            .query_row(
                "SELECT revision FROM projects WHERE id=?1 AND archived=0",
                [&id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or(NotFound)?;
        let (owner, _) = caller.principal();
        let library = Library {
            db: &self.0,
            id: &id,
            owner: &owner,
            head,
            caller,
        };
        match action {
            "alternateIndex" => library.index(parse(payload)?),
            "alternatePage" => library.page(parse(payload)?),
            "alternateTargets" => library.targets(self, parse(payload)?),
            "alternateSave" => {
                let input: Save = parse(payload)?;
                library.check_head(input.revision)?;
                library.save(self, input)
            }
            "alternatePrefer" => library.prefer(parse(payload)?),
            "alternateDelete" => library.delete(parse(payload)?),
            "alternateApply" => {
                let Apply {
                    revision,
                    picks,
                    scope,
                    paged,
                } = parse(payload)?;
                library.check_head(revision)?;
                if paged {
                    if scope.is_some() {
                        return Err(Invalid("Conflicting wording scopes"));
                    }
                    return library.apply_paged(self, picks);
                }
                if let Some(scope) = scope {
                    return scope.apply(self, &id, revision, caller, |scene| {
                        library.apply(std::slice::from_mut(scene), picks)
                    });
                }
                let mut project = self.snapshot(&id, None, true)?;
                library.apply(&mut project.scenes, picks)?;
                project.validate()?;
                self.write(project, Commit::Save, caller)
            }
            _ => Err(Invalid("Invalid alternatives request")),
        }
    }
}

impl Library<'_> {
    fn check_head(&self, revision: i64) -> Result<()> {
        if revision < 1 {
            return Err(Invalid("Expected a saved revision"));
        }
        if revision != self.head {
            return Err(Conflict);
        }
        Ok(())
    }

    // A private edit changes only that principal's cursor. A public edit
    // invalidates all readers' pages, including when a proposal goes private.
    fn bump(&self, public: bool) -> Result<()> {
        self.db.execute(
            "INSERT INTO alternate_versions(project_id,principal,version) VALUES(?1,?2,1)
             ON CONFLICT(project_id,principal) DO UPDATE SET version=version+1",
            params![self.id, if public { "" } else { self.owner }],
        )?;
        Ok(())
    }
}
