//! Membership is resolved by the object merge. Here each slot receives an
//! order for the union, with unselected or relocated objects filtered later.
use super::{Context, Result};
use serde_json::json;
use std::collections::{HashMap, HashSet};

type Sequence<'a> = &'a [String];

// Insert omitted runs before their next surviving anchor. The selected
// side owns the order of common rows and goes first at a shared insertion.
pub(super) fn weave(preferred: Sequence, other: Sequence) -> Vec<String> {
    let present: HashSet<_> = preferred.iter().collect();
    let mut before = HashMap::<_, Vec<_>>::new();
    let mut run = Vec::new();
    for id in other {
        if present.contains(id) {
            if !run.is_empty() {
                before.insert(id, std::mem::take(&mut run));
            }
        } else {
            run.push(id.clone());
        }
    }
    let mut result = Vec::with_capacity(preferred.len() + run.len());
    for id in preferred {
        if let Some(extra) = before.remove(id) {
            result.extend(extra);
        }
        result.push(id.clone());
    }
    result.extend(run);
    result
}

// Detect a delete against a pure reorder without an O(n²) pairwise test.
// Removing rows or inserting unrelated rows does not count as a move.
pub(super) fn moved<'a>(base: Sequence, side: Sequence<'a>) -> HashSet<&'a str> {
    let positions: HashMap<_, _> = base.iter().enumerate().map(|(i, id)| (id, i)).collect();
    let common: Vec<_> = side
        .iter()
        .filter_map(|id| positions.get(id).map(|p| (id.as_str(), *p)))
        .collect();
    let mut result = HashSet::new();
    let mut max = 0;
    for &(id, pos) in &common {
        if pos < max {
            result.insert(id);
        }
        max = max.max(pos);
    }
    let mut min = usize::MAX;
    for &(id, pos) in common.iter().rev() {
        if pos > min {
            result.insert(id);
        }
        min = min.min(pos);
    }
    result
}

fn additions<'a>(
    side: Sequence<'a>,
    base: &HashSet<&String>,
    core: &HashSet<&String>,
) -> HashMap<Option<&'a String>, Vec<&'a String>> {
    let mut at = None;
    let mut groups = HashMap::<_, Vec<_>>::new();
    for id in side.iter().rev() {
        if core.contains(id) {
            at = Some(id);
        } else if !base.contains(id) {
            groups.entry(at).or_default().push(id);
        }
    }
    groups
}

pub(super) fn merge(
    ctx: &mut Context,
    path: &[String],
    [base, local, latest]: [Sequence; 3],
    significant: bool,
) -> Result<Vec<String>> {
    if local == latest || local == base {
        return Ok(weave(latest, base));
    }
    if latest == base {
        return Ok(weave(local, base));
    }
    let original: HashSet<_> = base.iter().collect();
    let l: HashSet<_> = local.iter().collect();
    let r: HashSet<_> = latest.iter().collect();
    let common: HashSet<_> = original
        .iter()
        .copied()
        .filter(|id| l.contains(id) && r.contains(id))
        .collect();
    let retained = |seq: Sequence| {
        seq.iter()
            .filter(|id| common.contains(id))
            .cloned()
            .collect::<Vec<_>>()
    };
    let [a, b, c] = [base, local, latest].map(retained);
    let mut conflict = b != a && c != a && b != c;
    if significant {
        let left = additions(local, &original, &common);
        let right = additions(latest, &original, &common);
        conflict |= left
            .iter()
            .any(|(slot, ids)| right.get(slot).is_some_and(|others| *others != *ids));
        let anchors: HashMap<_, _> = left
            .iter()
            .flat_map(|(slot, ids)| ids.iter().map(move |id| (*id, *slot)))
            .collect();
        conflict |= right.iter().any(|(slot, ids)| {
            ids.iter()
                .any(|id| anchors.get(id).is_some_and(|s| s != slot))
        });
    }
    let prefer_local = if conflict {
        let flat = path == ["scenes"];
        let mut path = path.to_vec();
        path.push("$order".into());
        let values = [base, local, latest].map(|s| {
            if flat {
                json!(
                    s.iter()
                        .map(|id| id.strip_prefix("scene:").unwrap_or(id))
                        .collect::<Vec<_>>()
                )
            } else {
                json!(s)
            }
        });
        ctx.decide("order", &path, values.each_ref().map(Some), false)?
            .side
            == super::Side::Local
    } else {
        b != a && c == a
    };
    let merged = if prefer_local {
        weave(local, latest)
    } else {
        weave(latest, local)
    };
    Ok(weave(&merged, base))
}
