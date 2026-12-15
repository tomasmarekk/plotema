use crate::{
    Choice, Error, MAX_BYTES, Result, Scene, Story, blank, package::Unique, rules::flag,
    valid_locale,
};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};

const SAVE: &str = "plotema-save-1";

#[derive(Debug, Clone)]
pub struct Player<'a> {
    story: &'a Story,
    current: usize,
    flags: BTreeSet<String>,
    values: BTreeMap<String, i32>,
    locale: String,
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
}

impl Story {
    pub fn start(&self) -> Player<'_> {
        self.start_at(self.start_scene_id()).unwrap()
    }
    pub fn start_at(&self, scene_id: &str) -> Result<Player<'_>> {
        Ok(Player {
            story: self,
            current: *self.scenes.get(scene_id).ok_or(Error::UnknownScene)?,
            flags: BTreeSet::new(),
            values: self
                .variables()
                .map(|v| (v.id.clone(), v.initial))
                .collect(),
            locale: String::new(),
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
        let mut player = self.start_at(&state.scene_id)?;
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
    pub fn flags(&self) -> &BTreeSet<String> {
        &self.flags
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
    fn allowed(&self, choice: &Choice) -> bool {
        flag(&choice.condition).is_none_or(|(name, v)| self.flags.contains(name) == v)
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
        if let Some((name, v)) = flag(&choice.effect) {
            self.set_flag(name, v)?
        }
        if let Some(logic) = &choice.logic {
            logic.apply(&self.story.variables, &mut self.values)
        }
        self.current = self.story.scenes[&choice.target];
        Ok(())
    }
    pub fn save(&self) -> Result<Vec<u8>> {
        let bytes = serde_json::to_vec(&serde_json::json!({
            "format":SAVE,"fingerprint":self.story.fingerprint(),"sceneId":self.scene().id,
            "locale":self.locale,"flags":self.flags,"values":self.values
        }))?;
        if bytes.len() > MAX_BYTES {
            return Err(Error::InvalidState);
        }
        Ok(bytes)
    }
}
