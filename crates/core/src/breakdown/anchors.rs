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

struct Hit {
    scene: usize,
    block: usize,
    start: Option<usize>,
    state: State,
}

#[derive(Default)]
pub(crate) struct Hits(HashMap<String, Hit>);

// Full and paged documents share the same relocation budget and UTF-16
// offsets. Only retain the resolved coordinates when a scene is released.
pub(crate) struct Scanner<'a> {
    paragraphs: HashMap<&'a str, Vec<&'a Tag>>,
    pub(crate) hits: Hits,
    remaining: usize,
}

impl<'a> Scanner<'a> {
    pub(crate) fn new(tags: impl Iterator<Item = &'a Tag>) -> Self {
        let mut paragraphs: HashMap<&str, Vec<_>> = HashMap::new();
        for tag in tags {
            if let Some(id) = tag.anchor.block_id.as_deref() {
                paragraphs.entry(id).or_default().push(tag);
            }
        }
        Self {
            paragraphs,
            hits: Hits::default(),
            remaining: RESCAN_BYTES,
        }
    }

    pub(crate) fn blocks(&self) -> impl Iterator<Item = &str> {
        self.paragraphs.keys().copied()
    }

    pub(crate) fn observe(&mut self, i: usize, scene: &Scene) {
        for (j, block) in scene.blocks.iter().enumerate() {
            let Some(tags) = self.paragraphs.get_mut(block.id.as_str()) else {
                continue;
            };
            tags.sort_by_key(|tag| tag.anchor.start);
            let mut relocated = HashMap::new();
            let text = &block.text;
            let (mut offset, mut byte) = (0, 0);
            for tag in tags.iter() {
                let anchor = &tag.anchor;
                let start = anchor.start.unwrap();
                let quote = anchor.quote.as_deref().unwrap();
                while offset < start && byte < text.len() {
                    let ch = text[byte..].chars().next().unwrap();
                    offset += ch.len_utf16();
                    byte += ch.len_utf8();
                }
                let (state, start) = if offset == start && text[byte..].starts_with(quote) {
                    (State::Exact, Some(start))
                } else {
                    *relocated
                        .entry(quote)
                        .or_insert_with(|| relocate(text, quote, &mut self.remaining))
                };
                self.hits.0.insert(
                    tag.id.clone(),
                    Hit {
                        scene: i,
                        block: j,
                        start,
                        state,
                    },
                );
            }
        }
    }
}

impl Hits {
    pub(crate) fn exact(&self, id: &str, scene: usize) -> bool {
        self.0
            .get(id)
            .is_some_and(|hit| hit.scene == scene && hit.state == State::Exact)
    }
}

pub(super) fn resolve<'a>(
    p: &'a Project,
    select: impl Fn(&Tag) -> bool,
    scanned: Option<&Hits>,
) -> Vec<Row<'a>> {
    let scenes: HashMap<_, _> = p
        .scenes
        .iter()
        .enumerate()
        .map(|(i, s)| (&s.id, i))
        .collect();
    let tags = || p.breakdown.iter().flatten().filter(|t| select(t));
    let full;
    let hits = match scanned {
        Some(hits) => hits,
        None => {
            let mut scanner = Scanner::new(tags());
            for (i, scene) in p.scenes.iter().enumerate() {
                scanner.observe(i, scene);
            }
            full = scanner.hits;
            &full
        }
    };
    tags()
        .map(|tag| {
            let hit = hits.0.get(&tag.id);
            let scene = hit
                .map(|h| h.scene)
                .or_else(|| scenes.get(&tag.anchor.scene_id).copied());
            let mut row = Row::new(tag, scene, &p.scenes);
            if let Some(hit) = hit {
                row.block = Some(hit.block);
                row.state = hit.state;
                row.start = hit.start;
            }
            row
        })
        .collect()
}
