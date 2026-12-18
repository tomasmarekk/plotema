//! Validate and play a standalone Plotema package. A [Story] owns all immutable
//! data and indexes. Each [Player] holds an independent position and state.
//!
//! ```no_run
//! # fn main() -> Result<(), Box<dyn std::error::Error>> {
//! use plotema_runtime::Story;
//! let story = Story::from_json(&std::fs::read("story.json")?)?;
//! let mut player = story.start();
//! for line in &player.scene().lines {
//!     println!("{}", player.text(&line.id).unwrap());
//! }
//! if player.can_choose("cross") {
//!     player.choose("cross")?;
//! }
//! let state = player.save()?;
//! let resumed = story.resume(&state)?;
//! assert_eq!(resumed.scene().id, player.scene().id);
//! # Ok(()) }
//! ```
#![forbid(unsafe_code)]

pub mod journal;
mod package;
mod player;
pub mod playtest;
pub mod responses;
mod rules;
pub mod update;

pub use journal::{JournalEntry, Objective, Outcome, Stage, Trigger, TriggerKind};
pub use package::{Audio, Character, Choice, Line, LineKind, Scene};
use package::{Package, check_id, check_name, valid_locale};
pub use player::Player;
pub use rules::{
    Comparison, Effect, Logic, Mode, Operation, Prior, PriorTest, Test, Variable, VariableKind,
};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fmt::Write;

pub const FORMAT: &str = "plotema-runtime-1";
pub const MAX_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_STEPS: usize = 100_000;
pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("Invalid JSON: {0}")]
    Json(#[from] serde_json::Error),
    #[error("{0}")]
    Invalid(&'static str),
    #[error("Unknown scene")]
    UnknownScene,
    #[error("Unknown choice")]
    UnknownChoice,
    #[error("Choice unavailable in the current scene or state")]
    Unavailable,
    #[error("Unknown variable")]
    UnknownVariable,
    #[error("Variable value outside the declared domain")]
    InvalidValue,
    #[error("Unknown flag")]
    UnknownFlag,
    #[error("Invalid language tag")]
    InvalidLocale,
    #[error("Story package does not match")]
    WrongPackage,
    #[error("Invalid saved state")]
    InvalidState,
}

use Error::Invalid;

fn fingerprint(input: &[u8]) -> String {
    let mut fingerprint = String::with_capacity(64);
    for byte in Sha256::digest(input) {
        write!(fingerprint, "{byte:02x}").unwrap();
    }
    fingerprint
}

/// Read a bounded JSON array of choice IDs. The player checks each choice
/// against the current scene and state when it is taken.
pub fn parse_path(input: &[u8]) -> Result<Vec<String>> {
    if input.len() > MAX_BYTES {
        return Err(Invalid("Path exceeds 16 MiB"));
    }
    let mut source = serde_json::Deserializer::from_slice(input);
    let ids = package::bounded::<_, String, MAX_STEPS>(&mut source)?;
    source.end()?;
    for id in &ids {
        check_id(id)?;
    }
    Ok(ids)
}

#[derive(Debug)]
pub struct Story {
    package: Package,
    fingerprint: String,
    variables: HashMap<String, Variable>,
    variable_order: Vec<String>,
    flags: HashSet<String>,
    locales: HashMap<String, String>,
    characters: HashMap<String, usize>,
    scenes: HashMap<String, usize>,
    lines: HashMap<String, (usize, usize)>,
    choices: HashMap<String, (usize, usize)>,
    tracked: HashSet<String>,
    journal: journal::Journal,
}

impl Story {
    /// Validate the complete graph, language tables, timing, media references
    /// and rules before exposing a playable instance.
    pub fn from_json(input: &[u8]) -> Result<Self> {
        if input.len() > MAX_BYTES {
            return Err(Invalid("Package exceeds 16 MiB"));
        }
        let mut package: Package = package::object(input)?;
        if package.format != FORMAT || package.revision < 0 {
            return Err(Invalid("Unsupported package format or revision"));
        }
        check_id(&package.project_id)?;
        check_name(&package.title)?;
        if !(1..=10_000).contains(&package.scenes.len())
            || package
                .scenes
                .iter()
                .map(|s| s.lines.len() + s.choices.len())
                .sum::<usize>()
                > 100_000
            || package.variables.len() > 1000
            || package.translations.0.len() > 128
        {
            return Err(Invalid("Invalid scene, line, variable or locale count"));
        }
        let mut names = HashSet::new();
        let mut variables = HashMap::new();
        let mut variable_order = Vec::new();
        for variable in package.variables.drain(..) {
            check_id(&variable.id)?;
            variable.validate()?;
            variable_order.push(variable.id.clone());
            if !names.insert(variable.name.trim().to_lowercase())
                || variables.insert(variable.id.clone(), variable).is_some()
            {
                return Err(Invalid("Duplicate variable name or ID"));
            }
        }
        let mut characters = HashMap::new();
        for (i, c) in package.characters.iter().enumerate() {
            check_id(&c.id)?;
            check_name(&c.name)?;
            if characters.insert(c.id.clone(), i).is_some() {
                return Err(Invalid("Duplicate character"));
            }
        }
        let mut scenes = HashMap::new();
        for (i, s) in package.scenes.iter().enumerate() {
            check_id(&s.id)?;
            check_name(&s.title)?;
            if scenes.insert(s.id.clone(), i).is_some() {
                return Err(Invalid("Duplicate scene"));
            }
        }
        if !scenes.contains_key(&package.start_scene_id) {
            return Err(Invalid("Missing start scene"));
        }
        let mut lines = HashMap::new();
        let mut choices = HashMap::new();
        let mut flags = HashSet::new();
        for (i, s) in package.scenes.iter_mut().enumerate() {
            let mut previous = 0;
            for (j, line) in s.lines.iter().enumerate() {
                check_id(&line.id)?;
                if lines.insert(line.id.clone(), (i, j)).is_some() || choices.contains_key(&line.id)
                {
                    return Err(Invalid("Duplicate line ID"));
                }
                for id in [Some(&line.speaker), line.listener.as_ref()]
                    .into_iter()
                    .flatten()
                {
                    if !id.is_empty() && !characters.contains_key(id) {
                        return Err(Invalid("Unknown speaker or listener"));
                    }
                }
                line.check_time(previous)?;
                previous = line.start_ms;
            }
            for (j, c) in s.choices.iter_mut().enumerate() {
                check_id(&c.id)?;
                if choices.insert(c.id.clone(), (i, j)).is_some() || lines.contains_key(&c.id) {
                    return Err(Invalid("Duplicate choice ID"));
                }
                if !scenes.contains_key(&c.target) {
                    return Err(Invalid("Unknown choice target"));
                }
                rules::check_flag(&mut c.condition, &mut flags)?;
                rules::check_flag(&mut c.effect, &mut flags)?;
                if let Some(logic) = &c.logic {
                    logic.validate(&variables)?
                }
            }
        }
        // Validate history guards after every scene has been indexed. They can
        // refer to choices later in the script and to repeatable selections.
        let mut tracked = HashSet::new();
        for c in package.scenes.iter().flat_map(|s| &s.choices) {
            if c.once {
                tracked.insert(c.id.clone());
            }
            if let Some(prior) = &c.prior {
                prior.validate(&c.id, &choices, &mut tracked)?;
            }
        }
        let source = &package.strings.0;
        if source.len() != lines.len() + choices.len()
            || source.iter().any(|(id, text)| {
                text.len() > 8 * 1024 * 1024
                    || !(lines.contains_key(id) || choices.contains_key(id))
            })
        {
            return Err(Invalid("Expected one source string per line and choice"));
        }
        let mut locales = HashMap::new();
        for (tag, translations) in &package.translations.0 {
            if !valid_locale(tag)
                || locales
                    .insert(tag.to_ascii_lowercase(), tag.clone())
                    .is_some()
            {
                return Err(Invalid("Invalid or duplicate locale"));
            }
            if translations
                .0
                .iter()
                .any(|(id, text)| !source.contains_key(id) || text.len() > 65536)
            {
                return Err(Invalid("Unknown translation ID or translation over 64 KiB"));
            }
        }
        let journal = journal::Journal::load(
            std::mem::take(&mut package.objectives),
            &locales,
            &scenes,
            &choices,
        )?;
        Ok(Self {
            package,
            fingerprint: fingerprint(input),
            variables,
            variable_order,
            flags,
            locales,
            characters,
            scenes,
            lines,
            choices,
            tracked,
            journal,
        })
    }

    /// SHA-256 of the original bytes, including whitespace.
    pub fn fingerprint(&self) -> &str {
        &self.fingerprint
    }
    pub fn project_id(&self) -> &str {
        &self.package.project_id
    }
    pub fn revision(&self) -> i64 {
        self.package.revision
    }
    pub fn title(&self) -> &str {
        &self.package.title
    }
    pub fn start_scene_id(&self) -> &str {
        &self.package.start_scene_id
    }
    pub fn characters(&self) -> &[Character] {
        &self.package.characters
    }
    pub fn character(&self, id: &str) -> Option<&Character> {
        Some(&self.package.characters[*self.characters.get(id)?])
    }
    pub fn scenes(&self) -> &[Scene] {
        &self.package.scenes
    }
    pub fn objectives(&self) -> &[Objective] {
        self.journal.objectives()
    }
    pub fn scene(&self, id: &str) -> Option<&Scene> {
        Some(&self.package.scenes[*self.scenes.get(id)?])
    }
    pub fn line(&self, id: &str) -> Option<&Line> {
        let &(i, j) = self.lines.get(id)?;
        Some(&self.package.scenes[i].lines[j])
    }
    pub fn choice(&self, id: &str) -> Option<&Choice> {
        let &(i, j) = self.choices.get(id)?;
        Some(&self.package.scenes[i].choices[j])
    }
    pub fn variables(&self) -> impl ExactSizeIterator<Item = &Variable> {
        self.variable_order.iter().map(|id| &self.variables[id])
    }
    pub fn variable(&self, id: &str) -> Option<&Variable> {
        self.variables.get(id)
    }
    pub fn locales(&self) -> impl ExactSizeIterator<Item = &str> {
        self.package.translations.0.keys().map(String::as_str)
    }
    pub fn source(&self, id: &str) -> Option<&str> {
        self.package.strings.0.get(id).map(String::as_str)
    }
    fn translation(&self, id: &str, locale: &str) -> Option<&str> {
        self.package
            .translations
            .0
            .get(locale)?
            .0
            .get(id)
            .map(String::as_str)
            .filter(|s| !blank(s))
    }
}

fn blank(s: &str) -> bool {
    s.chars().all(|c| c.is_whitespace() || c.is_control())
}
