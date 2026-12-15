use super::{Schedule, StoryEvent};
use serde_json::{Value, json};
use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet, BinaryHeap, HashMap},
};

const MAX_ISSUES: usize = 1_000;

pub(super) fn analyze(schedule: &Schedule<'_>) -> Value {
    let mut issues = Vec::new();
    let mut appearances = BTreeMap::<&str, Vec<usize>>::new();
    for (i, event) in schedule.events.iter().enumerate() {
        for link in &event.after {
            let other = &schedule.events[schedule.positions[link.event_id.as_str()]];
            match (event.start, other.start) {
                (Some(at), Some(before)) => {
                    let delta = before + other.duration + link.delay - at;
                    if delta > 0 {
                        issues.push(json!({"kind":"order", "eventId":event.id, "otherId":other.id, "delta":delta}));
                    }
                }
                _ => issues.push(json!({"kind":"undated", "eventId":event.id, "otherId":other.id})),
            }
            if issues.len() > MAX_ISSUES {
                issues.pop();
                return json!({"issues":issues,"truncated":true});
            }
        }
        if event.start.is_some() && event.location_id.as_ref().is_some_and(|s| !s.is_empty()) {
            for person in &event.character_ids {
                appearances.entry(person).or_default().push(i);
            }
        }
    }

    for (person, mut times) in appearances {
        if times.len() > 1 && !overlaps(schedule.events, &mut times, person, &mut issues) {
            return json!({"issues":issues,"truncated":true});
        }
    }
    json!({"issues":issues,"truncated":false})
}

type Places<'a> = BTreeMap<&'a str, BTreeSet<usize>>;

fn remove(places: &mut Places<'_>, place: &str, index: usize) {
    let occupants = places.get_mut(place).unwrap();
    occupants.remove(&index);
    if occupants.is_empty() {
        places.remove(place);
    }
}

// Each appearance enters and leaves two indexes. A query visits only groups
// that produce issues plus at most one matching location per index, even
// when thousands of overlapping events share a set or occupy separate branches.
fn overlaps(
    events: &[StoryEvent],
    times: &mut [usize],
    person: &str,
    issues: &mut Vec<Value>,
) -> bool {
    let mut active = Places::new();
    let mut branches = HashMap::<&str, Places<'_>>::new();
    let mut expires = BinaryHeap::<Reverse<(i64, usize)>>::new();
    times.sort_unstable_by_key(|&i| (events[i].start, i));
    for &i in times.iter() {
        let current = &events[i];
        let at = current.start.unwrap();
        let here = current.location_id.as_deref().unwrap();
        let branch = current.branch.trim();
        while let Some(&Reverse((until, index))) = expires.peek() {
            if until > at {
                break;
            }
            expires.pop();
            let old = &events[index];
            let place = old.location_id.as_deref().unwrap();
            remove(&mut active, place, index);
            remove(branches.get_mut(old.branch.trim()).unwrap(), place, index);
        }
        let matches = if branch.is_empty() {
            [Some(&active), None]
        } else {
            [branches.get(""), branches.get(branch)]
        };
        for places in matches.into_iter().flatten() {
            for (&place, indices) in places {
                if place == here {
                    continue;
                }
                for &j in indices {
                    if issues.len() == MAX_ISSUES {
                        return false;
                    }
                    let other = &events[j];
                    let delta = (other.start.unwrap() + other.duration - at).min(current.duration);
                    issues.push(json!({
                        "kind":"overlap","eventId":current.id,"otherId":other.id,
                        "characterId":person,"delta":delta
                    }));
                }
            }
        }
        active.entry(here).or_default().insert(i);
        branches
            .entry(branch)
            .or_default()
            .entry(here)
            .or_default()
            .insert(i);
        // The minute grid lets points coincide at the same instant without
        // including the exclusive end of a positive-duration interval.
        expires.push(Reverse((at + current.duration.max(1), i)));
    }
    true
}
