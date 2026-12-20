//! Card plans describe placements, never replacement scenes or group metadata.
//! Apply and export resolve the same order against the saved project.
mod plans;

use crate::{
    Caller,
    Error::{Conflict, Invalid},
    Result, Store, card_report,
    model::{GroupKind, OutlineItem, Project, Scene},
    parse,
    storage::Commit,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

pub(super) use plans::init;

pub(crate) type Order = Vec<Item>;

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Item {
    Scene { id: String },
    Group { id: String, children: Order },
}

const GROUPS: &str = "Keep all outline groups in their original order and parent groups";
const SCENES: &str = "Include each scene exactly once in the card order";

// Match outlineTree in the editor. Each consecutive run of a section has its
// own identity even when a later section has the same title.
pub(crate) fn legacy_outline(scenes: &[Scene]) -> Vec<OutlineItem> {
    let mut tree = Vec::new();
    for (index, scene) in scenes.iter().enumerate() {
        let item = OutlineItem::Scene {
            id: scene.id.clone(),
        };
        let section = scene
            .section
            .as_deref()
            .unwrap_or_default()
            .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
        if section.is_empty() {
            tree.push(item);
        } else if let Some(OutlineItem::Group {
            title, children, ..
        }) = tree.last_mut()
            && title == section
        {
            children.push(item);
        } else {
            tree.push(OutlineItem::Group {
                id: format!("section-{index}"),
                title: section.into(),
                kind: GroupKind::Chapter,
                summary: String::new(),
                children: vec![item],
            });
        }
    }
    tree
}

fn identical(tree: &[OutlineItem], order: &[Item]) -> bool {
    tree.len() == order.len()
        && tree
            .iter()
            .zip(order)
            .all(|(original, item)| match (original, item) {
                (OutlineItem::Scene { id }, Item::Scene { id: next }) => id == next,
                (
                    OutlineItem::Group { id, children, .. },
                    Item::Group {
                        id: next,
                        children: nested,
                    },
                ) => id == next && identical(children, nested),
                _ => false,
            })
}

fn place(
    original: Vec<OutlineItem>,
    order: &[Item],
    section: Option<&str>,
    remaining: &mut HashMap<String, Scene>,
    scenes: &mut Vec<Scene>,
) -> Result<Vec<OutlineItem>> {
    // Consume only the groups from the current parent in their original
    // sequence. Scenes can arrive from any level, including the root.
    let mut groups = original
        .into_iter()
        .filter(|item| matches!(item, OutlineItem::Group { .. }));
    let mut tree = Vec::with_capacity(order.len());
    for item in order {
        match item {
            Item::Scene { id } => {
                let mut scene = remaining.remove(id).ok_or(Invalid(SCENES))?;
                scene.section = section.map(str::to_owned);
                scenes.push(scene);
                tree.push(OutlineItem::Scene { id: id.clone() });
            }
            Item::Group { id, children } => {
                let Some(OutlineItem::Group {
                    id: known,
                    title,
                    kind,
                    summary,
                    children: previous,
                }) = groups.next()
                else {
                    return Err(Invalid(GROUPS));
                };
                if *id != known {
                    return Err(Invalid(GROUPS));
                }
                let nested = place(previous, children, Some(&title), remaining, scenes)?;
                tree.push(OutlineItem::Group {
                    id: known,
                    title,
                    kind,
                    summary,
                    children: nested,
                });
            }
        }
    }
    if groups.next().is_some() {
        return Err(Invalid(GROUPS));
    }
    Ok(tree)
}

fn arrange(mut project: Project, order: &[Item], paged: bool) -> Result<Project> {
    let implicit = project.outline.is_none();
    let tree = project
        .outline
        .take()
        .unwrap_or_else(|| legacy_outline(&project.scenes));
    if identical(&tree, order) {
        // Opening an old script and accepting the current order must not
        // materialize its implicit groups or create a synthetic revision.
        if !implicit {
            project.outline = Some(tree);
        }
        return Ok(project);
    }
    let entry = project.scenes[0].id.clone();
    let mut remaining = project
        .scenes
        .drain(..)
        .map(|s| (s.id.clone(), s))
        .collect();
    project.outline = Some(place(
        tree,
        order,
        None,
        &mut remaining,
        &mut project.scenes,
    )?);
    if !remaining.is_empty() {
        return Err(Invalid(SCENES));
    }
    if project.start_scene_id.is_none() && project.scenes[0].id != entry {
        project.start_scene_id = Some(entry);
    }
    if paged {
        project.validate_paged()?;
    } else {
        project.validate()?;
    }
    Ok(project)
}

pub(crate) fn arranged(project: Project, order: Order, paged: bool) -> Result<Project> {
    arrange(project, &order, paged)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Apply {
    order: Order,
}

pub(super) fn handles(action: &str) -> bool {
    matches!(
        action,
        "cardStats"
            | "cardReport"
            | "cardApply"
            | "cardPlanList"
            | "cardPlanSave"
            | "cardPlanGet"
            | "cardPlanDelete"
    )
}

impl Store {
    pub(super) fn cards(
        &self,
        action: &str,
        mut payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let fields = payload
            .as_object_mut()
            .ok_or(Invalid("Expected a card request"))?;
        let Some(Value::String(id)) = fields.remove("id") else {
            return Err(Invalid("Missing project ID"));
        };
        if matches!(action, "cardPlanList" | "cardPlanGet" | "cardPlanDelete") {
            return plans::access(&self.0, &id, caller, action, payload);
        }
        let revision = fields
            .remove("revision")
            .and_then(|v| v.as_i64())
            .ok_or(Invalid("Expected a project revision"))?;
        let mut project = self.library_snapshot(&id, None)?;
        let paged = project.scenes.is_empty();
        if paged {
            // The verification projection excludes translations. It can supply
            // statistics and check a plan but must never go through Full save.
            if project.revision != revision || action == "cardApply" {
                return Err(Conflict);
            }
            project = self.inspect_head(&id, revision)?;
        }
        if project.revision != revision {
            return Err(Conflict);
        }
        match action {
            "cardApply" => {
                let Apply { order } = parse(payload)?;
                self.write(arranged(project, order, false)?, Commit::Save, caller)
            }
            "cardPlanSave" => plans::save(&self.0, project, caller, parse(payload)?, paged),
            "cardStats" if fields.is_empty() => card_report::stats(&project),
            "cardReport" => card_report::report(project, parse(payload)?, paged),
            _ => Err(Invalid("Invalid card request")),
        }
    }
}
