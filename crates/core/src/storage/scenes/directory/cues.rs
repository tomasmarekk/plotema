//! A timing desk needs a single source clock, its voices and the referenced
//! media. Never accept this reduced playback document as a replacement scene.
use super::{Directory, PAGE, SceneRequest};
use crate::{
    Caller,
    Error::{Corrupt, Invalid, NotFound},
    Result, Store,
    assets::Asset,
    model::{MAX_BYTES, valid_id},
    parse,
    storage::{
        Commit,
        incremental::{Attempt, Edit as BatchEdit},
        scenes::paged,
    },
    storyboard::Shot,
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
    storyboard: Option<BoardEdit>,
    #[serde(default)]
    receipt_only: bool,
    attempt: Option<super::receipts::Attempt>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Change {
    line_id: String,
    // Explicit null clears a cue. Accidentally omitting the key must fail.
    timing: Value,
}

// An absent order means replace existing shots in place. A supplied order
// is the complete list of retained and inserted shots, including an empty cut.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct BoardEdit {
    shots: Vec<Shot>,
    order: Option<Vec<String>>,
    #[serde(default)]
    images: Vec<Asset>,
}

impl BoardEdit {
    pub(super) fn apply(self, current: &mut Vec<Shot>) -> Result<Vec<Asset>> {
        let mut pending = HashMap::new();
        for shot in self.shots {
            if pending.insert(shot.id.clone(), shot).is_some() {
                return Err(Invalid("Duplicate shot change"));
            }
        }
        let mut existing = current
            .iter()
            .map(|s| (s.id.as_str(), s))
            .collect::<HashMap<_, _>>();
        let order = self
            .order
            .unwrap_or_else(|| current.iter().map(|s| s.id.clone()).collect());
        let mut next = Vec::with_capacity(order.len());
        let mut seen = HashSet::new();
        for id in &order {
            if !seen.insert(id) {
                return Err(Invalid("Duplicate shot in order"));
            }
            next.push(
                pending
                    .remove(id)
                    .or_else(|| existing.remove(id.as_str()).cloned())
                    .ok_or(Invalid("Unknown shot in order"))?,
            );
        }
        if !pending.is_empty() || *current == next {
            return Err(Invalid("Unused or unchanged storyboard edits"));
        }
        let linked: HashSet<_> = next
            .iter()
            .flat_map(|s| &s.panels)
            .filter_map(|p| p.image_id.as_ref())
            .collect();
        if self
            .images
            .iter()
            .any(|a| !a.mime.starts_with("image/") || !linked.contains(&a.id))
        {
            return Err(Invalid("New images must be used by a panel"));
        }
        *current = next;
        Ok(self.images)
    }
}

impl Store {
    pub(crate) fn script_timing(&self, mut payload: Value) -> Result<Value> {
        let storyboard = payload
            .as_object_mut()
            .and_then(|fields| fields.remove("storyboard"))
            .map(parse::<bool>)
            .transpose()?
            .unwrap_or(false);
        let navigation = payload
            .as_object_mut()
            .and_then(|fields| fields.remove("navigation"))
            .map(parse::<bool>)
            .transpose()?
            .unwrap_or(false);
        let dub_locale = payload
            .as_object_mut()
            .and_then(|fields| fields.remove("dubLocale"))
            .map(parse::<String>)
            .transpose()?;
        let mut request: SceneRequest = parse(payload)?;
        let position = request.position;
        self.inspect_scene(&mut request, false, |scene, project, directory| {
            if let Some(tag) = dub_locale {
                if navigation || storyboard {
                    return Err(Invalid("Request timing and dubbing separately"));
                }
                return crate::timing::dubs(project, scene, &tag);
            }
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
            if storyboard {
                for shot in &scene.shots {
                    cast.extend(shot.cast_ids.iter().map(String::as_str));
                    linked.extend(shot.panels.iter().filter_map(|p| p.image_id.as_deref()));
                }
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
            if storyboard {
                if !scene.shots.is_empty() {
                    content["shots"] = json!(scene.shots);
                }
                if let Some(number) = &scene.production_number {
                    content["productionNumber"] = json!(number);
                }
            }
            let mut view = json!({"id":project.id,"title":project.title,"revision":project.revision,
                "updatedAt":project.updated_at});
            view["characters"] = Value::Array(characters);
            view["assets"] = Value::Array(assets);
            view["scenes"] = Value::Array(vec![content]);
            if navigation {
                let (previous, next) =
                    self.timing_neighbors(directory, &project.id, position, false)?;
                let mut result = json!({"previous": previous, "next": next});
                if storyboard {
                    let (back, forward) =
                        self.timing_neighbors(directory, &project.id, position, true)?;
                    result["previousBoard"] = back;
                    result["nextBoard"] = forward;
                }
                result["project"] = view;
                view = result;
            }
            if serde_json::to_vec(&view).map_err(|_| Corrupt)?.len() > MAX_BYTES {
                return Err(Invalid("Timing source exceeds 8 MiB"));
            }
            Ok(view)
        })?
    }

    // A picture can exist without dialogue. Look past omissions in the same
    // directory. Do not fetch any neighboring scene bodies or cast records.
    fn timing_neighbors(
        &self,
        directory: &Directory,
        id: &str,
        position: usize,
        include_silent: bool,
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
                        && (include_silent || row.blocks > 0)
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
            storyboard,
            receipt_only,
            attempt,
        } = parse(payload)?;
        if let Some(attempt) = &attempt {
            attempt.check_new(self, &id, caller)?;
        }
        if changes.is_empty() && storyboard.is_none() {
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
        // Only this server-reconstructed edit may change a picture track
        // together with new catalog entries. Never trust a client scene.
        let mut saved = if let Some(board) = storyboard {
            let images = board.apply(&mut scene.shots)?;
            let id = &request.id;
            let head = self
                .load_head(id, request.revision, Commit::Save)?
                .ok_or(NotFound)?;
            if !paged::is_paged(&head.blob) {
                return Err(Invalid("Expected a paged script"));
            }
            let changes = HashMap::from([(scene.id.clone(), scene)]);
            let Attempt::Saved(mut result) = self.try_scene_save(
                id,
                request.revision,
                &head,
                &changes,
                caller,
                BatchEdit::Storyboard(&images),
            )?
            else {
                return Err(Corrupt);
            };
            if request.revision != revision {
                result["reconciledFrom"] = json!(revision);
                result["position"] = json!(request.position);
            }
            request.revision = result["revision"].as_i64().ok_or(Corrupt)?;
            result
        } else {
            if !changed {
                return Err(Invalid("No cue timing changed"));
            }
            self.save_selected_scene(&mut request, revision, scene, caller)?
        };
        if let Some(attempt) = attempt {
            // Both the storyboard and timing writers leave request pointing
            // at the committed scene, even after an unrelated edit moved it.
            self.record_scene_save(
                &request,
                caller,
                attempt,
                revision,
                position,
                saved.get("reconciledFrom").is_some(),
            )?;
        }
        if !receipt_only {
            saved["scene"] = self.at_scene(request, |s, _| json!(s))?;
        }
        Ok(saved)
    }
}
