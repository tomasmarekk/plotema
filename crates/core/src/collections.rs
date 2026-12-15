//! A collection is a view of saved scenes. Membership is resolved by stable
//! IDs in outline order, independently of story paths and the script revision log.
use crate::{
    Error::{Conflict, Invalid},
    Result, Store,
    model::{Kind, MAX_SCENES, Project, Scene, Status, check_id, valid_id},
    parse,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    settings: Settings,
}

#[derive(Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
enum Settings {
    Filter(Filter),
    List { ids: Vec<String> },
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Role {
    Present,
    Speaks,
    Listens,
    Silent,
    Exchange,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Filter {
    storyline: String,
    character: String,
    partner: String,
    role: Role,
    location: String,
    status: Option<Status>,
    query: String,
    omitted: bool,
}

impl Settings {
    fn check(&self) -> Result<()> {
        match self {
            Self::List { ids } => {
                if ids.is_empty() || ids.len() > MAX_SCENES {
                    return Err(Invalid("Select 1 to 10,000 scenes"));
                }
                let mut unique = HashSet::new();
                for id in ids {
                    check_id(&mut unique, id)?;
                }
            }
            Self::Filter(f) => {
                for id in [&f.storyline, &f.character, &f.partner, &f.location] {
                    if !id.is_empty() {
                        valid_id(id)?;
                    }
                }
                if (f.character.is_empty() && (f.role != Role::Present || !f.partner.is_empty()))
                    || (!f.partner.is_empty() && f.partner == f.character)
                    || (f.role == Role::Exchange && f.partner.is_empty())
                    || f.query.chars().count() > 256
                    || f.query.contains(char::is_control)
                {
                    return Err(Invalid("Invalid script collection criteria"));
                }
            }
        }
        Ok(())
    }
}

pub(super) fn validate(value: &Value) -> Result<()> {
    Settings::deserialize(value)
        .map_err(|_| Invalid("Invalid script collection"))?
        .check()
}

fn assigned(scene: &Scene, id: &str) -> bool {
    scene
        .cast_ids
        .as_ref()
        .is_some_and(|ids| ids.iter().any(|c| c == id))
        || scene
            .shots
            .iter()
            .any(|shot| shot.cast_ids.iter().any(|c| c == id))
}

impl Filter {
    fn cast(&self, scene: &Scene) -> bool {
        let first = &self.character;
        if first.is_empty() {
            return true;
        }
        let other = &self.partner;
        let mut both = other.is_empty() || assigned(scene, other);
        let mut speaks = false;
        let mut listens = false;
        for line in &scene.blocks {
            if line.kind != Kind::Dialogue || line.text.trim().is_empty() {
                continue;
            }
            let listener = line.meta.as_ref().and_then(|m| m.listener.as_ref());
            let from = &line.speaker == first;
            let to = listener == Some(first);
            if self.role == Role::Exchange
                && ((from && listener == Some(other)) || (to && &line.speaker == other))
            {
                return true;
            }
            speaks |= from;
            listens |= to;
            both |= &line.speaker == other || listener == Some(other);
        }
        both && match self.role {
            Role::Present => speaks || listens || assigned(scene, first),
            Role::Silent => !speaks && (listens || assigned(scene, first)),
            Role::Speaks => speaks,
            Role::Listens => listens,
            Role::Exchange => false,
        }
    }

    fn matches(&self, project: &Project) -> Vec<String> {
        let linked: HashSet<_> = project
            .storylines
            .iter()
            .flatten()
            .filter(|s| s.id == self.storyline)
            .flat_map(|story| story.beats.iter().filter_map(|b| b.scene_id.as_ref()))
            .collect();
        let needle = self.query.trim().to_lowercase();
        let contains = |s: &str| s.to_lowercase().contains(&needle);
        project
            .scenes
            .iter()
            .filter(|s| self.omitted || !s.omitted)
            .filter(|s| {
                self.status
                    .is_none_or(|status| s.status.label() == status.label())
            })
            .filter(|s| self.location.is_empty() || s.location_id.as_ref() == Some(&self.location))
            .filter(|s| {
                self.storyline.is_empty()
                    || linked.contains(&s.id)
                    || s.storyline_ids
                        .as_ref()
                        .is_some_and(|ids| ids.contains(&self.storyline))
            })
            .filter(|s| self.cast(s))
            .filter(|s| {
                needle.is_empty()
                    || contains(&s.title)
                    || contains(&s.heading)
                    || contains(&s.synopsis)
                    || s.blocks.iter().any(|b| contains(&b.text))
                    || s.choices.iter().any(|c| contains(&c.label))
            })
            .map(|s| s.id.clone())
            .collect()
    }
}

impl Store {
    pub(super) fn collection_preview(&self, payload: Value) -> Result<Value> {
        let req: Request = parse(payload)?;
        req.settings.check()?;
        let project = self.snapshot(&req.id, None, true)?;
        if req.revision != project.revision {
            return Err(Conflict);
        }
        let ids = match req.settings {
            Settings::Filter(filter) => filter.matches(&project),
            Settings::List { ids } => {
                let selected: HashSet<_> = ids.into_iter().collect();
                project
                    .scenes
                    .into_iter()
                    .filter(|s| selected.contains(&s.id))
                    .map(|s| s.id)
                    .collect()
            }
        };
        Ok(json!({"ids":ids,"revision":project.revision}))
    }
}
