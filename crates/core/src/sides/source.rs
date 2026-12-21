//! Only the open scene needs paragraph text. Keep the scene picker, the
//! current selection and the change list independent of manuscript size.
use super::{Excerpt, MAX_EXCERPTS, Plan};
use crate::{
    Error::{Conflict, Corrupt, Invalid},
    Result, Store,
    interchange::cast,
    model::{Kind, Scene, valid_id},
    parse,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Catalog {
    revision: Option<i64>,
    character_id: String,
    offset: usize,
    #[serde(default)]
    excerpts: Vec<Excerpt>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Open {
    revision: i64,
    scene_id: String,
    source_revision: Option<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Compare {
    revision: i64,
    source_revision: i64,
    plan: Plan,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Search {
    revision: i64,
    query: String,
}

fn number(scene: &Scene, pos: usize) -> String {
    scene
        .production_number
        .as_ref()
        .map(|n| format!("#{n}"))
        .unwrap_or_else(|| format!("{:02}", pos + 1))
}

fn check(items: &[Excerpt]) -> Result<()> {
    if items.len() > MAX_EXCERPTS {
        return Err(Invalid("Too many excerpts"));
    }
    for e in items {
        valid_id(&e.scene_id)?;
        valid_id(&e.first_id)?;
        valid_id(&e.last_id)?;
    }
    Ok(())
}

fn bounds(scene: &Scene, entry: &Excerpt) -> Option<(usize, usize)> {
    let a = scene.blocks.iter().position(|b| b.id == entry.first_id)?;
    let b = scene.blocks.iter().position(|b| b.id == entry.last_id)?;
    (a <= b).then_some((a, b))
}

fn describe(scene: &Scene, pos: usize, q: &Catalog) -> Option<Value> {
    if scene.omitted || !scene.blocks.iter().any(|b| !b.text.trim().is_empty()) {
        return None;
    }
    let character = &q.character_id;
    let speaks = |b: &&crate::model::Block| {
        b.kind == Kind::Dialogue && &b.speaker == character && !b.text.trim().is_empty()
    };
    let speaking = scene.blocks.iter().filter(speaks).count();
    let present = speaking > 0
        || scene
            .cast_ids
            .as_ref()
            .is_some_and(|ids| ids.contains(character))
        || scene.shots.iter().any(|s| s.cast_ids.contains(character))
        || scene
            .blocks
            .iter()
            .any(|b| b.meta.as_ref().and_then(|m| m.listener.as_ref()) == Some(character));
    let mut spans = Vec::new();
    for (index, e) in q
        .excerpts
        .iter()
        .enumerate()
        .filter(|(_, e)| e.scene_id == scene.id)
    {
        if let Some((first, last)) = bounds(scene, e) {
            let blocks = &scene.blocks[first..=last];
            spans.push(json!({"index":index,"first":first,"last":last,
                "spoken":blocks.iter().filter(speaks).count(),
                "nonblank":blocks.iter().any(|b|!b.text.trim().is_empty())}));
        }
    }
    Some(json!({
        "scene":{"id":scene.id,"title":scene.title},
        "position":pos,"number":number(scene,pos),"size":scene.blocks.len(),
        "firstId":scene.blocks.first()?.id,"lastId":scene.blocks.last()?.id,
        "speaking":speaking,"present":present,"spans":spans
    }))
}

fn catalog(db: &Store, id: &str, head: i64, q: Catalog) -> Result<Value> {
    if q.revision.is_some_and(|v| v != head) {
        return Err(Conflict);
    }
    valid_id(&q.character_id)?;
    check(&q.excerpts)?;
    db.with_sides_source(id, head, head, |header, count, _, read| {
        let actors = header.characters.len();
        let total = actors + count;
        if q.offset >= total || (q.offset != 0 && q.revision.is_none()) {
            return Err(Invalid("Invalid sides cursor"));
        }
        let mut characters = Vec::new();
        let mut rows = Vec::new();
        let mut next = q.offset;
        let mut bytes = 0;
        // The cursor counts examined records, including omitted scenes.
        while next < total && next - q.offset < 512 && bytes < 1024 * 1024 {
            if let Some(person) = header.characters.get(next) {
                let profile = person.profile.as_ref();
                let row = json!({"id":person.id,"name":person.name,
                    "profile":{"actor":profile.and_then(|p|p.actor.as_deref()),
                               "aliases":profile.and_then(|p|p.aliases.as_deref())}});
                bytes += serde_json::to_vec(&row).map_err(|_| Corrupt)?.len();
                characters.push(row);
            } else {
                let pos = next - actors;
                if let Some(row) = describe(&read(pos)?, pos, &q) {
                    bytes += serde_json::to_vec(&row).map_err(|_| Corrupt)?.len();
                    rows.push(row);
                }
            }
            next += 1;
        }
        Ok(json!({
            "id":id,"revision":head,"offset":q.offset,"total":total,
            "next":next,"characters":characters,"rows":rows
        }))
    })
}

fn search(db: &Store, id: &str, head: i64, q: Search) -> Result<Value> {
    if q.revision != head {
        return Err(Conflict);
    }
    let needle = q.query.trim().to_lowercase();
    if needle.is_empty() || q.query.len() > 4096 {
        return Err(Invalid("Invalid scene search"));
    }
    db.with_sides_source(id, head, head, |_, count, _, read| {
        let mut positions = Vec::new();
        let matches = |s: &str| s.to_lowercase().contains(&needle);
        for pos in 0..count {
            let scene = read(pos)?;
            if !scene.omitted
                && scene.blocks.iter().any(|b| !b.text.trim().is_empty())
                && (matches(&number(&scene, pos))
                    || matches(&scene.title)
                    || matches(&scene.heading)
                    || scene.section.as_deref().is_some_and(matches)
                    || scene.blocks.iter().any(|b| matches(&b.text)))
            {
                positions.push(pos);
            }
        }
        Ok(json!({"revision":head,"positions":positions}))
    })
}

fn open(db: &Store, id: &str, head: i64, q: Open) -> Result<Value> {
    if q.revision != head {
        return Err(Conflict);
    }
    valid_id(&q.scene_id)?;
    let source = q.source_revision.unwrap_or(head);
    db.with_sides_source(id, head, source, |header, _, positions, read| {
        let Some(&pos) = positions.get(&q.scene_id) else {
            return Ok(Value::Null);
        };
        let mut scene = read(pos)?;
        if scene.omitted || !scene.blocks.iter().any(|b| !b.text.trim().is_empty()) {
            return Ok(Value::Null);
        }
        let names = cast(header);
        for b in &mut scene.blocks {
            b.meta = None;
            b.timing = None;
        }
        let mut speakers = BTreeMap::new();
        for b in &scene.blocks {
            if let Some(name) = names.get(b.speaker.as_str()) {
                speakers.insert(b.speaker.as_str(), name);
            }
        }
        let mut row = json!({
            "id":scene.id,"title":scene.title,"heading":scene.heading,"blocks":scene.blocks
        });
        if let Some(n) = &scene.production_number {
            row["productionNumber"] = json!(n);
        }
        Ok(json!({"revision":source,"number":number(&scene,pos),"scene":row,"speakers":speakers}))
    })
}

// Compare only what can affect the excerpt, including content inserted
// between surviving endpoints. Process each selected scene once per revision.
// A missing, omitted or reversed selection always requires acknowledgement.
fn fingerprints(
    db: &Store,
    id: &str,
    head: i64,
    source: i64,
    plan: &Plan,
) -> Result<Vec<Option<[u8; 32]>>> {
    db.with_sides_source(id, head, source, |header, _, positions, read| {
        let mut grouped = HashMap::<usize, Vec<usize>>::new();
        for (i, e) in plan.excerpts.iter().enumerate() {
            if let Some(&pos) = positions.get(&e.scene_id) {
                grouped.entry(pos).or_default().push(i);
            }
        }
        let mut result = vec![None; plan.excerpts.len()];
        let names = cast(header);
        for (pos, slots) in grouped {
            let mut scene = read(pos)?;
            if scene.omitted {
                continue;
            }
            // Reuse a digest for every selected paragraph, even when a
            // revision now makes two formerly disjoint passages overlap.
            let mut printed = Vec::with_capacity(scene.blocks.len());
            for b in &mut scene.blocks {
                b.meta = None;
                b.timing = None;
                let mut hash = Sha256::new();
                hash.update(serde_json::to_vec(&b).map_err(|_| Corrupt)?);
                if plan.reveal_cast
                    && b.speaker != plan.character_id
                    && let Some(name) = names.get(b.speaker.as_str())
                {
                    hash.update(name.as_bytes());
                }
                printed.push(hash.finalize());
            }
            for i in slots {
                let Some((a, b)) = bounds(&scene, &plan.excerpts[i]) else {
                    continue;
                };
                let mut hash = Sha256::new();
                hash.update(
                    serde_json::to_vec(&(
                        number(&scene, pos),
                        plan.include_headings.then_some(&scene.heading),
                    ))
                    .map_err(|_| Corrupt)?,
                );
                for token in &printed[a..=b] {
                    hash.update(token);
                }
                result[i] = Some(hash.finalize().into());
            }
        }
        Ok(result)
    })
}

pub(super) fn query(
    db: &Store,
    id: &str,
    head: i64,
    action: &str,
    payload: Value,
) -> Result<Value> {
    match action {
        "sidesCatalog" => catalog(db, id, head, parse(payload)?),
        "sidesSearch" => search(db, id, head, parse(payload)?),
        "sidesScene" => open(db, id, head, parse(payload)?),
        "sidesCompare" => {
            let q: Compare = parse(payload)?;
            if q.revision != head {
                return Err(Conflict);
            }
            check(&q.plan.excerpts)?;
            let before = fingerprints(db, id, head, q.source_revision, &q.plan)?;
            let after = fingerprints(db, id, head, head, &q.plan)?;
            let changed: Vec<_> = before
                .into_iter()
                .zip(after)
                .map(|(old, new)| old.is_none() || old != new)
                .collect();
            Ok(json!({"revision":head,"changed":changed}))
        }
        _ => Err(Invalid("Unknown actor sides request")),
    }
}
