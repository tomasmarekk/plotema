//! The query engine visits exactly the same fields for search and replacement.
//! Only explicitly writable text reaches the mutation path. IDs, references,
//! production values and projected captions are never parsed back into data.
mod bible;
pub(super) mod script;
mod stories;
mod world;

use crate::{
    Error::Invalid,
    Result,
    emphasis::Emphasis,
    model::{Project, Status, Translation, VoiceTrack},
};
use std::collections::{BTreeMap, HashMap};

#[derive(Clone, Copy)]
pub(super) struct Field<'a> {
    pub area: &'static str,
    pub kind: &'static str,
    pub id: &'a str,
    pub field: &'static str,
    pub title: &'a str,
    pub scene_id: Option<&'a str>,
    pub parent_id: Option<&'a str>,
    pub locale: Option<&'a str>,
    pub detail: Option<&'a str>,
    pub editable: bool,
    pub block_kind: Option<&'static str>,
    pub speaker_id: Option<&'a str>,
}

type Visitor<'a> =
    dyn FnMut(Field<'_>, &str, Option<&mut Vec<Emphasis>>) -> Result<Option<String>> + 'a;
type Names = HashMap<String, String>;

// Keep original captions even if an earlier hit rewrites the linked text.
// Names are indexed by entity type since IDs can repeat across domains.
pub(super) struct Index {
    characters: Names,
    locations: Names,
    assets: Names,
    storylines: Names,
    scenes: Names,
    choices: Names,
    events: Names,
    entries: Names,
    variables: Names,
}

impl Index {
    pub(super) fn new(p: &Project) -> Self {
        Self {
            characters: p
                .characters
                .iter()
                .map(|x| (x.id.clone(), x.name.clone()))
                .collect(),
            locations: p
                .locations
                .iter()
                .flatten()
                .map(|x| (x.id.clone(), x.name.clone()))
                .collect(),
            assets: p
                .assets
                .iter()
                .flatten()
                .map(|x| (x.id.clone(), x.name.clone()))
                .collect(),
            storylines: p
                .storylines
                .iter()
                .flatten()
                .map(|x| (x.id.clone(), x.title.clone()))
                .collect(),
            scenes: p
                .scenes
                .iter()
                .map(|x| (x.id.clone(), x.title.clone()))
                .collect(),
            choices: if p.objectives.is_some() {
                p.scenes
                    .iter()
                    .flat_map(|s| &s.choices)
                    .map(|c| (c.id.clone(), c.label.clone()))
                    .collect()
            } else {
                Names::new()
            },
            events: p
                .events
                .iter()
                .flatten()
                .map(|x| (x.id.clone(), x.title.clone()))
                .collect(),
            entries: p
                .world
                .iter()
                .flat_map(|w| &w.entries)
                .map(|x| (x.id.clone(), x.name.clone()))
                .collect(),
            variables: p
                .variables
                .iter()
                .flatten()
                .map(|x| (x.id.clone(), x.name.clone()))
                .collect(),
        }
    }
}

impl<'a> Field<'a> {
    fn new(area: &'static str, kind: &'static str, id: &'a str, title: &'a str) -> Self {
        Self {
            area,
            kind,
            id,
            field: "",
            title,
            scene_id: None,
            parent_id: None,
            locale: None,
            detail: None,
            editable: false,
            block_kind: None,
            speaker_id: None,
        }
    }

    fn detail(self, detail: &'a str) -> Self {
        Self {
            detail: (!detail.is_empty()).then_some(detail),
            ..self
        }
    }

    fn read(self, visit: &mut Visitor<'_>, field: &'static str, text: &str) -> Result<()> {
        if !text.is_empty() && visit(Self { field, ..self }, text, None)?.is_some() {
            return Err(Invalid("Cannot replace a read-only search field"));
        }
        Ok(())
    }

    fn write(
        self,
        visit: &mut Visitor<'_>,
        field: &'static str,
        text: &mut String,
    ) -> Result<bool> {
        self.write_field(visit, field, text, None)
    }

    fn write_field(
        self,
        visit: &mut Visitor<'_>,
        field: &'static str,
        text: &mut String,
        emphasis: Option<&mut Vec<Emphasis>>,
    ) -> Result<bool> {
        if !text.is_empty()
            && let Some(next) = visit(
                Self {
                    field,
                    editable: true,
                    ..self
                },
                text,
                emphasis,
            )?
            && next != *text
        {
            *text = next;
            return Ok(true);
        }
        Ok(false)
    }

    fn translations(
        self,
        visit: &mut Visitor<'_>,
        targets: &mut Option<BTreeMap<String, Translation>>,
        source_changed: bool,
        mut tracks: Option<&mut BTreeMap<String, VoiceTrack>>,
    ) -> Result<()> {
        for (locale, target) in targets.iter_mut().flatten() {
            let item = Field {
                area: "translations",
                locale: Some(locale),
                detail: Some(locale),
                ..self
            };
            let changed = item.write(visit, "translation", &mut target.text)?;
            if changed
                && let Some(track) = tracks
                    .as_deref_mut()
                    .and_then(|m| m.get_mut(&locale.to_ascii_lowercase()))
            {
                track.review();
            }
            if (source_changed || changed) && matches!(target.status, Status::Final) {
                target.status = Status::Review;
            }
        }
        Ok(())
    }

    fn link(
        self,
        visit: &mut Visitor<'_>,
        field: &'static str,
        ids: &Names,
        id: &str,
    ) -> Result<()> {
        if let Some(name) = ids.get(id).filter(|name| name.as_str() != id) {
            self.read(visit, field, name)?;
        }
        self.read(visit, field, id)
    }

    fn links(self, visit: &mut Visitor<'_>, names: &Names, ids: &[String]) -> Result<()> {
        for id in ids {
            self.link(visit, "link", names, id)?;
        }
        Ok(())
    }

    fn assets(
        self,
        visit: &mut Visitor<'_>,
        index: &Index,
        primary: Option<&str>,
        attached: &[String],
    ) -> Result<()> {
        if let Some(id) = primary
            && !attached.iter().any(|a| a == id)
        {
            self.link(visit, "attachment", &index.assets, id)?;
        }
        for id in attached {
            self.link(visit, "attachment", &index.assets, id)?;
        }
        Ok(())
    }
}

pub(super) fn visit(
    project: &mut Project,
    mut visitor: impl FnMut(Field<'_>, &str, Option<&mut Vec<Emphasis>>) -> Result<Option<String>>,
) -> Result<()> {
    let index = Index::new(project);
    script::visit(project, &index, &mut visitor)?;
    bible::visit(project, &index, &mut visitor)?;
    stories::visit(project, &index, &mut visitor)?;
    if let Some(data) = &mut project.world {
        world::visit(data, &index, &mut visitor)?;
    }
    // Track text is useful when finding its entry, but changing a state
    // label can alter the meaning of many script checks. Keep it read-only.
    for track in project.world_tracks.iter().flatten() {
        let row = Field::new(
            "world",
            "entry",
            &track.entry_id,
            index
                .entries
                .get(&track.entry_id)
                .ok_or(crate::Error::Corrupt)?,
        )
        .detail(&track.title);
        row.read(&mut visitor, "title", &track.title)?;
        row.read(&mut visitor, "notes", &track.notes)?;
        for state in &track.states {
            row.read(&mut visitor, "label", &state.label)?;
        }
        for event in &track.events {
            row.read(&mut visitor, "notes", &event.note)?;
        }
    }
    Ok(())
}
