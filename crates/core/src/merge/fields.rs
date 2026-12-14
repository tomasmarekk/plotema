//! Merge leaves independently. Arrays with stable identities receive the
//! same treatment as top-level collections. Anonymous sequences stay atomic.
use super::{Context, Result, Side, Sides, Value, order};
use serde_json::Map;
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
    if path.len() == 2 && path[0] == "titlePage" {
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
    let editable = kind == "value"
        && natural_text(ctx, path)
        && sides[1..].iter().all(|v| v.is_some_and(Value::is_string));
    let answer = ctx.decide(kind, path, sides, editable)?;
    Ok(match answer.side {
        Side::Local => sides[1].cloned(),
        Side::Latest => sides[2].cloned(),
        Side::Custom => answer.text.map(Value::String),
    })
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

fn leaf(ctx: &mut Context, path: &mut Vec<String>, sides: Sides) -> Result<Option<Value>> {
    let [base, local, latest] = sides;
    if local == latest || local == base {
        return Ok(latest.cloned());
    }
    if latest == base {
        return Ok(local.cloned());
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
    if (production || title_page) && (local.is_none() || latest.is_none()) {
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
        for key in keys {
            if path.len() == 2 && path[0] == "scenes" {
                if key == "omitted" {
                    continue;
                }
                if key == "productionNumber" {
                    // Issuing, withdrawing or moving a production number and
                    // marking that number omitted are one editorial decision.
                    // A scene without a number cannot be omitted.
                    let labels = sides.map(|side| {
                        let scene = side?;
                        let mut label = Map::new();
                        label.insert(
                            "productionNumber".into(),
                            scene.get("productionNumber")?.clone(),
                        );
                        if let Some(omitted) = scene.get("omitted") {
                            label.insert("omitted".into(), omitted.clone());
                        }
                        Some(Value::Object(label))
                    });
                    let labels = labels.each_ref().map(Option::as_ref);
                    let [base, local, latest] = labels;
                    let label = if local == latest || local == base {
                        latest.cloned()
                    } else if latest == base {
                        local.cloned()
                    } else {
                        path.push("$production".into());
                        let result = decide(ctx, path, labels, "value")?;
                        path.pop();
                        result
                    };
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
        if matches!(name, "assetIds" | "castIds" | "storylineIds") {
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
        } else if name == "links"
            || (matches!(name, "beats" | "options" | "fields")
                && arrays
                    .iter()
                    .flat_map(|s| s.iter())
                    .all(|v| v["id"].is_string()))
        {
            let links = name == "links";
            let significant = name == "beats";
            let ids = arrays.map(|list| {
                list.iter()
                    .map(|v| {
                        if links {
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
            let mut result = Vec::new();
            for id in ordered {
                path.push(id.clone());
                let fields = maps.each_ref().map(|m| m.get(&id).copied());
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
