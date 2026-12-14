//! A merge can bring together a rewrite and an approval made against an older
//! version of the line. Check each approval against the context that earned it.
use crate::model::{Block, Kind, Project, Status, Voice};
use std::collections::{HashMap, HashSet};

#[derive(serde::Serialize)]
pub(super) struct Notice {
    #[serde(rename = "lineId")]
    pub(super) line_id: String,
    pub(super) status: bool,
    pub(super) pickup: bool,
    pub(super) locales: Vec<String>,
}

#[derive(Clone, Copy)]
struct Line<'a> {
    block: &'a Block,
    cue: &'a str,
    scene_status: Status,
}

fn cue(block: &Block) -> &str {
    if block.kind == Kind::Parenthetical {
        block.text.trim()
    } else {
        ""
    }
}

// Restoring words carries no approval of the replacement in the current
// context. Leave unrelated statuses and the scene-wide default untouched.
pub(crate) fn invalidate_words(block: &mut Block, scene_status: Status) {
    let line = Line {
        block,
        cue: "",
        scene_status,
    };
    let (status, pickup) = (line.approved(), line.recorded());
    if status {
        block.meta.get_or_insert_default().status = Some(Status::Review);
    }
    if pickup {
        block.meta.get_or_insert_default().voice = Some(Voice::Pickup);
    }
    if let Some(targets) = block.meta.as_mut().and_then(|m| m.translations.as_mut()) {
        for translation in targets.values_mut() {
            if matches!(translation.status, Status::Final) {
                translation.status = Status::Review;
            }
        }
    }
}

// Splits preserve block IDs. Match across the whole script, resetting the
// preceding parenthetical at the start of each scene.
fn index(project: &Project) -> HashMap<&str, Line<'_>> {
    let mut lines = HashMap::new();
    for scene in &project.scenes {
        let mut previous = "";
        for block in &scene.blocks {
            lines.insert(
                block.id.as_str(),
                Line {
                    block,
                    cue: previous,
                    scene_status: scene.status,
                },
            );
            previous = cue(block);
        }
    }
    lines
}

impl<'a> Line<'a> {
    fn same_source(&self, other: &Line<'_>) -> bool {
        let a = self.block.meta.as_ref();
        let b = other.block.meta.as_ref();
        self.block.kind == other.block.kind
            && self.block.speaker == other.block.speaker
            && self.block.text == other.block.text
            && self.cue == other.cue
            && a.and_then(|m| m.listener.as_deref()).unwrap_or_default()
                == b.and_then(|m| m.listener.as_deref()).unwrap_or_default()
            && a.and_then(|m| m.direction.as_deref()).unwrap_or_default()
                == b.and_then(|m| m.direction.as_deref()).unwrap_or_default()
    }

    fn approved(self) -> bool {
        let status = self
            .block
            .meta
            .as_ref()
            .and_then(|m| m.status)
            .unwrap_or(self.scene_status);
        matches!(status, Status::Final)
    }

    fn recorded(self) -> bool {
        matches!(
            self.block.meta.as_ref().and_then(|m| m.voice),
            Some(Voice::Recorded)
        )
    }

    fn translations(self) -> impl Iterator<Item = (String, &'a str)> {
        self.block
            .meta
            .as_ref()
            .and_then(|m| m.translations.as_ref())
            .into_iter()
            .flatten()
            .filter(|(_, t)| matches!(t.status, Status::Final))
            .map(|(locale, t)| (locale.to_ascii_lowercase(), t.text.as_str()))
    }
}

pub(super) fn reconcile(
    base: &Project,
    local: &Project,
    latest: &Project,
    merged: &mut Project,
) -> Vec<Notice> {
    let (base, local, latest) = (index(base), index(local), index(latest));
    let mut notices = Vec::new();
    for scene in &mut merged.scenes {
        let mut previous = "";
        for block in &mut scene.blocks {
            let id = block.id.as_str();
            let old = base.get(id).copied();
            let sides = [local.get(id).copied(), latest.get(id).copied()];
            if block.kind != Kind::Dialogue
                && !old
                    .into_iter()
                    .chain(sides.into_iter().flatten())
                    .any(|l| l.block.kind == Kind::Dialogue)
            {
                previous = cue(block);
                continue;
            }

            // An unchanged approval flag from the base is not evidence that
            // someone reviewed a rewrite. A new approval must occur alongside
            // the exact merged source in at least one of the two drafts.
            let line = Line {
                block,
                cue: previous,
                scene_status: scene.status,
            };
            let stale = old.filter(|l| !l.same_source(&line));
            let matching = sides
                .map(|side| side.filter(|l| l.same_source(&line)))
                .into_iter()
                .flatten();
            let status = line.approved()
                && (stale.is_some_and(Line::approved) || !matching.clone().any(Line::approved));
            let pickup = line.recorded()
                && (stale.is_some_and(Line::recorded) || !matching.clone().any(Line::recorded));
            let mut locales = Vec::new();
            if let Some(targets) = block.meta.as_mut().and_then(|m| m.translations.as_mut()) {
                let mut valid: HashSet<_> = matching.flat_map(Line::translations).collect();
                for inherited in stale.into_iter().flat_map(Line::translations) {
                    valid.remove(&inherited);
                }
                for (locale, target) in targets {
                    if matches!(target.status, Status::Final)
                        && !valid.contains(&(locale.to_ascii_lowercase(), target.text.as_str()))
                    {
                        target.status = Status::Review;
                        locales.push(locale.clone());
                    }
                }
            }
            if status {
                block.meta.get_or_insert_default().status = Some(Status::Review);
            }
            if pickup {
                block.meta.get_or_insert_default().voice = Some(Voice::Pickup);
            }
            if status || pickup || !locales.is_empty() {
                notices.push(Notice {
                    line_id: block.id.clone(),
                    status,
                    pickup,
                    locales,
                });
            }
            previous = cue(block);
        }
    }
    notices
}
