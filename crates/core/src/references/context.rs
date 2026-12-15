//! Collect a bounded list of links in reading order. Populate their labels
//! from the same revision in one pass, without indexing the full script.
use super::{Kind, visit};
use crate::{
    assets::Asset,
    bible::maps::Floor,
    breakdown::Tag,
    model::{Block, Choice, Project, Scene},
    objectives::{ObjectiveStage, TriggerKind},
    production::Field,
    world::WorldTemplate,
};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashMap;

pub(super) const MAX_LINKS: usize = 256;
const MAX_ASSETS: usize = 64;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Label<'a> {
    kind: Kind,
    target_id: &'a str,
    title: String,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct Context<'a> {
    #[serde(skip)]
    positions: HashMap<(Kind, &'a str), usize>,
    labels: Vec<Label<'a>>,
    assets: Vec<&'a Asset>,
    pub(super) truncated: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(super) floors: Vec<&'a Floor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) tags: Option<Vec<&'a Tag>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) scene: Option<&'a Scene>,
    #[serde(skip_serializing_if = "Option::is_none")]
    parent: Option<Label<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) template: Option<&'a WorldTemplate>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) line_fields: Option<&'a [Field]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) calendar_origin: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) ordinal: Option<usize>,
}

fn title(text: &str, fallback: &str, truncated: &mut bool) -> String {
    let title = text.trim();
    if title.is_empty() {
        return fallback.to_owned();
    }
    if title.chars().nth(256).is_some() {
        *truncated = true;
        return title.chars().take(255).chain(['…']).collect();
    }
    title.to_owned()
}

impl<'a> Context<'a> {
    pub(super) fn parent(&mut self, kind: Kind, id: &'a str, name: &str) {
        self.parent = Some(Label {
            kind,
            target_id: id,
            title: title(name, id, &mut self.truncated),
        });
    }

    pub(super) fn link(&mut self, kind: Kind, id: &'a str) {
        if id.is_empty() || self.positions.contains_key(&(kind, id)) {
            return;
        }
        if self.labels.len() == MAX_LINKS {
            self.truncated = true;
            return;
        }
        self.positions.insert((kind, id), self.labels.len());
        self.labels.push(Label {
            kind,
            target_id: id,
            title: String::new(),
        });
    }

    pub(super) fn optional(&mut self, kind: Kind, id: &'a Option<String>) {
        if let Some(id) = id {
            self.link(kind, id);
        }
    }

    pub(super) fn links(&mut self, kind: Kind, ids: &'a [String]) {
        for id in ids {
            self.link(kind, id);
        }
    }

    pub(super) fn block(&mut self, block: &'a Block) {
        self.link(Kind::Character, &block.speaker);
        if let Some(meta) = &block.meta {
            self.optional(Kind::Character, &meta.listener);
        }
        if let Some(timing) = &block.timing {
            self.optional(Kind::Asset, &timing.audio_id);
        }
    }

    pub(super) fn choice(&mut self, choice: &'a Choice) {
        self.link(Kind::Scene, &choice.target);
        if let Some(prior) = &choice.prior {
            for test in &prior.tests {
                self.link(Kind::Choice, &test.choice);
            }
        }
        if let Some(logic) = &choice.logic {
            for test in &logic.tests {
                self.link(Kind::Variable, &test.variable);
            }
            for effect in &logic.effects {
                self.link(Kind::Variable, &effect.variable);
            }
        }
    }

    pub(super) fn stage(&mut self, stage: &'a ObjectiveStage) {
        if let Some(trigger) = &stage.trigger {
            let kind = match trigger.kind {
                TriggerKind::Scene => Kind::Scene,
                TriggerKind::Choice => Kind::Choice,
            };
            self.link(kind, &trigger.target);
        }
        self.links(Kind::Stage, &stage.requires);
    }

    pub(super) fn finish(mut self, p: &'a Project) -> Value {
        if !self.labels.is_empty() {
            visit(p, |kind, id, text| {
                if let Some(&i) = self.positions.get(&(kind, id)) {
                    self.labels[i].title = title(text, id, &mut self.truncated);
                }
            });
        }
        for asset in p.assets.iter().flatten() {
            if self.positions.contains_key(&(Kind::Asset, &asset.id)) {
                self.assets.push(asset);
            }
        }
        // Put a portrait, cover or selected cue ahead of other attachments.
        self.assets
            .sort_unstable_by_key(|file| self.positions[&(Kind::Asset, file.id.as_str())]);
        if self.assets.len() > MAX_ASSETS {
            self.truncated = true;
            self.assets.truncate(MAX_ASSETS);
        }
        json!(self)
    }
}
