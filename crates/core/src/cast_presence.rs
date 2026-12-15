//! Sparse cast credits for one saved draft. Replaying a loop adds visits
//! without multiplying the cost of scanning dialogue, timing and shot casts.
use crate::{
    Error::Invalid,
    Result,
    bible::cast_key,
    graph::regression::{self, Baseline},
    model::{Kind, Project, Scene},
    timing,
};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use unicode_segmentation::UnicodeSegmentation;

const MAX_CREDITS: usize = 200_000;
const MAX_BYTES: usize = 16 * 1024 * 1024;
const LIMIT: &str = "Cast presence exceeds 200,000 credits or 16 MiB";

fn empty<T: Default + PartialEq>(value: &T) -> bool {
    value == &T::default()
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Credit {
    // Index in the exact revision's characters array, including index zero.
    person: usize,
    #[serde(skip_serializing_if = "empty")]
    listed: bool,
    #[serde(skip_serializing_if = "empty")]
    shot: bool,
    #[serde(skip_serializing_if = "empty")]
    lines: usize,
    #[serde(skip_serializing_if = "empty")]
    words: usize,
    #[serde(skip_serializing_if = "empty")]
    speech_ms: i64,
    #[serde(skip_serializing_if = "empty")]
    estimated: bool,
    #[serde(skip_serializing_if = "empty")]
    listens: usize,
    #[serde(skip_serializing_if = "empty")]
    paired: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SceneRow<'a> {
    scene_id: &'a str,
    omitted: bool,
    duration_ms: i64,
    estimated: bool,
    unassigned: usize,
    cast: Vec<Credit>,
}

#[derive(Serialize)]
struct Report<'a> {
    revision: i64,
    visits: Vec<&'a str>,
    scenes: Vec<SceneRow<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
}

struct Cast<'a> {
    people: HashMap<&'a str, usize>,
    actors: Vec<Option<usize>>,
}

impl<'a> Cast<'a> {
    fn new(project: &'a Project) -> Self {
        let mut people = HashMap::new();
        let mut actors = Vec::with_capacity(project.characters.len());
        // Intern normalized actor names once. They never enter the response.
        let mut keys = HashMap::new();
        for (person, c) in project.characters.iter().enumerate() {
            people.insert(c.id.as_str(), person);
            let actor = c
                .profile
                .as_ref()
                .and_then(|p| p.actor.as_deref())
                .map(cast_key)
                .filter(|name| !name.is_empty())
                .map(|name| *keys.entry(name).or_insert(person));
            actors.push(actor);
        }
        Self { people, actors }
    }

    fn scene(&self, scene: &'a Scene) -> SceneRow<'a> {
        let mut credits = BTreeMap::<usize, Credit>::new();
        for id in scene.cast_ids.iter().flatten() {
            credits.entry(self.people[id.as_str()]).or_default().listed = true;
        }
        for id in scene.shots.iter().flat_map(|shot| &shot.cast_ids) {
            // A storyboard may keep the ID of a deleted character.
            if let Some(&person) = self.people.get(id.as_str()) {
                credits.entry(person).or_default().shot = true;
            }
        }
        let timeline = timing::timeline(scene, None);
        let mut unassigned = 0;
        for (block, cue) in scene.blocks.iter().zip(&timeline.cues) {
            if block.kind != Kind::Dialogue || timing::blank(&block.text) {
                continue;
            }
            if let Some(&person) = self.people.get(block.speaker.as_str()) {
                let credit = credits.entry(person).or_default();
                credit.lines += 1;
                credit.words += block.text.unicode_words().count();
                credit.speech_ms += cue.end_ms - cue.start_ms;
                credit.estimated |= cue.estimated;
            } else {
                unassigned += 1;
            }
            if let Some(id) = block.meta.as_ref().and_then(|m| m.listener.as_deref())
                && id != block.speaker
                && let Some(&person) = self.people.get(id)
            {
                credits.entry(person).or_default().listens += 1;
            }
        }

        let mut speakers = HashMap::<usize, usize>::new();
        for (&person, credit) in &mut credits {
            credit.person = person;
            if credit.lines > 0
                && let Some(actor) = self.actors[person]
            {
                *speakers.entry(actor).or_default() += 1;
            }
        }
        for credit in credits.values_mut() {
            credit.paired = credit.lines > 0
                && self.actors[credit.person].is_some_and(|actor| speakers[&actor] > 1);
        }
        SceneRow {
            scene_id: &scene.id,
            omitted: scene.omitted,
            duration_ms: timeline.duration_ms,
            estimated: timeline.cues.iter().any(|cue| cue.estimated),
            unassigned,
            cast: credits.into_values().collect(),
        }
    }
}

pub(super) fn report(project: &Project, baseline: Option<&Baseline>) -> Result<Value> {
    let (indices, result) = if let Some(baseline) = baseline {
        let (visits, outcome) = regression::trace(project, baseline)?;
        (visits, Some(outcome))
    } else {
        ((0..project.scenes.len()).collect(), None)
    };
    let mut visited = vec![false; project.scenes.len()];
    let mut visits = Vec::with_capacity(indices.len());
    for i in indices {
        // Omission changes screenplay presentation, not playability.
        visited[i] = true;
        visits.push(project.scenes[i].id.as_str());
    }
    let cast = Cast::new(project);
    let mut scenes = Vec::new();
    let mut count = 0;
    for (scene, seen) in project.scenes.iter().zip(visited) {
        if seen {
            let row = cast.scene(scene);
            count += row.cast.len();
            if count > MAX_CREDITS {
                return Err(Invalid(LIMIT));
            }
            scenes.push(row);
        }
    }
    let report = Report {
        revision: project.revision,
        visits,
        scenes,
        result,
    };
    if serde_json::to_vec(&report)
        .map_err(|_| Invalid(LIMIT))?
        .len()
        > MAX_BYTES
    {
        return Err(Invalid(LIMIT));
    }
    serde_json::to_value(report).map_err(|_| Invalid(LIMIT))
}
