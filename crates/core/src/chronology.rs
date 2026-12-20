//! Story time is independent of script order, playback and production clocks.
//! Each command consumes one validated snapshot and returns a projection.
mod conflicts;
pub(crate) mod paged;
mod review;
mod sheet;
pub(super) use review::preview as review;

use crate::{
    Error::Invalid,
    Result,
    bible::{optional_ref, references},
    calendar::Date,
    model::{Project, Status, check_color, check_id, check_name},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

const DAY: i64 = 1440;
const LIMIT: i64 = 5_000_000 * DAY;
const MAX_EVENTS: usize = 10_000;
const MAX_LINKS: usize = 100_000;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StoryEvent {
    pub(super) id: String,
    pub(super) title: String,
    pub(super) description: String,
    color: String,
    pub(super) status: Status,
    #[serde(skip_serializing_if = "Option::is_none")]
    start: Option<i64>,
    duration: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) scene_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) location_id: Option<String>,
    pub(super) character_ids: Vec<String>,
    pub(super) storyline_ids: Vec<String>,
    pub(super) branch: String,
    pub(super) after: Vec<Prerequisite>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Prerequisite {
    pub(super) event_id: String,
    delay: i64,
}

pub(super) struct Schedule<'a> {
    events: &'a [StoryEvent],
    positions: HashMap<&'a str, usize>,
    order: Vec<usize>,
    origin: Option<Date>,
}

impl<'a> Schedule<'a> {
    pub fn new(project: &'a Project, cast: &HashSet<&str>, scenes: &HashSet<&str>) -> Result<Self> {
        let origin = project
            .calendar_origin
            .as_deref()
            .map(|s| {
                Date::parse(s).ok_or(Invalid("Use a valid calendar origin in YYYY-MM-DD format"))
            })
            .transpose()?;
        let events = project.events.as_deref().unwrap_or_default();
        let mut schedule = Self {
            events,
            positions: HashMap::new(),
            order: Vec::new(),
            origin,
        };
        if events.is_empty() {
            return Ok(schedule);
        }
        if events.len() > MAX_EVENTS {
            return Err(Invalid("A project can contain at most 10,000 story events"));
        }
        let links = events
            .iter()
            .map(|e| e.character_ids.len() + e.storyline_ids.len() + e.after.len())
            .sum::<usize>();
        if links > MAX_LINKS {
            return Err(Invalid("Story events exceed 100,000 references"));
        }
        let places = project
            .locations
            .iter()
            .flatten()
            .map(|v| v.id.as_str())
            .collect();
        let arcs = project
            .storylines
            .iter()
            .flatten()
            .map(|v| v.id.as_str())
            .collect();
        let mut ids = HashSet::new();
        for (i, event) in events.iter().enumerate() {
            check_id(&mut ids, &event.id)?;
            schedule.positions.insert(event.id.as_str(), i);
            check_name(&event.title)?;
            check_color(&event.color)?;
            if event.branch.chars().count() > 128 || event.branch.contains(char::is_control) {
                return Err(Invalid(
                    "A branch name must fit on one line within 128 characters",
                ));
            }
            if event.start.is_some_and(|s| !(-LIMIT..=LIMIT).contains(&s))
                || !(0..=LIMIT).contains(&event.duration)
            {
                return Err(Invalid("Event time is outside the story calendar"));
            }
            optional_ref(event.scene_id.as_deref(), scenes, "Unknown event scene")?;
            optional_ref(
                event.location_id.as_deref(),
                &places,
                "Unknown event location",
            )?;
            references(Some(&event.character_ids), cast, "Unknown event character")?;
            references(Some(&event.storyline_ids), &arcs, "Unknown event storyline")?;
        }
        schedule.order = schedule.topological_order()?;
        Ok(schedule)
    }

    // Iterative traversal keeps very long legal chains off the call stack.
    fn topological_order(&self) -> Result<Vec<usize>> {
        let mut outgoing = vec![Vec::new(); self.events.len()];
        let mut degree = vec![0; self.events.len()];
        let mut order = Vec::with_capacity(self.events.len());
        for (i, event) in self.events.iter().enumerate() {
            let mut seen = HashSet::new();
            for link in &event.after {
                let &from = self
                    .positions
                    .get(link.event_id.as_str())
                    .ok_or(Invalid("Unknown prerequisite event"))?;
                if !seen.insert(from) {
                    return Err(Invalid("Duplicate prerequisite event"));
                }
                if !(0..=LIMIT).contains(&link.delay) {
                    return Err(Invalid(
                        "Event delay must be between zero and five million days",
                    ));
                }
                outgoing[from].push(i);
            }
            degree[i] = event.after.len();
            if degree[i] == 0 {
                order.push(i);
            }
        }
        let mut next = 0;
        while next < order.len() {
            for &child in &outgoing[order[next]] {
                degree[child] -= 1;
                if degree[child] == 0 {
                    order.push(child);
                }
            }
            next += 1;
        }
        if order.len() != self.events.len() {
            return Err(Invalid("Event prerequisites cannot form a cycle"));
        }
        Ok(order)
    }

    fn selection(&self, ids: &[String]) -> Result<Vec<usize>> {
        if !(1..=MAX_EVENTS).contains(&ids.len()) {
            return Err(Invalid("Select between 1 and 10,000 events"));
        }
        let mut seen = HashSet::new();
        ids.iter()
            .map(|id| {
                let &index = self
                    .positions
                    .get(id.as_str())
                    .ok_or(Invalid("Unknown event in selection"))?;
                if !seen.insert(index) {
                    return Err(Invalid("Repeated event in selection"));
                }
                Ok(index)
            })
            .collect()
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Analyze {
    project: Project,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Export {
    project: Project,
    ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Shift {
    project: Project,
    ids: Vec<String>,
    delta: i64,
    cascade: bool,
}

pub(super) fn analyze(request: Analyze) -> Result<Value> {
    let schedule = request.project.validate_with_schedule()?;
    Ok(conflicts::analyze(&schedule))
}

pub(super) fn csv(request: Export) -> Result<String> {
    let schedule = request.project.validate_with_schedule()?;
    let selected = schedule.selection(&request.ids)?;
    let titles = request
        .project
        .scenes
        .iter()
        .map(|s| (s.id.as_str(), s.title.as_str()))
        .collect();
    sheet::render(&request.project, &schedule, &selected, &titles)
}

pub(super) fn shift(request: Shift) -> Result<Value> {
    let schedule = request.project.validate_with_schedule()?;
    moves(&schedule, &request.ids, request.delta, request.cascade)
}

fn moves(schedule: &Schedule<'_>, ids: &[String], delta: i64, cascade: bool) -> Result<Value> {
    if !(-2 * LIMIT..=2 * LIMIT).contains(&delta) {
        return Err(Invalid("Shift exceeds the story calendar"));
    }
    let mut starts = schedule.events.iter().map(|e| e.start).collect::<Vec<_>>();
    let mut affected = vec![false; starts.len()];
    for i in schedule.selection(ids)? {
        let start = starts[i].ok_or(Invalid("Assign a start time before shifting an event"))?;
        starts[i] = Some(start + delta);
        affected[i] = true;
    }
    for &i in &schedule.order {
        let event = &schedule.events[i];
        let Some(mut start) = starts[i] else { continue };
        if cascade
            && event
                .after
                .iter()
                .any(|link| affected[schedule.positions[link.event_id.as_str()]])
        {
            // Descendants only move later. All dated predecessors constrain
            // them, including those outside the selected subgraph.
            affected[i] = true;
            for link in &event.after {
                let parent = schedule.positions[link.event_id.as_str()];
                if let Some(at) = starts[parent] {
                    start = start.max(at + schedule.events[parent].duration + link.delay);
                }
            }
            starts[i] = Some(start);
        }
        if !(-LIMIT..=LIMIT).contains(&start) {
            return Err(Invalid("An event would move outside the story calendar"));
        }
    }
    let moves = schedule
        .events
        .iter()
        .zip(starts)
        .filter(|(event, start)| event.start != *start)
        .map(|(event, start)| json!({"id":event.id,"start":start}))
        .collect::<Vec<_>>();
    Ok(json!({"moves":moves}))
}
