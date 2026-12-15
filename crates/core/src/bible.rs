//! Story and production references share the lifetimes of the project snapshot.
//! Unassigned characters and locations can exist before a scene uses them.
pub(crate) mod relationship_paths;

use crate::{
    Error::Invalid,
    Result,
    model::{Project, Status, check_color, check_id, check_name},
};
use serde::{Deserialize, Serialize};
use serde_json::Number;
use std::collections::HashSet;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Storyline {
    pub(super) id: String,
    pub(super) title: String,
    color: String,
    summary: String,
    status: Status,
    beats: Vec<Beat>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Beat {
    id: String,
    title: String,
    description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    scene_id: Option<String>,
    status: Status,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Location {
    pub(super) id: String,
    pub(super) name: String,
    description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    map_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    asset_ids: Option<Vec<String>>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pin {
    x: Number,
    y: Number,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Relationship {
    id: String,
    from: String,
    to: String,
    label: String,
    description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    tone: Option<Tone>,
    #[serde(skip_serializing_if = "Option::is_none")]
    turns: Option<Vec<Turn>>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Tone {
    Warm,
    Neutral,
    Tense,
    Mixed,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Turn {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    scene_id: Option<String>,
    label: String,
    description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    tone: Option<Tone>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Profile {
    #[serde(skip_serializing_if = "Option::is_none")]
    role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    age: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    gender: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    aliases: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    occupation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    goals: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    conflict: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    arc: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    backstory: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    personality: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    voice: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    actor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pronunciation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    notes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    portrait: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    asset_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fields: Option<Vec<Field>>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Field {
    name: String,
    value: String,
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

        let mut locations = HashSet::new();
        for location in self.locations.as_deref().unwrap_or_default() {
            check_id(&mut locations, &location.id)?;
            check_name(&location.name)?;
            optional_ref(location.map_id.as_deref(), &images, "Invalid map image")?;
            check_files(location.asset_ids.as_deref())?;
        }

        let mut storylines = HashSet::new();
        let mut beats = HashSet::new();
        for storyline in self.storylines.as_deref().unwrap_or_default() {
            check_id(&mut storylines, &storyline.id)?;
            check_name(&storyline.title)?;
            check_color(&storyline.color)?;
            for beat in &storyline.beats {
                check_id(&mut beats, &beat.id)?;
                check_name(&beat.title)?;
                optional_ref(beat.scene_id.as_deref(), scenes, "Unknown beat scene")?;
            }
        }

        for scene in &self.scenes {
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
                for axis in [&pin.x, &pin.y] {
                    if !axis.as_f64().is_some_and(|n| (0.0..=1.0).contains(&n)) {
                        return Err(Invalid("Pin coordinates must be between zero and one"));
                    }
                }
            }
        }
        Ok(())
    }
}
