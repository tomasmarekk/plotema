//! Assemble only the live passages in a filtered suggestion review. Replies
//! share the normal project review budget. No scene body is sent to the desk.
use super::{BlockKind, Conflict, CorruptReview, Invalid, MAX_BYTES, Result, ReviewRoute, Store};
use crate::model::{Scene, Status, Translation};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

fn approvals(translations: Option<&BTreeMap<String, Translation>>) -> Value {
    Value::Object(
        translations
            .into_iter()
            .flatten()
            .filter(|(_, t)| t.status == Status::Final)
            .map(|(key, _)| (key.clone(), json!({"status":"final"})))
            .collect(),
    )
}

fn project_scene(scene: &Scene, targets: &HashSet<&str>, speakers: &mut HashSet<String>) -> Value {
    let mut blocks = Vec::new();
    let mut adjacent = false;
    for block in &scene.blocks {
        let selected = targets.contains(block.id.as_str());
        // A direction can affect the next spoken line. Retain the immediate
        // neighbor's kind even for intervening action, to prevent false adjacency.
        if !selected && !adjacent {
            continue;
        }
        adjacent = selected && block.kind == BlockKind::Parenthetical;
        let mut line = json!({"id":block.id,"kind":block.kind,"speaker":"","text":""});
        if selected {
            line["text"] = json!(block.text);
            line["emphasis"] = json!(block.emphasis);
        }
        if selected || block.kind == BlockKind::Dialogue {
            if !block.speaker.is_empty() {
                speakers.insert(block.speaker.clone());
                line["speaker"] = json!(block.speaker);
            }
            if let Some(meta) = &block.meta {
                line["meta"] = json!({"status":meta.status, "voice":meta.voice,
                    "translations":approvals(meta.translations.as_ref())});
            }
        }
        blocks.push(line);
    }
    let choices = scene
        .choices
        .iter()
        .filter(|c| targets.contains(c.id.as_str()))
        .map(|c| {
            json!({"id":c.id,"target":c.target,"label":c.label,
            "translations":approvals(c.translations.as_ref())})
        })
        .collect::<Vec<_>>();
    json!({"id":scene.id,"title":scene.title,"status":scene.status,"blocks":blocks,"choices":choices})
}

pub(super) fn context(
    store: &Store,
    id: &str,
    revision: i64,
    routes: Option<&HashMap<i64, ReviewRoute>>,
    threads: &Value,
) -> Result<Value> {
    let threads = threads.as_array().ok_or(CorruptReview)?;
    let mut groups = BTreeMap::new();
    for thread in threads {
        let key = thread["id"].as_i64().ok_or(CorruptReview)?;
        let route = routes.ok_or(Conflict)?.get(&key).ok_or(CorruptReview)?;
        if route.removed {
            continue;
        }
        let target = thread["anchor"]["targetId"].as_str().ok_or(CorruptReview)?;
        let group = groups
            .entry(route.position.ok_or(CorruptReview)?)
            .or_insert_with(|| (&route.scene_id, HashSet::new()));
        if *group.0 != route.scene_id {
            return Err(CorruptReview);
        }
        group.1.insert(target);
    }
    let mut scenes = Vec::new();
    let mut speakers = HashSet::new();
    let mut characters = Vec::new();
    let mut remaining = MAX_BYTES as usize;
    if let Some(last) = groups.keys().next_back() {
        store.visit_review_scenes(
            id,
            revision,
            groups.keys().copied(),
            |position, scene, project| {
                let (expected, targets) = &groups[&position];
                if **expected != scene.id {
                    return Err(CorruptReview);
                }
                let row = project_scene(scene, targets, &mut speakers);
                // Old anchors can now reference much longer replacement passages.
                remaining = remaining
                    .checked_sub(serde_json::to_vec(&row).map_err(|_| CorruptReview)?.len())
                    .ok_or(Invalid("Narrow the suggestion review"))?;
                scenes.push(row);
                if position == *last {
                    characters.extend(
                        project
                            .characters
                            .iter()
                            .filter(|c| speakers.contains(&c.id))
                            .map(|c| json!({"id":c.id,"name":c.name})),
                    );
                }
                Ok(())
            },
        )?;
    }
    Ok(json!({"scenes":scenes,"characters":characters}))
}
