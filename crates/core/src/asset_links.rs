//! Apply an explicit selection of media uses to a draft. The caller saves
//! the reviewed result with the regular revision and undo machinery.
use crate::{
    Error::Invalid,
    Result,
    model::{Project, Scene},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Clone, Copy, Default, Deserialize, Serialize, Hash, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Kind {
    Character,
    Location,
    #[default]
    Scene,
    Entry,
    Floor,
    State,
    Cue,
    Panel,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Self::Character => "character",
            Self::Scene => "scene",
            Self::Location => "location",
            Self::Floor => "floor",
            Self::Entry => "entry",
            Self::State => "state",
            Self::Cue => "cue",
            Self::Panel => "panel",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Link {
    pub kind: Kind,
    pub id: String,
    pub owner: Option<String>,
    pub locale: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    project: Project,
    source: Option<String>,
    target: Option<String>,
    #[serde(default)]
    detach: bool,
    links: Vec<Link>,
}

pub(crate) type Key<'a> = (Kind, &'a str, Option<&'a str>, Option<&'a str>);

impl Link {
    pub fn key(&self) -> Key<'_> {
        (
            self.kind,
            &self.id,
            self.owner.as_deref(),
            self.locale.as_deref(),
        )
    }

    pub fn scene_id(&self) -> Option<&str> {
        match self.kind {
            Kind::Scene => Some(&self.id),
            Kind::Panel | Kind::Cue => self.owner.as_deref(),
            _ => None,
        }
    }
}

struct Edit<'a> {
    source: Option<&'a str>,
    target: Option<&'a str>,
}

impl Edit<'_> {
    fn gallery(&self, files: &mut Vec<String>) -> Result<()> {
        if let Some(source) = self.source {
            if !files.iter().any(|id| id == source) {
                return Err(Invalid("Media reference has changed"));
            }
            let Some(target) = self.target else {
                files.retain(|id| id != source);
                return Ok(());
            };
            let mut found = false;
            // Preserve the earlier slot when both files are already present.
            // The first image can be a card or world entry's cover.
            files.retain_mut(|id| {
                if id == source {
                    target.clone_into(id);
                }
                if id != target {
                    return true;
                }
                let keep = !found;
                found = true;
                keep
            });
        } else {
            let target = self.target.ok_or(Invalid("Expected media to attach"))?;
            if files.iter().any(|id| id == target) {
                return Err(Invalid("Media already linked"));
            }
            files.push(target.to_owned());
        }
        Ok(())
    }

    // An entity can use a portrait or a map without listing it in its gallery.
    // Replace the two references together only when they point at the source.
    fn record(&self, files: &mut Option<Vec<String>>, cover: &mut Option<String>) -> Result<()> {
        if let Some(source) = self.source {
            let primary = cover.as_deref() == Some(source);
            if primary {
                *cover = self.target.map(str::to_owned);
            }
            if let Some(ids) = files
                && (!primary || ids.iter().any(|id| id == source))
            {
                self.gallery(ids)?;
            } else if !primary {
                return Err(Invalid("Media reference has changed"));
            }
        } else {
            if cover.as_deref() == self.target {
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
        *slot = self.target.map(str::to_owned);
        Ok(())
    }
}

pub(super) fn apply(request: Request) -> Result<Value> {
    let Request {
        mut project,
        source,
        target,
        detach,
        links,
    } = request;
    if detach != target.is_none() || links.is_empty() {
        return Err(Invalid(
            "Provide a destination or explicitly detach selected media uses",
        ));
    }
    project.validate()?;
    let mut batch = Batch::new(&project, source.as_deref(), target.as_deref(), &links)?;
    batch.header(&mut project)?;
    for scene in &mut project.scenes {
        batch.scene(scene)?;
    }
    batch.finish()?;
    project.validate()?;
    Ok(json!(project))
}

// Consume exactly the same set of references for a full draft or a
// sequence of complete scenes loaded individually from a paged manifest.
pub(crate) struct Batch<'a> {
    edit: Edit<'a>,
    indices: HashMap<Key<'a>, usize>,
    pending: Vec<bool>,
}

impl<'a> Batch<'a> {
    pub fn new(
        project: &Project,
        source: Option<&'a str>,
        target: Option<&'a str>,
        links: &'a [Link],
    ) -> Result<Self> {
        let assets = project.assets.as_deref().unwrap_or_default();
        let media_type = |id: &str| {
            assets
                .iter()
                .find(|a| a.id == id)
                .map(|a| a.kind())
                .ok_or(Invalid("Unknown asset"))
        };
        let removing = target.is_none();
        let new_kind = target.map(media_type).transpose()?;
        if let Some(old) = source {
            let old_kind = media_type(old)?;
            if target == Some(old) || new_kind.is_some_and(|new| old_kind != new) {
                return Err(Invalid("Choose a different file of the same media type"));
            }
        } else if removing {
            return Err(Invalid("Missing media to detach"));
        }
        let indices: HashMap<_, _> = links
            .iter()
            .enumerate()
            .map(|(i, r)| (r.key(), i))
            .collect();
        if (indices.is_empty() && !removing) || indices.len() != links.len() {
            return Err(Invalid("Select distinct media uses"));
        }

        Ok(Self {
            edit: Edit { source, target },
            indices,
            pending: vec![true; links.len()],
        })
    }

    fn take(&mut self, key: Key<'_>) -> bool {
        self.indices
            .get(&key)
            .is_some_and(|&index| std::mem::take(&mut self.pending[index]))
    }

    pub fn header(&mut self, project: &mut Project) -> Result<()> {
        for c in &mut project.characters {
            if self.take((Kind::Character, c.id.as_str(), None, None)) {
                let p = c.profile.get_or_insert_default();
                self.edit.record(&mut p.asset_ids, &mut p.portrait)?;
            }
        }
        for l in project.locations.iter_mut().flatten() {
            if self.take((Kind::Location, l.id.as_str(), None, None)) {
                self.edit.record(&mut l.asset_ids, &mut l.map_id)?;
            }
        }
        for f in project.floors.iter_mut().flatten() {
            if self.take((Kind::Floor, f.id.as_str(), None, None)) {
                self.edit.slot(&mut f.asset_id)?;
            }
        }
        if let Some(world) = &mut project.world {
            for e in &mut world.entries {
                if self.take((Kind::Entry, e.id.as_str(), None, None)) {
                    self.edit.gallery(&mut e.asset_ids)?;
                    if e.cover.is_some() && e.cover.as_deref() == self.edit.source {
                        e.cover = self.edit.target.map(str::to_owned);
                    }
                }
            }
        }
        for track in project.world_tracks.iter_mut().flatten() {
            for state in &mut track.states {
                if self.take((
                    Kind::State,
                    state.id.as_str(),
                    Some(track.id.as_str()),
                    None,
                )) {
                    self.edit.slot(&mut state.asset_id)?;
                }
            }
        }

        Ok(())
    }

    pub fn scene(&mut self, scene: &mut Scene) -> Result<()> {
        let parent = Some(scene.id.as_str());
        if self.take((Kind::Scene, scene.id.as_str(), None, None)) {
            self.edit.gallery(scene.asset_ids.get_or_insert_default())?;
        }
        for b in &mut scene.blocks {
            if let Some(tracks) = b.meta.as_mut().and_then(|m| m.voice_tracks.as_mut()) {
                for (locale, track) in tracks {
                    if self.take((Kind::Cue, &b.id, parent, Some(locale))) {
                        self.edit.slot(&mut track.audio_id)?;
                        track.review();
                    }
                }
            }
            if self.take((Kind::Cue, b.id.as_str(), parent, None)) {
                let timing = b.timing.as_mut().ok_or(Invalid("Missing timing"))?;
                self.edit.slot(&mut timing.audio_id)?;
                if timing.audio_id.is_none() {
                    timing.offset_ms = None;
                    if *timing == Default::default() {
                        b.timing = None;
                    }
                }
            }
        }
        for panel in scene.shots.iter_mut().flat_map(|s| &mut s.panels) {
            if self.take((Kind::Panel, panel.id.as_str(), parent, None)) {
                self.edit.slot(&mut panel.image_id)?;
            }
        }

        Ok(())
    }

    pub fn finish(self) -> Result<()> {
        if self.pending.contains(&true) {
            return Err(Invalid("Unknown media use"));
        }
        Ok(())
    }
}
