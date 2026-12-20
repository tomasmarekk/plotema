//! A track observes a playable route, never gates it. A mismatch still
//! records the author's explicit next state for subsequent checks.
use super::{
    guarded::{Paths, Places, Reading, places, prior_visits},
    visit_state::{History, replay},
};
use crate::{
    Budget,
    Error::Invalid,
    Result,
    model::{MAX_BYTES, Project},
    world_tracks::{Event, Track},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request<P> {
    project: P,
    mode: Reading,
    track_id: Option<String>,
}

fn select<'a>(project: &'a Project, filter: Option<&str>) -> Result<&'a [Track]> {
    let tracks = project.world_tracks.as_deref().unwrap_or_default();
    if let Some(id) = filter {
        let track = tracks
            .iter()
            .find(|t| t.id == id)
            .ok_or(Invalid("Unknown world track"))?;
        Ok(std::slice::from_ref(track))
    } else {
        Ok(tracks)
    }
}

pub(super) struct Placed<'a> {
    pub(super) scene: usize,
    block: usize,
    pub(super) index: usize,
    event: &'a Event,
}

pub(super) fn ordered<'a>(
    track: &'a Track,
    project: &Project,
    places: &Places,
    mode: Reading,
) -> Vec<Placed<'a>> {
    let mut placed = Vec::new();
    for (index, event) in track.events.iter().enumerate() {
        if let Some(&(scene, block)) = event.block_id.as_deref().and_then(|id| places.get(id))
            && (mode == Reading::Paths || !project.scenes[scene].omitted)
        {
            placed.push(Placed {
                scene,
                block,
                index,
                event,
            });
        }
    }
    placed.sort_unstable_by_key(|e| (e.scene, e.block, e.index));
    placed
}

pub(super) fn apply<'a>(event: &'a Event, state: &mut &'a str) -> bool {
    let passed = event.expected.as_deref().is_none_or(|id| id == *state);
    if let Some(next) = &event.next {
        *state = next;
    }
    passed
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Check<'a> {
    track_id: &'a str,
    event_id: &'a str,
    scene_id: &'a str,
    complete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    success: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    failure: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    actual: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    issue: Option<&'static str>,
}

fn observe<'a, 'r>(
    event: &'a Event,
    state: &mut &'a str,
    row: &'r mut Check<'a>,
) -> &'r mut Option<usize> {
    let before = *state;
    if apply(event, state) {
        &mut row.success
    } else {
        if row.failure.is_none() {
            row.actual = Some(before);
        }
        &mut row.failure
    }
}

pub(crate) fn check<P>(
    request: Request<P>,
    resolve: impl FnOnce(P) -> Result<Project>,
) -> Result<Value> {
    let Request {
        project,
        mode,
        track_id,
    } = request;
    let project = resolve(project)?;
    let places = places(&project);
    let mut paths = Paths::new();
    let mut results = Vec::new();
    for track in select(&project, track_id.as_deref())? {
        let start = results.len();
        results.extend(track.events.iter().map(|event| {
            Check {
                track_id: &track.id,
                event_id: &event.id,
                scene_id: event
                    .block_id
                    .as_deref()
                    .and_then(|id| places.get(id))
                    .map_or("", |(i, _)| project.scenes[*i].id.as_str()),
                complete: true,
                success: None,
                failure: None,
                actual: None,
                issue: Some("unplaced"),
            }
        }));
        let placed = ordered(track, &project, &places, mode);
        if placed.is_empty() {
            continue;
        }
        let rows = &mut results[start..];
        let complete = match mode {
            Reading::Outline => {
                let mut state = track.initial.as_str();
                for e in &placed {
                    *observe(e.event, &mut state, &mut rows[e.index]) = Some(0);
                }
                true
            }
            Reading::Paths => {
                paths.prepare(&project);
                paths.explore(
                    track.initial.as_str(),
                    placed.iter().map(|e| (e.scene, e.index, e.event)),
                    rows,
                    observe,
                )
            }
        };
        for e in placed {
            let row = &mut rows[e.index];
            row.complete = complete;
            row.issue = if row.failure.is_some() {
                Some("mismatch")
            } else if complete && row.success.is_none() {
                Some("unreachable")
            } else {
                row.actual = None;
                None
            };
        }
    }
    Ok(
        json!({"complete": results.iter().all(|r| r.complete), "results": results, "routes": paths.slots}),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Snapshot<P> {
    project: P,
    mode: Reading,
    block_id: String,
    track_id: Option<String>,
    #[serde(default)]
    path: Vec<String>,
    start: Option<String>,
    #[serde(default)]
    initial: Vec<String>,
    #[serde(default)]
    initial_values: BTreeMap<String, i32>,
}

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct Origin<'a> {
    event_id: &'a str,
    step: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Observation<'a> {
    event_id: &'a str,
    before: &'a str,
    after: &'a str,
    passed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    origin: Option<Origin<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Row<'a> {
    track_id: &'a str,
    before: &'a str,
    after: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    origin: Option<Origin<'a>>,
    events: Vec<Observation<'a>>,
}

struct Trace<'a> {
    state: &'a str,
    origin: Option<Origin<'a>>,
}

impl<'a> Trace<'a> {
    fn advance(&mut self, event: &'a Event, step: usize) -> Observation<'a> {
        let before = self.state;
        let origin = self.origin;
        let passed = apply(event, &mut self.state);
        if before != self.state {
            self.origin = Some(Origin {
                event_id: &event.id,
                step,
            });
        }
        Observation {
            event_id: &event.id,
            before,
            after: self.state,
            passed,
            origin,
        }
    }
}

pub(super) fn histories(
    project: &Project,
    places: &Places,
    visits: &[usize],
) -> Option<Vec<History>> {
    let tracks = project.world_tracks.as_deref().unwrap_or_default();
    let mut states: Vec<_> = tracks.iter().map(|track| track.initial.as_str()).collect();
    let mut by_scene = vec![vec![]; project.scenes.len()];
    let mut result = Vec::with_capacity(tracks.len());
    for (i, track) in tracks.iter().enumerate() {
        result.push(History::default());
        for action in ordered(track, project, places, Reading::Paths) {
            by_scene[action.scene].push((i, action.index, action.event));
        }
    }
    replay(visits, &by_scene, |&(i, index, event), step, here| {
        let before = states[i];
        let passed = apply(event, &mut states[i]);
        result[i].observe(step, here, index, before != states[i], passed);
    })?;
    Some(result)
}

pub(crate) fn at<P>(
    request: Snapshot<P>,
    resolve: impl FnOnce(P) -> Result<Project>,
) -> Result<Value> {
    let project = &resolve(request.project)?;
    let places = places(project);
    let &(scene, block) = places
        .get(request.block_id.as_str())
        .ok_or(Invalid("Unknown world continuity paragraph"))?;
    let prior = prior_visits(
        project,
        request.mode,
        scene,
        request.start.as_deref(),
        &request.path,
        &request.initial,
        &request.initial_values,
    )?;
    let tracks = select(project, request.track_id.as_deref())?;
    let mut visits = vec![vec![]; project.scenes.len()];
    let mut traces = Vec::new();
    for (i, track) in tracks.iter().enumerate() {
        traces.push(Trace {
            state: &track.initial,
            origin: None,
        });
        for e in ordered(track, project, &places, request.mode) {
            visits[e.scene].push((i, e.block, e.event));
        }
    }
    // Process only the events encountered by each visit. Earlier visits to
    // the selected scene still run past the inspected paragraph.
    let step = prior.len();
    let mut remaining = 2_000_000usize;
    for (step, scene) in prior.into_iter().enumerate() {
        remaining = remaining
            .checked_sub(visits[scene].len())
            .ok_or(Invalid("World continuity replay exceeds the event limit"))?;
        for &(i, _, event) in &visits[scene] {
            traces[i].advance(event, step);
        }
    }
    for &(i, pos, event) in &visits[scene] {
        if pos < block {
            traces[i].advance(event, step);
        }
    }
    let mut rows: Vec<_> = tracks
        .iter()
        .zip(&traces)
        .map(|(track, trace)| Row {
            track_id: &track.id,
            before: trace.state,
            after: trace.state,
            origin: trace.origin,
            events: Vec::new(),
        })
        .collect();
    for &(i, pos, event) in &visits[scene] {
        if pos == block {
            rows[i].events.push(traces[i].advance(event, step));
            rows[i].after = traces[i].state;
        }
    }
    serde_json::to_writer(Budget(MAX_BYTES - 16), &rows)
        .map_err(|_| Invalid("World continuity exceeds 8 MiB; select a single track"))?;
    Ok(json!({"rows":rows}))
}
