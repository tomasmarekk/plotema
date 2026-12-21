//! Actor handoffs expose only spoken source text and its manuscript
//! coordinates. Keep no dialogue, profiles or drafts in the derived index.
use super::{Directory, PAGE_BYTES, translations::visible};
use crate::{
    Error::{Corrupt, Invalid, NotFound},
    Result, Store,
    model::{Kind, PAGED_LINES, Scene, Status},
    parse,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashMap, sync::Arc};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Read {
    id: String,
    revision: i64,
    character_id: String,
    final_only: bool,
    offset: usize,
    limit: usize,
}

#[derive(Default)]
pub(super) struct Lines {
    all: Vec<(u32, u32)>,
    approved: Vec<(u32, u32)>,
}
pub(super) type Index = HashMap<Box<str>, Lines>;

impl Store {
    fn actor_lines(&self, id: &str, directory: &Arc<Directory>) -> Result<Arc<Index>> {
        if let Some(hit) = self
            .1
            .directory
            .borrow()
            .as_ref()
            .filter(|entry| Arc::ptr_eq(&entry.directory, directory))
            .and_then(|entry| entry.actor_lines.as_ref())
        {
            return Ok(hit.clone());
        }
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        let mut roles = Index::new();
        let mut total = 0;
        let mut position = 0;
        manifest.visit(&self.0, id, &mut HashMap::new(), |_, bytes| {
            let scene: Scene = serde_json::from_slice(bytes).map_err(|_| Corrupt)?;
            total += scene.blocks.len();
            if total > PAGED_LINES {
                return Err(Corrupt);
            }
            if !scene.omitted {
                for (i, b) in scene.blocks.iter().enumerate() {
                    if b.kind != Kind::Dialogue || b.speaker.is_empty() || !visible(&b.text) {
                        continue;
                    }
                    let lines = roles.entry(b.speaker.as_str().into()).or_default();
                    let key = (position, i as u32);
                    lines.all.push(key);
                    if b.meta
                        .as_ref()
                        .and_then(|m| m.status)
                        .unwrap_or(scene.status)
                        == Status::Final
                    {
                        lines.approved.push(key);
                    }
                }
            }
            position += 1;
            Ok(false)
        })?;
        let roles = Arc::new(roles);
        if let Some(entry) = self
            .1
            .directory
            .borrow_mut()
            .as_mut()
            .filter(|entry| Arc::ptr_eq(&entry.directory, directory))
        {
            entry.actor_lines = Some(roles.clone());
        }
        Ok(roles)
    }

    pub(crate) fn script_actor_brief(&self, payload: Value) -> Result<Value> {
        let Read {
            id,
            revision,
            character_id,
            final_only,
            offset,
            limit,
        } = parse(payload)?;
        if limit > 512 || (limit == 0 && offset != 0) {
            return Err(Invalid("Invalid actor brief page"));
        }
        let (_, dir, project) = self.read_script_metadata(&id, revision)?;
        let Directory::Shared { manifest, .. } = dir.as_ref() else {
            return Err(Corrupt);
        };
        if !project.characters.iter().any(|c| c.id == character_id) {
            return Err(NotFound);
        }
        let roles = self.actor_lines(&id, &dir)?;
        let empty = Lines::default();
        let role = roles.get(character_id.as_str()).unwrap_or(&empty);
        let lines = if final_only {
            &role.approved
        } else {
            &role.all
        };
        if offset > 0 && offset >= lines.len() {
            return Err(Invalid("Invalid actor brief offset"));
        }
        let mut rows = Vec::new();
        let mut loaded: Option<(u32, Scene)> = None;
        let mut bytes = 0;
        for &(scene, block) in lines.iter().skip(offset).take(limit) {
            if loaded.as_ref().is_none_or(|(p, _)| *p != scene) {
                loaded = Some((
                    scene,
                    self.read_member_at(&id, manifest, scene as usize, 0)?,
                ));
            }
            let (_, source) = loaded.as_ref().ok_or(Corrupt)?;
            let cue = source.blocks.get(block as usize).ok_or(Corrupt)?;
            if source.omitted
                || cue.kind != Kind::Dialogue
                || cue.speaker != character_id
                || !visible(&cue.text)
                || (final_only
                    && cue
                        .meta
                        .as_ref()
                        .and_then(|m| m.status)
                        .unwrap_or(source.status)
                        != Status::Final)
            {
                return Err(Corrupt);
            }
            bytes += cue.text.len();
            if bytes > PAGE_BYTES && !rows.is_empty() {
                break;
            }
            rows.push(json!({"scene":scene,"block":block,"text":cue.text}));
        }
        Ok(
            json!({"revision":revision,"characterId":character_id,"offset":offset,"finalOnly":final_only,
   "total":lines.len(),"spoken":role.all.len(),"rows":rows}),
        )
    }
}
