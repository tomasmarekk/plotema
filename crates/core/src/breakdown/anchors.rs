//! Resolve against stable IDs without modifying the saved selection. Script
//! order and the actual parent of a paragraph come from the current revision.
use super::{Project, Tag};
use crate::model::Scene;
use serde::Serialize;
use std::collections::HashMap;

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum State {
    Scene,
    Exact,
    Shifted,
    Ambiguous,
    Changed,
    Missing,
    Unchecked,
}

impl State {
    pub fn label(self) -> &'static str {
        match self {
            Self::Scene => "scene",
            Self::Exact => "exact",
            Self::Shifted => "shifted",
            Self::Ambiguous => "ambiguous",
            Self::Changed => "changed",
            Self::Missing => "missing",
            Self::Unchecked => "unchecked",
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Row<'a> {
    id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scene_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<usize>,
    pub state: State,
    pub omitted: bool,
    #[serde(skip)]
    pub tag: &'a Tag,
    #[serde(skip)]
    pub scene: Option<usize>,
    #[serde(skip)]
    pub block: Option<usize>,
}

impl<'a> Row<'a> {
    fn new(tag: &'a Tag, scene: Option<usize>, scenes: &'a [Scene]) -> Self {
        Row {
            id: &tag.id,
            scene_id: scene.map(|i| scenes[i].id.as_str()),
            start: None,
            state: if scene.is_some() && tag.anchor.block_id.is_none() {
                State::Scene
            } else {
                State::Missing
            },
            omitted: scene.is_some_and(|i| scenes[i].omitted),
            tag,
            scene,
            block: None,
        }
    }
}

// Most anchors resolve in a single forward pass over the paragraph. Only
// drifted, distinct selections need another scan. Budget their total input.
const RESCAN_BYTES: usize = 96 * 1024 * 1024;

fn relocate(text: &str, quote: &str, remaining: &mut usize) -> (State, Option<usize>) {
    if quote.len() > text.len() {
        return (State::Changed, None);
    }
    let Some(left) = remaining.checked_sub(text.len()) else {
        return (State::Unchecked, None);
    };
    *remaining = left;
    let Some(index) = text.find(quote) else {
        return (State::Changed, None);
    };
    // Two occurrences can overlap, e.g. "aba" within "ababa".
    let next = index + quote.chars().next().unwrap().len_utf8();
    if text[next..].contains(quote) {
        (State::Ambiguous, None)
    } else {
        (State::Shifted, Some(text[..index].encode_utf16().count()))
    }
}

pub(super) fn resolve(p: &Project, select: impl Fn(&Tag) -> bool) -> Vec<Row<'_>> {
    let scenes: HashMap<_, _> = p
        .scenes
        .iter()
        .enumerate()
        .map(|(i, s)| (&s.id, i))
        .collect();
    let mut paragraphs: HashMap<_, Vec<usize>> = HashMap::new();
    let mut rows = Vec::new();
    for tag in p.breakdown.iter().flatten().filter(|t| select(t)) {
        if let Some(id) = &tag.anchor.block_id {
            paragraphs.entry(id).or_default().push(rows.len());
        }
        rows.push(Row::new(
            tag,
            scenes.get(&tag.anchor.scene_id).copied(),
            &p.scenes,
        ));
    }
    let mut remaining = RESCAN_BYTES;
    for (i, scene) in p.scenes.iter().enumerate() {
        for (j, block) in scene.blocks.iter().enumerate() {
            let Some(indices) = paragraphs.get_mut(&block.id) else {
                continue;
            };
            indices.sort_by_key(|&k| rows[k].tag.anchor.start);
            let mut relocated = HashMap::new();
            let text = &block.text;
            let (mut offset, mut byte) = (0, 0);
            for &k in indices.iter() {
                let row = &mut rows[k];
                row.scene_id = Some(&scene.id);
                row.scene = Some(i);
                row.block = Some(j);
                row.omitted = scene.omitted;
                let anchor = &row.tag.anchor;
                let start = anchor.start.unwrap();
                let quote = anchor.quote.as_deref().unwrap();
                while offset < start && byte < text.len() {
                    let ch = text[byte..].chars().next().unwrap();
                    offset += ch.len_utf16();
                    byte += ch.len_utf8();
                }
                (row.state, row.start) = if offset == start && text[byte..].starts_with(quote) {
                    (State::Exact, Some(start))
                } else {
                    *relocated
                        .entry(quote)
                        .or_insert_with(|| relocate(text, quote, &mut remaining))
                };
            }
        }
    }
    rows
}
