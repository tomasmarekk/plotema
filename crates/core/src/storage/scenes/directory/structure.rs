//! Script order is independent of story traversal. Reuse immutable scene
//! records, including translations and production data, even across pages.
use super::super::{INSERT, LOOKUP, encode_manifest, paged, put_group};
use super::{Directory, Entry, PAGE, SceneRequest, TABLE, write};
use crate::{
    Caller,
    Error::{Corrupt, Invalid, NotFound},
    Result, Store,
    model::{OutlineItem, PAGED_SCENES, check_outline, valid_id},
    parse, scene_insert,
    storage::{Commit, decode},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    id: String,
    revision: i64,
    anchor_id: String,
    before: bool,
    change: Change,
}

#[derive(Deserialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Change {
    Insert {
        title: String,
        #[serde(default)]
        heading: String,
        production_number: Option<String>,
    },
    Move(String),
}

fn detach(items: &mut Vec<OutlineItem>, target: &str) -> bool {
    for (i, item) in items.iter_mut().enumerate() {
        match item {
            OutlineItem::Scene { id } if id == target => {
                items.remove(i);
                return true;
            }
            OutlineItem::Group { children, .. } => {
                if detach(children, target) {
                    return true;
                }
            }
            _ => {}
        }
    }
    false
}

impl Store {
    pub(crate) fn place_script_scene(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        let Request {
            id,
            revision,
            anchor_id,
            before,
            change,
        } = parse(payload)?;
        valid_id(&id)?;
        valid_id(&anchor_id)?;
        let db = &self.0;
        let head = self
            .load_head(&id, revision, Commit::Save)?
            .ok_or(NotFound)?;
        if !paged::is_paged(&head.blob) {
            return Err(Invalid("Use the full editor to arrange this script"));
        }
        let directory = Directory::open(db, &id, revision, &head.blob)?;
        let Directory::Shared { manifest, .. } = &directory else {
            return Err(Corrupt);
        };
        let mut verified = match self.verified_base(&id, revision, &head)? {
            Some(base) => base,
            None => {
                let checked = paged::verify(db, &id, revision, &head.blob, |_| Ok(()))?;
                self.remember_paged(&checked, &head.blob)?;
                self.verified_base(&id, revision, &head)?.ok_or(Corrupt)?
            }
        };
        let anchor = *verified.positions.get(&anchor_id).ok_or(NotFound)?;
        let (prefix, suffix) = manifest.metadata();
        let metadata = [prefix, suffix].concat();
        let previous = decode(&id, revision, &metadata)?;
        if previous.updated_at != head.updated_at || !previous.scenes.is_empty() {
            return Err(Corrupt);
        }
        self.require_media(&previous, caller)?;
        let mut next = decode(&id, revision, &metadata)?;
        let mut keys: Vec<_> = manifest.keys().copied().collect();
        let mut entries = Vec::with_capacity(keys.len() + 1);
        for page in 0..directory.count().div_ceil(PAGE) {
            entries.extend(directory.page(db, &id, page)?);
        }
        if entries.len() != keys.len() || entries.is_empty() || entries[anchor].id != anchor_id {
            return Err(Corrupt);
        }
        let first = entries[0].id.clone();
        let mut position = anchor + usize::from(!before);
        let mut added = 0;
        let (entry, key) = match change {
            Change::Move(scene_id) => {
                valid_id(&scene_id)?;
                let from = *verified.positions.get(&scene_id).ok_or(NotFound)?;
                if from == anchor {
                    return Err(Invalid("Choose another scene as the destination"));
                }
                position -= usize::from(from < position);
                if from == position {
                    return Ok(json!({"id":id,"sceneId":scene_id,"position":from,
                        "revision":revision,"updatedAt":previous.updated_at}));
                }
                if let Some(tree) = &mut next.outline
                    && !detach(tree, &scene_id)
                {
                    return Err(Corrupt);
                }
                (entries.remove(from), keys.remove(from))
            }
            Change::Insert {
                title,
                heading,
                production_number,
            } => {
                if entries.len() >= PAGED_SCENES {
                    return Err(Invalid("A paged script needs 1 to 20,000 scenes"));
                }
                if let Some(number) = &production_number
                    && entries
                        .iter()
                        .filter_map(|e| e.number.as_ref())
                        .any(|n| n.eq_ignore_ascii_case(number))
                {
                    return Err(Invalid("Duplicate production number"));
                }
                let mut scene = scene_insert::blank_scene(title, heading)?;
                scene.production_number = production_number;
                scene.section = self.read_member(
                    &SceneRequest {
                        id: id.clone(),
                        revision,
                        scene_id: anchor_id.clone(),
                        position: anchor,
                    },
                    manifest,
                    anchor,
                    0,
                    |anchor, _| anchor.section.clone(),
                )?;
                if verified.positions.contains_key(&scene.id) {
                    return Err(Invalid("Duplicate scene ID"));
                }
                let bytes = serde_json::to_vec(&scene).map_err(|_| Corrupt)?;
                let entry = Entry::new(&scene, position, 0);
                next.scenes.push(scene);
                next.validate_screenplay()?;
                if !verified.validate(&previous, &next)? || bytes.len() > paged::SCENE {
                    return Err(Invalid("Invalid new scene"));
                }
                added = bytes.len();
                let key = Sha256::digest(&bytes).into();
                let mut query = db.prepare_cached(LOOKUP)?;
                let mut insert = db.prepare_cached(INSERT)?;
                put_group(&mut query, &mut insert, &id, &key, &bytes)?;
                (entry, key)
            }
        };
        let scene_id = entry.id.clone();
        entries.insert(position, entry);
        keys.insert(position, key);
        if next.start_scene_id.is_none() && entries[0].id != first {
            next.start_scene_id = Some(first);
        }
        // The only order-dependent references are the outline leaves and
        // implicit entry point. A blank scene adds no links or dependencies.
        if let Some(tree) = &mut next.outline {
            if !scene_insert::place(tree, &anchor_id, before, std::iter::once(scene_id.as_str())) {
                return Err(Corrupt);
            }
            let mut order = entries.iter().map(|e| e.id.as_str());
            check_outline(tree, 0, &mut HashSet::new(), &mut order)?;
            if order.next().is_some() {
                return Err(Corrupt);
            }
        }
        self.advance(&mut next)?;
        // Only the new paragraph belongs in sparse history. Serializing a
        // source projection here would lose every translation in the script.
        let inserted = std::mem::take(&mut next.scenes);
        let encoded = next.encoded()?;
        next.scenes = inserted;
        if encoded.len() > paged::METADATA {
            return Err(Invalid("Paged script metadata exceeds 4 MiB"));
        }
        let mut body = paged::start_manifest(&encoded, keys.len())?;
        for (i, (key, entry)) in keys.iter().zip(&mut entries).enumerate() {
            body.extend_from_slice(key);
            entry.group = i;
        }
        body.extend_from_slice(&encoded);
        let blob = encode_manifest(db, &id, &body, true)?;
        write(db, TABLE, &id, &blob, &entries)?;
        self.publish_head(&next, Commit::Save)?;
        self.record_revision(&next, Some(&previous), Commit::Save, caller, &blob)?;
        verified.ordered(self, &blob, &next, metadata.len(), encoded.len(), added)?;
        for entry in entries {
            verified.positions.insert(entry.id, entry.group);
        }
        Ok(json!({"id":id, "sceneId":scene_id, "position":position,
            "revision":next.revision,"updatedAt":next.updated_at}))
    }
}
