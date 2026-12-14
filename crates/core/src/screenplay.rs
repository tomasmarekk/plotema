//! Presentation metadata is part of the revision, never part of the story
//! graph. Omission changes the printed script without destroying scene data.
use crate::{
    Error::Invalid,
    Result,
    model::{Kind, Project, Scene},
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Default, Deserialize, Serialize)]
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
                if number.len() > 16
                    || !number
                        .as_bytes()
                        .first()
                        .is_some_and(u8::is_ascii_alphanumeric)
                    || !number
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
                {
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

pub(crate) fn cue(scene: &Scene, index: usize) -> &str {
    let block = &scene.blocks[index];
    if block.kind == Kind::Parenthetical
        && block.speaker.is_empty()
        && let Some(next) = scene
            .blocks
            .get(index + 1)
            .filter(|b| b.kind == Kind::Dialogue)
    {
        return &next.speaker;
    }
    &block.speaker
}

pub(crate) fn parenthetical(text: &str) -> String {
    if text.starts_with('(') && text.ends_with(')') {
        text.into()
    } else {
        format!("({text})")
    }
}
