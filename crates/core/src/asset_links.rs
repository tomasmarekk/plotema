//! Apply an explicit selection of media uses to a draft. The caller saves
//! the reviewed result with the regular revision and undo machinery.
use crate::{Error::Invalid, Result, model::Project};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Clone, Copy, Deserialize, Hash, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Character,
    Location,
    Scene,
    Entry,
    Floor,
    State,
    Cue,
    Panel,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Link {
    kind: Kind,
    id: String,
    owner: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    project: Project,
    source: Option<String>,
    target: String,
    links: Vec<Link>,
}

struct Edit<'a> {
    source: Option<&'a str>,
    target: &'a str,
}

impl Edit<'_> {
    fn gallery(&self, files: &mut Vec<String>) -> Result<()> {
        if let Some(source) = self.source {
            if !files.iter().any(|id| id == source) {
                return Err(Invalid("Media reference has changed"));
            }
            let mut found = false;
            // Preserve the earlier slot when both files are already present.
            // The first image can be a card or world entry's cover.
            files.retain_mut(|id| {
                if id == source {
                    self.target.clone_into(id);
                }
                if id != self.target {
                    return true;
                }
                let keep = !found;
                found = true;
                keep
            });
        } else if files.iter().any(|id| id == self.target) {
            return Err(Invalid("Media already linked"));
        } else {
            files.push(self.target.to_owned());
        }
        Ok(())
    }

    // An entity can use a portrait or a map without listing it in its gallery.
    // Replace the two references together only when they point at the source.
    fn record(&self, files: &mut Option<Vec<String>>, cover: &mut Option<String>) -> Result<()> {
        if let Some(source) = self.source {
            let primary = cover.as_deref() == Some(source);
            if primary {
                *cover = Some(self.target.to_owned());
            }
            if let Some(ids) = files
                && (!primary || ids.iter().any(|id| id == source))
            {
                self.gallery(ids)?;
            } else if !primary {
                return Err(Invalid("Media reference has changed"));
            }
        } else {
            if cover.as_deref() == Some(self.target) {
                return Err(Invalid("Media already linked"));
            }
            self.gallery(files.get_or_insert_default())?;
        }
        Ok(())
    }

    fn slot(&self, slot: &mut Option<String>) -> Result<()> {
        if self.source.is_none() || slot.as_deref() != self.source {
            return Err(Invalid("Media reference has changed"));
        }
        *slot = Some(self.target.to_owned());
        Ok(())
    }
}

pub(super) fn apply(request: Request) -> Result<Value> {
    let Request {
        mut project,
        source,
        target,
        links,
    } = request;
    project.validate()?;
    let assets = project.assets.as_deref().unwrap_or_default();
    let media_type = |id: &str| {
        assets
            .iter()
            .find(|a| a.id == id)
            .map(|a| a.mime.starts_with("image/"))
            .ok_or(Invalid("Unknown asset"))
    };
    let image = media_type(&target)?;
    if let Some(old) = &source
        && (old == &target || media_type(old)? != image)
    {
        return Err(Invalid("Choose a different file of the same media type"));
    }
    let mut pending: HashSet<_> = links
        .iter()
        .map(|r| (r.kind, r.id.as_str(), r.owner.as_deref()))
        .collect();
    if pending.is_empty() || pending.len() != links.len() {
        return Err(Invalid("Select distinct media uses"));
    }
    let edit = Edit {
        source: source.as_deref(),
        target: &target,
    };
    for c in &mut project.characters {
        if pending.remove(&(Kind::Character, c.id.as_str(), None)) {
            let p = c.profile.get_or_insert_default();
            edit.record(&mut p.asset_ids, &mut p.portrait)?;
        }
    }
    for l in project.locations.iter_mut().flatten() {
        if pending.remove(&(Kind::Location, l.id.as_str(), None)) {
            edit.record(&mut l.asset_ids, &mut l.map_id)?;
        }
    }
    for f in project.floors.iter_mut().flatten() {
        if pending.remove(&(Kind::Floor, f.id.as_str(), None)) {
            edit.slot(&mut f.asset_id)?;
        }
    }
    if let Some(world) = &mut project.world {
        for e in &mut world.entries {
            if pending.remove(&(Kind::Entry, e.id.as_str(), None)) {
                edit.gallery(&mut e.asset_ids)?;
                if e.cover.is_some() && e.cover.as_deref() == edit.source {
                    e.cover = Some(target.clone());
                }
            }
        }
    }
    for track in project.world_tracks.iter_mut().flatten() {
        for state in &mut track.states {
            if pending.remove(&(Kind::State, state.id.as_str(), Some(track.id.as_str()))) {
                edit.slot(&mut state.asset_id)?;
            }
        }
    }
    for scene in &mut project.scenes {
        let parent = Some(scene.id.as_str());
        if pending.remove(&(Kind::Scene, scene.id.as_str(), None)) {
            edit.gallery(scene.asset_ids.get_or_insert_default())?;
        }
        for b in &mut scene.blocks {
            if pending.remove(&(Kind::Cue, b.id.as_str(), parent)) {
                let timing = b.timing.as_mut().ok_or(Invalid("Missing timing"))?;
                edit.slot(&mut timing.audio_id)?;
            }
        }
        for panel in scene.shots.iter_mut().flat_map(|s| &mut s.panels) {
            if pending.remove(&(Kind::Panel, panel.id.as_str(), parent)) {
                edit.slot(&mut panel.image_id)?;
            }
        }
    }
    if !pending.is_empty() {
        return Err(Invalid("Unknown media use"));
    }
    project.validate()?;
    Ok(json!(project))
}
