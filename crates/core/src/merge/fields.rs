//! Merge leaves independently. Arrays with stable identities receive the
//! same treatment as top-level collections. Anonymous sequences stay atomic.
pub(super) mod payoffs;
mod turns;

use super::{Context, Result, Side, Sides, Value, order};
use serde_json::{Map, json};
use std::collections::{BTreeSet, HashMap, HashSet};

fn natural_text(ctx: &Context, path: &[String]) -> bool {
    let Some(last) = path.last() else {
        return false;
    };
    if path.iter().rev().nth(1).is_some_and(|p| p == "values") {
        return path.len() == 7
            && path[2] == "blocks"
            && path[4] == "meta"
            && ctx.text_fields.contains(last);
    }
    if path.len() == 2 && path[0] == "titlePage"
        || path.len() == 5 && path[0] == "worldTracks" && last == "note"
        || path.len() == 3 && path[0] == "glossary" && matches!(last.as_str(), "source" | "target")
        || path.len() == 3 && path[0] == "writingTerms" && last == "shortcut"
        || path[0] == "characterArcs"
            && matches!(
                last.as_str(),
                "low" | "high" | "motivation" | "action" | "outcome"
            )
        || path.len() == 3 && path[0] == "elements" && matches!(last.as_str(), "category" | "owner")
    {
        return true;
    }
    matches!(
        last.as_str(),
        "name"
            | "title"
            | "heading"
            | "synopsis"
            | "notes"
            | "section"
            | "branch"
            | "summary"
            | "description"
            | "text"
            | "direction"
            | "label"
            | "assignee"
            | "tags"
            | "role"
            | "age"
            | "gender"
            | "aliases"
            | "occupation"
            | "goals"
            | "conflict"
            | "arc"
            | "backstory"
            | "personality"
            | "voice"
            | "actor"
            | "pronunciation"
    ) && (last != "voice" || path.iter().rev().nth(1).is_some_and(|s| s == "profile"))
}

fn decide(
    ctx: &mut Context,
    path: &[String],
    sides: Sides,
    kind: &'static str,
) -> Result<Option<Value>> {
    let styled = kind == "value"
        && path.len() == 5
        && path[0] == "scenes"
        && path[2] == "blocks"
        && path[4] == "text"
        && sides[1..].iter().all(|v| v.is_some_and(Value::is_object));
    let editable = kind == "value"
        && natural_text(ctx, path)
        && (styled || sides[1..].iter().all(|v| v.is_some_and(Value::is_string)));
    let answer = ctx.decide(kind, path, sides, editable)?;
    Ok(match answer.side {
        Side::Local => sides[1].cloned(),
        Side::Latest => sides[2].cloned(),
        Side::Custom if styled => Some(custom_wording(
            sides[1].unwrap(),
            sides[2].unwrap(),
            answer.text.as_deref().unwrap(),
        )?),
        Side::Custom => answer.text.map(Value::String),
    })
}

// For newly written wording keep a style only when both sides agree on
// its placement. In particular a span cannot cross into an unrelated word
// merely because the new text happens to be the same length.
fn custom_wording(local: &Value, latest: &Value, text: &str) -> Result<Value> {
    let remap = |pair: &Value| -> Result<_> {
        let marks: Vec<crate::emphasis::Emphasis> = pair
            .get("emphasis")
            .map(|v| serde_json::from_value(v.clone()))
            .transpose()
            .map_err(|_| crate::Error::Corrupt)?
            .unwrap_or_default();
        let source = pair["text"].as_str().ok_or(crate::Error::Corrupt)?;
        Ok(crate::emphasis::remap(&marks, source, text))
    };
    let mut pair = json!({"text": text});
    let marks = remap(local)?;
    if !marks.is_empty() && marks == remap(latest)? {
        pair["emphasis"] = json!(marks);
    }
    Ok(pair)
}

pub(super) fn entity(
    ctx: &mut Context,
    path: &mut Vec<String>,
    sides: Sides,
    moved: bool,
) -> Result<Option<Value>> {
    match sides {
        [None, Some(a), Some(b)] if a != b => decide(ctx, path, sides, "add"),
        [Some(before), None, Some(after)] | [Some(before), Some(after), None]
            if moved || before != after =>
        {
            decide(ctx, path, sides, "delete")
        }
        _ => leaf(ctx, path, sides),
    }
}

// Several fields can represent one decision. A clip offset belongs to its
// audio file, just as an omission belongs to its production number.
fn coupled(
    ctx: &mut Context,
    path: &mut Vec<String>,
    sides: Sides,
    required: Option<&str>,
    related: &[&str],
    marker: &str,
) -> Result<Option<Value>> {
    let pairs = sides.map(|side| {
        let row = side?;
        let mut pair = Map::new();
        if let Some(first) = required {
            pair.insert(first.into(), row.get(first)?.clone());
        }
        for &field in related {
            if let Some(value) = row.get(field) {
                pair.insert(field.into(), value.clone());
            }
        }
        Some(Value::Object(pair))
    });
    let pairs = pairs.each_ref().map(Option::as_ref);
    let [base, local, latest] = pairs;
    if local == latest || local == base {
        return Ok(latest.cloned());
    }
    if latest == base {
        return Ok(local.cloned());
    }
    path.push(marker.into());
    let result = decide(ctx, path, pairs, "value");
    path.pop();
    result
}

fn leaf(ctx: &mut Context, path: &mut Vec<String>, sides: Sides) -> Result<Option<Value>> {
    let [base, local, latest] = sides;
    if local == latest || local == base {
        return Ok(latest.cloned());
    }
    if latest == base {
        return Ok(local.cloned());
    }
    // Suppression is for one exact spelling. A concurrent rename or shortcut
    // must not silently become part of a newly hidden suggestion.
    if path.len() == 2 && path[0] == "writingTerms" {
        let hidden = |row: Option<&Value>| row.is_some_and(|v| v["hidden"] == true);
        if hidden(local) != hidden(latest) {
            return decide(ctx, path, sides, "value");
        }
    }
    // Shot order and panel durations form a single edit. Concurrent cuts
    // (including removal of all shots) require an explicit choice per scene.
    if path.len() == 3 && path[0] == "scenes" && path[2] == "shots" {
        return decide(ctx, path, sides, "value");
    }
    // Reattaching a quote is one decision. Never take the offset from a
    // different selection, even if both users stayed on the same line.
    if path.len() == 3 && path[0] == "breakdown" && path[2] == "anchor" {
        return decide(ctx, path, sides, "value");
    }
    // Both halves identify one typed record. The same ID may name a
    // character, a location and a world entry in the same project.
    if path.len() == 5 && path[0] == "worldTracks" && path[2] == "states" && path[4] == "link"
        || path.len() == 3 && path[0] == "mapMarks" && path[2] == "link"
    {
        return decide(ctx, path, sides, "value");
    }
    // Both parts select a single event. Merging them independently could
    // switch a trigger to an unrelated choice with the same ID as a scene.
    if path.len() == 5 && path[0] == "objectives" && path[2] == "stages" && path[4] == "trigger" {
        return decide(ctx, path, sides, "value");
    }
    // The history predicate includes its combinator. A concurrent change
    // to "any" must not silently change the meaning of new prerequisites.
    if path.len() == 5 && path[0] == "scenes" && path[2] == "choices" && path[4] == "prior" {
        return decide(ctx, path, sides, "value");
    }
    // Keep a response's eligibility and effects together. A mode change
    // must not reinterpret a different writer's tests or fire new effects.
    if path.len() == 5 && path[0] == "responses" && path[2] == "variants" && path[4] == "logic" {
        return decide(ctx, path, sides, "value");
    }
    // The setup set and its semantics are one authoring decision.
    if path.len() == 5 && path[0] == "storylines" && path[2] == "beats" && path[4] == "payoff" {
        return decide(ctx, path, sides, "value");
    }
    // Clearing the last production cell can remove the values bag or even
    // all metadata. Merge that as clearing its keys, so a change to another
    // column or the assignment on the other side survives independently.
    let production = (path.len() == 5
        && path[2] == "blocks"
        && path[4] == "meta"
        && sides.iter().flatten().any(|v| v.get("values").is_some()))
        || (path.len() == 6 && path[2] == "blocks" && path[4] == "meta" && path[5] == "values");
    let title_page = path.len() == 1 && path[0] == "titlePage";
    let timing = path.len() == 5 && path[2] == "blocks" && path[4] == "timing";
    if (production || title_page || timing) && (local.is_none() || latest.is_none()) {
        let empty = Value::Object(Map::new());
        let merged = leaf(
            ctx,
            path,
            [base, local.or(Some(&empty)), latest.or(Some(&empty))],
        )?;
        return Ok(merged.filter(|v| v.as_object().is_none_or(|m| !m.is_empty())));
    }
    // Metadata bags contain independent optional fields. Removing an entire
    // bag and modifying one child is still a visible delete/edit conflict.
    if local.is_some_and(Value::is_object)
        && latest.is_some_and(Value::is_object)
        && base.is_none_or(Value::is_object)
    {
        let keys: BTreeSet<_> = sides
            .iter()
            .flatten()
            .flat_map(|v| v.as_object().unwrap().keys())
            .collect();
        let mut object = Map::new();
        // Never combine points from one plan with a floor or shape from
        // another. Text, links and colors are still independent edits.
        let placement: &[&str] = if path.len() == 2 {
            super::dependencies::maps::placement(&path[0])
        } else if path.len() == 4
            && path[0] == "storylines"
            && path[2] == "beats"
            && sides
                .iter()
                .flatten()
                .any(|side| side.get("anchor").is_some())
        {
            &["sceneId", "anchor"]
        } else {
            &[]
        };
        if !placement.is_empty()
            && let Some(Value::Object(values)) =
                coupled(ctx, path, sides, None, placement, "$placement")?
        {
            object.extend(values);
        }
        let styled = path.len() == 4
            && path[0] == "scenes"
            && path[2] == "blocks"
            && sides
                .iter()
                .flatten()
                .any(|side| side.get("emphasis").is_some());
        let knowledge = path.len() == 4 && path[0] == "facts" && path[2] == "events";
        let world_event = path.len() == 4 && path[0] == "worldTracks" && path[2] == "events";
        if world_event {
            // Either part may be absent. Mixing two edits could create a
            // transition neither author wrote, or clear both halves.
            let transition = coupled(ctx, path, sides, None, &["expected", "next"], "$action")?;
            if let Some(Value::Object(values)) = transition {
                object.extend(values);
            }
        }
        let stage = path.len() == 4 && path[0] == "objectives" && path[2] == "stages";
        let paired_requirements = stage
            && sides[1..]
                .iter()
                .any(|side| side.and_then(|v| v.get("mode")) != base.and_then(|v| v.get("mode")));
        for key in keys {
            if placement.contains(&key.as_str()) {
                continue;
            }
            if world_event && matches!(key.as_str(), "expected" | "next") {
                continue;
            }
            // Text and UTF-16 offsets share one coordinate system. Even a
            // formatting-only edit must conflict with concurrent wording.
            if styled && (key == "text" || key == "emphasis") {
                if key == "text"
                    && let Some(Value::Object(pair)) =
                        coupled(ctx, path, sides, Some("text"), &["emphasis"], "text")?
                {
                    object.extend(pair);
                }
                continue;
            }
            // Changing the subject of a disclosure cannot implicitly combine
            // with another author's new recipient or assertion type.
            if knowledge && matches!(key.as_str(), "kind" | "characterId" | "recipientId") {
                if key == "kind"
                    && let Some(Value::Object(action)) = coupled(
                        ctx,
                        path,
                        sides,
                        Some("kind"),
                        &["characterId", "recipientId"],
                        "$action",
                    )?
                {
                    object.extend(action);
                }
                continue;
            }
            if paired_requirements && (key == "mode" || key == "requires") {
                if key == "mode"
                    && let Some(Value::Object(pair)) =
                        coupled(ctx, path, sides, Some("mode"), &["requires"], "$requires")?
                {
                    object.extend(pair);
                }
                continue;
            }
            if timing
                && (key == "audioId" || key == "offsetMs")
                && sides[1..].iter().any(|side| {
                    side.and_then(|v| v.get("audioId")) != base.and_then(|v| v.get("audioId"))
                })
            {
                if key == "audioId"
                    && let Some(Value::Object(pair)) =
                        coupled(ctx, path, sides, Some("audioId"), &["offsetMs"], "audioId")?
                {
                    object.extend(pair);
                }
                continue;
            }
            if path.len() == 2 && path[0] == "scenes" {
                if key == "omitted" {
                    continue;
                }
                if key == "productionNumber" {
                    let label = coupled(
                        ctx,
                        path,
                        sides,
                        Some("productionNumber"),
                        &["omitted"],
                        "$production",
                    )?;
                    if let Some(Value::Object(label)) = label {
                        object.extend(label);
                    }
                    continue;
                }
            }
            path.push(key.clone());
            let fields = sides.map(|s| s.and_then(|v| v.get(key)));
            if let Some(value) = leaf(ctx, path, fields)? {
                object.insert(key.clone(), value);
            }
            path.pop();
        }
        Ok(Some(Value::Object(object)))
    } else if sides.iter().flatten().all(|v| v.is_array()) {
        let name = path.last().map(String::as_str).unwrap_or_default();
        let arrays = sides.map(|s| {
            s.and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or_default()
        });
        if matches!(
            name,
            "assetIds" | "castIds" | "characterIds" | "storylineIds" | "requires" | "initial"
        ) {
            let ids = arrays.map(|list| {
                list.iter()
                    .map(|v| v.as_str().unwrap().to_string())
                    .collect::<Vec<_>>()
            });
            let sets = ids.each_ref().map(|v| v.iter().collect::<HashSet<_>>());
            let mut merged = order::merge(ctx, path, ids.each_ref().map(Vec::as_slice), false)?;
            merged
                .retain(|id| !sets[0].contains(id) || sets[1].contains(id) && sets[2].contains(id));
            Ok(Some(Value::Array(
                merged.into_iter().map(Value::String).collect(),
            )))
        } else if matches!(name, "links" | "after")
            || (matches!(name, "beats" | "turns" | "points" | "options" | "fields")
                && arrays
                    .iter()
                    .flat_map(|s| s.iter())
                    .all(|v| v["id"].is_string()))
        {
            let significant = name == "beats";
            let ids = arrays.map(|list| {
                list.iter()
                    .map(|v| {
                        if name == "after" {
                            v["eventId"].as_str().unwrap().to_string()
                        } else if name == "links" {
                            format!(
                                "{}:{}",
                                v["kind"].as_str().unwrap(),
                                v["target"].as_str().unwrap()
                            )
                        } else {
                            v["id"].as_str().unwrap().to_string()
                        }
                    })
                    .collect::<Vec<_>>()
            });
            let maps = std::array::from_fn::<_, 3, _>(|i| {
                ids[i].iter().zip(arrays[i]).collect::<HashMap<_, _>>()
            });
            let ordered = order::merge(ctx, path, ids.each_ref().map(Vec::as_slice), significant)?;
            let moved = order::moved(&ids[0], &ids[1])
                .into_iter()
                .chain(order::moved(&ids[0], &ids[2]))
                .collect::<HashSet<_>>();
            let placement = if matches!(name, "turns" | "points") {
                turns::resolve(ctx, path, &maps, &ordered, &moved)?
            } else {
                HashMap::new()
            };
            let payoffs = if significant {
                payoffs::resolve(ctx, path, &maps, &ordered, &moved)?
            } else {
                HashMap::new()
            };
            let mut result = Vec::new();
            for id in ordered {
                path.push(id.clone());
                let fields = maps.each_ref().map(|m| m.get(&id).copied());
                let aligned;
                let fields = if let Some(scene) = placement.get(&id) {
                    aligned = fields.map(|row| turns::align(row, scene.as_deref()));
                    aligned.each_ref().map(Option::as_ref)
                } else if let Some(&donor) = payoffs.get(&id) {
                    aligned = payoffs::align(fields, donor);
                    aligned.each_ref().map(Option::as_ref)
                } else {
                    fields
                };
                if let Some(row) = entity(ctx, path, fields, moved.contains(id.as_str()))? {
                    result.push(row);
                }
                path.pop();
            }
            Ok(Some(Value::Array(result)))
        } else {
            decide(ctx, path, sides, "value")
        }
    } else {
        let kind = if base.is_some() && (local.is_none() || latest.is_none()) {
            "delete"
        } else {
            "value"
        };
        decide(ctx, path, sides, kind)
    }
}
