//! A merge can bring together a rewrite and an approval made against an older
//! version of the line. Check each approval against the context that earned it.
mod journal;
use crate::model::{Block, Choice, Kind, Project, Status, Translation, Voice};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(serde::Serialize)]
pub(super) struct Notice {
    #[serde(rename = "objectiveId", skip_serializing_if = "Option::is_none")]
    objective_id: Option<String>,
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
pub(crate) fn invalidate_words(block: &mut Block, scene_status: Status) -> bool {
    let line = Line {
        block,
        cue: "",
        scene_status,
    };
    let (status, pickup) = (line.approved(), line.recorded());
    let mut changed = status || pickup;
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
                changed = true;
            }
        }
    }
    changed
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
            && self.block.cue_extension == other.block.cue_extension
            && self.block.text == other.block.text
            && (self.block.kind != Kind::Dialogue || self.cue == other.cue)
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

    fn translations(self) -> Option<&'a BTreeMap<String, Translation>> {
        self.block
            .meta
            .as_ref()
            .and_then(|m| m.translations.as_ref())
    }
}

fn approved(targets: &BTreeMap<String, Translation>) -> impl Iterator<Item = (String, &str)> {
    targets
        .iter()
        .filter(|(_, t)| matches!(t.status, Status::Final))
        .map(|(tag, t)| (tag.to_ascii_lowercase(), t.text.as_str()))
}

fn demote_inherited(
    old: &BTreeMap<String, Translation>,
    targets: &mut BTreeMap<String, Translation>,
) {
    let inherited = approved(old).collect::<HashMap<_, _>>();
    for (locale, target) in targets {
        if matches!(target.status, Status::Final)
            && inherited.get(&locale.to_ascii_lowercase()) == Some(&target.text.as_str())
        {
            target.status = Status::Review;
        }
    }
}

// A draft may be submitted directly, without running any client-side change
// handlers. Carry over wording but not an old approval for a different source.
// Historical restores deliberately keep the original snapshot's approvals.
pub(crate) fn on_save(previous: &Project, project: &mut Project) {
    journal::on_save(previous, project);
    if !previous.scenes.iter().any(|scene| {
        scene
            .blocks
            .iter()
            .any(|b| b.meta.as_ref().is_some_and(|m| m.translations.is_some()))
            || scene.choices.iter().any(|c| c.translations.is_some())
    }) {
        return;
    }
    let lines = index(previous);
    let choices = choices(previous);
    for scene in &mut project.scenes {
        let mut before = "";
        for block in &mut scene.blocks {
            let current = Line {
                block,
                cue: before,
                scene_status: scene.status,
            };
            if let Some(old) = lines.get(block.id.as_str())
                && !old.same_source(&current)
                && let Some(inherited) = old.translations()
                && let Some(targets) = block.meta.as_mut().and_then(|m| m.translations.as_mut())
            {
                demote_inherited(inherited, targets);
            }
            before = cue(block);
        }
        for choice in &mut scene.choices {
            if let Some(old) = choices.get(choice.id.as_str())
                && (old.label != choice.label || old.target != choice.target)
                && let (Some(inherited), Some(targets)) =
                    (&old.translations, &mut choice.translations)
            {
                demote_inherited(inherited, targets);
            }
        }
    }
}

fn reconcile_targets<'a>(
    targets: &mut BTreeMap<String, Translation>,
    matching: impl Iterator<Item = &'a BTreeMap<String, Translation>>,
    stale: Option<&'a BTreeMap<String, Translation>>,
) -> Vec<String> {
    let mut valid: HashSet<_> = matching.flat_map(approved).collect();
    for inherited in stale.into_iter().flat_map(approved) {
        valid.remove(&inherited);
    }
    let mut locales = Vec::new();
    for (locale, target) in targets {
        if matches!(target.status, Status::Final)
            && !valid.contains(&(locale.to_ascii_lowercase(), target.text.as_str()))
        {
            target.status = Status::Review;
            locales.push(locale.clone());
        }
    }
    locales
}

fn choices(project: &Project) -> HashMap<&str, &Choice> {
    project
        .scenes
        .iter()
        .flat_map(|s| &s.choices)
        .map(|c| (c.id.as_str(), c))
        .collect()
}

pub(super) fn reconcile(
    base: &Project,
    local: &Project,
    latest: &Project,
    merged: &mut Project,
) -> Vec<Notice> {
    let [base_choices, local_choices, latest_choices] = [base, local, latest].map(choices);
    let mut notices = journal::reconcile(base, local, latest, merged);
    let (base, local, latest) = (index(base), index(local), index(latest));
    for scene in &mut merged.scenes {
        for choice in &mut scene.choices {
            let Some(targets) = choice.translations.as_mut() else {
                continue;
            };
            let id = choice.id.as_str();
            let same = |c: &&Choice| c.label == choice.label && c.target == choice.target;
            let matching = [local_choices.get(id), latest_choices.get(id)]
                .into_iter()
                .flatten()
                .copied()
                .filter(same)
                .filter_map(|c| c.translations.as_ref());
            let stale = base_choices
                .get(id)
                .copied()
                .filter(|c| !same(c))
                .and_then(|c| c.translations.as_ref());
            let locales = reconcile_targets(targets, matching, stale);
            if !locales.is_empty() {
                notices.push(Notice {
                    objective_id: None,
                    line_id: choice.id.clone(),
                    status: false,
                    pickup: false,
                    locales,
                });
            }
        }
        let mut previous = "";
        for block in &mut scene.blocks {
            let id = block.id.as_str();
            let old = base.get(id).copied();
            let sides = [local.get(id).copied(), latest.get(id).copied()];
            let dialogue = block.kind == Kind::Dialogue
                || old
                    .into_iter()
                    .chain(sides.into_iter().flatten())
                    .any(|l| l.block.kind == Kind::Dialogue);
            if !dialogue
                && block
                    .meta
                    .as_ref()
                    .and_then(|m| m.translations.as_ref())
                    .is_none()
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
            let status = dialogue
                && line.approved()
                && (stale.is_some_and(Line::approved) || !matching.clone().any(Line::approved));
            let pickup = dialogue
                && line.recorded()
                && (stale.is_some_and(Line::recorded) || !matching.clone().any(Line::recorded));
            let mut locales = Vec::new();
            if let Some(targets) = block.meta.as_mut().and_then(|m| m.translations.as_mut()) {
                locales = reconcile_targets(
                    targets,
                    matching.filter_map(Line::translations),
                    stale.and_then(Line::translations),
                );
            }
            if status {
                block.meta.get_or_insert_default().status = Some(Status::Review);
            }
            if pickup {
                block.meta.get_or_insert_default().voice = Some(Voice::Pickup);
            }
            if status || pickup || !locales.is_empty() {
                notices.push(Notice {
                    objective_id: None,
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
