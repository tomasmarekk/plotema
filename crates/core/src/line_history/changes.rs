//! Compare the stable line identities shared by blocks and choices. Both
//! indexing and the bounded compatibility reader use this same classification.
use crate::{
    Error, Result,
    model::{Block, Character, Choice, Kind, LineMeta, Project, Scene, Translation, Voice},
};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

pub(super) const REMOVED: i64 = 2;
pub(super) const CONTEXT: i64 = 16;
pub(super) const PRODUCTION: i64 = 32;
const NAMES: [&str; 8] = [
    "added",
    "removed",
    "text",
    "moved",
    "context",
    "production",
    "translations",
    "rules",
];

pub(super) fn labels(flags: i64) -> Result<Vec<&'static str>> {
    if flags <= 0 || flags >= 1 << NAMES.len() {
        return Err(Error::Corrupt);
    }
    Ok(NAMES
        .iter()
        .enumerate()
        .filter_map(|(i, name)| (flags & (1 << i) != 0).then_some(*name))
        .collect())
}

#[derive(Clone, Copy)]
enum Content<'a> {
    Block(&'a Block),
    Choice(&'a Choice),
}

#[derive(Clone, Copy)]
pub(super) struct Line<'a> {
    scene: &'a Scene,
    content: Content<'a>,
    index: usize,
    speaker: &'a str,
    listener: &'a str,
    cue: &'a str,
    partner: Option<&'a str>,
}

impl<'a> Line<'a> {
    fn block(&self) -> Option<&'a Block> {
        match self.content {
            Content::Block(b) => Some(b),
            Content::Choice(_) => None,
        }
    }

    fn text(&self) -> &'a str {
        match self.content {
            Content::Block(b) => &b.text,
            Content::Choice(c) => &c.label,
        }
    }

    fn meta(&self) -> Option<&'a LineMeta> {
        self.block().and_then(|b| b.meta.as_ref())
    }

    fn emphasis(&self) -> &'a [crate::emphasis::Emphasis] {
        self.block().map_or(&[], |b| &b.emphasis)
    }

    fn targets(&self) -> Option<&'a BTreeMap<String, Translation>> {
        match self.content {
            Content::Block(_) => self.meta().and_then(|m| m.translations.as_ref()),
            Content::Choice(c) => c.translations.as_ref(),
        }
    }

    fn context(&self) -> (Option<Kind>, &str, &str, &str, &str, &str, &str) {
        let block = self.block();
        let meta = self.meta();
        (
            block.map(|b| b.kind),
            block.map_or("", |b| &b.speaker),
            self.speaker,
            meta.and_then(|m| m.listener.as_deref()).unwrap_or_default(),
            self.listener,
            meta.and_then(|m| m.direction.as_deref())
                .unwrap_or_default(),
            self.cue,
        )
    }

    fn production(&self) -> (&str, &str, &str, &str, Option<&str>) {
        let meta = self.meta();
        (
            meta.and_then(|m| m.assignee.as_deref()).unwrap_or_default(),
            meta.and_then(|m| m.tags.as_deref()).unwrap_or_default(),
            meta.and_then(|m| m.voice).unwrap_or(Voice::Pending).label(),
            meta.and_then(|m| m.status)
                .unwrap_or(self.scene.status)
                .label(),
            meta.and_then(|m| m.status).map(|s| s.label()),
        )
    }

    fn voice_tracks(&self) -> impl Iterator<Item = (&str, Voice, Option<&str>)> {
        self.meta()
            .and_then(|m| m.voice_tracks.as_ref())
            .into_iter()
            .flatten()
            .filter_map(|(locale, track)| {
                let voice = track.voice.unwrap_or(Voice::Pending);
                // A missing track means pending without audio.
                (voice != Voice::Pending || track.audio_id.is_some()).then_some((
                    locale.as_str(),
                    voice,
                    track.audio_id.as_deref(),
                ))
            })
    }

    fn same_rules(&self, other: &Self) -> Result<bool> {
        match (self.content, other.content) {
            (Content::Choice(a), Content::Choice(b)) => Ok(a.target == b.target
                && a.condition == b.condition
                && a.effect == b.effect
                && a.once == b.once
                && a.prior == b.prior
                && match (&a.logic, &b.logic) {
                    (None, None) => true,
                    (Some(l), Some(r)) => {
                        serde_json::to_vec(l).map_err(|_| Error::Corrupt)?
                            == serde_json::to_vec(r).map_err(|_| Error::Corrupt)?
                    }
                    _ => false,
                }),
            (Content::Block(_), Content::Block(_)) => Ok(true),
            _ => Ok(false),
        }
    }

    pub(super) fn projection(&self) -> Value {
        let mut line =
            json!({"sceneId":self.scene.id,"sceneTitle":self.scene.title,"text":self.text()});
        line["kind"] = match self.content {
            Content::Choice(_) => json!("choices"),
            Content::Block(b) => json!(b.kind),
        };
        if !self.speaker.is_empty() {
            line["speaker"] = json!(self.speaker);
        }
        if !self.emphasis().is_empty() {
            line["emphasis"] = json!(self.emphasis());
        }
        if let Some(timing) = self.block().and_then(|b| b.timing.as_ref()) {
            line["timing"] = json!(timing);
        }
        if let Some(targets) = self.targets().filter(|t| !t.is_empty()) {
            line["translations"] = json!(targets);
        }
        line
    }
}

pub(super) type Index<'a> = HashMap<&'a str, Line<'a>>;

pub(super) fn index(project: &Project) -> Index<'_> {
    collect(&project.characters, &project.scenes, None)
}

pub(super) fn additions(scene: &Scene) -> Index<'_> {
    // A creation event stores just the ID, added flag and locale keys.
    collect(&[], std::slice::from_ref(scene), None)
}

pub(super) fn projection(characters: &[Character], scenes: &[Scene], id: &str) -> Result<Value> {
    collect(characters, scenes, Some(id))
        .get(id)
        .map(Line::projection)
        .ok_or(Error::Corrupt)
}

pub(super) fn collect<'a>(
    characters: &'a [Character],
    scenes: &'a [Scene],
    filter: Option<&str>,
) -> Index<'a> {
    let names: HashMap<_, _> = characters
        .iter()
        .map(|c| (c.id.as_str(), c.name.as_str()))
        .collect();
    let name = |s: &str| names.get(s).copied().unwrap_or_default();
    let mut result = Index::new();
    for scene in scenes {
        let partners = crate::screenplay::partners(scene);
        for (index, b) in scene.blocks.iter().enumerate() {
            if filter.is_some_and(|id| id != b.id) {
                continue;
            }
            let cue = scene.blocks[..index]
                .last()
                .filter(|b| b.kind == Kind::Parenthetical)
                .map_or("", |b| b.text.trim());
            let listener = b
                .meta
                .as_ref()
                .and_then(|m| m.listener.as_deref())
                .unwrap_or_default();
            result.insert(
                &b.id,
                Line {
                    scene,
                    index,
                    content: Content::Block(b),
                    speaker: name(&b.speaker),
                    listener: name(listener),
                    partner: partners.get(index).copied().flatten(),
                    cue: if b.kind == Kind::Dialogue { cue } else { "" },
                },
            );
            if filter.is_some() {
                return result;
            }
        }
        for (index, c) in scene.choices.iter().enumerate() {
            if filter.is_some_and(|id| id != c.id) {
                continue;
            }
            result.insert(
                &c.id,
                Line {
                    scene,
                    index,
                    content: Content::Choice(c),
                    speaker: "",
                    listener: "",
                    partner: None,
                    cue: "",
                },
            );
            if filter.is_some() {
                return result;
            }
        }
    }
    result
}

// Relative order is measured only against retained siblings. A single new
// paragraph above a scene must not create history entries for every line below.
pub(super) fn moves<'a>(project: &'a Project, old: &Index) -> HashSet<&'a str> {
    scene_moves(&project.scenes, old)
}

pub(super) fn scene_moves<'a>(scenes: &'a [Scene], old: &Index) -> HashSet<&'a str> {
    let mut moved = HashSet::new();
    if old.is_empty() {
        return moved;
    }
    for scene in scenes {
        for choices in [false, true] {
            let mut retained = Vec::new();
            let mut max = 0;
            let ids = scene
                .blocks
                .iter()
                .filter(|_| !choices)
                .map(|b| b.id.as_str())
                .chain(
                    scene
                        .choices
                        .iter()
                        .filter(|_| choices)
                        .map(|c| c.id.as_str()),
                );
            for id in ids {
                if let Some(before) = old.get(id)
                    && before.scene.id == scene.id
                    && before.block().is_none() == choices
                {
                    if before.index < max {
                        moved.insert(id);
                    }
                    max = max.max(before.index);
                    retained.push((id, before.index));
                }
            }
            let mut min = usize::MAX;
            for (id, pos) in retained.into_iter().rev() {
                if pos > min {
                    moved.insert(id);
                }
                min = min.min(pos);
            }
        }
    }
    moved
}

pub(super) fn delta<'a>(
    before: Option<&Line<'a>>,
    after: Option<&Line<'a>>,
    moved: bool,
) -> Result<(i64, Vec<&'a str>)> {
    let (Some(a), Some(b)) = (before, after) else {
        let flags = if before.is_some() {
            REMOVED
        } else if after.is_some() {
            1
        } else {
            0
        };
        let locales = before
            .or(after)
            .and_then(Line::targets)
            .into_iter()
            .flat_map(|m| m.keys())
            .map(String::as_str)
            .collect();
        return Ok((flags, locales));
    };
    let mut flags = 0;
    if a.text() != b.text() {
        flags |= 4;
    }
    if a.scene.id != b.scene.id || moved {
        flags |= 8;
    }
    if a.context() != b.context()
        || a.block().and_then(|b| b.cue_extension.as_ref())
            != b.block().and_then(|b| b.cue_extension.as_ref())
    {
        flags |= CONTEXT;
    }
    let cells = |line: &Line<'a>| {
        line.meta()
            .and_then(|m| m.values.as_ref())
            .filter(|v| !v.is_empty())
    };
    if a.production() != b.production()
        || a.voice_tracks().ne(b.voice_tracks())
        || a.emphasis() != b.emphasis()
        || cells(a) != cells(b)
        || a.block().and_then(|b| b.timing.as_ref()) != b.block().and_then(|b| b.timing.as_ref())
        || a.scene.production_number != b.scene.production_number
        || a.scene.omitted != b.scene.omitted
        || a.scene.page_break_before != b.scene.page_break_before
        || a.partner != b.partner
        || a.block().and_then(|b| b.dual_with.as_ref())
            != b.block().and_then(|b| b.dual_with.as_ref())
        || a.block().is_some_and(|b| b.page_break_before)
            != b.block().is_some_and(|b| b.page_break_before)
    {
        flags |= PRODUCTION;
    }
    if !a.same_rules(b)? {
        flags |= 128;
    }
    let mut locales = Vec::new();
    if a.targets().is_some() || b.targets().is_some() {
        let mut old: BTreeMap<_, _> = a
            .targets()
            .into_iter()
            .flatten()
            .map(|(tag, v)| (tag.to_ascii_lowercase(), (tag, v)))
            .collect();
        for (tag, translation) in b.targets().into_iter().flatten() {
            let previous = old.remove(&tag.to_ascii_lowercase());
            if previous.is_none_or(|(_, t)| t.text != translation.text) {
                locales.push(tag.as_str());
            } else if previous.is_some_and(|(_, t)| t.status.label() != translation.status.label())
            {
                flags |= 64;
            }
        }
        locales.extend(old.into_values().map(|(tag, _)| tag.as_str()));
        if !locales.is_empty() {
            flags |= 64;
        }
    }
    Ok((flags, locales))
}
