//! Presentation metadata is part of the revision, never part of the story
//! graph. Omission changes the printed script without destroying scene data.
use crate::{
    Error::Invalid,
    Result,
    model::{Block, Kind, Project, Scene},
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct TitlePage {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub credit: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub authors: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub source: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub draft_date: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub contact: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub notes: String,
}

// A played path is ordered by visit, independently of manuscript position.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Visit {
    pub position: usize,
    pub scene_id: String,
}

impl Visit {
    // Missing selects a manuscript range. Explicit null must never do so.
    pub(crate) fn list<'de, D: serde::Deserializer<'de>>(
        input: D,
    ) -> std::result::Result<Option<Vec<Self>>, D::Error> {
        Vec::deserialize(input).map(Some)
    }
}

impl TitlePage {
    pub(crate) fn fields(&self) -> [(&'static str, &str); 6] {
        [
            ("Credit", &self.credit),
            ("Authors", &self.authors),
            ("Source", &self.source),
            ("Draft Date", &self.draft_date),
            ("Contact", &self.contact),
            ("Notes", &self.notes),
        ]
    }

    pub(crate) fn field_mut(&mut self, name: &str) -> Option<&mut String> {
        match name.trim().to_ascii_lowercase().as_str() {
            "credit" => Some(&mut self.credit),
            "author" | "authors" => Some(&mut self.authors),
            "source" => Some(&mut self.source),
            "draft date" | "draftdate" => Some(&mut self.draft_date),
            "contact" => Some(&mut self.contact),
            "notes" => Some(&mut self.notes),
            _ => None,
        }
    }
}

pub(crate) fn valid_number(number: &str) -> bool {
    number.len() <= 16
        && number
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        && number
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}

impl Project {
    pub(crate) fn validate_screenplay(&self) -> Result<()> {
        if let Some(page) = &self.title_page {
            for (_, value) in page.fields() {
                if value.chars().count() > 512
                    || value
                        .chars()
                        .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
                {
                    return Err(Invalid(
                        "Title page fields allow up to 512 characters with tabs and line breaks",
                    ));
                }
            }
        }
        let mut seen = HashSet::new();
        for scene in &self.scenes {
            if let Some(number) = &scene.production_number {
                if !valid_number(number) {
                    return Err(Invalid(
                        "Scene numbers must start with an ASCII letter or digit and use 1 to 16 letters, digits, dots, underscores or hyphens",
                    ));
                }
                if !seen.insert(number.to_ascii_lowercase()) {
                    return Err(Invalid(
                        "Duplicate production number. Scene numbers must be unique regardless of case",
                    ));
                }
            } else if scene.omitted {
                return Err(Invalid("An omitted scene requires a production number"));
            }
        }
        Ok(())
    }
}

/// Older projects may have a Fountain number stored directly in the heading.
pub(crate) fn heading(scene: &Scene, renumber: bool) -> &str {
    if scene.omitted {
        return "OMITTED";
    }
    let value = if scene.heading.trim().is_empty() {
        &scene.title
    } else {
        &scene.heading
    };
    if renumber
        && let Some((title, number)) = value
            .trim_end()
            .strip_suffix('#')
            .and_then(|s| s.rsplit_once(" #"))
        && !title.trim().is_empty()
        && !number.is_empty()
        && number
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '-' | '.' | '_'))
    {
        return title.trim_end();
    }
    value
}

pub(crate) fn parenthetical(text: &str) -> String {
    if text.starts_with('(') && text.ends_with(')') {
        text.into()
    } else {
        format!("({text})")
    }
}

/// These extensions describe the delivery, not a second cast member.
pub(crate) fn cue_parts(name: &str) -> (&str, Option<&str>) {
    let name = name.trim();
    let mut actor = name;
    while let Some((prefix, suffix)) = actor.rsplit_once('(') {
        if name.len() - prefix.len() > 128 {
            break;
        }
        let extension = suffix
            .replace([' ', '.', '\'', '’'], "")
            .to_ascii_uppercase();
        if prefix.is_empty()
            || suffix.chars().any(char::is_control)
            || !matches!(
                extension.as_str(),
                "VO)"
                    | "OS)"
                    | "OC)"
                    | "OFF)"
                    | "CONT)"
                    | "CONTD)"
                    | "CONTINUED)"
                    | "ONPHONE)"
                    | "ONRADIO)"
                    | "PRE-LAP)"
                    | "PRELAP)"
                    | "VOICE-OVER)"
                    | "VOICEOVER)"
                    | "OFF-SCREEN)"
                    | "OFFSCREEN)"
                    | "OFF-CAMERA)"
                    | "OFFCAMERA)"
                    | "FILTERED)"
            )
        {
            break;
        }
        let prefix = prefix.trim_end();
        if prefix.is_empty() || name[prefix.len()..].chars().any(char::is_control) {
            break;
        }
        actor = prefix;
    }
    (
        actor,
        (actor != name).then(|| name[actor.len()..].trim_start()),
    )
}

pub(crate) fn valid_extension(value: &str) -> bool {
    value.len() <= 128 && cue_parts(&format!("A {value}")).1 == Some(value)
}

pub(crate) fn cue_label<'a>(name: &'a str, extension: Option<&str>) -> std::borrow::Cow<'a, str> {
    match extension {
        Some(suffix) if !name.is_empty() => format!("{name} {suffix}").into(),
        _ => name.into(),
    }
}

/// One speaker's uninterrupted paragraphs, or a single non-speech block.
/// The first dialogue on the right remembers the last dialogue on the left.
/// Cutting one side makes the reference dormant until those same lines meet
/// again. Never promote the next speaker to replace a missing partner.
pub(crate) struct Speech<'a> {
    pub(crate) range: std::ops::Range<usize>,
    pub(crate) speaker: &'a str,
    pub(crate) extension: Option<&'a str>,
    pub(crate) first: Option<usize>,
    pub(crate) last: Option<usize>,
    pub(crate) right: bool,
}

pub(crate) fn cues(blocks: &[Block]) -> Vec<Option<&str>> {
    let mut ids = vec![None; blocks.len()];
    let mut next = None;
    for (i, b) in blocks.iter().enumerate().rev() {
        next = match b.kind {
            Kind::Parenthetical if b.speaker.is_empty() => next.or(Some("")),
            Kind::Dialogue | Kind::Parenthetical => Some(b.speaker.as_str()),
            _ => None,
        };
        ids[i] = next;
    }
    ids
}

/// Directions follow the next dialogue within the same speaker's turn.
/// A trailing direction stays with the last words in that turn.
pub(crate) fn cue_extensions<'a>(
    blocks: &'a [Block],
    ids: &[Option<&str>],
) -> Vec<Option<&'a str>> {
    let mut extensions = vec![None; blocks.len()];
    let mut start = 0;
    for (i, block) in blocks.iter().enumerate() {
        if i == 0 || ids[i] != ids[i - 1] {
            start = i;
        }
        if block.kind == Kind::Dialogue {
            extensions[start..=i].fill(block.cue_extension.as_deref());
            start = i + 1;
        } else if i > 0 && ids[i] == ids[i - 1] {
            extensions[i] = extensions[i - 1];
        }
    }
    extensions
}

pub(crate) fn runs(scene: &Scene) -> Vec<Speech<'_>> {
    runs_in(&scene.blocks)
}

pub(crate) fn runs_in(blocks: &[Block]) -> Vec<Speech<'_>> {
    let ids = cues(blocks);
    let extensions = cue_extensions(blocks, &ids);
    let mut result: Vec<Speech<'_>> = Vec::new();
    let mut i = 0;
    let mut can_start = false;
    while i < blocks.len() {
        let start = i;
        i += 1;
        if ids[start].is_some() {
            while i < blocks.len() && ids[i] == ids[start] && extensions[i] == extensions[start] {
                i += 1;
            }
        }
        let speaker = ids[start].unwrap_or_default();
        let mut dialogue = (start..i).filter(|&j| blocks[j].kind == Kind::Dialogue);
        let first = dialogue.next();
        let last = dialogue.next_back().or(first);
        let eligible = !speaker.is_empty()
            && blocks[start..i]
                .iter()
                .any(|b| b.kind == Kind::Dialogue && !b.text.trim().is_empty())
            && !blocks[start + 1..i].iter().any(|b| b.page_break_before);
        let right = can_start
            && eligible
            && !blocks[start].page_break_before
            && result
                .last()
                .filter(|r| r.speaker != speaker)
                .and_then(|r| r.last)
                .is_some_and(|left| {
                    first.and_then(|j| blocks[j].dual_with.as_ref()) == Some(&blocks[left].id)
                });
        can_start = eligible && !right;
        result.push(Speech {
            range: start..i,
            speaker,
            extension: extensions[start],
            first,
            last,
            right,
        });
    }
    result
}

// Keep both columns in line history even though only one stores the anchor.
// Most scenes have no pairs and need no per-paragraph allocation.
pub(crate) fn partners(scene: &Scene) -> Vec<Option<&str>> {
    if !scene.blocks.iter().any(|b| b.dual_with.is_some()) {
        return Vec::new();
    }
    let mut partners = vec![None; scene.blocks.len()];
    for pair in runs(scene).windows(2).filter(|p| p[1].right) {
        let (left, right) = (&pair[0], &pair[1]);
        debug_assert_ne!(left.speaker, right.speaker);
        if let (Some(a), Some(b)) = (left.last, right.first) {
            partners[left.range.clone()].fill(Some(scene.blocks[b].id.as_str()));
            partners[right.range.clone()].fill(Some(scene.blocks[a].id.as_str()));
        }
    }
    partners
}
