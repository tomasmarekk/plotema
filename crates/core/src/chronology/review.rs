//! Preview explicit, one-way pickups from linked scenes. The event is a separate
//! editorial record. Its clock, branch, dependencies and color never follow the script.
use super::{Invalid, MAX_EVENTS, Project, Result, StoryEvent, conflicts};
use crate::model::{MAX_BYTES, Scene};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    project: Project,
    changes: Vec<Change>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Change {
    pub(super) id: String,
    fields: Vec<Field>,
    #[serde(default)]
    add_cast: Vec<String>,
    #[serde(default)]
    remove_cast: Vec<String>,
    #[serde(default)]
    add_storylines: Vec<String>,
    #[serde(default)]
    remove_storylines: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Field {
    Title,
    Description,
    Location,
    Status,
}

#[derive(Default)]
struct Source<'a> {
    cast: HashSet<&'a str>,
    threads: HashSet<&'a str>,
}

fn sources(project: &Project) -> HashMap<&str, Source<'_>> {
    let mut index = HashMap::new();
    for scene in &project.scenes {
        let mut source = Source::default();
        for id in scene.cast_ids.iter().flatten() {
            source.cast.insert(id);
        }
        for block in &scene.blocks {
            if !block.speaker.is_empty() {
                source.cast.insert(&block.speaker);
            }
            if let Some(listener) = block.meta.as_ref().and_then(|m| m.listener.as_deref())
                && !listener.is_empty()
            {
                source.cast.insert(listener);
            }
        }
        for id in scene.storyline_ids.iter().flatten() {
            source.threads.insert(id);
        }
        index.insert(scene.id.as_str(), source);
    }
    for story in project.storylines.iter().flatten() {
        for beat in &story.beats {
            if let Some(source) = beat.scene_id.as_deref().and_then(|id| index.get_mut(id)) {
                source.threads.insert(&story.id);
            }
        }
    }
    index
}

fn links(
    values: &mut Vec<String>,
    source: &HashSet<&str>,
    add: Vec<String>,
    remove: Vec<String>,
) -> Result<()> {
    if add.is_empty() && remove.is_empty() {
        return Ok(());
    }
    let mut existing = values.iter().map(String::as_str).collect::<HashSet<_>>();
    for id in &remove {
        if source.contains(id.as_str()) || !existing.remove(id.as_str()) {
            return Err(Invalid(
                "Select distinct event links missing from the scene",
            ));
        }
    }
    for id in &add {
        if !source.contains(id.as_str()) || !existing.insert(id) {
            return Err(Invalid(
                "Select distinct scene links missing from the event",
            ));
        }
    }
    let removed = remove.into_iter().collect::<HashSet<_>>();
    values.retain(|id| !removed.contains(id));
    values.extend(add);
    Ok(())
}

fn apply(
    event: &mut StoryEvent,
    scene: &Scene,
    source: &Source<'_>,
    change: Change,
    copied: &mut usize,
    limit: usize,
) -> Result<()> {
    if change.fields.is_empty()
        && change.add_cast.is_empty()
        && change.remove_cast.is_empty()
        && change.add_storylines.is_empty()
        && change.remove_storylines.is_empty()
    {
        return Err(Invalid("Select at least one difference per event"));
    }
    for field in change.fields {
        match field {
            Field::Title if event.title != scene.title => event.title.clone_from(&scene.title),
            Field::Description if event.description != scene.synopsis => {
                // A long synopsis may be linked from thousands of events. Bound
                // amplification before allocating copies, then validate the exact size.
                *copied += scene.synopsis.len();
                if *copied > limit {
                    return Err(Invalid("Event descriptions exceed the project size limit"));
                }
                event.description.clone_from(&scene.synopsis);
            }
            Field::Location if event.location_id != scene.location_id => {
                event.location_id.clone_from(&scene.location_id)
            }
            Field::Status if event.status.label() != scene.status.label() => {
                event.status = scene.status
            }
            _ => return Err(Invalid("Select each changed event field once")),
        }
    }
    links(
        &mut event.character_ids,
        &source.cast,
        change.add_cast,
        change.remove_cast,
    )?;
    links(
        &mut event.storyline_ids,
        &source.threads,
        change.add_storylines,
        change.remove_storylines,
    )
}

pub(crate) fn preview(request: Request) -> Result<Value> {
    let Request {
        mut project,
        changes,
    } = request;
    preview_with(
        &mut project,
        changes,
        MAX_BYTES,
        Project::validate_with_schedule,
    )
}

pub(super) fn preview_with(
    project: &mut Project,
    changes: Vec<Change>,
    limit: usize,
    validate: impl Fn(&Project) -> Result<super::Schedule<'_>>,
) -> Result<Value> {
    if !(1..=MAX_EVENTS).contains(&changes.len()) {
        return Err(Invalid("Select between 1 and 10,000 events"));
    }
    let original = validate(project)?;
    let ids = changes.iter().map(|c| c.id.clone()).collect::<Vec<_>>();
    let selected = original.selection(&ids)?;
    let before = conflicts::analyze(&original);
    // Keep scene and event borrows independent while updating the local copy.
    let mut events = project.events.take().unwrap_or_default();
    let scenes = project
        .scenes
        .iter()
        .filter(|s| !s.omitted)
        .map(|s| (s.id.as_str(), s))
        .collect::<HashMap<_, _>>();
    let index = sources(project);
    let mut copied = 0;
    for (i, change) in selected.iter().zip(changes) {
        let event = &mut events[*i];
        let scene = event
            .scene_id
            .as_deref()
            .and_then(|id| scenes.get(id))
            .ok_or(Invalid("Select an event linked to a non-omitted scene"))?;
        apply(
            event,
            scene,
            &index[scene.id.as_str()],
            change,
            &mut copied,
            limit,
        )?;
    }
    project.events = Some(events);
    let schedule = validate(project)?;
    let after = conflicts::analyze(&schedule);
    let events = selected
        .into_iter()
        .map(|i| &schedule.events[i])
        .collect::<Vec<_>>();
    Ok(json!({"events":events,"before":before,"after":after}))
}
