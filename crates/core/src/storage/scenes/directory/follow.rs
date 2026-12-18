//! Follow one saved scene in a single authorized read transaction. A quiet
//! check reads just the head. Never rely on a digest supplied by the editor.
use super::super::{Manifest, reconcile};
use super::{Directory, PAGE, SceneRequest, result};
use crate::{
    Error::{Conflict, Corrupt, Invalid, NotFound},
    Result, Store, history,
    model::valid_id,
    parse,
};
use rusqlite::OptionalExtension;
use serde_json::{Value, json};

impl Store {
    pub(crate) fn script_scene_changes(&self, payload: Value) -> Result<Value> {
        let mut req: SceneRequest = parse(payload)?;
        valid_id(&req.id)?;
        valid_id(&req.scene_id)?;
        if req.revision < 1 {
            return Err(Invalid("Expected a saved revision"));
        }
        let db = &self.0;
        let revision: i64 = db
            .prepare_cached("SELECT revision FROM projects WHERE id=?1 AND archived=0")?
            .query_row([&req.id], |r| r.get(0))
            .optional()?
            .ok_or(NotFound)?;
        if revision < req.revision {
            return Err(Conflict);
        }
        if revision == req.revision {
            return Ok(json!({"revision":revision}));
        }

        let (_, blob) = self.revision_bytes(&req.id, None, true)?;
        let directory = self.read_directory(&req.id, revision, &blob)?;
        // First check the last known page. Follow an outline move by stable ID.
        let at = req.position;
        let position = if at < directory.count()
            && directory
                .page(db, &req.id, at / PAGE)?
                .get(at % PAGE)
                .is_some_and(|item| item.id == req.scene_id)
        {
            at
        } else {
            directory.locate(db, &req.id, &req.scene_id)?
        };
        let base = req.revision;
        let comparison = (|| -> Result<bool> {
            let original = reconcile::original_document(self, &req.id, base, revision)?;
            if let Directory::Shared { manifest: head, .. } = directory.as_ref()
                && head.paged
            {
                let before = Manifest::open(db, &req.id, &original)?
                    .filter(|m| m.paged)
                    .ok_or(Conflict)?;
                reconcile::compatible_headers(self, &req.id, base, revision, &before, head)?;
                let old = before.keys().nth(at).ok_or(Conflict)?;
                let new = head.keys().nth(position).ok_or(Corrupt)?;
                return Ok(old == new);
            }
            // Regular projects can be inline or packed in groups whose
            // boundaries moved. Compare the member, never the surrounding group.
            let mut old = self.snapshot(&req.id, Some(base), true)?;
            let mut new = self.snapshot(&req.id, Some(revision), true)?;
            let a = old
                .scenes
                .get(at)
                .filter(|s| s.id == req.scene_id)
                .ok_or(Conflict)?;
            let b = new
                .scenes
                .get(position)
                .filter(|s| s.id == req.scene_id)
                .ok_or(Corrupt)?;
            let same = serde_json::to_vec(a).map_err(|_| Corrupt)?
                == serde_json::to_vec(b).map_err(|_| Corrupt)?;
            old.scenes.clear();
            new.scenes.clear();
            reconcile::check_metadata(old, new)?;
            Ok(same)
        })();
        let (same, review) = match comparison {
            Ok(same) => (same, false),
            // Restores, gaps and changes to the project context require
            // explicit review even if all displayed words still match.
            Err(Conflict) => (false, true),
            Err(error) => return Err(error),
        };
        let (updated, author): (i64, Value) = db.query_row(
            "SELECT r.updated_at,COALESCE(p.author_kind,'unknown'),p.username,p.display_name
             FROM revisions r LEFT JOIN revision_provenance p ON p.project_id=r.id AND p.revision=r.revision
             WHERE r.id=?1 AND r.revision=?2",
            rusqlite::params![req.id, revision],
            |r| Ok((r.get(0)?, history::author(r, 1)?)),
        )?;
        let mut response = json!({"revision":revision,"position":position,"updatedAt":updated,
            "author":author,"review":review});
        if !same {
            req.position = position;
            req.revision = revision;
            let mut content = self.at_scene(req, result)?;
            response["scene"] = content["scene"].take();
            response["speakers"] = content["speakers"].take();
        }
        Ok(response)
    }
}
