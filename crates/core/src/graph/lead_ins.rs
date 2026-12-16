//! Representative playable lead-ins to a scene, including silent transitions.
use super::{Arrival, Graph, MAX_STATES, Routes, SearchBudget, State, relevant_choices};
use crate::{
    Error::Invalid,
    Result,
    model::{Kind, MAX_BYTES, MAX_ID_BYTES, Project},
    timing,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashSet, rc::Rc};

const MAX_EXAMPLES: usize = 8192;
// Each example references two slots with at most five digits. The route table
// uses the same ASCII IDs and shared prefixes as story checks.
const _: () = assert!(MAX_STATES * (MAX_ID_BYTES + 32) + MAX_EXAMPLES * 40 + 128 <= MAX_BYTES);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    project: Project,
    scene_id: String,
}

pub(crate) fn analyze(req: Request) -> Result<Value> {
    let project = &req.project;
    project.validate()?;
    let target = project
        .scenes
        .iter()
        .position(|s| s.id == req.scene_id)
        .ok_or(Invalid("Unknown scene"))?;
    let spoken: Vec<_> = project
        .scenes
        .iter()
        .map(|s| {
            s.blocks
                .iter()
                .any(|b| b.kind == Kind::Dialogue && !timing::blank(&b.text))
        })
        .collect();
    let graph = Graph::for_analysis(project);
    let edges = relevant_choices(project, &graph, target);
    let mut budget = SearchBudget::new();
    let mut routes = Routes {
        arrivals: vec![Arrival::Published(0)],
        slots: vec![],
    };
    let mut examples = Vec::new();
    if graph.entry == target {
        examples.push(json!({"witness":routes.witness(0),"departure":0}));
    }

    // Keep the first choice after the most recent speech (or the very
    // first choice if the story has been silent). A fresh spoken line
    // replaces that context, so paths can merge again at a speaking scene.
    let initial = Rc::new(State::default());
    let mut pending = vec![(graph.entry, initial.clone(), 0, None)];
    let mut seen = HashSet::from([(graph.entry, initial, None)]);
    let mut published = HashSet::new();
    let mut complete = true;
    let mut cursor = 0;
    'search: while cursor < pending.len() {
        let (scene, state, parent, origin) = pending[cursor].clone();
        cursor += 1;
        for &choice in &edges[scene] {
            let link = &graph.links[choice];
            let next = match budget.follow(link, &state, routes.arrivals.len()) {
                Ok(Some(next)) => Rc::new(next),
                Ok(None) => continue,
                Err(()) => {
                    complete = false;
                    break 'search;
                }
            };
            let slot = routes.arrivals.len();
            let (first, departure) = origin.unwrap_or((choice, slot));
            // Record a distinct arrival even if playback after entering the
            // target would be identical. This includes loops to the opening.
            let publish = link.target == target && published.insert((first, choice));
            let carry = (!spoken[link.target]).then_some((first, departure));
            let expand = !edges[link.target].is_empty()
                && seen.insert((link.target, next.clone(), carry.map(|(id, _)| id)));
            if !publish && !expand {
                continue;
            }
            routes.arrivals.push(Arrival::Via { parent, choice });
            if publish {
                if examples.len() >= MAX_EXAMPLES {
                    complete = false;
                    break 'search;
                }
                let witness = routes.witness(slot);
                examples.push(json!({"witness":witness,"departure":routes.witness(departure)}));
            }
            if expand {
                pending.push((link.target, next, slot, carry));
            }
        }
    }
    Ok(json!({"complete":complete,"examples":examples,"routes":routes.slots}))
}
