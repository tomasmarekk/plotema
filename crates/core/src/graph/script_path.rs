//! Check a writer's path against the working draft. Keep repeated visits
//! distinct and never substitute a new destination for an earlier decision.
use super::{begin, choice_menu, regression::Route};
use crate::{
    Error::Invalid,
    Result,
    model::{MAX_LINES, Project},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    project: Project,
    route: Route,
    scenes: Vec<String>,
    visit: usize,
}

pub(crate) fn inspect(request: Request) -> Result<Value> {
    let Request {
        project,
        route,
        scenes,
        visit,
    } = request;
    project.validate()?;
    if route.path.len() > MAX_LINES || scenes.len() != route.path.len() + 1 || visit >= scenes.len()
    {
        return Err(Invalid("Invalid script path"));
    }
    let start = (!route.start.is_empty()).then_some(route.start.as_str());
    let origin = start
        .or(project.start_scene_id.as_deref())
        .unwrap_or(&project.scenes[0].id);
    if origin != scenes[0] || !project.scenes.iter().any(|s| s.id == origin) {
        return Ok(json!({"through":-1, "stop":"start","menu":null}));
    }
    let (graph, mut current, mut state) = begin(
        &project,
        start,
        &route.path,
        &route.initial,
        &route.initial_values,
    )?;

    // Inspect only the requested visit (or the first break before it). Doing
    // this at every visit would repeatedly scan every exit in cyclic scenes.
    let mut menu = None;
    let mut through = 0;
    let stop;
    loop {
        let scene = &project.scenes[current];
        let (next, reason) = match route.path.get(through) {
            None => (None, None),
            Some(id) => match graph.links.get(id.as_str()) {
                None => (None, Some("missing")),
                Some(link) if link.source != current => (None, Some("moved")),
                Some(link) if !link.allowed(&state) => (None, Some("locked")),
                Some(link) if project.scenes[link.target].id != scenes[through + 1] => {
                    (None, Some("redirected"))
                }
                Some(link) => (Some(link), None),
            },
        };
        if through == visit || (next.is_none() && menu.is_none()) {
            let (available, blocked) = choice_menu(&graph, scene, &state);
            let values: BTreeMap<_, _> = graph
                .variables
                .iter()
                .map(|(&id, var)| (id, state.value(var)))
                .collect();
            menu = Some(
                json!({"visit":through, "available":available,"blocked":blocked,"values":values}),
            );
        }
        let Some(link) = next else {
            stop = reason;
            break;
        };
        link.apply(&mut state, |_, _, _| {});
        current = link.target;
        through += 1;
    }
    Ok(json!({"through":through,"stop":stop,"menu":menu}))
}
