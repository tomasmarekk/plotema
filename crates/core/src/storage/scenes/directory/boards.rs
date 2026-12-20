//! Ordered storyboard reports for a saved revision. A timing desk may
//! overlay its pending shot edits without publishing a revision.
use super::{Directory, LOOKUP, cues::BoardEdit, paged, read_scene};
use crate::{
    Error::{Conflict, Corrupt, Invalid},
    Result, Store,
    assets::Asset,
    interchange::MAX_EXPORT,
    model::{Scene, check_id, valid_id},
    parse,
    storyboard::{Format, Shot, Writer},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    draft: Option<Draft>,
    output: Option<Output>,
    cursor: Option<Cursor>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Draft {
    position: usize,
    scene_id: String,
    storyboard: BoardEdit,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Output {
    format: Format,
    notes: bool,
    by_setup: bool,
    omitted: bool,
    images: bool,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Cursor {
    position: usize,
    bytes: usize,
}

// Summary scans need neither the dialogue nor its translations.
#[derive(Deserialize)]
struct PictureTrack {
    #[serde(default)]
    omitted: bool,
    #[serde(default)]
    shots: Vec<Shot>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Totals {
    scenes: usize,
    panels: usize,
    has_art: bool,
    image_bytes: u64,
}

impl Totals {
    fn include(&mut self, shots: &[Shot], assets: &HashMap<&str, &Asset>) {
        if shots.is_empty() {
            return;
        }
        self.scenes += 1;
        for panel in shots.iter().flat_map(|s| &s.panels) {
            self.panels += 1;
            if let Some(id) = panel.image_id.as_deref().filter(|s| !s.is_empty()) {
                self.has_art = true;
                if let Some(asset) = assets.get(id) {
                    // The printable file embeds the bytes once per occurrence.
                    self.image_bytes += asset.bytes as u64;
                }
            }
        }
    }
}

impl Store {
    pub(crate) fn script_storyboard(&self, payload: Value) -> Result<Value> {
        let Request {
            id,
            revision,
            draft,
            output,
            cursor,
        } = parse(payload)?;
        valid_id(&id)?;
        let (head, blob) = self.revision_bytes(&id, None, true)?;
        if head != revision {
            return Err(Conflict);
        }
        if !paged::is_paged(&blob) {
            return Err(Invalid("Expected a paged script"));
        }
        let directory = self.read_directory(&id, revision, &blob)?;
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        let project = self.read_header(&id, revision, &directory)?;
        let start = cursor.unwrap_or_default();
        if start.position >= directory.count()
            || start.bytes > MAX_EXPORT
            || (start.position == 0) != (start.bytes == 0)
            || (start.position > 0 && output.is_none())
        {
            return Err(Invalid("Invalid storyboard position"));
        }
        let mut added = Vec::new();
        let mut pending = None;
        if let Some(draft) = draft {
            if draft.position >= directory.count() {
                return Err(Invalid("Unknown storyboard scene"));
            }
            let mut scene = self.read_member_at(&id, manifest, draft.position, 0)?;
            if scene.id != draft.scene_id || scene.omitted {
                return Err(Invalid("Expected the active storyboard scene"));
            }
            added = draft.storyboard.apply(&mut scene.shots)?;
            let mut files = HashSet::new();
            let mut images = HashSet::new();
            for asset in project.assets.iter().flatten().chain(&added) {
                check_id(&mut files, &asset.id)?;
                asset.validate()?;
                if asset.mime.starts_with("image/") {
                    images.insert(asset.id.as_str());
                }
            }
            scene.validate_shots(&files, &images)?;
            pending = Some((draft.position, scene));
        }
        let assets: HashMap<_, _> = project
            .assets
            .iter()
            .flatten()
            .chain(&added)
            .map(|a| (a.id.as_str(), a))
            .collect();
        let mut lookup = self.0.prepare_cached(LOOKUP)?;
        let mut load = |i| -> Result<Vec<u8>> {
            let key = manifest.keys().nth(i).ok_or(Corrupt)?;
            read_scene(&mut lookup, &id, key, paged::SCENE)?.ok_or(Corrupt)
        };
        let Some(output) = output else {
            let mut included = Totals::default();
            let mut omitted = Totals::default();
            for i in 0..directory.count() {
                if let Some((_, scene)) = pending.as_ref().filter(|(at, _)| *at == i) {
                    included.include(&scene.shots, &assets);
                    continue;
                }
                let track: PictureTrack = serde_json::from_slice(&load(i)?).map_err(|_| Corrupt)?;
                let totals = if track.omitted {
                    &mut omitted
                } else {
                    &mut included
                };
                totals.include(&track.shots, &assets);
            }
            return Ok(json!({"included":included,"omitted":omitted}));
        };
        if output.images && matches!(output.format, Format::Csv) {
            return Err(Invalid("CSV reports cannot embed images"));
        }

        let mut writer = Writer::new(
            &project,
            &added,
            output.format,
            output.notes,
            output.by_setup,
            start.position == 0,
        )?;
        let mut refs = Vec::new();
        let mut seen = HashSet::new();
        let mut end = start.position;
        // The size target may be crossed by one complete scene. The shared
        // hard limit also applies to the combined file across all responses.
        while end < directory.count() && writer.bytes() < 2 * 1024 * 1024 {
            let stored;
            let scene = if let Some((_, s)) = pending.as_ref().filter(|(at, _)| *at == end) {
                s
            } else {
                stored = serde_json::from_slice::<Scene>(&load(end)?).map_err(|_| Corrupt)?;
                &stored
            };
            end += 1;
            if scene.shots.is_empty() || (scene.omitted && !output.omitted) {
                continue;
            }
            writer.append(scene, end)?;
            if output.images {
                for key in scene
                    .shots
                    .iter()
                    .flat_map(|s| &s.panels)
                    .filter_map(|p| p.image_id.as_deref())
                {
                    if let Some(a) = assets.get(key)
                        && seen.insert(&a.id)
                    {
                        refs.push(json!({"id":a.id,"mime":a.mime,"bytes":a.bytes,"hash":a.hash}));
                    }
                }
            }
        }
        let count = writer.count;
        let last = end == directory.count();
        let content = writer.finish(last)?;
        let bytes = start.bytes + content.len();
        if bytes > MAX_EXPORT {
            return Err(Invalid("Export exceeds 64 MiB"));
        }
        let next = (!last).then_some(Cursor {
            position: end,
            bytes,
        });
        let mut result = json!({"count":count,"assets":refs,"next":next});
        result["content"] = Value::String(content);
        Ok(result)
    }
}
