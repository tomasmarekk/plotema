//! The event graph lives in project metadata. Use the verified scene IDs
//! for link validation and read scene contents only for a requested review.
use super::{Invalid, Project, Result, Schedule, conflicts, moves, review, sheet};
use crate::model::Scene;
use serde::Deserialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Query {
    Chronology {},
    EventShift {
        ids: Vec<String>,
        delta: i64,
        cascade: bool,
    },
    EventReview {
        changes: Vec<review::Change>,
    },
    EventCsv {
        ids: Vec<String>,
    },
}

// The atlas only needs the count and an initial target, preferring a dated
// event in manuscript insertion order just like the full workspace.
pub(crate) fn character_link(project: &Project, id: &str) -> Option<Value> {
    let events = project
        .events
        .iter()
        .flatten()
        .filter(|event| event.character_ids.iter().any(|key| key == id));
    // Match the Full timeline. Prefer the first dated event, falling back
    // to the first unscheduled event when the character has no dates yet.
    let first = events
        .clone()
        .find(|event| event.start.is_some())
        .or_else(|| events.clone().next())?;
    Some(serde_json::json!({"field":"character","id":id,"count":events.count(),"first":first.id}))
}

pub(crate) fn location_links(project: &Project) -> Value {
    let mut links = HashMap::new();
    for event in project.events.iter().flatten() {
        if let Some(id) = event.location_id.as_deref() {
            let (count, first) = links.entry(id).or_insert((0usize, event));
            *count += 1;
            if first.start.is_none() && event.start.is_some() {
                *first = event;
            }
        }
    }
    Value::Object(
        links
            .into_iter()
            .map(|(id, (count, first))| {
                (
                    id.to_owned(),
                    serde_json::json!({"field":"location","id":id,"count":count,"first":first.id}),
                )
            })
            .collect(),
    )
}

pub(crate) fn schedule<'a>(project: &'a Project, scenes: &HashSet<&str>) -> Result<Schedule<'a>> {
    let cast = project.characters.iter().map(|c| c.id.as_str()).collect();
    Schedule::new(project, &cast, scenes)
}

pub(crate) fn run(
    mut project: Project,
    scenes: &HashSet<&str>,
    query: Query,
    limit: usize,
    titles: impl FnOnce() -> Result<HashMap<String, String>>,
    mut load: impl FnMut(&str) -> Result<Scene>,
) -> Result<Value> {
    let graph = schedule(&project, scenes)?;
    match query {
        Query::Chronology {} => Ok(conflicts::analyze(&graph)),
        Query::EventShift {
            ids,
            delta,
            cascade,
        } => moves(&graph, &ids, delta, cascade),
        Query::EventCsv { ids } => {
            let selected = graph.selection(&ids)?;
            let titles = titles()?;
            let names = titles
                .iter()
                .map(|(id, title)| (id.as_str(), title.as_str()))
                .collect();
            Ok(Value::String(sheet::render(
                &project, &graph, &selected, &names,
            )?))
        }
        Query::EventReview { changes } => {
            let ids = changes.iter().map(|c| c.id.clone()).collect::<Vec<_>>();
            let selected = graph.selection(&ids)?;
            let mut used = HashSet::new();
            let mut sources = Vec::new();
            for index in selected {
                let Some(id) = graph.events[index].scene_id.as_deref() else {
                    return Err(Invalid("Select an event linked to a non-omitted scene"));
                };
                if used.insert(id) {
                    sources.push(load(id)?);
                }
            }
            project.scenes = sources;
            let response =
                review::preview_with(&mut project, changes, limit, |p| schedule(p, scenes))?;
            project.scenes.clear();
            if project.encoded()?.len() > limit {
                return Err(Invalid("Paged script metadata exceeds 32 MiB"));
            }
            Ok(response)
        }
    }
}
