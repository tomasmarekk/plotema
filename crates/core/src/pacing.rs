//! Evaluate storyline coverage in outline order or along a recorded path.
//! Count a linked scene once per visit, even when several beats share it.
//! Count distinct placed beats only once, including on cyclic routes.
use crate::{
    Error::Invalid,
    Result,
    bible::AnchorKind,
    graph::{
        regression::{Baseline, Route},
        script_path,
    },
    interchange::csv_row,
    model::{Project, Scene},
    timing,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use unicode_segmentation::UnicodeSegmentation;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Path {
    route: Route,
    scenes: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Request {
    project: Project,
    path: Option<Path>,
    storyline_id: Option<String>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Measure {
    visits: usize,
    words: u64,
    duration_ms: u64,
    estimated: bool,
}

impl Measure {
    fn scene(scene: &Scene) -> Self {
        let timeline = timing::timeline(scene, None);
        Self {
            visits: 0,
            words: scene
                .blocks
                .iter()
                .map(|b| b.text.unicode_words().count() as u64)
                .sum(),
            duration_ms: timeline.duration_ms as u64,
            estimated: timeline.cues.iter().any(|cue| cue.estimated),
        }
    }

    fn include(&mut self, scene: &Measure, visits: usize) {
        self.visits += visits;
        self.words += scene.words * visits as u64;
        self.duration_ms += scene.duration_ms * visits as u64;
        self.estimated |= scene.estimated && visits > 0;
    }
}

#[derive(Default, Serialize)]
struct Summary {
    #[serde(flatten)]
    measure: Measure,
    scenes: usize,
    beats: usize,
}

// Keep one sparse entry per linked scene. A repeated scene may take
// different exits, but there is at most one chosen exit per visit.
#[derive(Clone, Default)]
struct Link<'a> {
    direct: bool,
    beats: usize,
    exits: HashMap<&'a str, usize>,
}
type Links<'a> = HashMap<usize, Link<'a>>;

impl Link<'_> {
    fn hits(&self, choice: Option<&String>) -> usize {
        self.beats
            + choice
                .and_then(|id| self.exits.get(id.as_str()))
                .copied()
                .unwrap_or_default()
    }
}

fn links(project: &Project, playing: bool) -> Vec<Links<'_>> {
    let stories = project.storylines.as_deref().unwrap_or_default();
    let mut links = vec![Links::new(); stories.len()];
    let tracks: HashMap<_, _> = stories
        .iter()
        .enumerate()
        .map(|(i, t)| (t.id.as_str(), i))
        .collect();
    let mut scenes = HashMap::new();
    for (i, s) in project.scenes.iter().enumerate() {
        scenes.insert(s.id.as_str(), i);
        for id in s.storyline_ids.iter().flatten() {
            links[tracks[id.as_str()]].entry(i).or_default().direct = true;
        }
    }
    for (track, story) in links.iter_mut().zip(stories) {
        for beat in &story.beats {
            let Some(&index) = beat.scene_id.as_deref().and_then(|id| scenes.get(id)) else {
                continue;
            };
            let link = track.entry(index).or_default();
            if playing && let Some(id) = beat.anchored(AnchorKind::Choice) {
                *link.exits.entry(id).or_default() += 1;
            } else {
                link.beats += 1;
            }
        }
    }
    links
}

fn summary(track: &Links<'_>, scenes: &[Measure], counts: &HashMap<&str, usize>) -> Summary {
    let mut result = Summary::default();
    for (&index, link) in track {
        let scene = &scenes[index];
        let mut selected = 0;
        for (id, n) in &link.exits {
            if let Some(visits) = counts.get(id) {
                selected += visits;
                result.beats += n;
            }
        }
        let visits = if link.direct || link.beats > 0 {
            scene.visits
        } else {
            selected
        };
        if visits > 0 {
            result.scenes += 1;
            result.beats += link.beats;
            result.measure.include(scene, visits);
        }
    }
    result
}

fn csv(
    project: &Project,
    sequence: &[usize],
    scenes: &[Measure],
    id: &str,
    track: &Links<'_>,
    choices: &[String],
) -> Result<Value> {
    let mut out = String::from(
        "position,script_position,scene_id,scene,omitted,words,start_ms,duration_ms,estimated,storyline_id,linked,beats\r\n",
    );
    let mut elapsed = 0;
    for (i, &index) in sequence.iter().enumerate() {
        let scene = &project.scenes[index];
        let size = &scenes[index];
        let link = track.get(&index);
        let beats = link.map_or(0, |row| row.hits(choices.get(i)));
        let linked = beats > 0 || link.is_some_and(|row| row.direct);
        csv_row(
            &mut out,
            &[
                &(i + 1).to_string(),
                &(index + 1).to_string(),
                &scene.id,
                &scene.title,
                &scene.omitted.to_string(),
                &size.words.to_string(),
                &elapsed.to_string(),
                &size.duration_ms.to_string(),
                &size.estimated.to_string(),
                id,
                &linked.to_string(),
                &beats.to_string(),
            ],
        )?;
        elapsed += size.duration_ms;
    }
    Ok(Value::String(out))
}

pub(super) fn report(action: &str, request: Request) -> Result<Value> {
    request.project.validate()?;
    evaluate(action, request)
}

// The storage reader already validated the paged source with its own limits.
pub(crate) fn paged(project: Project, story: &str, baseline: Option<&Baseline>) -> Result<Value> {
    let path = baseline.map(|case| Path {
        route: case.route().clone(),
        scenes: case.scenes(),
    });
    evaluate(
        "scriptStoryPacing",
        Request {
            project,
            path,
            storyline_id: Some(story.to_owned()),
        },
    )
}

fn evaluate(action: &str, request: Request) -> Result<Value> {
    let Request {
        project,
        path,
        storyline_id,
    } = request;
    let (sequence, stop) = match &path {
        Some(path) => {
            let trace = script_path::trace(&project, &path.route, &path.scenes, None, false)?;
            (trace.visits, trace.stop)
        }
        None => (
            project
                .scenes
                .iter()
                .enumerate()
                .filter_map(|(i, s)| (!s.omitted).then_some(i))
                .collect(),
            None,
        ),
    };
    let mut scenes = project
        .scenes
        .iter()
        .map(Measure::scene)
        .collect::<Vec<_>>();
    for &index in &sequence {
        scenes[index].visits += 1;
    }
    let mut total = Measure::default();
    for scene in &scenes {
        total.include(scene, scene.visits);
    }
    // A very long repeat of a heavily timed scene can exceed the exact
    // integer range of the webview even though the draft fits on disk.
    if total.duration_ms > (1_u64 << 53) - 1 {
        return Err(Invalid("Pacing duration exceeds the display range"));
    }
    let links = links(&project, path.is_some());
    // A stopped path proves arrivals, never the exit at its last visit.
    let choices = path
        .as_ref()
        .map(|p| &p.route.path[..sequence.len().saturating_sub(1)])
        .unwrap_or_default();
    let mut counts = HashMap::new();
    for id in choices {
        *counts.entry(id.as_str()).or_default() += 1;
    }
    if matches!(action, "pacingCsv" | "scriptStoryPacing") {
        if action == "pacingCsv" && (stop.is_some() || sequence.is_empty()) {
            return Err(Invalid("Choose a complete nonempty pacing range"));
        }
        let id = storyline_id.ok_or(Invalid("Choose a storyline"))?;
        let i = project
            .storylines
            .iter()
            .flatten()
            .position(|s| s.id == id)
            .ok_or(Invalid("Unknown storyline"))?;
        let track = &links[i];
        if action == "pacingCsv" {
            return csv(&project, &sequence, &scenes, &id, track, choices);
        }
        // Keep a repeated visit small. Resolve its title and exact beat
        // anchors only when the writer opens the page containing it.
        let visits: Vec<_> = sequence
            .iter()
            .enumerate()
            .map(|(at, &index)| {
                let size = &scenes[index];
                let link = track.get(&index);
                json!({"position":index,"words":size.words,"durationMs":size.duration_ms,
                "estimated":size.estimated,"direct":link.is_some_and(|l| l.direct),
                "beats":link.map_or(0, |l| l.hits(choices.get(at)))})
            })
            .collect();
        return Ok(
            json!({"revision":project.revision,"total":total,"stop":stop,
            "track":summary(track, &scenes, &counts),"visits":visits}),
        );
    }
    if storyline_id.is_some() {
        return Err(Invalid("Unexpected pacing filter"));
    }
    let tracks = links
        .iter()
        .map(|track| summary(track, &scenes, &counts))
        .collect::<Vec<_>>();
    Ok(json!({"total":total,"sequence":sequence,"stop":stop,"scenes":scenes,"tracks":tracks}))
}
