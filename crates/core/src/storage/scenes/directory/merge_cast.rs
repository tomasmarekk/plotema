//! Cast consolidation changes both the header and individual lines. Keep
//! the original translations on disk and work on one complete scene at a
//! time. Preview and commit use the same validated plan and size limits.
use super::super::{INSERT, LOOKUP, encode_manifest, paged, put_group, read_scene};
use super::{Directory, Entry, Key, PAGE_BYTES, TABLE, continuity::fold, roster, write};
use crate::{
    Caller,
    Error::{Corrupt, Invalid},
    Result, Store,
    cast_merge::Request,
    line_history,
    model::Scene,
    parse,
    storage::Commit,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
struct Lines {
    #[serde(flatten)]
    selection: Request,
    query: String,
    cleared: bool,
    cursor: Option<[usize; 2]>,
}

impl Store {
    pub(crate) fn merge_script_cast(
        &self,
        payload: Value,
        caller: Caller<'_>,
        apply: bool,
    ) -> Result<Value> {
        let request: Request = parse(payload)?;
        let id = &request.id;
        let revision = request.revision;
        let (head, directory, previous, metadata) = self.script_metadata(id, revision)?;
        let Directory::Shared { manifest, .. } = directory else {
            return Err(Corrupt);
        };
        let db = &self.0;
        let checked = paged::verify(db, id, revision, &head.blob, |_| Ok(()))?;
        let mut next = checked.project;
        let mut plan = request.prepare(&mut next, apply)?;
        let mut size = checked.size.checked_sub(metadata.len()).ok_or(Corrupt)?;
        let mut source = checked.source;
        let mut lookup = db.prepare_cached(LOOKUP)?;
        let mut insert = db.prepare_cached(INSERT)?;
        let mut keys = Vec::with_capacity(next.scenes.len());
        let mut changed = Vec::new();
        for (i, (scene, key)) in next.scenes.iter_mut().zip(manifest.keys()).enumerate() {
            if !plan.touches(scene) {
                keys.push(*key);
                continue;
            }
            self.check_scene_writer(id, &scene.id, caller)?;
            let raw = read_scene(&mut lookup, id, key, paged::SCENE)?.ok_or(Corrupt)?;
            // Replace the source projection only after authenticating the
            // complete scene. Never serialize a translation-free substitute.
            source = source
                .checked_sub(serde_json::to_vec(scene).map_err(|_| Corrupt)?.len())
                .ok_or(Corrupt)?;
            *scene = serde_json::from_slice(&raw).map_err(|_| Corrupt)?;
            plan.scene(scene);
            let data = serde_json::to_vec(scene).map_err(|_| Corrupt)?;
            if data.len() > paged::SCENE {
                return Err(Invalid("A scene exceeds 4 MiB"));
            }
            size = size.checked_sub(raw.len()).ok_or(Corrupt)? + data.len();
            source += paged::without_translations(scene)?;
            if apply {
                let digest = Sha256::digest(&data).into();
                put_group(&mut lookup, &mut insert, id, &digest, &data)?;
                keys.push(digest);
                changed.push((i, *key));
            }
        }
        next.validate_paged()?;
        self.require_media(&next, caller)?;
        let scenes = std::mem::take(&mut next.scenes);
        let index = next
            .characters
            .iter()
            .position(|c| c.id == request.keep_id)
            .ok_or(Corrupt)?;
        if apply {
            request.confirm(&plan)?;
            self.advance(&mut next)?;
        }
        let encoded = next.encoded()?;
        if encoded.len() > paged::METADATA
            || size + encoded.len() > paged::TOTAL
            || source > paged::SOURCE
        {
            return Err(Invalid("Cast changes exceed the paged script limits"));
        }
        let sheet = roster::sheet(&next, Some(index));
        if !apply {
            let mut view = plan.paged_preview(&previous, &next);
            view["paged"]["assets"] = sheet["assets"].clone();
            return Ok(view);
        }

        let mut body = paged::start_manifest(&encoded, keys.len())?;
        for key in &keys {
            body.extend_from_slice(key);
        }
        body.extend_from_slice(&encoded);
        let blob = encode_manifest(db, id, &body, true)?;
        let entries: Vec<_> = scenes
            .iter()
            .enumerate()
            .map(|(i, s)| Entry::new(s, i, 0))
            .collect();
        write(db, TABLE, id, &blob, &entries)?;
        self.publish_head(&next, Commit::Save)?;
        self.record_revision(&next, Some(&previous), Commit::Save, caller, &blob)?;

        // Record changed context, voice state and locale approvals against
        // original IDs after inserting the revision that owns the events.
        let mut destinations = HashMap::new();
        for &(i, _) in &changed {
            let scene = &scenes[i];
            for key in scene
                .blocks
                .iter()
                .map(|b| &b.id)
                .chain(scene.choices.iter().map(|c| &c.id))
            {
                destinations.insert(key.as_str(), i);
            }
        }
        let read = |key: &Key| -> Result<Scene> {
            let mut lookup = db.prepare_cached(LOOKUP)?;
            let data = read_scene(&mut lookup, id, key, paged::SCENE)?.ok_or(Corrupt)?;
            serde_json::from_slice(&data).map_err(|_| Corrupt)
        };
        line_history::record_restored_scenes(
            db,
            &previous,
            &next,
            changed.iter().map(|(_, key)| read(key)),
            destinations,
            |i| read(&keys[i]),
        )?;
        Ok(sheet)
    }

    pub(crate) fn script_merge_lines(&self, payload: Value) -> Result<Value> {
        let Lines {
            selection,
            query,
            cleared,
            cursor,
        } = parse(payload)?;
        if query.chars().count() > 512 {
            return Err(Invalid("Line query too long"));
        }
        let id = &selection.id;
        let (_, directory, p) = self.read_script_metadata(id, selection.revision)?;
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        let (plan, _) = selection.build(&p, false)?;
        let [start, index] = cursor.unwrap_or_default();
        if start >= directory.count() {
            return Err(Invalid("Invalid scene cursor"));
        }
        let term = fold(&query);
        let people: HashSet<_> = p
            .characters
            .iter()
            .filter(|c| !term.is_empty() && fold(&c.name).contains(&term))
            .map(|c| c.id.as_str())
            .collect();
        let mut rows = Vec::new();
        let mut bytes = 0;
        let mut next = None;
        'pages: for pos in start..directory.count() {
            if pos - start >= 128 {
                next = Some([pos, 0]);
                break;
            }
            let scene = self.read_member_at(id, manifest, pos, 0)?;
            let skip = if pos == start { index } else { 0 };
            if skip > 0 && skip >= scene.blocks.len() {
                return Err(Invalid("Invalid line cursor"));
            }
            let whole = term.is_empty()
                || fold(&scene.title).contains(&term)
                || scene
                    .production_number
                    .as_ref()
                    .is_some_and(|s| fold(s).contains(&term));
            for (i, b) in scene.blocks.iter().enumerate().skip(skip) {
                if !plan.affected(b) || (cleared && !plan.clears_listener(b)) {
                    continue;
                }
                let listener = b.meta.as_ref().and_then(|m| m.listener.as_deref());
                if !whole
                    && !people.contains(b.speaker.as_str())
                    && !listener.is_some_and(|s| people.contains(s))
                    && !fold(&b.id).contains(&term)
                    && !fold(&b.text).contains(&term)
                {
                    continue;
                }
                let row = json!({"index":pos,"cleared":plan.clears_listener(b),
                    "scene":{"id":scene.id,"title":scene.title,"productionNumber":scene.production_number},
                    "block":{"id":b.id,"text":b.text,"speaker":b.speaker,"meta":{"listener":listener},
                        "timing":{"audioId":b.timing.as_ref().and_then(|t|t.audio_id.as_ref())}}});
                bytes += serde_json::to_vec(&row).map_err(|_| Corrupt)?.len();
                if !rows.is_empty() && (rows.len() >= 64 || bytes > PAGE_BYTES) {
                    next = Some([pos, i]);
                    break 'pages;
                }
                rows.push(row);
            }
        }
        Ok(json!({"rows":rows,"next":next}))
    }
}
