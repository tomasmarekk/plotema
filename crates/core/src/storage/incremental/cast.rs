//! Store line identities once per scene. A change to a character's display
//! name affects both speaker and listener history without rewriting any text.
use crate::model::{Kind, Project, Scene};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

#[derive(Default)]
pub(in crate::storage) struct Index {
    roles: HashMap<String, HashMap<Arc<str>, Credit>>,
}

#[derive(Default)]
pub(in crate::storage) struct Credit {
    pub lines: usize,
    pub listening: usize,
    pub listed: bool,
    pub ids: Vec<Arc<str>>,
}

fn listener(block: &crate::model::Block) -> Option<&str> {
    block
        .meta
        .as_ref()?
        .listener
        .as_deref()
        .filter(|id| !id.is_empty())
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
        let mut credits: HashMap<&str, Credit> = HashMap::new();
        for member in scene.cast_ids.iter().flatten() {
            credits.entry(member).or_default().listed = true;
        }
        for block in &scene.blocks {
            let to = listener(block);
            if block.speaker.is_empty() && to.is_none() {
                continue;
            }
            let id: Arc<str> = block.id.as_str().into();
            if !block.speaker.is_empty() {
                let part = credits.entry(&block.speaker).or_default();
                part.lines += usize::from(block.kind == Kind::Dialogue);
                part.ids.push(id.clone());
            }
            if let Some(to) = to {
                let part = credits.entry(to).or_default();
                part.listening += 1;
                if to != block.speaker {
                    part.ids.push(id);
                }
            }
        }
        let scene: Arc<str> = scene.id.as_str().into();
        for (person, credit) in credits {
            if let Some(places) = self.roles.get_mut(person) {
                places.insert(scene.clone(), credit);
            } else {
                self.roles
                    .insert(person.into(), HashMap::from([(scene.clone(), credit)]));
            }
        }
    }

    pub(super) fn refresh(&mut self, before: &Project, after: &Project) {
        for (old, next) in before.scenes.iter().zip(&after.scenes) {
            if old.cast_ids == next.cast_ids
                && old.blocks.len() == next.blocks.len()
                && old.blocks.iter().zip(&next.blocks).all(|(a, b)| {
                    a.id == b.id
                        && a.speaker == b.speaker
                        && a.kind == b.kind
                        && listener(a) == listener(b)
                })
            {
                continue;
            }
            let mut people: HashSet<&str> =
                old.cast_ids.iter().flatten().map(String::as_str).collect();
            for block in &old.blocks {
                people.insert(&block.speaker);
                people.extend(listener(block));
            }
            for id in people {
                if let Some(places) = self.roles.get_mut(id) {
                    places.remove(old.id.as_str());
                    if places.is_empty() {
                        self.roles.remove(id);
                    }
                }
            }
            self.add(next);
        }
    }

    pub(in crate::storage) fn present(&self, person: &str, scene: &str) -> bool {
        self.roles
            .get(person)
            .is_some_and(|scenes| scenes.contains_key(scene))
    }

    pub(in crate::storage) fn appearances(
        &self,
        person: &str,
    ) -> impl Iterator<Item = (&str, &Credit)> {
        self.roles
            .get(person)
            .into_iter()
            .flatten()
            .map(|(scene, credit)| (scene.as_ref(), credit))
    }
}
