//! One durable outcome per open scene editor. The write and its receipt share
//! the immediate transaction. Checking an undelivered attempt closes its number
//! so a delayed request cannot commit behind the writer's back.
use super::{Manifest, SceneRequest, reading, result};
use crate::{
    Caller,
    Error::{Conflict, Corrupt, Invalid, NotFound},
    Result, Store,
    model::valid_id,
    parse,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

pub(crate) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS scene_save_receipts (
            project_id TEXT NOT NULL REFERENCES projects(id),
            principal TEXT NOT NULL,
            editor TEXT NOT NULL,
            attempt INTEGER NOT NULL CHECK(attempt > 0),
            scene_id TEXT NOT NULL,
            base_revision INTEGER NOT NULL,
            base_position INTEGER NOT NULL,
            saved_revision INTEGER,
            saved_position INTEGER,
            reconciled INTEGER NOT NULL,
            PRIMARY KEY(project_id, principal, editor),
            FOREIGN KEY(project_id, base_revision) REFERENCES revisions(id,revision),
            FOREIGN KEY(project_id, saved_revision) REFERENCES revisions(id,revision)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS script_format_receipts (
            project_id TEXT NOT NULL,
            request_id TEXT NOT NULL,
            principal TEXT NOT NULL,
            digest BLOB NOT NULL CHECK(length(digest)=32),
            revision INTEGER NOT NULL,
            PRIMARY KEY(project_id, request_id),
            FOREIGN KEY(project_id, revision) REFERENCES revisions(id, revision)
        ) WITHOUT ROWID;",
    )?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Attempt {
    editor: String,
    number: i64,
}

impl Attempt {
    pub(super) fn same_editor(&self, other: &Self) -> bool {
        self.editor == other.editor
    }

    // Reject a late delivery before it touches the scene cache. Rolling an
    // entire scene write back would invalidate preparation for other editors.
    pub(super) fn check_new(&self, store: &Store, project: &str, caller: Caller<'_>) -> Result<()> {
        self.validate()?;
        let mut existing = store.0.prepare_cached(
            "SELECT 1 FROM scene_save_receipts
             WHERE project_id=?1 AND principal=?2 AND editor=?3 AND attempt>=?4",
        )?;
        if existing.exists(params![
            project,
            caller.principal().0,
            self.editor,
            self.number
        ])? {
            return Err(Conflict);
        }
        Ok(())
    }

    fn validate(&self) -> Result<()> {
        if self.number < 1
            || !uuid::Uuid::try_parse(&self.editor)
                .is_ok_and(|id| !id.is_nil() && id.to_string() == self.editor)
        {
            return Err(Invalid("Invalid scene save attempt"));
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Check {
    id: String,
    revision: i64,
    position: usize,
    scene_id: String,
    attempt: Attempt,
}

impl Store {
    pub(super) fn record_scene_save(
        &self,
        req: &SceneRequest,
        caller: Caller<'_>,
        attempt: Attempt,
        revision: i64,
        position: usize,
        reconciled: bool,
    ) -> Result<()> {
        let check = Check {
            id: req.id.clone(),
            scene_id: req.scene_id.clone(),
            revision,
            position,
            attempt,
        };
        self.record_outcome(&check, caller, Some(req), reconciled)
    }

    fn record_outcome(
        &self,
        check: &Check,
        caller: Caller<'_>,
        saved: Option<&SceneRequest>,
        reconciled: bool,
    ) -> Result<()> {
        let changed = self.0.execute(
            "INSERT INTO scene_save_receipts
             (project_id,principal,editor,attempt,scene_id,base_revision,base_position,
              saved_revision,saved_position,reconciled)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
             ON CONFLICT(project_id,principal,editor) DO UPDATE SET
                attempt=excluded.attempt, scene_id=excluded.scene_id,
                base_revision=excluded.base_revision, base_position=excluded.base_position,
                saved_revision=excluded.saved_revision, saved_position=excluded.saved_position,
                reconciled=excluded.reconciled
             WHERE excluded.attempt > scene_save_receipts.attempt",
            params![
                check.id,
                caller.principal().0,
                check.attempt.editor,
                check.attempt.number,
                check.scene_id,
                check.revision,
                check.position as i64,
                saved.map(|s| s.revision),
                saved.map(|s| s.position as i64),
                reconciled
            ],
        )?;
        if changed != 1 {
            // A duplicate or superseded number rolls back the entire scene save.
            return Err(Conflict);
        }
        self.record_non_script_rows(changed);
        Ok(())
    }

    // Read the saved scene, even if a different writer has since advanced
    // the head or moved it. Never use today's directory for that position.
    fn receipt_content(&self, req: &SceneRequest) -> Result<Value> {
        let (_, blob) = self.revision_bytes(&req.id, Some(req.revision), true)?;
        if let Some(manifest) = Manifest::open(&self.0, &req.id, &blob)?.filter(|m| m.paged) {
            if req.position >= manifest.count {
                return Err(NotFound);
            }
            let project = reading::decode_header(&req.id, req.revision, &manifest)?;
            let scene = self.read_member(req, &manifest, req.position, 0)?;
            Ok(result(&scene, &project))
        } else {
            let project = self.snapshot(&req.id, Some(req.revision), true)?;
            let scene = project
                .scenes
                .get(req.position)
                .filter(|s| s.id == req.scene_id)
                .ok_or(NotFound)?;
            Ok(result(scene, &project))
        }
    }

    pub(crate) fn check_script_scene_save(
        &self,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let check: Check = parse(payload)?;
        valid_id(&check.id)?;
        valid_id(&check.scene_id)?;
        check.attempt.validate()?;
        let mut lookup = self.0.prepare_cached(
            "SELECT attempt,scene_id,base_revision,base_position,
                    saved_revision,saved_position,reconciled
             FROM scene_save_receipts JOIN projects ON projects.id=project_id
             WHERE project_id=?1 AND principal=?2 AND editor=?3 AND archived=0 AND attempt>=?4",
        )?;
        let existing = lookup
            .query_row(
                params![
                    check.id,
                    caller.principal().0,
                    check.attempt.editor,
                    check.attempt.number
                ],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, u32>(3)? as usize,
                        row.get::<_, Option<i64>>(4)?,
                        row.get::<_, Option<u32>>(5)?,
                        row.get::<_, bool>(6)?,
                    ))
                },
            )
            .optional()?;
        let mut req = SceneRequest {
            id: check.id.clone(),
            scene_id: check.scene_id.clone(),
            revision: check.revision,
            position: check.position,
        };
        let Some((number, scene_id, revision, position, saved, target, reconciled)) = existing
        else {
            // The check can win the write lock before the original HTTP call.
            // Validate the binding before installing a cancellation.
            self.receipt_content(&req)?;
            self.record_outcome(&check, caller, None, false)?;
            return Ok(json!({"saved":false}));
        };
        if number != check.attempt.number
            || scene_id != check.scene_id
            || revision != check.revision
            || position != check.position
        {
            return Err(Conflict);
        }
        let Some(saved) = saved else {
            return Ok(json!({"saved":false}));
        };
        req.revision = saved;
        req.position = target.ok_or(Corrupt)? as usize;
        let mut receipt = self.receipt_content(&req)?;
        receipt["id"] = json!(check.id);
        if reconciled {
            receipt["position"] = json!(req.position);
            receipt["reconciledFrom"] = json!(revision);
        }
        Ok(json!({"saved":true,"receipt":receipt}))
    }
}
