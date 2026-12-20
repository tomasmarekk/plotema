//! A timing desk needs a single source clock, its voices and the referenced
//! media. Never accept this reduced playback document as a replacement scene.
use super::{Directory, PAGE, SceneRequest};
use crate::{
    Caller,
    Error::{Corrupt, Invalid, NotFound},
    Result, Store,
    model::{MAX_BYTES, valid_id},
    parse,
    timing::Timing,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Edit {
    id: String,
    revision: i64,
    scene_id: String,
    position: usize,
    #[serde(default)]
    reconcile: bool,
    changes: Vec<Change>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Change {
    line_id: String,
    // Explicit null clears a cue. Accidentally omitting the key must fail.
    timing: Value,
}

impl Store {
    pub(crate) fn script_timing(&self, mut payload: Value) -> Result<Value> {
        let navigation = payload
            .as_object_mut()
            .and_then(|fields| fields.remove("navigation"))
            .map(parse::<bool>)
            .transpose()?
            .unwrap_or(false);
        let mut request: SceneRequest = parse(payload)?;
        let position = request.position;
        self.inspect_scene(&mut request, false, |scene, project, directory| {
            if scene.omitted {
                return Err(Invalid("Cannot time an omitted scene"));
            }
            let mut cast = HashSet::new();
            let mut linked = HashSet::new();
            let mut blocks = Vec::with_capacity(scene.blocks.len());
            for b in &scene.blocks {
                cast.insert(b.speaker.as_str());
                let mut row = json!({"id":b.id, "kind":b.kind, "speaker":b.speaker, "text":b.text});
                if let Some(timing) = &b.timing {
                    linked.extend(timing.audio_id.as_deref());
                    row["timing"] = json!(timing);
                }
                if let Some(translations) = b.meta.as_ref().and_then(|m| m.translations.as_ref()) {
                    row["meta"] = json!({"translations":translations});
                }
                blocks.push(row);
            }
            let characters: Vec<_> = project
                .characters
                .iter()
                .filter(|c| cast.contains(c.id.as_str()))
                .map(|c| json!({"id":c.id, "name":c.name, "color":c.color, "description":""}))
                .collect();
            let art: HashSet<_> = scene
                .asset_ids
                .iter()
                .flatten()
                .map(String::as_str)
                .collect();
            let mut cover = None;
            let mut assets = Vec::new();
            for asset in project.assets.iter().flatten() {
                if cover.is_none()
                    && asset.mime.starts_with("image/")
                    && art.contains(asset.id.as_str())
                {
                    cover = Some(&asset.id);
                } else if !linked.contains(asset.id.as_str()) {
                    continue;
                }
                assets.push(json!({"id":asset.id,"name":asset.name,"mime":asset.mime,
                    "hash":asset.hash,"bytes":asset.bytes,"description":""}));
            }
            let mut content = json!({"id":scene.id,"title":scene.title,"heading":scene.heading,
                "synopsis":"","notes":"","status":scene.status,"choices":[]});
            if let Some(image) = cover {
                content["assetIds"] = json!([image]);
            }
            content["blocks"] = Value::Array(blocks);
            let mut view = json!({"id":project.id,"title":project.title,"revision":project.revision,
                "updatedAt":project.updated_at});
            view["characters"] = Value::Array(characters);
            view["assets"] = Value::Array(assets);
            view["scenes"] = Value::Array(vec![content]);
            if navigation {
                let (previous, next) = self.timing_neighbors(directory, &project.id, position)?;
                let mut result = json!({"previous": previous, "next": next});
                result["project"] = view;
                view = result;
            }
            if serde_json::to_vec(&view).map_err(|_| Corrupt)?.len() > MAX_BYTES {
                return Err(Invalid("Timing source exceeds 8 MiB"));
            }
            Ok(view)
        })?
    }

    // Look past empty and omitted scenes inside the same authenticated
    // directory. Do not fetch any neighboring scene bodies or cast records.
    fn timing_neighbors(
        &self,
        directory: &Directory,
        id: &str,
        position: usize,
    ) -> Result<(Value, Value)> {
        let current = position / PAGE;
        let entries = directory.page(&self.0, id, current)?;
        let find = |back: bool| -> Result<Value> {
            let mut page = current;
            loop {
                let other;
                let rows = if page == current {
                    &entries
                } else {
                    other = directory.page(&self.0, id, page)?;
                    &other
                };
                let mut candidates = rows.iter().enumerate().filter(|(index, row)| {
                    let at = page * PAGE + index;
                    !row.omitted
                        && row.blocks > 0
                        && if back { at < position } else { at > position }
                });
                if let Some((index, row)) = if back {
                    candidates.next_back()
                } else {
                    candidates.next()
                } {
                    return Ok(
                        json!({"id":row.id,"title":row.title,"position":page * PAGE + index}),
                    );
                }
                match page.checked_add_signed(if back { -1 } else { 1 }) {
                    Some(n) if n * PAGE < directory.count() => page = n,
                    _ => return Ok(Value::Null),
                }
            }
        };
        Ok((find(true)?, find(false)?))
    }

    pub(crate) fn save_script_timing(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        let Edit {
            id,
            revision,
            position,
            scene_id,
            reconcile,
            changes,
        } = parse(payload)?;
        if changes.is_empty() {
            return Err(Invalid("Expected a timing change"));
        }
        let mut pending = HashMap::new();
        for change in changes {
            valid_id(&change.line_id)?;
            let timing: Option<Timing> = parse(change.timing)?;
            if timing.as_ref() == Some(&Timing::default()) {
                return Err(Invalid("Use null to clear a cue"));
            }
            if pending.insert(change.line_id, timing).is_some() {
                return Err(Invalid("Duplicate timing change"));
            }
        }
        let mut request = SceneRequest {
            id,
            revision,
            position,
            scene_id,
        };
        let mut scene = self.select_scene(&mut request, reconcile, |s, _| s.clone())?;
        if scene.omitted {
            return Err(Invalid("Cannot time an omitted scene"));
        }
        let mut changed = false;
        for block in &mut scene.blocks {
            if let Some(timing) = pending.remove(&block.id) {
                changed |= block.timing != timing;
                block.timing = timing;
            }
        }
        if !pending.is_empty() {
            return Err(NotFound);
        }
        if !changed {
            return Err(Invalid("No cue timing changed"));
        }
        // The normal scene commit checks assignments, the actual audio catalog,
        // field limits and all retained anchors in the same transaction.
        let mut saved = self.save_selected_scene(&mut request, revision, scene, caller)?;
        saved["scene"] = self.at_scene(request, |s, _| json!(s))?;
        Ok(saved)
    }
}
