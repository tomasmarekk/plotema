//! Journal edits replace only the changed objective and its ordered stages.
//! Check triggers against the verified scene and decision index before saving.
use super::world::patch;
use crate::{
    Result,
    model::{Project, Scene},
    objectives::Objective,
    storage::incremental::Verified,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Changes {
    changed: Vec<Objective>,
    removed: Vec<String>,
}

impl Changes {
    pub(super) fn apply(self, p: &mut Project, verified: &Verified) -> Result<()> {
        if !self.changed.is_empty() || !self.removed.is_empty() {
            patch(
                p.objectives.get_or_insert_default(),
                self.changed,
                &self.removed,
                |o| &o.id,
            )?;
        }
        let cast = p.characters.iter().map(|c| c.id.as_str()).collect();
        let scenes = verified.positions.keys().map(String::as_str).collect();
        p.validate_objective_targets(&cast, &scenes, |id| verified.branches.lookup(id).is_some())
    }
}

pub(super) fn catalog(p: &Project) -> Value {
    let cast = p
        .characters
        .iter()
        .map(|c| json!({"id":c.id,"name":c.name}))
        .collect::<Vec<_>>();
    let places = p
        .locations
        .iter()
        .flatten()
        .map(|l| json!({"id":l.id,"name":l.name}))
        .collect::<Vec<_>>();
    let stories = p
        .storylines
        .iter()
        .flatten()
        .map(|s| json!({"id":s.id,"title":s.title}))
        .collect::<Vec<_>>();
    let mut plan = json!({"objectives":p.objectives.as_deref().unwrap_or_default(),
        "characters":cast,"locations":places,"storylines":stories});
    if let Some(start) = &p.start_scene_id {
        plan["startSceneId"] = json!(start);
    }
    json!({"updatedAt":p.updated_at,"world":{"entries":[],"templates":[]},
        "targets":[],"assets":[],"references":{},"protected":[],"objectivePlan":plan})
}

// Keep the original language spelling from the first line or choice using it.
// Objective translation pickers do not need any of the translated dialogue.
pub(super) fn row(scene: Scene, locales: &mut BTreeMap<String, String>) -> Value {
    let lines = scene
        .blocks
        .iter()
        .filter_map(|b| b.meta.as_ref()?.translations.as_ref());
    let choices = scene.choices.iter().filter_map(|c| c.translations.as_ref());
    for tag in lines.chain(choices).flat_map(|t| t.keys()) {
        locales
            .entry(tag.to_ascii_lowercase())
            .or_insert_with(|| tag.clone());
    }
    let choices = scene
        .choices
        .into_iter()
        .map(|c| json!({"id":c.id,"target":c.target,"label":c.label,"condition":"","effect":""}))
        .collect::<Vec<_>>();
    json!({"id":scene.id,"title":scene.title,"status":scene.status,"productionNumber":scene.production_number,
        "omitted":scene.omitted,"heading":scene.heading,"synopsis":"","notes":"","choices":choices,"blocks":[]})
}
