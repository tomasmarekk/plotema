//! Story and production references share the lifetimes of the project snapshot.
//! Unassigned characters and locations can exist before a scene uses them.
pub(crate) mod maps;
pub(crate) mod relationship_paths;

use crate::{
    Error::Invalid,
    Result,
    logic::Mode,
    model::{Project, Status, check_color, check_id, check_name},
};
use serde::{Deserialize, Serialize};
use serde_json::Number;
use std::collections::{BTreeMap, HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;

// Keep aliases from a cast merge compatible with the script paste matcher.
pub(super) fn cast_key(name: &str) -> String {
    name.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .nfc()
        .collect::<String>()
        .to_lowercase()
}

pub(super) fn aliases(names: &str) -> impl Iterator<Item = &str> {
    names.split([',', ';', '，', '、', '\r', '\n'])
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Storyline {
    pub(super) id: String,
    pub(super) title: String,
    pub(super) color: String,
    pub(super) summary: String,
    pub(super) status: Status,
    pub(super) beats: Vec<Beat>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Beat {
    pub(super) id: String,
    pub(super) title: String,
    pub(super) description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) scene_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) anchor: Option<BeatAnchor>,
    pub(super) status: Status,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) payoff: Option<Payoff>,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub(super) enum AnchorKind {
    Line,
    Choice,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct BeatAnchor {
    pub(super) kind: AnchorKind,
    pub(super) id: String,
}

impl Beat {
    pub(super) fn anchored(&self, kind: AnchorKind) -> Option<&str> {
        self.anchor
            .as_ref()
            .filter(|a| a.kind == kind)
            .map(|a| a.id.as_str())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Payoff {
    pub(super) setups: Vec<String>,
    // Only external setups carry the ID of the storyline they came from.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub(super) origins: BTreeMap<String, String>,
    pub(super) mode: Mode,
    pub(super) required: bool,
}

// Only change the rule on a private candidate snapshot. A paged header has
// all beat identities and links even when it contains no manuscript scenes.
impl Project {
    pub(crate) fn set_payoff(
        &mut self,
        story_id: &str,
        beat_id: &str,
        payoff: Option<Payoff>,
    ) -> Result<()> {
        let stories = self.storylines.as_deref_mut().unwrap_or_default();
        let beat = stories
            .iter_mut()
            .find(|story| story.id == story_id)
            .and_then(|story| story.beats.iter_mut().find(|beat| beat.id == beat_id))
            .ok_or(crate::Error::NotFound)?;
        beat.payoff = payoff;
        validate_payoffs(stories)
    }
}

// Setup dependencies describe intended continuity. They must be acyclic,
// but may disagree with the current scene or beat order during editing.
fn validate_payoffs(stories: &[Storyline]) -> Result<()> {
    let beats = stories
        .iter()
        .flat_map(|s| s.beats.iter().map(move |b| (&s.id, b)));
    let rules = beats.clone().filter(|(_, b)| b.payoff.is_some()).count();
    if rules == 0 {
        return Ok(());
    }
    if rules > 1_000 {
        return Err(Invalid("A project supports at most 1,000 payoff rules"));
    }
    let owners: HashMap<_, _> = beats.clone().map(|(owner, b)| (&b.id, owner)).collect();
    let mut remaining = HashMap::new();
    let mut next = HashMap::<_, Vec<_>>::new();
    for (story, beat) in beats {
        let Some(rule) = &beat.payoff else { continue };
        if !(1..=16).contains(&rule.setups.len()) {
            return Err(Invalid("A payoff needs between 1 and 16 setups"));
        }
        let mut seen = HashSet::new();
        let mut external = 0;
        for id in &rule.setups {
            if id == &beat.id || !seen.insert(id) {
                return Err(Invalid("Choose distinct other beats as setups"));
            }
            let owner = rule.origins.get(id);
            if owners.get(id).copied() != Some(owner.unwrap_or(story)) || owner == Some(story) {
                return Err(Invalid("Setup does not belong to the specified storyline"));
            }
            external += usize::from(owner.is_some());
            next.entry(id).or_default().push(&beat.id);
        }
        if rule.origins.len() != external {
            return Err(Invalid("Unexpected storyline reference for a setup"));
        }
        remaining.insert(&beat.id, rule.setups.len());
    }
    let mut ready: Vec<_> = next
        .keys()
        .copied()
        .filter(|id| !remaining.contains_key(id))
        .collect();
    while let Some(id) = ready.pop() {
        if let Some(targets) = next.remove(id) {
            for target in targets {
                let n = remaining.get_mut(target).expect("known payoff");
                *n -= 1;
                if *n == 0 {
                    ready.push(target);
                }
            }
        }
    }
    if !next.is_empty() {
        return Err(Invalid("A chain of setups cannot lead back to itself"));
    }
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Location {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) map_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) asset_ids: Option<Vec<String>>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pin {
    x: Number,
    y: Number,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Relationship {
    pub(super) id: String,
    pub(super) from: String,
    pub(super) to: String,
    pub(super) label: String,
    pub(super) description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) tone: Option<Tone>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) turns: Option<Vec<Turn>>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Tone {
    Warm,
    Neutral,
    Tense,
    Mixed,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Turn {
    pub(super) id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) scene_id: Option<String>,
    pub(super) label: String,
    pub(super) description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) tone: Option<Tone>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Profile {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) age: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) gender: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) aliases: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) occupation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) goals: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) conflict: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) arc: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) backstory: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) personality: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) voice: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) actor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) pronunciation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) notes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) portrait: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) asset_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) fields: Option<Vec<Field>>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Field {
    pub(super) name: String,
    pub(super) value: String,
}

pub(super) fn optional_ref(
    id: Option<&str>,
    known: &HashSet<&str>,
    error: &'static str,
) -> Result<()> {
    if id.is_some_and(|id| !id.is_empty() && !known.contains(id)) {
        return Err(Invalid(error));
    }
    Ok(())
}

pub(super) fn references(
    ids: Option<&[String]>,
    known: &HashSet<&str>,
    error: &'static str,
) -> Result<()> {
    let mut seen = HashSet::new();
    for id in ids.unwrap_or_default() {
        if !known.contains(id.as_str()) {
            return Err(Invalid(error));
        }
        if !seen.insert(id) {
            return Err(Invalid("Repeated reference in ID list"));
        }
    }
    Ok(())
}

impl Project {
    pub(crate) fn validate_relationships(
        &self,
        cast: &HashSet<&str>,
        scenes: &HashSet<&str>,
    ) -> Result<()> {
        let mut relationships = HashSet::new();
        let mut turns = HashSet::new();
        for link in self.relationships.as_deref().unwrap_or_default() {
            check_id(&mut relationships, &link.id)?;
            if link.from == link.to
                || !cast.contains(link.from.as_str())
                || !cast.contains(link.to.as_str())
            {
                return Err(Invalid("A relationship needs two distinct characters"));
            }
            let mut placed = HashSet::new();
            for turn in link.turns.as_deref().unwrap_or_default() {
                check_id(&mut turns, &turn.id)?;
                if turn.label.trim().is_empty()
                    || turn.label.contains(char::is_control)
                    || turn.label.chars().count() > 240
                {
                    return Err(Invalid(
                        "A relationship turn needs a single-line label of up to 240 characters",
                    ));
                }
                optional_ref(
                    turn.scene_id.as_deref(),
                    scenes,
                    "Unknown relationship turn scene",
                )?;
                if let Some(scene) = turn.scene_id.as_deref().filter(|s| !s.is_empty())
                    && !placed.insert(scene)
                {
                    return Err(Invalid("A relationship can change only once per scene"));
                }
            }
        }
        Ok(())
    }

    pub(super) fn validate_bible(
        &self,
        cast: &HashSet<&str>,
        scenes: &HashSet<&str>,
    ) -> Result<()> {
        let mut files = HashSet::new();
        let mut images = HashSet::new();
        let mut audio = HashSet::new();
        for asset in self.assets.as_deref().unwrap_or_default() {
            check_id(&mut files, &asset.id)?;
            asset.validate()?;
            if asset.mime.starts_with("image/") {
                images.insert(asset.id.as_str());
            } else if asset.mime.starts_with("audio/") {
                audio.insert(asset.id.as_str());
            }
        }
        let check_files = |ids| references(ids, &files, "Unknown asset");

        for profile in self.characters.iter().filter_map(|c| c.profile.as_ref()) {
            optional_ref(
                profile.portrait.as_deref(),
                &images,
                "Invalid portrait image",
            )?;
            check_files(profile.asset_ids.as_deref())?;
        }
        self.validate_relationships(cast, scenes)?;

        let mut locations = HashSet::new();
        for location in self.locations.as_deref().unwrap_or_default() {
            check_id(&mut locations, &location.id)?;
            check_name(&location.name)?;
            optional_ref(location.map_id.as_deref(), &images, "Invalid map image")?;
            check_files(location.asset_ids.as_deref())?;
        }
        self.validate_maps(&locations, &images)?;

        let mut storylines = HashSet::new();
        let mut beats = HashSet::new();
        let mut anchored = HashSet::new();
        for storyline in self.storylines.as_deref().unwrap_or_default() {
            check_id(&mut storylines, &storyline.id)?;
            check_name(&storyline.title)?;
            check_color(&storyline.color)?;
            for beat in &storyline.beats {
                check_id(&mut beats, &beat.id)?;
                check_name(&beat.title)?;
                optional_ref(beat.scene_id.as_deref(), scenes, "Unknown beat scene")?;
                if let Some(anchor) = &beat.anchor {
                    let scene = beat
                        .scene_id
                        .as_deref()
                        .ok_or(Invalid("A beat anchor needs a scene"))?;
                    anchored.insert((scene, anchor.kind, anchor.id.as_str()));
                }
            }
        }
        if !anchored.is_empty() {
            for scene in &self.scenes {
                for b in &scene.blocks {
                    anchored.remove(&(scene.id.as_str(), AnchorKind::Line, b.id.as_str()));
                }
                for c in &scene.choices {
                    anchored.remove(&(scene.id.as_str(), AnchorKind::Choice, c.id.as_str()));
                }
            }
            if !anchored.is_empty() {
                return Err(Invalid("Choose a line or choice in the beat's scene"));
            }
        }
        validate_payoffs(self.storylines.as_deref().unwrap_or_default())?;
        self.validate_character_arcs(cast, scenes, &storylines)?;

        for scene in &self.scenes {
            scene.validate_shots(&files, &images)?;
            references(
                scene.storyline_ids.as_deref(),
                &storylines,
                "Unknown storyline",
            )?;
            references(scene.cast_ids.as_deref(), cast, "Unknown cast member")?;
            optional_ref(scene.location_id.as_deref(), &locations, "Unknown location")?;
            check_files(scene.asset_ids.as_deref())?;
            for timing in scene.blocks.iter().filter_map(|b| b.timing.as_ref()) {
                timing.validate(&audio)?;
            }
            if let Some(pin) = &scene.pin {
                pin.coordinates()?;
            }
        }
        Ok(())
    }
}
