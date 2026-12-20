//! Only the server builds this index from a verified paged script. Keep
//! references by scene ID so reordering cannot invalidate their locations.
use crate::{
    Error::{Corrupt, Invalid},
    Result,
    bible::AnchorKind,
    model::{Choice, Project, Scene},
    objectives::TriggerKind,
};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

struct Entry {
    scene: Arc<str>,
    order: usize,
    choice: Choice,
}

#[derive(Default)]
pub(in crate::storage) struct Index {
    choices: HashMap<String, Entry>,
    // Only choices that actually have a dependent need a reverse list.
    dependents: HashMap<String, HashSet<String>>,
}

fn references(choice: &Choice) -> impl Iterator<Item = &str> {
    choice
        .prior
        .iter()
        .flat_map(|p| p.tests.iter().map(|test| test.choice.as_str()))
}

fn beats<'a>(project: &'a Project, id: &'a str) -> impl Iterator<Item = &'a str> {
    project
        .storylines
        .iter()
        .flatten()
        .flat_map(|s| &s.beats)
        .filter(move |b| b.anchored(AnchorKind::Choice) == Some(id))
        .map(|b| b.title.as_str())
}

fn stages<'a>(project: &'a Project, id: &'a str) -> impl Iterator<Item = &'a str> {
    project
        .objectives
        .iter()
        .flatten()
        .flat_map(|o| &o.stages)
        .filter(move |s| {
            s.trigger
                .as_ref()
                .is_some_and(|t| t.kind == TriggerKind::Choice && t.target == id)
        })
        .map(|s| s.title.as_str())
}

impl Index {
    pub(super) fn new(project: &Project, paged: bool) -> Self {
        let mut index = Self::default();
        if paged {
            for scene in &project.scenes {
                index.add(scene);
            }
        }
        index
    }

    fn add(&mut self, scene: &Scene) {
        if scene.choices.is_empty() {
            return;
        }
        let owner: Arc<str> = scene.id.as_str().into();
        for (order, c) in scene.choices.iter().enumerate() {
            self.choices.insert(
                c.id.clone(),
                Entry {
                    scene: owner.clone(),
                    order,
                    choice: Choice {
                        label: c.label.chars().take(120).collect(),
                        translations: None,
                        id: c.id.clone(),
                        target: c.target.clone(),
                        condition: c.condition.clone(),
                        effect: c.effect.clone(),
                        once: c.once,
                        logic: c.logic.clone(),
                        prior: c.prior.clone(),
                    },
                },
            );
            for id in references(c) {
                self.dependents
                    .entry(id.into())
                    .or_default()
                    .insert(c.id.clone());
            }
        }
    }

    pub(super) fn refresh(&mut self, before: &Project, after: &Project) {
        for (old, next) in before.scenes.iter().zip(&after.scenes) {
            // A rule or redirect can change even when all names and prior
            // references are unchanged. Replace the entire affected menu.
            for c in &old.choices {
                self.choices.remove(&c.id);
                for key in references(c) {
                    if let Some(users) = self.dependents.get_mut(key) {
                        users.remove(&c.id);
                        if users.is_empty() {
                            self.dependents.remove(key);
                        }
                    }
                }
            }
            self.add(next);
        }
    }

    // The dedicated choice command builds one scene from the stored record.
    // Paragraph IDs share the namespace but can never satisfy a prior test.
    pub(super) fn validate_change(&self, before: &Project, after: &Project) -> Result<()> {
        let ([old], [next]) = (before.scenes.as_slice(), after.scenes.as_slice()) else {
            return Err(Corrupt);
        };
        let kept: HashSet<_> = next.choices.iter().map(|c| c.id.as_str()).collect();
        for removed in old.choices.iter().filter(|c| !kept.contains(c.id.as_str())) {
            let id = removed.id.as_str();
            if self.dependents.contains_key(id)
                || beats(before, id).next().is_some()
                || stages(before, id).next().is_some()
            {
                return Err(Invalid(
                    "Other choices, beats or objective stages still use this choice",
                ));
            }
        }
        for c in &next.choices {
            c.validate_prior(|key| self.choices.contains_key(key))?;
        }
        Ok(())
    }

    pub(in crate::storage) fn lookup(&self, id: &str) -> Option<(&str, &Choice)> {
        self.choices
            .get(id)
            .map(|entry| (entry.scene.as_ref(), &entry.choice))
    }

    pub(in crate::storage) fn incident<'a>(
        &'a self,
        scene: &'a str,
    ) -> impl Iterator<Item = (&'a str, usize, &'a Choice)> {
        self.routes()
            .filter(move |(source, _, choice)| *source == scene || choice.target == scene)
    }

    pub(in crate::storage) fn routes(&self) -> impl Iterator<Item = (&str, usize, &Choice)> {
        self.choices
            .values()
            .map(|entry| (entry.scene.as_ref(), entry.order, &entry.choice))
    }

    pub(in crate::storage) fn count(&self) -> usize {
        self.choices.len()
    }

    // Keep coverage in script order, independent of the hash table's iteration
    // order. Only menus on the requested routes need an owned copy.
    pub(in crate::storage) fn menus(&self, owners: &HashSet<&str>) -> HashMap<&str, Vec<Choice>> {
        let mut grouped = HashMap::<&str, Vec<&Entry>>::new();
        for entry in self.choices.values() {
            if owners.contains(entry.scene.as_ref()) {
                grouped.entry(&entry.scene).or_default().push(entry);
            }
        }
        grouped
            .into_iter()
            .map(|(id, mut entries)| {
                entries.sort_unstable_by_key(|e| e.order);
                (id, entries.into_iter().map(|e| e.choice.clone()).collect())
            })
            .collect()
    }

    pub(in crate::storage) fn observed(&self, id: &str) -> bool {
        self.dependents.contains_key(id)
    }

    pub(in crate::storage) fn describe(&self, id: &str) -> Result<Value> {
        let entry = self.choices.get(id).ok_or(Corrupt)?;
        Ok(json!({"id":id,"sceneId":entry.scene.as_ref(),"label":entry.choice.label}))
    }

    pub(in crate::storage) fn context(&self, project: &Project, choice: &Choice) -> Result<Value> {
        let id = &choice.id;
        let prior = references(choice)
            .map(|key| self.describe(key))
            .collect::<Result<Vec<_>>>()?;
        let mut users = self
            .dependents
            .get(id)
            .into_iter()
            .flatten()
            .collect::<Vec<_>>();
        users.sort_unstable();
        let sample = users
            .iter()
            .take(8)
            .map(|key| self.describe(key))
            .collect::<Result<Vec<_>>>()?;
        Ok(json!({
            "prior":prior, "usage":{
                "dependents":users.len(),"examples":sample,
                "beat":beats(project,id).next(), "stage":stages(project,id).next()
            }
        }))
    }
}
