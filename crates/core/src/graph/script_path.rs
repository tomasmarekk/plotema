//! Check a writer's path against the working draft. Keep repeated visits
//! distinct and never substitute a new destination for an earlier decision.
use super::{
    Rule, begin, choice_menu,
    guarded::{Places, places},
    regression::Route,
};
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
    #[serde(default)]
    details: bool,
    #[serde(default)]
    continuity: bool,
}

pub(crate) fn inspect(request: Request) -> Result<Value> {
    let Request {
        project,
        route,
        scenes,
        visit,
        details,
        continuity,
    } = request;
    project.validate()?;
    let trace = trace(&project, &route, &scenes, Some(visit), details)?;
    trace.report(&project, visit, continuity, |_| Ok(places(&project)))
}

pub(crate) struct Trace {
    pub(crate) visits: Vec<usize>,
    pub(crate) stop: Option<&'static str>,
    menu: Option<Value>,
}

impl Trace {
    // A paged reader only needs to locate events on the verified prefix.
    // A fallback menu at an interruption is never the requested visit.
    pub(crate) fn report<'a>(
        self,
        project: &'a Project,
        visit: usize,
        continuity: bool,
        locate: impl FnOnce(&[usize]) -> Result<Places<'a>>,
    ) -> Result<Value> {
        let mut result =
            json!({"through":self.visits.len() as i64 - 1,"stop":self.stop,"menu":self.menu});
        if continuity
            && let Some(prefix) = self.visits.get(..=visit)
            && let Some(state) = super::visit_state::inspect(project, prefix, &locate(prefix)?)
        {
            result["continuity"] = state;
        }
        Ok(result)
    }
}

// All readers must stop at exactly the same decision. Reports only need
// the verified prefix and can skip building the inspector's state snapshots.
pub(crate) fn trace(
    project: &Project,
    route: &Route,
    scenes: &[String],
    visit: Option<usize>,
    details: bool,
) -> Result<Trace> {
    if route.path.len() > MAX_LINES
        || scenes.len() != route.path.len() + 1
        || visit.is_some_and(|at| at >= scenes.len())
    {
        return Err(Invalid("Invalid script path"));
    }
    let start = (!route.start.is_empty()).then_some(route.start.as_str());
    let origin = start
        .or(project.start_scene_id.as_deref())
        .unwrap_or(&project.scenes[0].id);
    if origin != scenes[0] || !project.scenes.iter().any(|s| s.id == origin) {
        return Ok(Trace {
            visits: vec![],
            stop: Some("start"),
            menu: None,
        });
    }
    let (graph, mut current, mut state) = begin(
        project,
        start,
        &route.path,
        &route.initial,
        &route.initial_values,
    )?;

    // Each origin is the visit where the decision was made. Journal steps
    // are arrivals. Keep only the latest actual change, including resets.
    let journal = details
        .then(|| crate::runtime::journal::draft(project.objectives.iter().flatten()))
        .transpose()?;
    let mut progress = journal.as_ref().map(|plan| plan.start(origin));
    let mut value_steps = BTreeMap::new();
    let mut flag_steps = BTreeMap::new();

    // Inspect only the requested visit (or the first break before it). Doing
    // this at every visit would repeatedly scan every exit in cyclic scenes.
    let mut menu = None;
    let mut visits = Vec::with_capacity(scenes.len());
    let stop;
    loop {
        let through = visits.len();
        visits.push(current);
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
        if visit.is_some_and(|at| through == at || (next.is_none() && menu.is_none())) {
            let (available, blocked) = choice_menu(&graph, scene, &state);
            let values: BTreeMap<_, _> = graph
                .variables
                .iter()
                .map(|(&id, var)| (id, state.value(var)))
                .collect();
            let mut view =
                json!({"visit":through, "available":available,"blocked":blocked,"values":values});
            if let Some(timeline) = &progress {
                let mut flags = BTreeMap::new();
                for (&name, id) in &graph.names {
                    let step = flag_steps.get(id);
                    let on = state.flags.contains(id);
                    if on || step.is_some() {
                        flags.insert(name, json!({"on":on,"step":step}));
                    }
                }
                let stages: Vec<_> = timeline.entries("").map(|entry| {
                    json!({"id":entry.stage_id,"step":entry.step,"outcome":entry.outcome})
                }).collect();
                view["details"] = json!({"flags":flags, "valueSteps":value_steps,"journal":stages});
            }
            menu = Some(view);
        }
        let Some(link) = next else {
            stop = reason;
            break;
        };
        if let Some(timeline) = &mut progress
            && visit.is_some_and(|at| through < at)
        {
            if let Rule::Flag(id, next) = link.effect
                && state.flags.contains(&id) != next
            {
                flag_steps.insert(id, through);
            }
            link.apply(&mut state, |id, _, _| {
                value_steps.insert(id, through);
            });
            timeline.advance(&route.path[through], &project.scenes[link.target].id);
        } else {
            link.apply(&mut state, |_, _, _| {});
        }
        current = link.target;
    }
    Ok(Trace { visits, stop, menu })
}
