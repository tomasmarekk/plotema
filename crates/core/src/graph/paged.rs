//! Compile only choices in the route and the current menu. All references
//! come from the verified revision, never from a client-supplied snapshot.
use super::{
    Choice, Graph, Invalid, Link, Project, Result, Scene, regression::Route, replay, topics,
};
use crate::Error::Corrupt;
use serde_json::Value;
use std::collections::HashMap;

pub(crate) fn play<'a>(
    project: &'a Project,
    scene: &'a Scene,
    route: &'a Route,
    positions: &HashMap<String, usize>,
    lookup: impl Fn(&str) -> Option<(&'a str, &'a Choice)>,
    observed: impl Fn(&str) -> bool,
) -> Result<Value> {
    let entry = *positions
        .get(&route.start)
        .ok_or(Invalid("Unknown start"))?;
    let mut graph = Graph {
        entry,
        names: HashMap::new(),
        links: HashMap::new(),
        variables: project.variables(),
    };
    for id in route
        .path
        .iter()
        .map(String::as_str)
        .chain(scene.choices.iter().map(|c| c.id.as_str()))
    {
        if graph.links.contains_key(id) {
            continue;
        }
        let (owner, choice) = lookup(id).ok_or(Invalid("Unknown choice"))?;
        let source = *positions.get(owner).ok_or(Corrupt)?;
        let target = *positions.get(&choice.target).ok_or(Corrupt)?;
        // A later scene outside this route may still test this decision.
        let remember = (choice.once || observed(id)).then_some(0);
        let gate = topics::Gate::build(choice, 0, remember, |_| 0);
        let link = Link::compile(
            choice,
            source,
            target,
            gate,
            &mut graph.names,
            &graph.variables,
        );
        graph.links.insert(id, link);
    }
    let state = graph.initial_state(&route.initial, &route.initial_values)?;
    replay(
        project,
        &graph,
        state,
        &route.path,
        (entry, &route.start),
        |i| {
            if positions.get(&scene.id) != Some(&i) {
                return Err(Corrupt);
            }
            Ok(scene)
        },
    )
}
