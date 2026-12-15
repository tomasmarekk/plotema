use crate::{
    Choice, Error, MAX_BYTES, Result, Scene, Story, blank, package::Unique, rules::flag,
    valid_locale,
};
use crate::{JournalEntry, MAX_STEPS, journal::Timeline};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

const SAVE: &str = "plotema-save-1";

#[derive(Debug, Clone)]
pub struct Player<'a> {
    story: &'a Story,
    current: usize,
    flags: BTreeSet<String>,
    values: BTreeMap<String, i32>,
    taken: BTreeSet<&'a str>,
    locale: String,
    progress: Option<(Timeline<'a>, Trail)>,
}

// Keep choice indexes relative to each visited scene. The package digest
// fixes their meaning. No localized text or editable event list enters saves.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Trail {
    start_scene_id: String,
    #[serde(deserialize_with = "crate::package::bounded::<_,_,MAX_STEPS>")]
    choices: Vec<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Save {
    format: String,
    fingerprint: String,
    scene_id: String,
    locale: String,
    #[serde(deserialize_with = "crate::package::bounded::<_, _, 200000>")]
    flags: Vec<String>,
    values: Unique<i32>,
    #[serde(default, deserialize_with = "present_trail")]
    journal: Option<Trail>,
}

fn present_trail<'de, D: serde::Deserializer<'de>>(data: D) -> Result<Option<Trail>, D::Error> {
    Trail::deserialize(data).map(Some)
}

impl Story {
    // The existing compact structural path is sufficient to reconstruct
    // both the journal and choice memory. Never trust a second editable
    // copy of the consumed set in a save.
    fn needs_trail(&self) -> bool {
        !self.objectives().is_empty() || !self.tracked.is_empty()
    }

    pub fn start(&self) -> Player<'_> {
        self.start_at(self.start_scene_id()).unwrap()
    }
    pub fn start_at(&self, scene_id: &str) -> Result<Player<'_>> {
        Ok(Player {
            story: self,
            current: *self.scenes.get(scene_id).ok_or(Error::UnknownScene)?,
            flags: BTreeSet::new(),
            taken: BTreeSet::new(),
            values: self
                .variables()
                .map(|v| (v.id.clone(), v.initial))
                .collect(),
            locale: String::new(),
            progress: self.needs_trail().then(|| {
                (
                    self.journal.start(scene_id),
                    Trail {
                        start_scene_id: scene_id.to_string(),
                        choices: Vec::new(),
                    },
                )
            }),
        })
    }

    /// Check the package identity and every saved value before returning a player.
    pub fn resume(&self, input: &[u8]) -> Result<Player<'_>> {
        if input.len() > MAX_BYTES {
            return Err(Error::InvalidState);
        }
        let state: Save = crate::package::object(input)?;
        if state.format != SAVE {
            return Err(Error::InvalidState);
        }
        if state.fingerprint != self.fingerprint {
            return Err(Error::WrongPackage);
        }
        let mut player = match state.journal {
            Some(trail) if self.needs_trail() => {
                let mut player = self.start_at(&trail.start_scene_id)?;
                for index in trail.choices {
                    let choice = player
                        .scene()
                        .choices
                        .get(index)
                        .ok_or(Error::InvalidState)?;
                    // Integrators may change variables and flags between choices.
                    // Replay the structural route, then restore their checked state.
                    if !player.history_allows(choice) {
                        return Err(Error::InvalidState);
                    }
                    player.arrive(index, choice)?;
                }
                if player.scene().id != state.scene_id {
                    return Err(Error::InvalidState);
                }
                player
            }
            None if !self.needs_trail() => self.start_at(&state.scene_id)?,
            _ => return Err(Error::InvalidState),
        };
        if state.flags.len() > self.flags.len() || state.values.0.len() != player.values.len() {
            return Err(Error::InvalidState);
        }
        player.set_locale(&state.locale)?;
        for name in state.flags {
            if !self.flags.contains(&name) || !player.flags.insert(name) {
                return Err(Error::InvalidState);
            }
        }
        for (id, value) in state.values.0 {
            player.set_variable(&id, value)?
        }
        Ok(player)
    }
}

impl<'a> Player<'a> {
    pub fn scene(&self) -> &'a Scene {
        &self.story.package.scenes[self.current]
    }
    /// Localized, chronological entries. Changing the locale also affects prior events.
    pub fn journal(&self) -> Vec<JournalEntry<'a>> {
        self.journal_since(0)
    }
    /// Fetch only entries added after the host last displayed the journal.
    pub fn journal_since(&self, count: usize) -> Vec<JournalEntry<'a>> {
        self.progress
            .as_ref()
            .map(|(timeline, _)| timeline.entries(&self.locale).skip(count).collect())
            .unwrap_or_default()
    }
    pub fn flags(&self) -> &BTreeSet<String> {
        &self.flags
    }
    /// Accepted choices referenced by one-use or prior-choice guards.
    /// Repeating a choice keeps just one entry.
    pub fn taken(&self) -> &BTreeSet<&'a str> {
        &self.taken
    }
    pub fn values(&self) -> &BTreeMap<String, i32> {
        &self.values
    }
    pub fn locale(&self) -> &str {
        &self.locale
    }
    pub fn set_locale(&mut self, locale: &str) -> Result<()> {
        if !locale.is_empty() && !valid_locale(locale) {
            return Err(Error::InvalidLocale);
        }
        self.locale = self
            .story
            .locales
            .get(&locale.to_ascii_lowercase())
            .cloned()
            .unwrap_or_else(|| locale.to_owned());
        Ok(())
    }
    pub fn set_variable(&mut self, id: &str, value: i32) -> Result<()> {
        let var = self.story.variable(id).ok_or(Error::UnknownVariable)?;
        if !var.contains(value) {
            return Err(Error::InvalidValue);
        }
        *self.values.get_mut(id).unwrap() = value;
        Ok(())
    }
    pub fn set_flag(&mut self, name: &str, value: bool) -> Result<()> {
        let name = name.trim();
        if !self.story.flags.contains(name) {
            return Err(Error::UnknownFlag);
        }
        if value {
            self.flags.insert(name.to_owned());
        } else {
            self.flags.remove(name);
        }
        Ok(())
    }
    pub fn text(&self, id: &str) -> Option<&'a str> {
        let source = self.story.source(id)?;
        if self.locale.is_empty() || blank(source) {
            return Some(source);
        }
        Some(self.story.translation(id, &self.locale).unwrap_or(source))
    }
    pub fn is_fallback(&self, id: &str) -> bool {
        !self.locale.is_empty()
            && self.story.source(id).is_some_and(|s| !blank(s))
            && self.story.translation(id, &self.locale).is_none()
    }
    fn history_allows(&self, choice: &Choice) -> bool {
        !(choice.once && self.taken.contains(choice.id.as_str()))
            && choice
                .prior
                .as_ref()
                .is_none_or(|prior| prior.passes(&self.taken))
    }
    fn allowed(&self, choice: &Choice) -> bool {
        self.history_allows(choice)
            && flag(&choice.condition).is_none_or(|(name, v)| self.flags.contains(name) == v)
            && choice
                .logic
                .as_ref()
                .is_none_or(|rules| rules.allowed(&self.values))
    }
    pub fn status(&self) -> &'static str {
        if self.scene().choices.is_empty() {
            "ending"
        } else if self.scene().choices.iter().any(|c| self.allowed(c)) {
            "playing"
        } else {
            "blocked"
        }
    }
    pub fn available(&self) -> Vec<&'a str> {
        self.scene()
            .choices
            .iter()
            .filter(|c| self.allowed(c))
            .map(|c| c.id.as_str())
            .collect()
    }
    pub fn can_choose(&self, id: &str) -> bool {
        self.story
            .choices
            .get(id)
            .is_some_and(|&(i, j)| i == self.current && self.allowed(&self.scene().choices[j]))
    }
    /// Rejected choices leave all state unchanged.
    pub fn choose(&mut self, id: &str) -> Result<()> {
        let &(i, j) = self.story.choices.get(id).ok_or(Error::UnknownChoice)?;
        if i != self.current {
            return Err(Error::Unavailable);
        }
        let choice = &self.scene().choices[j];
        if !self.allowed(choice) {
            return Err(Error::Unavailable);
        }
        self.arrive(j, choice)?;
        if let Some((name, v)) = flag(&choice.effect) {
            self.set_flag(name, v)?
        }
        if let Some(logic) = &choice.logic {
            logic.apply(&self.story.variables, &mut self.values)
        }
        Ok(())
    }
    fn arrive(&mut self, index: usize, choice: &'a Choice) -> Result<()> {
        if let Some((timeline, trail)) = &mut self.progress {
            if trail.choices.len() >= MAX_STEPS {
                return Err(Error::Invalid("Saved route exceeds 100,000 choices"));
            }
            timeline.advance(&choice.id, &choice.target);
            trail.choices.push(index);
        }
        if self.story.tracked.contains(&choice.id) {
            self.taken.insert(&choice.id);
        }
        self.current = self.story.scenes[&choice.target];
        Ok(())
    }
    pub fn save(&self) -> Result<Vec<u8>> {
        let mut state = serde_json::json!({
            "format":SAVE,"fingerprint":self.story.fingerprint(),"sceneId":self.scene().id,
            "locale":self.locale,"flags":self.flags,"values":self.values
        });
        if let Some((_, trail)) = &self.progress {
            state["journal"] = serde_json::to_value(trail)?;
        }
        let bytes = serde_json::to_vec(&state)?;
        if bytes.len() > MAX_BYTES {
            return Err(Error::InvalidState);
        }
        Ok(bytes)
    }
}
