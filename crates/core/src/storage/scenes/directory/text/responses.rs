//! Reactive dialogue reads stable anchors from a verified script. Only the
//! chosen lines are decoded for delivery. Edited or omitted anchors stay
//! visible in the editor even when they no longer qualify for delivery.
use super::{
    super::{Directory, Manifest, PAGE, PAGE_BYTES, SceneRequest, paged, reading},
    fold,
};
use crate::{
    Error::{Corrupt, Invalid},
    Result, Store,
    model::{Kind, PAGED_LINES, Project, valid_id},
    parse,
    response_model::ResponseEvent,
    timing::blank,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    #[serde(default)]
    linked: bool,
    #[serde(default)]
    line_ids: Vec<String>,
    query: Option<String>,
    #[serde(default)]
    offset: usize,
}

fn anchors(project: &Project, include: impl Fn(&ResponseEvent) -> bool) -> HashSet<&str> {
    project
        .responses
        .iter()
        .flatten()
        .filter(|e| include(e))
        .flat_map(|e| &e.variants)
        .flat_map(|v| v.line_ids.iter().map(String::as_str))
        .collect()
}

impl Store {
    /// A read-only runtime projection. Never persist as a project.
    pub(crate) fn response_snapshot(
        &self,
        id: &str,
        revision: Option<i64>,
        locale: &str,
        include: impl Fn(&ResponseEvent) -> bool,
    ) -> Result<Project> {
        let (rev, blob) = self.revision_bytes(id, revision, true)?;
        if !paged::is_paged(&blob) {
            return self.snapshot(id, Some(rev), true);
        }
        let manifest = Manifest::open(&self.0, id, &blob)?
            .filter(|m| m.paged)
            .ok_or(Corrupt)?;
        let mut p = reading::decode_header(id, rev, &manifest)?;
        p.validate_responses(&p.validate_variables()?)?;
        let wanted = anchors(&p, include);
        if wanted.is_empty() {
            return Ok(p);
        }
        let locations = self
            .1
            .text
            .borrow_mut()
            .line_positions(self, &manifest, id, rev, &wanted, true)?;
        let mut seen = HashSet::new();
        let mut projected = Vec::new();
        let mut remaining = plotema_runtime::MAX_BYTES;
        for (position, scene_id) in locations {
            let req = SceneRequest {
                id: id.to_owned(),
                revision: rev,
                position,
                scene_id,
            };
            let mut scene = self.read_member(&req, &manifest, position, 0)?;
            let mut kept = Vec::new();
            for mut block in scene
                .blocks
                .into_iter()
                .filter(|b| wanted.contains(b.id.as_str()))
            {
                if !seen.insert(block.id.clone()) {
                    return Err(Corrupt);
                }
                block.emphasis = vec![];
                block.cue_extension = None;
                block.dual_with = None;
                let mut bytes = block.text.len();
                if let Some(meta) = &mut block.meta {
                    let mut translations = meta.translations.take();
                    if let Some(map) = &mut translations {
                        map.retain(|tag, _| tag.eq_ignore_ascii_case(locale));
                        if let Some(t) = map.values().next().filter(|t| !blank(&t.text)) {
                            bytes = t.text.len();
                        }
                    }
                    *meta = crate::model::LineMeta {
                        status: meta.status,
                        translations,
                        ..Default::default()
                    };
                }
                remaining = remaining
                    .checked_sub(bytes)
                    .ok_or(Invalid("Response package exceeds 16 MiB"))?;
                kept.push(block);
            }
            scene.blocks = kept;
            scene.choices = vec![];
            scene.shots = vec![];
            scene.notes = String::new();
            scene.synopsis = String::new();
            scene.storyline_ids = None;
            scene.cast_ids = None;
            scene.asset_ids = None;
            projected.push(scene);
        }
        p.scenes = projected;
        Ok(p)
    }

    pub(crate) fn script_responses(&self, payload: Value) -> Result<Value> {
        let Request {
            id,
            revision,
            linked,
            line_ids,
            query,
            offset,
        } = parse(payload)?;
        if offset > PAGED_LINES
            || line_ids.len() > 500
            || (!linked && !line_ids.is_empty())
            || query.as_ref().is_some_and(|q| linked || q.len() > 1024)
        {
            return Err(Invalid("Invalid dialogue search"));
        }
        let (_, directory, p) = self.read_script_metadata(&id, revision)?;
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        if !linked && query.is_none() {
            return Ok(
                json!({"id":id,"revision":revision,"title":p.title,"updatedAt":p.updated_at,"responses":p.responses.as_deref().unwrap_or_default(),"variables":p.variables.as_deref().unwrap_or_default()}),
            );
        }
        let mut wanted = linked.then(|| anchors(&p, |_| true));
        if let Some(ids) = &mut wanted {
            for id in &line_ids {
                valid_id(id)?;
                ids.insert(id.as_str());
            }
        }
        let query = query.unwrap_or_default();
        let term = query.trim();
        let needle = fold(&term.nfc().collect::<String>());
        let cast: HashMap<_, _> = p.characters.iter().map(|c| (c.id.as_str(), c)).collect();
        let speaker_matches: HashSet<_> = p
            .characters
            .iter()
            .filter(|c| {
                !needle.is_empty() && fold(&c.name.nfc().collect::<String>()).contains(&needle)
            })
            .map(|c| c.id.as_str())
            .collect();
        let mut index = self.1.text.borrow_mut();
        index.prepare(self, manifest, &id, revision, None)?;
        let mut rows = Vec::new();
        let mut total = 0;
        let mut bytes = 0;
        let mut entries = Vec::new();
        for (position, key) in manifest.keys().enumerate() {
            let [scene] = index.groups.get(key).ok_or(Corrupt)?.scenes.as_slice() else {
                return Err(Corrupt);
            };
            if !needle.is_empty() && position % PAGE == 0 {
                entries = directory.page(&self.0, &id, position / PAGE)?;
            }
            if !linked && scene.omitted {
                continue;
            }
            let title_match = needle.is_empty()
                || fold(
                    &entries
                        .get(position % PAGE)
                        .ok_or(Corrupt)?
                        .title
                        .nfc()
                        .collect::<String>(),
                )
                .contains(&needle);
            let mut original = None;
            for (n, line) in scene.blocks.iter().enumerate() {
                let speaker = cast.get(line.speaker.as_ref());
                if let Some(wanted) = &wanted {
                    if !wanted.contains(line.id.as_ref()) {
                        continue;
                    }
                } else {
                    let Some(actor) = speaker else { continue };
                    if line.kind != Kind::Dialogue || blank(&line.text) || actor.name.is_empty() {
                        continue;
                    }
                    if !title_match
                        && !line.folded.contains(&needle)
                        && line.id.as_ref() != term
                        && !speaker_matches.contains(&actor.id.as_str())
                    {
                        continue;
                    }
                }
                total += 1;
                if total <= offset
                    || rows.len() >= if linked { 200 } else { 24 }
                    || bytes >= PAGE_BYTES
                {
                    continue;
                }
                if original.is_none() {
                    original = Some(self.read_member_at(&id, manifest, position, 0)?);
                }
                let full = original.as_ref().ok_or(Corrupt)?;
                let b = full
                    .blocks
                    .get(n)
                    .filter(|b| b.id == line.id.as_ref())
                    .ok_or(Corrupt)?;
                let row = json!({
                    "scene":{"id":scene.id, "title":full.title, "omitted":scene.omitted},
                    "block":{"id":b.id, "kind":b.kind, "speaker":b.speaker, "text":b.text,
                        "meta":{"translations":b.meta.as_ref().and_then(|m|m.translations.as_ref())}},
                    "name":speaker.map_or("",|c|c.name.as_str()), "color":speaker.map(|c|&c.color)
                });
                bytes += serde_json::to_vec(&row).map_err(|_| Corrupt)?.len();
                rows.push(row);
            }
        }
        Ok(json!({"rows":rows,"total":total}))
    }
}
