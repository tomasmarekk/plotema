//! Shortest playable witnesses for the score on entry to a scene.
//! Character development observes the script. It never unlocks a choice.
use super::{Graph, MAX_STATES, SearchBudget, State, relevant_choices};
use crate::{Error::Invalid, Result, model::Project};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    rc::Rc,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    project: Project,
    arc_id: String,
    scene_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Witness<'a> {
    value: i8,
    path: Vec<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    from_scene_id: Option<&'a str>,
}

pub(crate) fn analyze(request: Request) -> Result<Value> {
    let project = &request.project;
    project.validate()?;
    let target = project
        .scenes
        .iter()
        .position(|s| s.id == request.scene_id)
        .ok_or(Invalid("Unknown scene"))?;
    let arc = project
        .character_arcs
        .iter()
        .flatten()
        .find(|a| a.id == request.arc_id)
        .ok_or(Invalid("Unknown character arc"))?;
    let points: HashMap<_, _> = arc
        .points
        .iter()
        .filter_map(|point| {
            let id = point.scene_id.as_deref().filter(|id| !id.is_empty())?;
            Some((id, point.value))
        })
        .collect();
    let mut missing: HashSet<_> = points.values().copied().collect();
    missing.insert(arc.initial);

    let graph = Graph::for_analysis(project);
    let choices = relevant_choices(project, &graph, target);
    let mut budget = SearchBudget::new();
    // Breadth first, with ties in script order. Keep the incoming score in
    // the key even at a point which overwrites it on departure. The previous
    // point's identity is evidence only and cannot affect later scores.
    let mut visits = vec![(graph.entry, arc.initial, Rc::new(State::default()))];
    let mut seen = HashSet::from([visits[0].clone()]);
    let mut parents = vec![(0, "")];
    let mut cursor = 0;
    let mut truncated = false;
    if graph.entry == target {
        missing.remove(&arc.initial);
    }
    'explore: while cursor < visits.len() && !missing.is_empty() {
        let (source, incoming, current) = visits[cursor].clone();
        let value = points
            .get(project.scenes[source].id.as_str())
            .copied()
            .unwrap_or(incoming);
        for &id in &choices[source] {
            let link = &graph.links[id];
            let next = match budget.follow(link, &current, visits.len()) {
                Ok(Some(next)) => next,
                Ok(None) => continue,
                Err(()) => {
                    truncated = true;
                    break 'explore;
                }
            };
            let visit = (link.target, value, Rc::new(next));
            if seen.insert(visit.clone()) {
                visits.push(visit);
                parents.push((cursor, id));
                if link.target == target && missing.remove(&value) && missing.is_empty() {
                    break 'explore;
                }
            }
        }
        cursor += 1;
    }

    // Include even the unexpanded frontier. A reached state always has a
    // complete path. Bound repeated prefixes across these explicit arrays.
    let mut remaining = MAX_STATES;
    let mut states = Vec::new();
    let mut published = HashSet::new();
    for (mut i, &(scene, value, _)) in visits.iter().enumerate() {
        if scene != target || !published.insert(value) {
            continue;
        }
        let mut path = vec![];
        let mut from_scene_id = None;
        while i != 0 {
            let (parent, choice) = parents[i];
            path.push(choice);
            i = parent;
            let id = project.scenes[visits[i].0].id.as_str();
            if from_scene_id.is_none() && points.contains_key(id) {
                from_scene_id = Some(id);
            }
        }
        if path.len() > remaining {
            truncated = true;
            break;
        }
        remaining -= path.len();
        path.reverse();
        states.push(Witness {
            value,
            path,
            from_scene_id,
        });
    }
    states.sort_by_key(|s| s.value);
    Ok(json!({"states":states, "truncated":truncated}))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Review {
    project: Project,
    arc_id: Option<String>,
}

// The guarded graph is shared by all arcs. Scores do not affect choices
// or other characters, so there is no need to multiply their state spaces.
pub(crate) fn review(request: Review) -> Result<Value> {
    use super::guarded::Paths;
    use std::collections::BTreeMap;

    let Review { project, arc_id } = request;
    project.validate()?;
    let scenes: HashMap<_, _> = project
        .scenes
        .iter()
        .enumerate()
        .map(|(i, s)| (s.id.as_str(), i))
        .collect();
    let mut paths = Paths::new();
    let mut results = Vec::new();
    let mut complete = true;
    for arc in project
        .character_arcs
        .iter()
        .flatten()
        .filter(|arc| arc_id.as_ref().is_none_or(|id| *id == arc.id))
    {
        let mut arrivals = vec![BTreeMap::<i8, Option<usize>>::new(); arc.points.len()];
        let mut actions = arc
            .points
            .iter()
            .enumerate()
            .filter_map(|(i, point)| {
                let scene = scenes.get(point.scene_id.as_deref()?)?;
                Some((*scene, i, point.value))
            })
            .peekable();
        let done = if actions.peek().is_some() {
            paths.prepare(&project);
            paths.explore(
                arc.initial,
                actions,
                &mut arrivals,
                |exit, level, observed| {
                    // Capture entry before applying the turn, even on a loop.
                    let incoming = std::mem::replace(level, exit);
                    observed.entry(incoming).or_default()
                },
            )
        } else {
            true
        };
        complete &= done;
        let points: Vec<_> = arc
            .points
            .iter()
            .zip(arrivals)
            .map(|(point, mut values)| {
                // Running out of route slots cannot create an unreplayable finding.
                values.retain(|_, slot| slot.is_some());
                json!({"pointId":point.id, "arrivals":values})
            })
            .collect();
        results.push(json!({"arcId":arc.id, "complete":done, "points":points}));
    }
    if arc_id.is_some() && results.is_empty() {
        return Err(Invalid("Unknown character arc"));
    }
    Ok(json!({"complete":complete, "results":results, "routes":paths.slots}))
}
