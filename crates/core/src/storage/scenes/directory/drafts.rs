//! Draft reviews compare source wording. Localized content remains in its
//! immutable scene record until an accepted decision touches that scene.
use super::super::{INSERT, LOOKUP, encode_manifest, paged, put_group, read_scene};
use super::{Entry, Key, Manifest, TABLE, write};
use crate::{
    Caller,
    Error::{Conflict, Corrupt, Invalid},
    Result, Store,
    model::{Project, Scene, valid_id},
    parse,
    storage::Commit,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Source {
    id: String,
    revision: Option<i64>,
    source_revision: Option<i64>,
    #[serde(default)]
    offset: usize,
}

// Changes outside the displayed text can invalidate a saved decision. Use
// the same canonical representation on both sides of a storage transition.
fn fingerprint(item: &impl Serialize) -> Result<String> {
    let data = serde_json::to_vec(item).map_err(|_| Corrupt)?;
    Ok(STANDARD.encode(Sha256::digest(data)))
}

fn manuscript_scene(s: &Scene) -> Result<Value> {
    let mut blocks = Vec::with_capacity(s.blocks.len());
    for b in &s.blocks {
        blocks.push(json!({"id":b.id,"kind":b.kind,"speaker":b.speaker,"text":b.text,"reviewKey":fingerprint(b)?}));
    }
    let mut choices = Vec::with_capacity(s.choices.len());
    for c in &s.choices {
        choices
            .push(json!({"id":c.id,"target":c.target,"label":c.label,"reviewKey":fingerprint(c)?}));
    }
    let mut row = json!({
        "id": s.id, "title": s.title, "heading": s.heading, "omitted": s.omitted,
        "status": s.status, "reviewKey": fingerprint(s)?
    });
    if let Some(number) = &s.production_number {
        row["productionNumber"] = json!(number);
    }
    row["blocks"] = Value::Array(blocks);
    row["choices"] = Value::Array(choices);
    Ok(row)
}

pub(crate) struct DraftSnapshot {
    pub project: Project,
    pub pages: Option<DraftPages>,
}

pub(crate) struct DraftPages {
    originals: HashMap<String, Key>,
    keys: Vec<Key>,
    changed: Vec<(usize, Option<Key>)>,
    size: usize,
    source: usize,
}

impl Store {
    pub(crate) fn draft_source(&self, payload: Value) -> Result<Value> {
        let Source {
            id,
            revision,
            source_revision,
            offset,
        } = parse(payload)?;
        valid_id(&id)?;
        let (head, blob) = self.revision_bytes(&id, None, true)?;
        if revision.is_some_and(|r| r != head) || (offset != 0 && revision.is_none()) {
            return Err(Conflict);
        }
        let version = source_revision.unwrap_or(head);
        self.with_sides_source(&id, head, version, |p, count, _, read| {
            if offset >= count {
                return Err(Invalid("Invalid manuscript offset"));
            }
            let mut view = json!({
                "id": id, "revision": head, "sourceRevision": version,
                "paged": paged::is_paged(&blob), "offset": offset, "count": count
            });
            if offset == 0 {
                view["title"] = json!(p.title);
                view["characters"] = Value::Array(
                    p.characters
                        .iter()
                        .map(|c| {
                            let aliases = c.profile.as_ref().and_then(|v| v.aliases.as_ref());
                            let mut row = json!({"id": c.id, "name": c.name});
                            if let Some(value) = aliases {
                                row["profile"] = json!({"aliases": value});
                            }
                            row
                        })
                        .collect(),
                );
            }
            let mut rows = Vec::new();
            let mut bytes = 0;
            for i in offset..count.min(offset + 128) {
                let row = manuscript_scene(&read(i)?)?;
                bytes += serde_json::to_vec(&row).map_err(|_| Corrupt)?.len();
                rows.push(row);
                if bytes >= 2 * 1024 * 1024 {
                    break;
                }
            }
            view["scenes"] = Value::Array(rows);
            Ok(view)
        })
    }

    pub(crate) fn draft_snapshot(
        &self,
        id: &str,
        revision: i64,
        historical: bool,
    ) -> Result<DraftSnapshot> {
        valid_id(id)?;
        let (version, blob) = self.revision_bytes(id, historical.then_some(revision), true)?;
        if version != revision {
            return Err(Conflict);
        }
        if !paged::is_paged(&blob) {
            return Ok(DraftSnapshot {
                project: self.snapshot(id, Some(version), true)?,
                pages: None,
            });
        }
        let checked = if historical {
            paged::verify_contents(&self.0, id, revision, &blob, |_| Ok(()))?
        } else {
            paged::verify(&self.0, id, revision, &blob, |_| Ok(()))?
        };
        let manifest = Manifest::open(&self.0, id, &blob)?.ok_or(Corrupt)?;
        let (prefix, suffix) = manifest.metadata();
        let originals = checked
            .project
            .scenes
            .iter()
            .map(|s| s.id.clone())
            .zip(manifest.keys().copied())
            .collect();
        Ok(DraftSnapshot {
            project: checked.project,
            pages: Some(DraftPages {
                originals,
                keys: Vec::with_capacity(manifest.count),
                changed: Vec::new(),
                size: checked
                    .size
                    .checked_sub(prefix.len() + suffix.len())
                    .ok_or(Corrupt)?,
                source: checked.source,
            }),
        })
    }

    fn draft_record(&self, id: &str, key: &Key) -> Result<(Scene, usize)> {
        let mut lookup = self.0.prepare_cached(LOOKUP)?;
        let data = read_scene(&mut lookup, id, key, paged::SCENE)?.ok_or(Corrupt)?;
        Ok((
            serde_json::from_slice(&data).map_err(|_| Corrupt)?,
            data.len(),
        ))
    }
}

impl DraftPages {
    // Placement can only insert, never remove or reorder existing paragraphs.
    // Fail closed on any mismatch before replacing the localized record.
    pub(crate) fn begin(
        &mut self,
        db: &Store,
        id: &str,
        scene: &mut Scene,
        touched: bool,
    ) -> Result<bool> {
        let Some(key) = self.originals.remove(&scene.id) else {
            self.size += 1; // separator for a new scene
            self.changed.push((self.keys.len(), None));
            return Ok(true);
        };
        if !touched {
            self.keys.push(key);
            return Ok(false);
        }
        let (original, bytes) = db.draft_record(id, &key)?;
        if original.id != scene.id || original.choices.len() != scene.choices.len() {
            return Err(Corrupt);
        }
        self.size = self.size.checked_sub(bytes).ok_or(Corrupt)?;
        self.source = self
            .source
            .checked_sub(paged::source_size(&original)?)
            .ok_or(Corrupt)?;
        let mut blocks = scene.blocks.iter_mut();
        for old in original.blocks {
            let b = blocks.find(|b| b.id == old.id).ok_or(Corrupt)?;
            if let Some(translations) = old.meta.and_then(|m| m.translations) {
                b.meta.get_or_insert_default().translations = Some(translations);
            }
        }
        for (c, old) in scene.choices.iter_mut().zip(original.choices) {
            if c.id != old.id {
                return Err(Corrupt);
            }
            c.translations = old.translations;
        }
        self.changed.push((self.keys.len(), Some(key)));
        Ok(true)
    }

    pub(crate) fn stage(
        &mut self,
        db: &Store,
        id: &str,
        scene: &mut Scene,
        commit: Option<Caller<'_>>,
    ) -> Result<()> {
        let data = serde_json::to_vec(scene).map_err(|_| Corrupt)?;
        if data.len() > paged::SCENE {
            return Err(Invalid("A scene exceeds 4 MiB"));
        }
        self.size += data.len();
        self.source += paged::without_translations(scene)?;
        let key = Sha256::digest(&data).into();
        if let Some(caller) = commit {
            db.check_scene_writer(id, &scene.id, caller)?;
            let mut lookup = db.0.prepare_cached(LOOKUP)?;
            let mut insert = db.0.prepare_cached(INSERT)?;
            put_group(&mut lookup, &mut insert, id, &key, &data)?;
        }
        self.keys.push(key);
        Ok(())
    }

    pub(crate) fn finish(
        self,
        db: &Store,
        next: &mut Project,
        commit: Option<Caller<'_>>,
    ) -> Result<()> {
        if !self.originals.is_empty() || self.keys.len() != next.scenes.len() {
            return Err(Corrupt);
        }
        next.validate_paged()?;
        let scenes = std::mem::take(&mut next.scenes);
        let revision = next.revision;
        db.advance(next)?;
        let encoded = next.encoded()?;
        if encoded.len() > paged::METADATA
            || self.size + encoded.len() > paged::TOTAL
            || self.source > paged::SOURCE
        {
            return Err(Invalid("Changes exceed the paged script limits"));
        }
        let Some(caller) = commit else {
            return Ok(());
        };
        let id = &next.id;
        let (_, _, previous, _) = db.script_metadata(id, revision)?;
        db.require_media(next, caller)?;
        let mut body = paged::start_manifest(&encoded, self.keys.len())?;
        for key in &self.keys {
            body.extend_from_slice(key);
        }
        body.extend_from_slice(&encoded);
        let blob = encode_manifest(&db.0, id, &body, true)?;
        let entries: Vec<_> = scenes
            .iter()
            .enumerate()
            .map(|(i, s)| Entry::new(s, i, 0))
            .collect();
        write(&db.0, TABLE, id, &blob, &entries)?;
        db.publish_head(next, Commit::Save)?;
        db.record_revision(next, Some(&previous), Commit::Save, caller, &blob)?;
        let mut destinations = HashMap::new();
        for &(i, _) in &self.changed {
            let s = &scenes[i];
            for key in s
                .blocks
                .iter()
                .map(|b| &b.id)
                .chain(s.choices.iter().map(|c| &c.id))
            {
                destinations.insert(key.as_str(), i);
            }
        }
        let read = |key: &Key| db.draft_record(id, key).map(|pair| pair.0);
        let originals = self
            .changed
            .iter()
            .filter_map(|(_, key)| key.as_ref().map(read));
        crate::line_history::record_restored_scenes(
            &db.0,
            &previous,
            next,
            originals,
            destinations,
            |i| read(&self.keys[i]),
        )
    }
}
