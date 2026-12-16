//! Both drafts may be valid yet combine into a dangling or cyclic setup.
//! Present the conflicting dependencies together, preserving the prose,
//! placements and ordinary field merges on surviving beats.
use super::{Context, HashMap, HashSet, Result, Side, Sides, Value};
use serde_json::json;

type Rows<'a> = HashMap<&'a String, &'a Value>;
type Edges<'a> = HashMap<&'a str, Vec<&'a str>>;

// Group mutually dependent beats. Iterative walks avoid a call stack per beat
// on projects with long chains. Only payoffs have outgoing edges.
fn cycles<'a>(links: &Edges<'a>) -> Vec<Vec<&'a str>> {
    let mut reversed = Edges::new();
    let mut seen = HashSet::new();
    let mut order = Vec::new();
    for (&id, targets) in links {
        for target in targets {
            reversed.entry(target).or_default().push(id);
        }
        let mut stack = vec![(id, false)];
        while let Some((id, done)) = stack.pop() {
            if done {
                order.push(id);
            } else if seen.insert(id) {
                stack.push((id, true));
                if let Some(next) = links.get(id) {
                    stack.extend(next.iter().map(|&id| (id, false)));
                }
            }
        }
    }
    let mut groups = Vec::new();
    while let Some(id) = order.pop() {
        if !seen.remove(id) {
            continue;
        }
        let mut group = vec![id];
        let mut cursor = 0;
        while cursor < group.len() {
            if let Some(next) = reversed.get(group[cursor]) {
                group.extend(next.iter().copied().filter(|id| seen.remove(id)));
            }
            cursor += 1;
        }
        if group.len() > 1 {
            groups.push(group);
        }
    }
    groups
}

pub(in crate::merge) fn resolve(
    ctx: &mut Context,
    path: &mut Vec<String>,
    maps: &[Rows; 3],
    order: &[String],
    moved: &HashSet<&str>,
) -> Result<HashMap<String, usize>> {
    let mut possible = Edges::new();
    let mut union = Edges::new();
    let mut deleted = HashSet::new();
    for id in order {
        let rows = maps.each_ref().map(|m| m.get(id).copied());
        let [base, local, latest] = rows;
        let [before, left, right] = rows.map(|r| r?.get("payoff"));
        let delete = base.is_some() && (local.is_none() || latest.is_none());
        if delete {
            deleted.insert(id.as_str());
        }
        for (row, rule) in [(local, left), (latest, right)] {
            let Some(rule) = rule else { continue };
            let targets = rule["setups"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str);
            union.entry(id).or_default().extend(targets.clone());
            // Only include a side which can win the three-way merge. The
            // union alone would report a valid one-sided reversal as a cycle.
            if delete {
                if row == base && !moved.contains(id.as_str()) {
                    continue;
                }
            } else if Some(rule) == before && left != right {
                continue;
            }
            possible.entry(id).or_default().extend(targets);
        }
    }
    let mut pending = Vec::new();
    for (&id, links) in &possible {
        for &setup in links {
            if deleted.contains(setup) {
                pending.extend([id, setup]);
            }
        }
    }
    for cycle in cycles(&possible) {
        pending.extend(cycle);
    }
    if pending.is_empty() {
        return Ok(HashMap::new());
    }

    // Picking one author's rule may restore a superseded link. Include
    // adjacent deletions and any cycles that link could reintroduce.
    let mut groups = HashMap::new();
    for cycle in cycles(&union) {
        let representative = cycle[0];
        for &id in &cycle[1..] {
            groups.insert(id, vec![representative]);
        }
        groups.insert(representative, cycle);
    }
    let mut affected = HashSet::new();
    while let Some(id) = pending.pop() {
        if !affected.insert(id) {
            continue;
        }
        if let Some(group) = groups.remove(id) {
            pending.extend(group);
        }
        if let Some(targets) = union.get(id) {
            pending.extend(targets.iter().copied().filter(|id| deleted.contains(id)));
        }
    }
    let summaries = maps.each_ref().map(|side| {
        Value::Array(
            order
                .iter()
                .filter(|id| affected.contains(id.as_str()))
                .filter_map(|id| {
                    let row = side.get(id)?;
                    let mut item = json!({"id":id});
                    if let Some(rule) = row.get("payoff") {
                        item["payoff"] = rule.clone();
                    }
                    Some(item)
                })
                .collect(),
        )
    });
    path.push("$payoffs".into());
    let choice = ctx.decide("dependency", path, summaries.each_ref().map(Some), false)?;
    path.pop();
    let donor = if choice.side == Side::Local { 1 } else { 2 };
    Ok(affected
        .into_iter()
        .map(|id| (id.to_owned(), donor))
        .collect())
}

pub(super) fn align(rows: Sides, donor: usize) -> [Option<Value>; 3] {
    if rows[0].is_some() && (rows[1].is_none() || rows[2].is_none()) {
        // A setup deleted by one writer must be present on the other
        // writer's resolution, even when its text did not change.
        return std::array::from_fn(|_| rows[donor].cloned());
    }
    // A brand new payoff whose setup was dropped remains a usable draft.
    let rule = rows[donor].and_then(|row| row.get("payoff"));
    rows.map(|row| {
        let mut item = row?.clone();
        if let Some(rule) = rule {
            item["payoff"] = rule.clone();
        } else if let Some(fields) = item.as_object_mut() {
            fields.remove("payoff");
        }
        Some(item)
    })
}
