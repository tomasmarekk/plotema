//! Compare the author's stored base with the current head under the same
//! write transaction. A client cannot declare which other scenes changed.
use super::{LOOKUP, MAGIC, Manifest, directory::decode_group, read_scene, unpack};
use crate::{
    Error::{Conflict, Corrupt},
    Result, Store,
    model::{MAX_BYTES, Project, Scene},
    storage::{decode, incremental::local_change},
};
use rusqlite::params;
use std::collections::{HashMap, HashSet};

pub(in crate::storage) fn check_edit(old: &Scene, next: &Scene) -> Result<()> {
    if !local_change(old, next, false) {
        return Err(Conflict);
    }
    for (a, b) in old.choices.iter().zip(&next.choices) {
        if a.target != b.target
            || a.condition != b.condition
            || a.effect != b.effect
            || a.once != b.once
            || serde_json::to_vec(&a.logic).map_err(|_| Corrupt)?
                != serde_json::to_vec(&b.logic).map_err(|_| Corrupt)?
        {
            return Err(Conflict);
        }
    }
    Ok(())
}

pub(super) fn check_metadata(mut base: Project, head: Project) -> Result<()> {
    if !base.scenes.is_empty() || !head.scenes.is_empty() {
        return Err(Corrupt);
    }
    base.revision = head.revision;
    base.updated_at = head.updated_at;
    if base.encoded()? != head.encoded()? {
        return Err(Conflict);
    }
    Ok(())
}

fn metadata(id: &str, revision: i64, manifest: &Manifest) -> Result<Project> {
    let (prefix, suffix) = manifest.metadata();
    decode(id, revision, &[prefix, suffix].concat())
}

// A shared manifest key proves equality for the entire group, not a
// conflict for every scene in a changed group. Compare members by identity.
// A full save can repack short scenes across a group boundary.
fn changed_pairs(
    store: &Store,
    id: &str,
    base: i64,
    revision: i64,
    old: &[u8],
    new: &[u8],
) -> Result<(Vec<Scene>, Vec<Scene>)> {
    if let (Some(a), Some(b)) = (old.strip_prefix(MAGIC), new.strip_prefix(MAGIC)) {
        let a = Manifest::read(a)?;
        let b = Manifest::read(b)?;
        check_metadata(metadata(id, base, &a)?, metadata(id, revision, &b)?)?;
        if a.count == b.count {
            let mut query = store.0.prepare_cached(LOOKUP)?;
            let mut remaining = [MAX_BYTES; 2];
            let mut left = Vec::new();
            let mut right = Vec::new();
            for (before, after) in a.keys().zip(b.keys()) {
                if before == after {
                    continue;
                }
                for ((key, out), budget) in [(before, &mut left), (after, &mut right)]
                    .into_iter()
                    .zip(&mut remaining)
                {
                    let bytes = read_scene(&mut query, id, key, *budget)?.ok_or(Corrupt)?;
                    *budget -= bytes.len();
                    out.extend(decode_group(&bytes)?);
                }
                if left.len() != right.len() {
                    break;
                }
            }
            if left.len() == right.len() {
                return Ok((left, right));
            }
        }
    }
    let mut a = decode(id, base, &unpack(&store.0, id, old)?.data)?;
    let mut b = decode(id, revision, &unpack(&store.0, id, new)?.data)?;
    a.validate().map_err(|_| Corrupt)?;
    b.validate().map_err(|_| Corrupt)?;
    let pairs = (std::mem::take(&mut a.scenes), std::mem::take(&mut b.scenes));
    check_metadata(a, b)?;
    Ok(pairs)
}

pub(in crate::storage) fn incoming(
    store: &Store,
    id: &str,
    base: i64,
    revision: i64,
    head: &[u8],
    edits: &HashMap<String, Scene>,
) -> Result<Vec<Scene>> {
    let original = original_document(store, id, base, revision)?;
    let (prior, latest) = changed_pairs(store, id, base, revision, &original, head)?;
    if prior.len() != latest.len() {
        return Err(Conflict);
    }
    let lines: HashSet<_> = edits
        .values()
        .flat_map(|s| s.blocks.iter().map(|b| &b.id))
        .collect();
    let mut incoming = Vec::new();
    for (old, new) in prior.iter().zip(latest) {
        if old.id != new.id {
            return Err(Conflict);
        }
        if serde_json::to_vec(old).map_err(|_| Corrupt)?
            == serde_json::to_vec(&new).map_err(|_| Corrupt)?
        {
            continue;
        }
        if edits.contains_key(&old.id)
            || old
                .blocks
                .iter()
                .chain(&new.blocks)
                .any(|b| lines.contains(&b.id))
        {
            return Err(Conflict);
        }
        check_edit(old, &new)?;
        incoming.push(new);
    }
    Ok(incoming)
}

pub(super) fn original_document(
    store: &Store,
    id: &str,
    base: i64,
    revision: i64,
) -> Result<Vec<u8>> {
    // Never write through a restore, an archive cycle or an incomplete history.
    if base < 1
        || base >= revision
        || store.0.query_row(
            "SELECT COUNT(*) FROM revision_provenance
         WHERE project_id=?1 AND revision>?2 AND revision<=?3 AND operation='save'",
            params![id, base, revision],
            |row| row.get::<_, i64>(0),
        )? != revision - base
    {
        return Err(Conflict);
    }
    let (_, original) = store.revision_bytes(id, Some(base), true)?;
    Ok(original)
}

// In a paged script each digest covers one complete scene, including its
// production data. The current directory and scene ID are checked separately.
// Never use a title, visible text or a client-provided hash as proof of equality.
pub(super) fn paged_scene(
    store: &Store,
    id: &str,
    position: usize,
    base: i64,
    revision: i64,
    head: &Manifest,
) -> Result<usize> {
    let original = original_document(store, id, base, revision)?;
    let before = Manifest::open(&store.0, id, &original)?
        .filter(|m| m.paged)
        .ok_or(Conflict)?;
    if !head.paged {
        return Err(Conflict);
    }
    let original = before.keys().nth(position).ok_or(Conflict)?;
    let current = head
        .keys()
        .position(|key| key == original)
        .ok_or(Conflict)?;
    compatible_headers(store, id, base, revision, &before, head)?;
    Ok(current)
}

// A changed scene can still be compared in the editor if both revisions
// use the same character and story definitions. Writes also require the
// original scene digest above.
pub(super) fn compatible_headers(
    store: &Store,
    id: &str,
    base: i64,
    revision: i64,
    before: &Manifest,
    head: &Manifest,
) -> Result<()> {
    let mut prior = metadata(id, base, before)?;
    let latest = metadata(id, revision, head)?;
    // Reordering can make the old implicit start explicit. Verify that the
    // same scene still starts the story before accepting that transition.
    if prior.start_scene_id.is_none() && latest.start_scene_id.is_some() {
        let key = before.keys().next().ok_or(Corrupt)?;
        let mut query = store.0.prepare_cached(LOOKUP)?;
        let data = read_scene(&mut query, id, key, super::paged::SCENE)?.ok_or(Corrupt)?;
        let first: Scene = serde_json::from_slice(&data).map_err(|_| Corrupt)?;
        prior.start_scene_id = Some(first.id);
    }
    // The ordered outline is maintained jointly with the scene directory.
    // Neither a paragraph nor a scene draft can write outline metadata.
    prior.outline = None;
    let mut latest = latest;
    latest.outline = None;
    // A choice on a different scene may have introduced more variables.
    // Each edit starts from the current head. The old declarations must
    // still be present in order, with all their original values.
    let old = prior.variables.as_deref().unwrap_or_default();
    let current_variables = latest.variables.as_deref().unwrap_or_default();
    if current_variables.len() > old.len() && current_variables.starts_with(old) {
        prior.variables = None;
        latest.variables = None;
    }
    check_metadata(prior, latest)
}
