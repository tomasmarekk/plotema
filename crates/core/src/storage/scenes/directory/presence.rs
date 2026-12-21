//! Scene headings and explicit cast for the presence matrix. Credits, routes
//! and role comparisons never need the text of the whole manuscript.
use super::{Directory, PAGE_BYTES};
use crate::{
    Caller,
    Error::{Conflict, Corrupt, Invalid, NotFound},
    Result, Store,
    model::{Kind, PAGED_SCENES, valid_id},
    parse, timing,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Read {
    id: String,
    revision: i64,
    offset: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Save {
    id: String,
    revision: i64,
    character_id: String,
    scene_ids: Vec<String>,
    listed: bool,
}

impl Store {
    pub(crate) fn script_presence_catalog(&self, payload: Value) -> Result<Value> {
        let Read {
            id,
            revision,
            offset,
        } = parse(payload)?;
        let (_, directory, project) = self.read_script_metadata(&id, revision)?;
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        let total = directory.count();
        if offset >= total {
            return Err(NotFound);
        }
        let mut bytes = 0;
        let mut rows = Vec::new();
        for pos in offset..total.min(offset + 256) {
            let scene = self.read_member_at(&id, manifest, pos, 0)?;
            // One entry per directed pair. A replay can revisit the scene
            // many times without repeating this list in the response.
            let mut directed = BTreeMap::new();
            for line in &scene.blocks {
                if line.kind == Kind::Dialogue
                    && !line.speaker.is_empty()
                    && let Some(listener) = line.meta.as_ref().and_then(|m| m.listener.as_deref())
                    && !listener.is_empty()
                    && listener != line.speaker
                    && !timing::blank(&line.text)
                {
                    *directed.entry((&line.speaker, listener)).or_insert(0usize) += 1;
                }
            }
            let exchanges: Vec<_> = directed
                .into_iter()
                .map(|((from, to), n)| (from, to, n))
                .collect();
            let row = json!({"id":scene.id,"title":scene.title,"heading":scene.heading,
                "status":scene.status,"section":scene.section,"productionNumber":scene.production_number,
                "castIds":scene.cast_ids,"storylineIds":scene.storyline_ids,"omitted":scene.omitted,
                "exchanges":exchanges});
            bytes += serde_json::to_vec(&row).map_err(|_| Corrupt)?.len();
            if !rows.is_empty() && bytes > PAGE_BYTES {
                break;
            }
            rows.push(row);
        }
        let mut page =
            json!({"id":id,"revision":revision,"offset":offset,"total":total,"rows":rows});
        if offset == 0 {
            page["outline"] = json!(project.outline);
            page["storylines"] = project
                .storylines
                .iter()
                .flatten()
                .map(|s| {
                    let beats: Vec<_> = s
                        .beats
                        .iter()
                        .filter_map(|b| b.scene_id.as_deref())
                        .map(|scene| json!({"sceneId":scene}))
                        .collect();
                    json!({"id":s.id,"title":s.title,"beats":beats})
                })
                .collect();
        }
        Ok(page)
    }

    pub(crate) fn save_script_presence(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        let Save {
            id,
            revision,
            character_id,
            scene_ids,
            listed,
        } = parse(payload)?;
        valid_id(&character_id)?;
        if scene_ids.is_empty() || scene_ids.len() > PAGED_SCENES {
            return Err(Invalid("Select scenes to update"));
        }
        let mut selected = HashSet::with_capacity(scene_ids.len());
        for key in scene_ids {
            valid_id(&key)?;
            if !selected.insert(key) {
                return Err(Invalid("Repeated scene"));
            }
        }
        self.revise_scene_headers(id, revision, caller, |mut project, touched| {
            if !project.characters.iter().any(|c| c.id == character_id) {
                return Err(NotFound);
            }
            for scene in &mut project.scenes {
                if !selected.remove(&scene.id) {
                    continue;
                }
                let ids = scene.cast_ids.get_or_insert_default();
                if ids.contains(&character_id) == listed {
                    return Err(Conflict);
                }
                if listed {
                    ids.push(character_id.clone())
                } else {
                    ids.retain(|id| id != &character_id)
                }
                touched.insert(scene.id.clone());
            }
            if !selected.is_empty() {
                return Err(NotFound);
            }
            Ok(project)
        })
    }
}
