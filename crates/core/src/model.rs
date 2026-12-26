use crate::{
    Error::Invalid,
    Result,
    assets::Asset,
    bible::{Location, Pin, Profile, Relationship, Storyline, maps},
    breakdown::{Element, Tag},
    character_arcs::CharacterArc,
    chronology::{Schedule, StoryEvent},
    facts::Fact,
    localization::Term,
    logic::{ChoiceLogic, Prior, Variable},
    objectives::Objective,
    production::{Field, Schema},
    response_model::ResponseEvent,
    screenplay::TitlePage,
    storyboard::Shot,
    timing::Timing,
    world::World,
    world_tracks::Track,
    writing_terms::WritingTerm,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

pub const MAX_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_ID_BYTES: usize = 128;
pub const MAX_SCENES: usize = 10_000;
pub const MAX_LINES: usize = 100_000;
// Paged scripts are never accepted by the single-document APIs.
pub(crate) const PAGED_SCENES: usize = 20_000;
pub(crate) const PAGED_LINES: usize = 400_000;
pub(crate) const MAX_GROUPS: usize = 10_000;
pub(crate) const MAX_GROUP_DEPTH: usize = 12;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Project {
    pub id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title_page: Option<TitlePage>,
    pub revision: i64,
    pub updated_at: i64,
    pub scenes: Vec<Scene>,
    pub characters: Vec<Character>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub storylines: Option<Vec<Storyline>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub locations: Option<Vec<Location>>,
    #[serde(
        default,
        deserialize_with = "maps::read_floors",
        skip_serializing_if = "Option::is_none"
    )]
    pub floors: Option<Vec<maps::Floor>>,
    #[serde(
        default,
        deserialize_with = "maps::read_marks",
        skip_serializing_if = "Option::is_none"
    )]
    pub map_marks: Option<Vec<maps::Mark>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub assets: Option<Vec<Asset>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relationships: Option<Vec<Relationship>>,
    #[serde(
        default,
        deserialize_with = "crate::character_arcs::read",
        skip_serializing_if = "Option::is_none"
    )]
    pub character_arcs: Option<Vec<CharacterArc>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub objectives: Option<Vec<Objective>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub glossary: Option<Vec<Term>>,
    #[serde(
        default,
        deserialize_with = "crate::writing_terms::read",
        skip_serializing_if = "Option::is_none"
    )]
    pub writing_terms: Option<Vec<WritingTerm>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub facts: Option<Vec<Fact>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elements: Option<Vec<Element>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub breakdown: Option<Vec<Tag>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outline: Option<Vec<OutlineItem>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_scene_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub variables: Option<Vec<Variable>>,
    #[serde(
        default,
        deserialize_with = "crate::response_model::read",
        skip_serializing_if = "Option::is_none"
    )]
    pub responses: Option<Vec<ResponseEvent>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub world: Option<World>,
    #[serde(
        default,
        deserialize_with = "crate::world_tracks::read",
        skip_serializing_if = "Option::is_none"
    )]
    pub world_tracks: Option<Vec<Track>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_fields: Option<Vec<Field>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub events: Option<Vec<StoryEvent>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub calendar_origin: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum OutlineItem {
    Scene {
        id: String,
    },
    Group {
        id: String,
        title: String,
        kind: GroupKind,
        summary: String,
        children: Vec<OutlineItem>,
    },
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GroupKind {
    Folder,
    Chapter,
    Act,
    Episode,
    Sequence,
    Quest,
    Conversation,
}

// Scene IDs are already unique. Matching the leaves against one iterator
// checks both their order and coverage without building a second scene list.
pub(crate) fn check_outline<'a>(
    items: &'a [OutlineItem],
    depth: usize,
    groups: &mut HashSet<&'a str>,
    remaining: &mut impl Iterator<Item = &'a str>,
) -> Result<()> {
    for item in items {
        match item {
            OutlineItem::Scene { id } => {
                if remaining.next() != Some(id.as_str()) {
                    return Err(Invalid(
                        "Outline must list every scene once in script order",
                    ));
                }
            }
            OutlineItem::Group {
                id,
                title,
                children,
                ..
            } => {
                if depth >= MAX_GROUP_DEPTH {
                    return Err(Invalid("Outline exceeds 12 nested groups"));
                }
                if groups.len() >= MAX_GROUPS {
                    return Err(Invalid("Outline exceeds 10,000 groups"));
                }
                check_id(groups, id)?;
                check_name(title)?;
                check_outline(children, depth + 1, groups, remaining)?;
            }
        }
    }
    Ok(())
}

// Editors own translations. A paged verifier can borrow them from one
// decoded record while using the same schema for the entire scene.
type Translations = BTreeMap<String, Translation>;
pub type Scene = SceneData<Translations>;
pub type Block = BlockData<Translations>;
pub type Choice = ChoiceData<Translations>;
pub type LineMeta = LineMetaData<Translations>;
pub type Translation = TranslationData<String>;

#[derive(Clone, Serialize, Deserialize)]
#[serde(
    rename_all = "camelCase",
    deny_unknown_fields,
    bound(deserialize = "T: Deserialize<'de> + Default")
)]
pub struct SceneData<T> {
    pub id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub production_number: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub omitted: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub page_break_before: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section: Option<String>,
    pub heading: String,
    pub synopsis: String,
    pub notes: String,
    pub status: Status,
    pub blocks: Vec<BlockData<T>>,
    pub choices: Vec<ChoiceData<T>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shots: Vec<Shot>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub storyline_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cast_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location_id: Option<String>,
    #[serde(
        default,
        deserialize_with = "maps::read_floor_id",
        skip_serializing_if = "Option::is_none"
    )]
    pub floor_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pin: Option<Pin>,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Draft,
    Review,
    Final,
}

impl Status {
    pub fn label(self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::Review => "review",
            Self::Final => "final",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Voice {
    Pending,
    Recorded,
    Pickup,
}

impl Voice {
    pub fn label(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Recorded => "recorded",
            Self::Pickup => "pickup",
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TranslationData<Text> {
    pub text: Text,
    pub status: Status,
}

/// A translated performance is independent of the source timing and take.
/// Only cleaned audio promoted to the project library can be linked here.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct VoiceTrack {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub voice: Option<Voice>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio_id: Option<String>,
}

impl VoiceTrack {
    pub(crate) fn review(&mut self) -> bool {
        if self.voice != Some(Voice::Recorded) {
            return false;
        }
        self.voice = Some(Voice::Pickup);
        true
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct LineMetaData<T> {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub listener: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub direction: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub assignee: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<Status>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub voice: Option<Voice>,
    #[serde(rename = "voiceTracks", skip_serializing_if = "Option::is_none")]
    pub voice_tracks: Option<BTreeMap<String, VoiceTrack>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub translations: Option<T>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub values: Option<BTreeMap<String, serde_json::Value>>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BlockData<T> {
    pub id: String,
    pub kind: Kind,
    pub speaker: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub emphasis: Vec<crate::emphasis::Emphasis>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub page_break_before: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cue_extension: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dual_with: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timing: Option<Timing>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meta: Option<LineMetaData<T>>,
}

impl<T> BlockData<T> {
    pub(crate) fn audio_ids(&self) -> impl Iterator<Item = &str> + Clone {
        let source = self.timing.as_ref().and_then(|t| t.audio_id.as_deref());
        let translated = self
            .meta
            .as_ref()
            .and_then(|m| m.voice_tracks.as_ref())
            .into_iter()
            .flat_map(|tracks| tracks.values())
            .filter_map(|t| t.audio_id.as_deref());
        source.into_iter().chain(translated)
    }

    pub(crate) fn recorded_tracks(&self) -> usize {
        let Some(meta) = &self.meta else { return 0 };
        usize::from(meta.voice == Some(Voice::Recorded))
            + meta
                .voice_tracks
                .iter()
                .flat_map(|t| t.values())
                .filter(|t| t.voice == Some(Voice::Recorded))
                .count()
    }

    pub(crate) fn recording_voice(&self, locale: &str) -> Option<Voice> {
        let meta = self.meta.as_ref()?;
        if locale.is_empty() {
            meta.voice
        } else {
            meta.voice_tracks
                .as_ref()?
                .get(&locale.to_ascii_lowercase())?
                .voice
        }
    }

    pub(crate) fn recording_audio(&self, locale: &str) -> Option<&str> {
        if locale.is_empty() {
            self.timing.as_ref()?.audio_id.as_deref()
        } else {
            self.meta
                .as_ref()?
                .voice_tracks
                .as_ref()?
                .get(&locale.to_ascii_lowercase())?
                .audio_id
                .as_deref()
        }
    }

    pub(crate) fn validate_audio(&self, audio: &HashSet<&str>) -> Result<()> {
        if let Some(timing) = &self.timing {
            timing.validate(audio)?;
        }
        if let Some(tracks) = self.meta.as_ref().and_then(|m| m.voice_tracks.as_ref()) {
            if tracks.len() > 128 {
                return Err(Invalid("Too many voice tracks on one line"));
            }
            for (locale, track) in tracks {
                check_locale(locale)?;
                if locale.bytes().any(|b| b.is_ascii_uppercase()) {
                    return Err(Invalid("Expected a lowercase voice track language"));
                }
                if let Some(id) = &track.audio_id
                    && !audio.contains(id.as_str())
                {
                    return Err(Invalid("Expected a linked audio asset"));
                }
            }
        }
        Ok(())
    }
}

impl Block {
    pub(crate) fn voice_track_mut(&mut self, locale: &str) -> &mut VoiceTrack {
        self.meta
            .get_or_insert_default()
            .voice_tracks
            .get_or_insert_default()
            .entry(locale.to_ascii_lowercase())
            .or_default()
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Action,
    Dialogue,
    Parenthetical,
    Transition,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChoiceData<T> {
    pub id: String,
    pub label: String,
    pub target: String,
    pub condition: String,
    pub effect: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub once: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prior: Option<Prior>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub logic: Option<ChoiceLogic>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub translations: Option<T>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Character {
    pub id: String,
    pub name: String,
    pub description: String,
    pub color: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile: Option<Profile>,
}

pub(super) fn valid_id(id: &str) -> Result<()> {
    if id.is_empty()
        || id.len() > MAX_ID_BYTES
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    {
        return Err(Invalid("Invalid ID"));
    }
    Ok(())
}

pub(super) fn check_id<'a>(ids: &mut HashSet<&'a str>, id: &'a str) -> Result<()> {
    valid_id(id)?;
    if !ids.insert(id) {
        return Err(Invalid("Duplicate ID"));
    }
    Ok(())
}

pub(super) fn check_name(name: &str) -> Result<()> {
    if name.trim().is_empty() || name.len() > 1024 || name.contains(char::is_control) {
        return Err(Invalid(
            "Names and titles must be nonempty, single-line and at most 1024 bytes",
        ));
    }
    Ok(())
}

pub(super) fn check_color(color: &str) -> Result<()> {
    if color.len() != 7
        || !color.starts_with('#')
        || !color[1..].bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(Invalid("Colors must use #rrggbb"));
    }
    Ok(())
}

pub fn check_locale(locale: &str) -> Result<()> {
    let mut parts = locale.split('-');
    let language = parts.next().unwrap_or_default();
    if locale.len() > 64
        || !(2..=8).contains(&language.len())
        || !language.bytes().all(|b| b.is_ascii_alphabetic())
        || parts
            .any(|p| p.is_empty() || p.len() > 8 || !p.bytes().all(|b| b.is_ascii_alphanumeric()))
    {
        return Err(Invalid("Expected a language tag such as ja or pt-BR"));
    }
    Ok(())
}

impl LineMeta {
    pub(crate) fn review_track(&mut self, locale: &str) {
        if let Some(track) = self
            .voice_tracks
            .as_mut()
            .and_then(|tracks| tracks.get_mut(&locale.to_ascii_lowercase()))
        {
            track.review();
        }
    }

    fn validate(&self, cast: &HashSet<&str>) -> Result<()> {
        if let Some(listener) = self.listener.as_deref()
            && !listener.is_empty()
            && !cast.contains(listener)
        {
            return Err(Invalid("Unknown listener"));
        }
        if self.direction.as_ref().is_some_and(|s| s.len() > 16_384)
            || self.assignee.as_ref().is_some_and(|s| s.len() > 512)
            || self.tags.as_ref().is_some_and(|s| s.len() > 4096)
        {
            return Err(Invalid("Line metadata is too long"));
        }
        validate_translations(self.translations.as_ref())
    }
}

pub(super) fn validate_translations<K: std::borrow::Borrow<str> + Ord, Text: AsRef<str>>(
    translations: Option<&BTreeMap<K, TranslationData<Text>>>,
) -> Result<()> {
    let Some(translations) = translations else {
        return Ok(());
    };
    if translations.len() > 128 {
        return Err(Invalid("Too many translations on one line"));
    }
    // Lowercase keys are already unique in the map. Only mixed-case
    // tags need a folded copy and a check against both sets.
    let mut folded = HashSet::new();
    for (key, target) in translations {
        let locale = key.borrow();
        check_locale(locale)?;
        if locale.bytes().any(|b| b.is_ascii_uppercase()) {
            let lower = locale.to_ascii_lowercase();
            if translations.contains_key(lower.as_str()) || !folded.insert(lower) {
                return Err(Invalid("Duplicate language tag"));
            }
        }
        if target.text.as_ref().len() > 65_536 {
            return Err(Invalid("Translation exceeds 64 KiB"));
        }
    }
    Ok(())
}

impl Scene {
    pub(crate) fn validate_title(&self) -> Result<()> {
        check_name(&self.title)?;
        if self
            .section
            .as_ref()
            .is_some_and(|s| s.len() > 1024 || s.contains(char::is_control))
        {
            return Err(Invalid(
                "Section names must be single-line and at most 1024 bytes",
            ));
        }
        Ok(())
    }

    pub(crate) fn validate_lines<'a>(
        &'a self,
        lines: &mut HashSet<&'a str>,
        speakers: &HashSet<&str>,
        schema: &Schema<'_>,
        variables: &crate::logic::Variables<'_>,
        known_scene: impl Fn(&str) -> bool,
    ) -> Result<()> {
        for block in &self.blocks {
            check_id(lines, &block.id)?;
            crate::emphasis::validate(&block.text, &block.emphasis)?;
            if let Some(suffix) = &block.cue_extension
                && (block.kind != Kind::Dialogue || !crate::screenplay::valid_extension(suffix))
            {
                return Err(Invalid("Invalid dialogue cue extension"));
            }
            if let Some(left) = &block.dual_with {
                valid_id(left)?;
                if left == &block.id {
                    return Err(Invalid("A dialogue cannot be paired with itself"));
                }
            }
            if !block.speaker.is_empty() && !speakers.contains(block.speaker.as_str()) {
                return Err(Invalid("Unknown character"));
            }
            if let Some(meta) = &block.meta {
                meta.validate(speakers)?;
                if let Some(values) = &meta.values {
                    schema.validate(values)?;
                }
            }
        }
        for choice in &self.choices {
            check_id(lines, &choice.id)?;
            if !known_scene(&choice.target) {
                return Err(Invalid("Unknown scene target"));
            }
            if let Some(logic) = &choice.logic {
                logic.validate(variables)?;
            }
            validate_translations(choice.translations.as_ref())?;
        }
        Ok(())
    }
}

impl Project {
    pub fn validate(&self) -> Result<()> {
        self.validate_with_schedule().map(drop)
    }

    pub(super) fn validate_with_schedule(&self) -> Result<Schedule<'_>> {
        let schedule = self.validate_contents()?;
        if self.encoded()?.len() > MAX_BYTES {
            return Err(Invalid("Project exceeds 8 MiB"));
        }
        Ok(schedule)
    }

    pub(crate) fn validate_contents(&self) -> Result<Schedule<'_>> {
        self.validate_script(false)
    }

    pub(crate) fn validate_paged(&self) -> Result<()> {
        self.validate_script(true).map(drop)
    }

    fn validate_script(&self, paged: bool) -> Result<Schedule<'_>> {
        if self.revision < 0 {
            return Err(Invalid("Invalid revision"));
        }
        if paged && !(1..=PAGED_SCENES).contains(&self.scenes.len()) {
            return Err(Invalid("A paged script needs 1 to 20,000 scenes"));
        }
        if !paged && (self.scenes.is_empty() || self.scenes.len() > MAX_SCENES) {
            return Err(Invalid("A project must have between 1 and 10,000 scenes"));
        }
        let line_count = self
            .scenes
            .iter()
            .map(|s| s.blocks.len() + s.choices.len())
            .sum::<usize>();
        if line_count > if paged { PAGED_LINES } else { MAX_LINES } {
            if paged {
                return Err(Invalid("Paged script exceeds 400,000 blocks and choices"));
            }
            return Err(Invalid("Project exceeds 100,000 blocks and choices"));
        }
        check_name(&self.title)?;
        self.validate_screenplay()?;
        check_id(&mut HashSet::new(), &self.id)?;
        let mut speakers = HashSet::new();
        let mut scenes = HashSet::new();
        let mut lines = HashSet::with_capacity(line_count);
        for character in &self.characters {
            check_id(&mut speakers, &character.id)?;
            check_name(&character.name)?;
            check_color(&character.color)?;
        }
        for scene in &self.scenes {
            check_id(&mut scenes, &scene.id)?;
            scene.validate_title()?;
        }
        if self
            .start_scene_id
            .as_deref()
            .is_some_and(|id| !scenes.contains(id))
        {
            return Err(Invalid("Unknown start scene"));
        }
        if let Some(items) = &self.outline {
            let mut remaining = self.scenes.iter().map(|s| s.id.as_str());
            check_outline(items, 0, &mut HashSet::new(), &mut remaining)?;
            if remaining.next().is_some() {
                return Err(Invalid(
                    "Outline must list every scene once in script order",
                ));
            }
        }
        self.validate_bible(&speakers, &scenes)?;
        let schedule = Schedule::new(self, &speakers, &scenes)?;
        let variables = self.validate_variables()?;
        self.validate_responses(&variables)?;
        self.validate_prior_choices()?;
        let schema = Schema::new(self.line_fields.as_deref().unwrap_or_default())?;
        if let Some(world) = &self.world {
            world.validate(self)?;
        }
        for scene in &self.scenes {
            scene.validate_lines(&mut lines, &speakers, &schema, &variables, |id| {
                scenes.contains(id)
            })?;
        }
        self.validate_objectives(&speakers, &scenes)?;
        self.validate_glossary()?;
        self.validate_writing_terms()?;
        self.validate_facts(&speakers)?;
        self.validate_world_tracks()?;
        self.validate_breakdown()?;
        Ok(schedule)
    }

    pub fn encoded(&self) -> Result<Vec<u8>> {
        serde_json::to_vec(self).map_err(|_| Invalid("Cannot encode project"))
    }
}
