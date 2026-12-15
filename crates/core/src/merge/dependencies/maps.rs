//! A point is meaningful only on the plan the writer saw. Match it to the
//! actual base map or floor, and to its image even when an asset ID survives
//! a change of bytes. Independent placements on other floors stay untouched.
use super::{Doc, Key, Rules, Value, dependent_fields, differs};
use std::collections::{BTreeMap, BTreeSet};

pub(in crate::merge) fn placement(area: &str) -> &'static [&'static str] {
    match area {
        "scenes" => &["locationId", "floorId", "pin"],
        "mapMarks" => &["locationId", "floorId", "kind", "points"],
        _ => &[],
    }
}

pub(super) fn image_field(area: &str) -> Option<&'static str> {
    match area {
        "locations" => Some("mapId"),
        "floors" => Some("assetId"),
        _ => None,
    }
}

fn plan(row: &Value) -> Option<Key> {
    if let Some(id) = row["floorId"].as_str().filter(|id| !id.is_empty()) {
        return Some(Key::new("floors", id));
    }
    let id = row["locationId"].as_str().filter(|id| !id.is_empty())?;
    Some(Key::new("locations", id))
}

pub(super) fn changes(docs: &[Doc; 3], watch: &BTreeSet<Key>) -> BTreeMap<Key, BTreeSet<Key>> {
    let mut changes = BTreeMap::<Key, BTreeSet<Key>>::new();
    if !watch
        .iter()
        .any(|key| matches!(key.area, "assets" | "locations" | "floors"))
    {
        return changes;
    }
    for (side, other) in [(1, 2), (2, 1)] {
        for (owner, row) in &docs[side].rows {
            let before = docs[0].rows.get(owner).unwrap_or(&Value::Null);
            let mut watch_target = |key: Key| {
                if watch.contains(&key)
                    && let Some(opposite) = docs[other].rows.get(&key)
                    && differs(
                        docs[0].rows.get(&key).unwrap_or(&Value::Null),
                        opposite,
                        dependent_fields(key.area).0,
                    )
                {
                    changes.entry(key).or_default().insert(owner.clone());
                }
            };
            let image = if let Some(field) = image_field(owner.area) {
                if row[field] == before[field] {
                    continue;
                }
                &row[field]
            } else {
                if !differs(row, before, placement(owner.area))
                    || (owner.area == "scenes" && row.get("pin").is_none())
                {
                    continue;
                }
                let Some(key) = plan(row) else { continue };
                let image = &docs[side].rows[&key][image_field(key.area).unwrap()];
                watch_target(key);
                image
            };
            if let Some(id) = image.as_str().filter(|s| !s.is_empty()) {
                watch_target(Key::new("assets", id));
            }
        }
    }
    changes
}

pub(super) fn resolve(rules: &mut Rules, docs: &[Doc; 3], owners: &BTreeSet<Key>, chosen: usize) {
    for owner in owners {
        if let Some(field) = image_field(owner.area) {
            rules.choose(owner, field, chosen);
        } else if owner.area == "scenes" && !docs[0].rows.contains_key(owner) {
            // A new scene survives a rejected pin. No other scene content
            // depends on the backdrop.
            rules.choose(owner, "pin", chosen);
        } else if docs[1..].iter().any(|d| !d.rows.contains_key(owner)) {
            rules.choose(owner, "", chosen);
        } else {
            for field in placement(owner.area) {
                rules.choose(owner, field, chosen);
            }
        }
    }
}
