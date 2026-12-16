//! Compare exported script wording with the active draft, including speaking cues,
//! directions and approval consequences shared by both review formats.
use crate::{
    Error::Invalid,
    Result,
    model::{Block, Kind, Scene},
};
use serde::Serialize;
use std::{borrow::Cow, collections::HashMap};

pub(crate) fn hex(digest: &[u8]) -> String {
    use std::fmt::Write;
    let mut result = String::with_capacity(digest.len() * 2);
    for b in digest {
        write!(&mut result, "{b:02x}").unwrap();
    }
    result
}

pub(crate) fn normalize(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

#[derive(Serialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub(crate) enum State {
    Ready,
    Conflict,
    Context,
    Missing,
    Gone,
    Empty,
    Unsupported,
    Already,
}

pub(crate) type Changes = Vec<(&'static str, String, String)>;

// Intern the potentially large heading once per scene. A script can have
// thousands of edited lines under a single unchanged heading.
#[derive(Clone, Copy)]
pub(crate) struct Context<'a> {
    pub(crate) scene: &'a Scene,
    pub(crate) index: usize,
    heading: usize,
    speaker: &'a str,
}

pub(crate) fn contexts<'a>(
    scene: &'a Scene,
    headings: &mut HashMap<&'a str, usize>,
) -> impl Iterator<Item = Context<'a>> + use<'a> {
    let next = headings.len();
    let heading = *headings.entry(&scene.heading).or_insert(next);
    crate::screenplay::cues(&scene.blocks)
        .into_iter()
        .enumerate()
        .map(move |(index, cue)| Context {
            scene,
            index,
            heading,
            // Leading parentheticals may inherit the following speaker.
            speaker: cue.unwrap_or(&scene.blocks[index].speaker),
        })
}

impl Context<'_> {
    fn parenthetical(&self) -> Cow<'_, str> {
        let before = &self.scene.blocks[..self.index];
        let Some(last) = before.last().filter(|b| b.kind == Kind::Parenthetical) else {
            return Cow::Borrowed("");
        };
        // Only a dialogue consumes the full chain of adjacent directions.
        // Other paragraphs retain the immediate cue check. This also keeps
        // a long sequence of edited parentheticals linear.
        if self.scene.blocks[self.index].kind != Kind::Dialogue {
            return Cow::Borrowed(last.text.trim());
        }
        let count = before
            .iter()
            .rev()
            .take_while(|b| b.kind == Kind::Parenthetical)
            .count();
        if count == 1 {
            return Cow::Borrowed(last.text.trim());
        }
        let parts = before[before.len() - count..]
            .iter()
            .map(|b| b.text.trim())
            .collect::<Vec<_>>();
        Cow::Owned(parts.join("\n"))
    }
}

fn kind_name(kind: Kind) -> &'static str {
    match kind {
        Kind::Action => "action",
        Kind::Dialogue => "dialogue",
        Kind::Parenthetical => "parenthetical",
        Kind::Transition => "transition",
    }
}

pub(crate) fn changes(
    old: Context<'_>,
    new: Context<'_>,
    old_cast: &HashMap<String, String>,
    new_cast: &HashMap<String, String>,
    budget: &mut crate::Budget,
) -> Result<Changes> {
    let mut differences = Vec::new();
    let mut add = |key: &'static str, before: &str, after: &str| -> Result<()> {
        // A single changed heading or name can repeat in thousands of rows.
        // Charge its escaped representation before making any copies.
        serde_json::to_writer(&mut *budget, &(key, before, after))
            .map_err(|_| Invalid("Review context exceeds preview limit"))?;
        differences.push((key, before.to_owned(), after.to_owned()));
        Ok(())
    };
    if old.heading != new.heading {
        add("heading", &old.scene.heading, &new.scene.heading)?;
    }
    let (a, b) = (old.parenthetical(), new.parenthetical());
    if a != b {
        add("parenthetical", &a, &b)?;
    }
    let before = &old.scene.blocks[old.index];
    let after = &new.scene.blocks[new.index];
    fn fields(b: &Block) -> (&str, &str) {
        let m = b.meta.as_ref();
        (
            m.and_then(|m| m.listener.as_deref()).unwrap_or_default(),
            m.and_then(|m| m.direction.as_deref()).unwrap_or_default(),
        )
    }
    let ((a, old_direction), (b, new_direction)) = (fields(before), fields(after));
    let person = |a: &str, b: &str| {
        (
            old_cast.get(a).map_or("", String::as_str),
            new_cast.get(b).map_or("", String::as_str),
        )
    };
    let (from, to) = person(a, b);
    if a != b || from != to {
        add("listener", from, to)?;
    }
    if old_direction != new_direction || before.cue_extension != after.cue_extension {
        let delivery = |b: &Block, direction: &str| {
            [b.cue_extension.as_deref().unwrap_or_default(), direction]
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(" · ")
        };
        add(
            "direction",
            &delivery(before, old_direction),
            &delivery(after, new_direction),
        )?;
    }
    let (from, to) = person(old.speaker, new.speaker);
    if old.speaker != new.speaker || before.speaker != after.speaker || from != to {
        add("speaker", from, to)?;
    }
    if old.scene.id != new.scene.id || old.scene.title != new.scene.title {
        add("scene", &old.scene.title, &new.scene.title)?;
    }
    if before.kind != after.kind {
        add("kind", kind_name(before.kind), kind_name(after.kind))?;
    }
    Ok(differences)
}

pub(crate) fn approvals(scene: &Scene, i: usize) -> bool {
    let mut b = scene.blocks[i].clone();
    crate::merge::approvals::invalidate_words(&mut b, scene.status)
}
