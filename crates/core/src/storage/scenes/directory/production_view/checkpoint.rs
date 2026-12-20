//! Compare the production-relevant part of each line to a checkpoint. Only
//! retain digests and relative order, including intervening action paragraphs.
use super::{Manifest, Scene, Store};
use crate::{
    Error::Corrupt,
    Result, interchange,
    model::{Kind, LineMeta, PAGED_LINES},
    storage::scenes::paged,
};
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
    pub(super) fn load(store: &Store, id: &str, revision: i64) -> Result<Self> {
        let (_, blob) = store.revision_bytes(id, Some(revision), true)?;
        let mut result = Self::default();
        if paged::is_paged(&blob) {
            let manifest = Manifest::open(&store.0, id, &blob)?.ok_or(Corrupt)?;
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

    pub(super) fn unchanged(&mut self, scene: &Scene) -> Result<HashSet<usize>> {
        let Some(old) = self.scenes.remove(&scene.id) else {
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
