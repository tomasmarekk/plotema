//! Changing the allowed values of a production field and using a value
//! concurrently are a single decision. Keep other fields on the same line
//! and unrelated options in the same list independent.
use super::{
    BTreeMap, BTreeSet, Context, Doc, HashSet, Key, Result, Rules, Side, Sides, Value, decision,
    order,
};

fn cell<'a>(doc: &'a Doc, owner: &Key, field: &str) -> Option<&'a Value> {
    doc.rows.get(owner)?["meta"]["values"].get(field)
}

fn options(field: &Value) -> &[Value] {
    field["options"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
}

fn pick_cells(rules: &mut Rules, field: &Key, owners: &BTreeSet<&Key>, chosen: usize) {
    for &owner in owners {
        rules.reference(&(owner.clone(), "meta/values", field.id.clone()), chosen);
    }
}

// Retained IDs are safe to rename or reorder. A deletion vs an edit, or
// two different options added with the same ID, can strand existing uses.
fn option_conflicts(
    docs: &[Doc; 3],
    field: &Key,
    sides: Sides,
    owners: &BTreeSet<&Key>,
) -> BTreeSet<String> {
    let choices = sides.map(|v| options(v.unwrap()));
    let order = choices.each_ref().map(|options| {
        options
            .iter()
            .map(|o| o["id"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    });
    let maps = std::array::from_fn::<_, 3, _>(|i| {
        order[i].iter().zip(choices[i]).collect::<BTreeMap<_, _>>()
    });
    let mut conflicting = BTreeSet::new();
    for (kept, other) in [(1, 2), (2, 1)] {
        let moved = order::moved(&order[0], &order[kept]);
        let mut watched = BTreeMap::new();
        for id in &order[kept] {
            match (maps[0].get(id), maps[other].get(id)) {
                (Some(old), None) => {
                    watched.insert(
                        id.as_str(),
                        *old != maps[kept][id] || moved.contains(id.as_str()),
                    );
                }
                (None, Some(added)) if *added != maps[kept][id] => {
                    watched.insert(id.as_str(), true);
                }
                _ => {}
            }
        }
        if watched.is_empty() {
            continue;
        }
        for owner in owners {
            let selected = cell(&docs[kept], owner, &field.id);
            if let Some(id) = selected.and_then(Value::as_str)
                && let Some(&changed) = watched.get(id)
                && (changed || selected != cell(&docs[0], owner, &field.id))
            {
                conflicting.insert(id.to_owned());
            }
        }
    }
    conflicting
}

pub(super) fn plan(
    ctx: &mut Context,
    docs: &[Doc; 3],
    moved: &HashSet<Key>,
    rules: &mut Rules,
) -> Result<()> {
    let fields: BTreeSet<_> = docs
        .iter()
        .flat_map(|doc| doc.rows.keys())
        .filter(|k| k.area == "lineFields" && docs[1].rows.get(k) != docs[2].rows.get(k))
        .collect();
    if fields.is_empty() {
        return Ok(());
    }
    let mut uses = BTreeMap::<&str, BTreeSet<&Key>>::new();
    for doc in docs {
        for (owner, row) in &doc.rows {
            if owner.area == "blocks"
                && let Some(values) = row["meta"]["values"].as_object()
            {
                for id in values.keys() {
                    uses.entry(id).or_default().insert(owner);
                }
            }
        }
    }
    for field in fields {
        let Some(owners) = uses.get(field.id.as_str()) else {
            continue;
        };
        let sides = docs.each_ref().map(|d| d.rows.get(field));
        let touched = |side: usize| {
            owners.iter().any(|owner| {
                let value = cell(&docs[side], owner, &field.id);
                value.is_some() && value != cell(&docs[0], owner, &field.id)
            })
        };
        match sides {
            [None, Some(a), Some(_)] => {
                let answer = ctx.decide("add", &field.path(a), sides, false)?;
                let chosen = if answer.side == Side::Local { 1 } else { 2 };
                rules.choose(field, "", chosen);
                pick_cells(rules, field, owners, chosen);
            }
            [Some(base), Some(other), None] | [Some(base), None, Some(other)] => {
                let kept = if sides[1].is_some() { 1 } else { 2 };
                if base != other || moved.contains(field) || touched(kept) {
                    let chosen = decision(ctx, field, sides, "$values")?;
                    rules.choose(field, "", chosen);
                    pick_cells(rules, field, owners, chosen);
                }
            }
            [Some(base), Some(a), Some(b)] if a["kind"] != b["kind"] => {
                let conflict = (a["kind"] != base["kind"]
                    && (touched(2) || b["options"] != base["options"]))
                    || (b["kind"] != base["kind"]
                        && (touched(1) || a["options"] != base["options"]))
                    || (a["kind"] != base["kind"] && b["kind"] != base["kind"]);
                if conflict {
                    let chosen = decision(ctx, field, sides, "$values")?;
                    rules.choose(field, "kind", chosen);
                    rules.choose(field, "options", chosen);
                    pick_cells(rules, field, owners, chosen);
                }
            }
            [Some(_), Some(a), Some(_)] if a["kind"] == "list" => {
                let ids = option_conflicts(docs, field, sides, owners);
                if ids.is_empty() {
                    continue;
                }
                let chosen = decision(ctx, field, sides, "$values")?;
                for id in &ids {
                    rules.reference(&(field.clone(), "options", id.clone()), chosen);
                }
                for &owner in owners {
                    if docs.iter().any(|d| {
                        cell(d, owner, &field.id)
                            .and_then(Value::as_str)
                            .is_some_and(|s| ids.contains(s))
                    }) {
                        rules.reference(&(owner.clone(), "meta/values", field.id.clone()), chosen);
                    }
                }
            }
            _ => {}
        }
    }
    Ok(())
}
