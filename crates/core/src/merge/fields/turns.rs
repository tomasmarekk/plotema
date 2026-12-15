//! Each scene has one slot per relationship or character arc. Concurrent
//! assignments can involve multiple turns or points, so resolving individual
//! sceneId fields is insufficient. Keep content and order changes independent.
use super::{Context, HashMap, HashSet, Result, Side, Value};
use serde_json::json;

type Positions = HashMap<String, Option<String>>;
type Rows<'a> = HashMap<&'a String, &'a Value>;

fn placement(row: Option<&Value>) -> Option<&str> {
    row?.get("sceneId")?.as_str().filter(|s| !s.is_empty())
}

pub(super) fn resolve(
    ctx: &mut Context,
    path: &mut Vec<String>,
    maps: &[Rows; 3],
    order: &[String],
    moved: &HashSet<&str>,
) -> Result<Positions> {
    let mut occupied = HashMap::new();
    let mut connected = HashMap::<_, Vec<_>>::new();
    let mut pending = Vec::new();
    for id in order {
        let rows = maps.each_ref().map(|m| m.get(id).copied());
        let [base, local, latest] = rows;
        let [before, left, right] = rows.map(placement);
        for scene in [left, right].into_iter().flatten() {
            connected.entry(scene).or_default().push(id);
        }
        // Include both possible outcomes of a move/move or delete/edit
        // conflict. This keeps placement conflict IDs stable across previews.
        let candidates = if base.is_some() && (local.is_none() || latest.is_none()) {
            if local.or(latest) == base && !moved.contains(id.as_str()) {
                continue;
            }
            [left, right]
        } else if base.is_none() && local.is_some() && latest.is_some() {
            [left, right]
        } else if left == right || left == before {
            [right, None]
        } else if right == before {
            [left, None]
        } else {
            [left, right]
        };
        for scene in candidates.into_iter().flatten() {
            if let Some(other) = occupied.insert(scene, id)
                && other != id
            {
                pending.extend([id, other]);
            }
        }
    }
    if pending.is_empty() {
        return Ok(HashMap::new());
    }
    // Taking one side of a collision can displace an adjacent move. Follow
    // the chain, preserving unrelated placements instead of replacing all.
    let mut affected = HashSet::new();
    while let Some(id) = pending.pop() {
        if !affected.insert(id) {
            continue;
        }
        for side in &maps[1..] {
            if let Some(scene) = placement(side.get(id).copied())
                && let Some(neighbors) = connected.remove(scene)
            {
                pending.extend(neighbors);
            }
        }
    }
    let summaries = maps.each_ref().map(|side| {
        Value::Array(
            order
                .iter()
                .filter(|id| affected.contains(id))
                .filter_map(|id| {
                    let row = side.get(id)?;
                    let mut item = json!({"id":id});
                    if let Some(scene) = placement(Some(row)) {
                        item["sceneId"] = json!(scene);
                    }
                    Some(item)
                })
                .collect(),
        )
    });
    path.push("$placement".into());
    let decision = ctx.decide("dependency", path, summaries.each_ref().map(Some), false)?;
    path.pop();
    let donor = &maps[if decision.side == Side::Local { 1 } else { 2 }];
    Ok(affected
        .into_iter()
        .map(|id| {
            let scene = placement(donor.get(id).copied()).map(str::to_owned);
            (id.clone(), scene)
        })
        .collect())
}

pub(super) fn align(row: Option<&Value>, scene: Option<&str>) -> Option<Value> {
    let mut value = row?.clone();
    if let Some(scene) = scene {
        value["sceneId"] = json!(scene);
    } else if let Some(object) = value.as_object_mut() {
        object.remove("sceneId");
    }
    Some(value)
}
