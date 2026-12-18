//! Chapter context for manuscript review copies. A chapter owns all scenes
//! below it, including scenes grouped into sequences and working folders.
use super::{Changes, Layout};
use crate::{
    Budget,
    Error::Invalid,
    Result,
    model::{GroupKind, OutlineItem, Project},
};
use std::collections::HashMap;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Chapter<'a> {
    // A title can repeat across different chapters. Legacy section runs
    // have no group ID, so the first scene in each run identifies it.
    pub id: &'a str,
    pub title: &'a str,
}

pub(super) type Chapters<'a> = HashMap<&'a str, Chapter<'a>>;

fn walk<'a>(items: &'a [OutlineItem], parent: Option<Chapter<'a>>, out: &mut Chapters<'a>) {
    for item in items {
        match item {
            OutlineItem::Scene { id } => {
                if let Some(chapter) = parent {
                    out.insert(id, chapter);
                }
            }
            OutlineItem::Group {
                id,
                title,
                kind,
                children,
                ..
            } => {
                let chapter = parent.or_else(|| {
                    matches!(kind, GroupKind::Chapter).then_some(Chapter { id, title })
                });
                walk(children, chapter, out);
            }
        }
    }
}

pub(super) fn index(layout: Layout, project: &Project) -> Chapters<'_> {
    let mut out = Chapters::new();
    if layout == Layout::Screenplay {
        return out;
    }
    if let Some(items) = &project.outline {
        walk(items, None, &mut out);
    } else {
        let mut run: Option<Chapter<'_>> = None;
        for scene in &project.scenes {
            let title = scene.section.as_deref().unwrap_or_default().trim();
            if title.is_empty() {
                run = None;
            } else {
                let chapter = run.filter(|c| c.title == title).unwrap_or(Chapter {
                    id: &scene.id,
                    title,
                });
                run = Some(chapter);
                out.insert(&scene.id, chapter);
            }
        }
    }
    out
}

pub(super) fn compare(
    old: Option<&Chapter<'_>>,
    new: Option<&Chapter<'_>>,
    changes: &mut Changes,
    budget: &mut Budget,
) -> Result<()> {
    if old != new {
        let before = old.map_or("", |c| c.title);
        let after = new.map_or("", |c| c.title);
        serde_json::to_writer(budget, &("chapter", before, after))
            .map_err(|_| Invalid("Review context exceeds preview limit"))?;
        changes.push(("chapter", before.to_owned(), after.to_owned()));
    }
    Ok(())
}
