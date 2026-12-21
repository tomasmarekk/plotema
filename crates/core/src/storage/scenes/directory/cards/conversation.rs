//! A topic batch is one revision. The author can add routes and replies,
//! reorder an existing menu and toggle repeatability. Existing rules and
//! translations always come from the stored choices.
use crate::{
    Error::{Corrupt, Invalid, NotFound},
    Result,
    card_order::legacy_outline,
    model::{Choice, GroupKind, Kind, OutlineItem, PAGED_SCENES, Project, Scene},
    scene_insert,
};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Plan {
    scene_id: String,
    menu: Vec<Slot>,
    replies: Vec<Reply>,
    group: Option<Group>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
enum Slot {
    Keep { id: String, once: bool },
    Add(Box<Choice>),
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Group {
    id: String,
    title: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Reply {
    id: String,
    title: String,
    block_id: String,
    text: String,
    speaker: String,
    back: Option<Return>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Return {
    id: String,
    label: String,
}

fn siblings<'a>(
    items: &'a mut Vec<OutlineItem>,
    anchor: &str,
) -> Option<(&'a mut Vec<OutlineItem>, usize)> {
    if let Some(at) = items
        .iter()
        .position(|node| matches!(node,OutlineItem::Scene{id} if id==anchor))
    {
        return Some((items, at + 1));
    }
    for node in items {
        if let OutlineItem::Group { children, .. } = node
            && let Some(place) = siblings(children, anchor)
        {
            return Some(place);
        }
    }
    None
}

impl Plan {
    pub(super) fn apply(
        self,
        mut project: Project,
        touched: &mut HashSet<String>,
    ) -> Result<Project> {
        let Self {
            scene_id,
            menu,
            replies,
            group,
        } = self;
        if project.scenes.len() + replies.len() > PAGED_SCENES {
            return Err(Invalid("Too many scenes for conversation"));
        }
        let at = project
            .scenes
            .iter()
            .position(|s| s.id == scene_id)
            .ok_or(NotFound)?;
        let hub = &mut project.scenes[at];
        if hub.omitted {
            return Err(Invalid("Cannot edit an omitted scene"));
        }
        let mut existing: HashMap<_, _> = std::mem::take(&mut hub.choices)
            .into_iter()
            .map(|c| (c.id.clone(), c))
            .collect();
        let mut added = HashSet::new();
        for slot in menu {
            let c = match slot {
                Slot::Keep { id, once } => {
                    let mut c = existing
                        .remove(&id)
                        .ok_or(Invalid("Unknown or repeated topic"))?;
                    c.once = once;
                    c
                }
                Slot::Add(c) => {
                    if c.translations.is_some()
                        || !c.condition.is_empty()
                        || !c.effect.is_empty()
                        || c.logic.is_some()
                        || c.label.trim().is_empty()
                    {
                        return Err(Invalid("Use the choice editor for translations and rules"));
                    }
                    added.insert(c.target.clone());
                    *c
                }
            };
            hub.choices.push(c);
        }
        if !existing.is_empty() {
            return Err(Invalid("Include every existing topic"));
        }
        touched.insert(scene_id.clone());
        if replies.is_empty() {
            if group.is_some() {
                return Err(Invalid("Empty conversation group"));
            }
            return Ok(project);
        }
        let section = hub.section.clone();
        let mut answers = Vec::with_capacity(replies.len());
        let mut exit = None;
        for reply in replies {
            if !added.remove(&reply.id) || exit.is_some() {
                return Err(Invalid("Each reply needs its own topic before the exit"));
            }
            let mut scene = scene_insert::blank_scene(reply.title, String::new())?;
            scene.id = reply.id;
            let line = &mut scene.blocks[0];
            line.id = reply.block_id;
            line.text = reply.text;
            line.speaker = reply.speaker;
            if !line.speaker.is_empty() {
                line.kind = Kind::Dialogue
            }
            if let Some(back) = reply.back {
                if line.text.trim().is_empty() || back.label.trim().is_empty() {
                    return Err(Invalid("Provide reply text and a return label"));
                }
                let mut choice = scene_insert::continuation(back.id, scene_id.clone());
                choice.label = back.label;
                scene.choices.push(choice);
                scene.section = group
                    .as_ref()
                    .map(|g| g.title.clone())
                    .or_else(|| section.clone());
                answers.push(scene);
            } else {
                if !line.text.is_empty() || !line.speaker.is_empty() {
                    return Err(Invalid("Expected an empty exit scene"));
                }
                scene.section = section.clone();
                exit = Some(scene);
            }
        }
        if answers.is_empty() {
            return Err(Invalid("Expected at least one reply"));
        }
        if project.outline.is_some() || group.is_some() {
            let tree = project
                .outline
                .get_or_insert_with(|| legacy_outline(&project.scenes));
            let (items, position) = siblings(tree, &scene_id).ok_or(Corrupt)?;
            let node = |s: &Scene| OutlineItem::Scene { id: s.id.clone() };
            let mut insert: Vec<_> = answers.iter().map(node).collect();
            if let Some(Group { id, title }) = group {
                insert = vec![OutlineItem::Group {
                    id,
                    title,
                    kind: GroupKind::Conversation,
                    summary: String::new(),
                    children: insert,
                }];
            }
            insert.extend(exit.iter().map(node));
            items.splice(position..position, insert);
        }
        answers.extend(exit);
        project.scenes.splice(at + 1..at + 1, answers);
        Ok(project)
    }
}
