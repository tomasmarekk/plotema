//! Cast, rename and translation batches can change the header and individual lines. Keep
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
    model::{Project, Scene},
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

// A plan sees the header separately from scene content. Read a complete
// localized record only when needed and retain just its new digest and
// validation projection. The entire edit shares one save transaction.
pub(crate) struct RevisionScenes<'a> {
    store: &'a Store,
    id: &'a str,
    caller: Caller<'a>,
    apply: bool,
    scenes: &'a mut [Scene],
    keys: Vec<Key>,
    changed: Vec<(usize, Key)>,
    size: usize,
    source: usize,
}

impl RevisionScenes<'_> {
    pub(crate) fn visit<T>(
        &mut self,
        plan: &mut T,
        needs: impl Fn(&T, &Scene) -> bool,
        mut edit: impl FnMut(&mut T, &mut Scene) -> Result<bool>,
    ) -> Result<()> {
        let db = &self.store.0;
        let mut lookup = db.prepare_cached(LOOKUP)?;
        let mut insert = db.prepare_cached(INSERT)?;
        for (i, (scene, key)) in self.scenes.iter_mut().zip(&mut self.keys).enumerate() {
            if !needs(plan, scene) {
                continue;
            }
            let raw = read_scene(&mut lookup, self.id, key, paged::SCENE)?.ok_or(Corrupt)?;
            let mut original: Scene = serde_json::from_slice(&raw).map_err(|_| Corrupt)?;
            if !edit(plan, &mut original)? {
                continue;
            }
            self.store
                .check_scene_writer(self.id, &scene.id, self.caller)?;
            let data = serde_json::to_vec(&original).map_err(|_| Corrupt)?;
            if data.len() > paged::SCENE {
                return Err(Invalid("A scene exceeds 4 MiB"));
            }
            self.size = self.size.checked_sub(raw.len()).ok_or(Corrupt)? + data.len();
            self.source = self
                .source
                .checked_sub(serde_json::to_vec(scene).map_err(|_| Corrupt)?.len())
                .ok_or(Corrupt)?
                + paged::without_translations(&mut original)?;
            *scene = original;
            if self.apply {
                let digest = Sha256::digest(&data).into();
                put_group(&mut lookup, &mut insert, self.id, &digest, &data)?;
                self.changed.push((i, *key));
                *key = digest;
            }
        }
        Ok(())
    }
}

impl Store {
    pub(crate) fn merge_script_cast(
        &self,
        payload: Value,
        caller: Caller<'_>,
        apply: bool,
    ) -> Result<Value> {
        let request: Request = parse(payload)?;
        self.revise_script_records(
            &request.id,
            request.revision,
            Some(&request.keep_id),
            caller,
            apply,
            |previous, next, scenes| {
                let mut plan = request.prepare(next, apply)?;
                scenes.visit(
                    &mut plan,
                    |plan, scene| plan.touches(scene),
                    |plan, scene| {
                        plan.scene(scene);
                        Ok(true)
                    },
                )?;
                if apply {
                    request.confirm(&plan)?;
                    Ok(Value::Null)
                } else {
                    Ok(plan.paged_preview(previous, next))
                }
            },
        )
    }

    pub(crate) fn revise_script_records(
        &self,
        id: &str,
        revision: i64,
        character: Option<&str>,
        caller: Caller<'_>,
        apply: bool,
        edit: impl FnOnce(&Project, &mut Project, &mut RevisionScenes<'_>) -> Result<Value>,
    ) -> Result<Value> {
        let (head, directory, previous, metadata) = self.script_metadata(id, revision)?;
        let Directory::Shared { manifest, .. } = directory else {
            return Err(Corrupt);
        };
        let db = &self.0;
        let checked = paged::verify(db, id, revision, &head.blob, |_| Ok(()))?;
        let mut next = checked.project;
        let mut projection = std::mem::take(&mut next.scenes);
        let mut pages = RevisionScenes {
            store: self,
            id,
            caller,
            apply,
            scenes: &mut projection,
            keys: manifest.keys().copied().collect(),
            changed: Vec::new(),
            size: checked.size.checked_sub(metadata.len()).ok_or(Corrupt)?,
            source: checked.source,
        };
        let mut view = edit(&previous, &mut next, &mut pages)?;
        let RevisionScenes {
            keys,
            changed,
            size,
            source,
            ..
        } = pages;
        next.scenes = projection;
        next.validate_paged()?;
        self.require_media(&next, caller)?;
        let scenes = std::mem::take(&mut next.scenes);
        let index = character
            .map(|id| {
                next.characters
                    .iter()
                    .position(|c| c.id == id)
                    .ok_or(Corrupt)
            })
            .transpose()?;
        if apply {
            self.advance(&mut next)?;
        }
        let encoded = next.encoded()?;
        if encoded.len() > paged::METADATA
            || size + encoded.len() > paged::TOTAL
            || source > paged::SOURCE
        {
            return Err(Invalid("Changes exceed the paged script limits"));
        }
        let sheet = match index {
            Some(i) => roster::sheet(&next, Some(i)),
            None => json!({"id":id,"revision":next.revision,"updatedAt":next.updated_at}),
        };
        if !apply {
            if let Some(page) = view.get_mut("paged") {
                page["assets"] = sheet["assets"].clone();
            }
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

        // A display-only rename still changes the speaker/listener shown in
        // line history. Rewritten scenes get their combined event below.
        if let (Some(character), Some(index)) = (character, index)
            && previous
                .characters
                .iter()
                .any(|c| c.id == character && c.name != next.characters[index].name)
        {
            let untouched = scenes
                .iter()
                .enumerate()
                .filter(|(i, _)| changed.binary_search_by_key(i, |(pos, _)| *pos).is_err());
            let lines = untouched
                .flat_map(|(_, s)| &s.blocks)
                .filter(|b| {
                    b.speaker == character
                        || b.meta.as_ref().and_then(|m| m.listener.as_deref()) == Some(character)
                })
                .map(|b| b.id.as_str());
            line_history::renamed(db, &next, lines)?;
        }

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
