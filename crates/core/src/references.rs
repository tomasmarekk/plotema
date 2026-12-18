//! Read-only references are resolved inside one authorized snapshot. Neither
//! the editor's draft nor any personal bookmark data is part of the request.
mod context;
mod projection;
mod targets;

use crate::{
    Error::{Invalid, NotFound},
    Result, Store,
    model::{Project, Scene, check_id},
    parse,
};
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;
pub(super) use targets::{Kind, visit};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Versions {
    id: String,
    before: Option<i64>,
    #[serde(default)]
    checkpoints_only: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Read {
    id: String,
    kind: Kind,
    target_id: String,
    revision: Option<i64>,
}

/// Scene galleries, storyboard panels and recordings share the same namespace.
pub(crate) fn scene_assets(scene: &Scene) -> impl Iterator<Item = &str> + Clone {
    scene
        .asset_ids
        .iter()
        .flatten()
        .map(String::as_str)
        .chain(
            scene
                .shots
                .iter()
                .flat_map(|s| &s.panels)
                .filter_map(|p| p.image_id.as_deref()),
        )
        .chain(
            scene
                .blocks
                .iter()
                .filter_map(|b| b.timing.as_ref()?.audio_id.as_deref()),
        )
}

pub(crate) use context::MAX_LINKS;

pub(crate) trait SceneSource {
    /// Stop once no more links are needed.
    fn visit(&self, inspect: impl FnMut(&Scene) -> bool) -> Result<()>;
    fn asset_scenes(&self, id: &str, mut inspect: impl FnMut(&str, &str) -> bool) -> Result<()> {
        self.visit(|scene| {
            scene_assets(scene).any(|key| key == id) && inspect(&scene.id, &scene.title)
        })
    }
    fn heading(&self, _id: &str) -> Option<&str> {
        None
    }
    fn ordinal(&self, _id: &str) -> Option<usize> {
        None
    }
}

impl SceneSource for Project {
    fn visit(&self, inspect: impl FnMut(&Scene) -> bool) -> Result<()> {
        self.scenes.iter().any(inspect);
        Ok(())
    }
}

pub(crate) use projection::read;

impl Store {
    fn reference_head(&self, id: &str) -> Result<i64> {
        check_id(&mut HashSet::new(), id)?;
        self.0
            .query_row(
                "SELECT revision FROM projects WHERE id=?1 AND archived=0",
                [id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(NotFound)
    }

    pub(super) fn references(&self, action: &str, payload: Value) -> Result<Value> {
        if !payload.is_object() {
            return Err(Invalid("Expected a reference request"));
        }
        if action == "referenceVersions" {
            let Versions {
                id,
                before,
                checkpoints_only,
            } = parse(payload)?;
            if before.is_some_and(|number| number < 1) {
                return Err(Invalid("Invalid revision cursor"));
            }
            let head = self.reference_head(&id)?;
            let mut page = self.revision_page(&id, before, checkpoints_only)?;
            page["head"] = json!(head);
            return Ok(page);
        }
        let Read {
            id,
            kind,
            target_id,
            revision,
        } = parse(payload)?;
        check_id(&mut HashSet::new(), &target_id)?;
        let head = self.reference_head(&id)?;
        let number = revision.unwrap_or(head);
        if number < 1 {
            return Err(Invalid("Expected a saved revision"));
        }
        if number > head {
            return Err(NotFound);
        }

        let mut result = json!({
            "head": head,
            "version": self.revision_info(&id,number)?,
            "target":{"kind":kind,"targetId":target_id},
        });
        let (record, context) = self.reference_projection(&id, number, head, kind, &target_id)?;
        result["record"] = record;
        result["context"] = context;
        Ok(result)
    }
}
