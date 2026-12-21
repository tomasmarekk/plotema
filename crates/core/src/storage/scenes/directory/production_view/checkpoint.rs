//! Compare the production-relevant part of each line to a checkpoint. Only
//! retain digests and relative order, including intervening action paragraphs.
use super::{BAD, Manifest, Scene, Store};
use crate::{
    Error::{Corrupt, Invalid},
    Result, interchange,
    model::{Kind, LineMeta, MAX_BYTES, MAX_LINES, MAX_SCENES, PAGED_LINES, check_id, valid_id},
    storage::{incremental::Stamp, scenes::paged},
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};

type Digest32 = [u8; 32];
type Earlier = (usize, Option<Digest32>);
#[derive(Default)]
pub(super) struct Checkpoint {
    scenes: HashMap<String, HashMap<String, Earlier>>,
    lines: usize,
}

fn signature(scene: &Scene, i: usize) -> Result<Digest32> {
    let line = &scene.blocks[i];
    let empty = LineMeta::default();
    let m = line.meta.as_ref().unwrap_or(&empty);
    let tracks = m
        .translations
        .iter()
        .flatten()
        .map(|(key, value)| (key.to_ascii_lowercase(), value))
        .collect::<BTreeMap<_, _>>();
    let data = (
        &line.text,
        &line.speaker,
        m.listener.as_deref().unwrap_or_default(),
        interchange::direction(scene, i, m),
        &line.emphasis,
        &line.timing,
        tracks,
        m.status.unwrap_or(scene.status),
        m.voice.unwrap_or(crate::model::Voice::Pending),
        m.tags.as_deref().unwrap_or_default(),
        m.assignee.as_deref().unwrap_or_default(),
        m.values.as_ref().filter(|v| !v.is_empty()),
    );
    Ok(Sha256::digest(serde_json::to_vec(&data).map_err(|_| Corrupt)?).into())
}

impl Checkpoint {
    pub(super) fn load(store: &Store, id: &str, revision: i64, blob: &[u8]) -> Result<Self> {
        let mut result = Self::default();
        if paged::is_paged(blob) {
            let manifest = Manifest::open(&store.0, id, blob)?.ok_or(Corrupt)?;
            manifest.visit(&store.0, id, &mut HashMap::new(), |_, bytes| {
                result.add(&serde_json::from_slice(bytes).map_err(|_| Corrupt)?)?;
                Ok(false)
            })?;
        } else {
            for scene in store.snapshot(id, Some(revision), true)?.scenes {
                result.add(&scene)?;
            }
        }
        Ok(result)
    }

    fn add(&mut self, scene: &Scene) -> Result<()> {
        self.lines += scene.blocks.len();
        if self.lines > PAGED_LINES {
            return Err(Corrupt);
        }
        let mut earlier = HashMap::with_capacity(scene.blocks.len());
        for (i, b) in scene.blocks.iter().enumerate() {
            let prior = (b.kind == Kind::Dialogue)
                .then(|| signature(scene, i))
                .transpose()?;
            if earlier.insert(b.id.clone(), (i, prior)).is_some() {
                return Err(Corrupt);
            }
        }
        if self.scenes.insert(scene.id.clone(), earlier).is_some() {
            return Err(Corrupt);
        }
        Ok(())
    }

    // A paged scan visits each scene once. Release consumed entries as
    // the sorted result grows. A draft can revisit any scene on undo.
    pub(super) fn consume(&mut self, scene: &Scene) -> Result<HashSet<usize>> {
        let same = self.unchanged(scene)?;
        self.scenes.remove(&scene.id);
        Ok(same)
    }

    fn unchanged(&self, scene: &Scene) -> Result<HashSet<usize>> {
        let Some(old) = self.scenes.get(&scene.id) else {
            return Ok(HashSet::new());
        };
        // Compare order only among IDs present in both versions of this
        // scene. Inserts and cuts must not flag the remainder of the script.
        let shared = scene
            .blocks
            .iter()
            .enumerate()
            .filter_map(|(i, b)| old.get(&b.id).map(|p| (i, p)))
            .collect::<Vec<_>>();
        let mut order = shared.iter().map(|(_, p)| p.0).collect::<Vec<_>>();
        order.sort_unstable();
        let mut same = HashSet::new();
        for ((i, (prior, digest)), expected) in shared.into_iter().zip(order) {
            if *prior == expected
                && scene.blocks[i].kind == Kind::Dialogue
                && let Some(old) = digest
                && *old == signature(scene, i)?
            {
                same.insert(i);
            }
        }
        Ok(same)
    }
}

// A compacted project can still refer to a checkpoint too large to open in
// Full. Keep one immutable index. Draft scenes never enter storage or the cache.
pub(in crate::storage) struct Cache {
    id: String,
    revision: i64,
    stamp: Stamp,
    index: Checkpoint,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Comparison {
    id: String,
    revision: i64,
    scenes: Vec<Scene>,
}

impl Store {
    pub(crate) fn dialogue_checkpoint(&self, payload: Value) -> Result<Value> {
        let Comparison {
            id,
            revision,
            scenes,
        } = crate::parse(payload)?;
        valid_id(&id)?;
        if revision <= 0
            || scenes.is_empty()
            || scenes.len() > MAX_SCENES
            || scenes.iter().map(|s| s.blocks.len()).sum::<usize>() > MAX_LINES
            || serde_json::to_vec(&scenes).map_err(|_| Invalid(BAD))?.len() > MAX_BYTES
        {
            return Err(Invalid(BAD));
        }
        let mut scene_ids = HashSet::new();
        let mut line_ids = HashSet::new();
        for scene in &scenes {
            check_id(&mut scene_ids, &scene.id)?;
            if !scene.choices.is_empty() {
                return Err(Invalid(BAD));
            }
            for b in &scene.blocks {
                check_id(&mut line_ids, &b.id)?;
            }
        }

        // Check the active project and the exact revision on every request,
        // including a retry after rights or archive state have changed.
        let (_, blob) = self.revision_bytes(&id, Some(revision), true)?;
        let stamp = Stamp::read(self, &blob)?;
        let mut slot = self.1.dialogue_checkpoint.borrow_mut();
        if slot
            .as_ref()
            .is_none_or(|old| old.id != id || old.revision != revision || old.stamp != stamp)
        {
            *slot = None;
            let index = Checkpoint::load(self, &id, revision, &blob)?;
            *slot = Some(Cache {
                id,
                revision,
                stamp,
                index,
            });
        }
        let index = &slot.as_ref().ok_or(Corrupt)?.index;
        let mut changed = Vec::with_capacity(scenes.len());
        for scene in &scenes {
            let same = index.unchanged(scene)?;
            changed.push(
                scene
                    .blocks
                    .iter()
                    .enumerate()
                    .filter(|(i, b)| b.kind == Kind::Dialogue && !same.contains(i))
                    .map(|(_, b)| b.id.as_str())
                    .collect::<Vec<_>>(),
            );
        }
        Ok(serde_json::json!(changed))
    }
}
