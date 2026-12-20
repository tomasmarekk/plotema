//! Editorial continuity belongs to the project. Copying an entry to another
//! story must never carry its private state history or script anchors along.
use crate::{
    Error::Invalid,
    Result,
    model::{Project, check_id, check_name},
    world::Target,
};
use serde::{
    Deserialize, Deserializer, Serialize,
    de::{Error, SeqAccess, Visitor},
};
use serde_json::Value;
use std::collections::HashSet;

const MAX_TRACKS: usize = 1_000;
const MAX_STATES: usize = 10_000;
const MAX_EVENTS: usize = 10_000;

pub(super) fn is_zero(count: &usize) -> bool {
    *count == 0
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Track {
    pub id: String,
    pub entry_id: String,
    pub title: String,
    pub notes: String,
    pub initial: String,
    pub states: Vec<State>,
    pub events: Vec<Event>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct State {
    pub id: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<Link>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_id: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Link {
    pub kind: Target,
    pub target: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Event {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub block_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next: Option<String>,
    pub note: String,
}

// Deserialize one track at a time. Reject positional records, explicitly null
// optional fields, and externally tagged enum values that the editor cannot use.
pub(super) fn read<'de, D: Deserializer<'de>>(
    input: D,
) -> std::result::Result<Option<Vec<Track>>, D::Error> {
    struct Tracks;
    impl<'de> Visitor<'de> for Tracks {
        type Value = Vec<Track>;

        fn expecting(&self, out: &mut std::fmt::Formatter) -> std::fmt::Result {
            out.write_str("an array of world continuity tracks")
        }

        fn visit_seq<A: SeqAccess<'de>>(
            self,
            mut seq: A,
        ) -> std::result::Result<Self::Value, A::Error> {
            let mut tracks = Vec::new();
            let (mut count, mut total) = (0, 0);
            while let Some(row) = seq.next_element::<Value>()? {
                let (Some(states), Some(events)) =
                    (row["states"].as_array(), row["events"].as_array())
                else {
                    return Err(A::Error::custom("Expected states and events"));
                };
                count += states.len();
                total += events.len();
                if tracks.len() >= MAX_TRACKS || count > MAX_STATES || total > MAX_EVENTS {
                    return Err(A::Error::custom("Too many world tracks, states or events"));
                }
                if !states.iter().all(|s| {
                    s.is_object()
                        && s.get("link").is_none_or(|link| link["kind"].is_string())
                        && s.get("assetId").is_none_or(Value::is_string)
                }) || !events.iter().all(|e| {
                    e.is_object()
                        && ["blockId", "expected", "next"]
                            .iter()
                            .all(|key| e.get(key).is_none_or(Value::is_string))
                }) {
                    return Err(A::Error::custom("Invalid world track fields"));
                }
                tracks.push(serde_json::from_value(row).map_err(A::Error::custom)?);
            }
            Ok(tracks)
        }
    }
    input.deserialize_seq(Tracks).map(Some)
}

fn note(text: &str) -> Result<()> {
    if text.len() > 65_536
        || text.contains(|c: char| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
    {
        return Err(Invalid(
            "Invalid continuity note or note exceeds 65,536 bytes",
        ));
    }
    Ok(())
}

impl Project {
    pub(super) fn validate_world_tracks(&self) -> Result<()> {
        let Some(tracks) = self.world_tracks.as_deref().filter(|v| !v.is_empty()) else {
            return Ok(());
        };
        // Sparse edits may combine several individually valid batches.
        if tracks.len() > MAX_TRACKS
            || tracks.iter().map(|t| t.states.len()).sum::<usize>() > MAX_STATES
            || tracks.iter().map(|t| t.events.len()).sum::<usize>() > MAX_EVENTS
        {
            return Err(Invalid("Too many world tracks, states or events"));
        }
        let world = self
            .world
            .as_ref()
            .ok_or(Invalid("Unknown world entry for continuity"))?;
        let targets = world.targets(self);
        let blocks: HashSet<_> = self
            .scenes
            .iter()
            .flat_map(|scene| scene.blocks.iter().map(|b| b.id.as_str()))
            .collect();
        let images: HashSet<_> = self
            .assets
            .iter()
            .flatten()
            .filter(|a| a.mime.starts_with("image/"))
            .map(|a| a.id.as_str())
            .collect();
        let mut ids = HashSet::new();
        let mut state_ids = HashSet::new();
        let mut event_ids = HashSet::new();
        for track in tracks {
            check_id(&mut ids, &track.id)?;
            check_name(&track.title)?;
            note(&track.notes)?;
            if !targets.contains_key(&(Target::Entry, &track.entry_id)) {
                return Err(Invalid("Unknown world entry for continuity"));
            }
            if !(1..=64).contains(&track.states.len()) {
                return Err(Invalid("A world track needs 1 to 64 states"));
            }
            let mut labels = HashSet::new();
            let mut states = HashSet::new();
            for state in &track.states {
                check_id(&mut state_ids, &state.id)?;
                states.insert(state.id.as_str());
                check_name(&state.label)?;
                if !labels.insert(state.label.trim().to_lowercase()) {
                    return Err(Invalid("Duplicate state label"));
                }
                if let Some(link) = &state.link
                    && (!matches!(
                        link.kind,
                        Target::Character | Target::Location | Target::Entry
                    ) || link.kind == Target::Entry && link.target == track.entry_id
                        || !targets.contains_key(&(link.kind, &link.target)))
                {
                    return Err(Invalid("Invalid world state target"));
                }
                if state
                    .asset_id
                    .as_deref()
                    .is_some_and(|id| !images.contains(id))
                {
                    return Err(Invalid("World state reference must be an existing image"));
                }
            }
            if !states.contains(track.initial.as_str()) {
                return Err(Invalid("Unknown initial world state"));
            }
            for event in &track.events {
                check_id(&mut event_ids, &event.id)?;
                note(&event.note)?;
                if event
                    .block_id
                    .as_deref()
                    .is_some_and(|id| !blocks.contains(id))
                {
                    return Err(Invalid("Unknown world event paragraph"));
                }
                if event.expected.is_none() && event.next.is_none()
                    || [&event.expected, &event.next]
                        .into_iter()
                        .flatten()
                        .any(|id| !states.contains(id.as_str()))
                {
                    return Err(Invalid("Expected a check or change of this track's state"));
                }
            }
        }
        Ok(())
    }
}
