use super::{BAD, Passage, Story};
use crate::{Error::Invalid, Result};
use serde::Deserialize;
use std::{collections::BTreeMap, iter::Peekable, str::Chars};

#[derive(Deserialize, Default)]
struct Data {
    start: Option<String>,
    format: Option<String>,
    #[serde(default, rename = "tag-colors")]
    colors: BTreeMap<String, String>,
}

fn component(chars: &mut Peekable<Chars<'_>>, tags: bool) -> Result<String> {
    let mut out = String::new();
    while let Some(c) = chars.peek().copied() {
        match c {
            ']' if tags => break,
            '[' | '{' if !tags => break,
            ']' | '[' | '{' | '}' => return Err(Invalid(BAD)),
            '\\' => {
                chars.next();
                out.push(chars.next().ok_or(Invalid(BAD))?);
            }
            _ => out.push(chars.next().unwrap()),
        }
    }
    Ok(out.trim().to_string())
}

fn header(s: &str) -> Result<Passage> {
    let mut chars = s.trim().chars().peekable();
    let name = component(&mut chars, false)?;
    let mut p = Passage {
        name,
        ..Default::default()
    };
    if chars.next_if_eq(&'[').is_some() {
        p.tags = component(&mut chars, true)?
            .split_whitespace()
            .map(str::to_owned)
            .collect();
        chars.next_if_eq(&']').ok_or(Invalid(BAD))?;
    }
    let rest = chars.collect::<String>();
    let rest = rest.trim();
    if !rest.is_empty() {
        if !rest.starts_with('{') {
            return Err(Invalid(BAD));
        }
        match serde_json::from_str::<serde_json::Value>(rest) {
            Ok(v) => {
                if let Some(pos) = v.get("position") {
                    p.place(pos.as_str().unwrap_or_default());
                }
            }
            Err(_) => p.bad_metadata = true,
        }
    }
    Ok(p)
}

pub(super) fn parse(text: &str) -> Result<Story> {
    let mut story = Story::default();
    let mut title = false;
    let mut metadata = false;
    let mut next: Option<Passage> = None;
    let mut finish = |mut p: Passage| -> Result<()> {
        p.body.truncate(p.body.trim_end().len());
        match p.name.as_str() {
            "StoryTitle" if !title => {
                story.title = p.body.trim().to_owned();
                title = true;
            }
            "StoryData" if !metadata => {
                metadata = true;
                match serde_json::from_str::<Data>(&p.body) {
                    Ok(data) => {
                        story.start = data.start;
                        story.format = data.format.unwrap_or_default();
                        story.colors = data.colors;
                    }
                    Err(_) => story.bad_metadata = true,
                }
            }
            "StoryTitle" | "StoryData" => return Err(Invalid(BAD)),
            _ => story.add(p)?,
        }
        Ok(())
    };
    for line in text.lines() {
        if let Some(s) = line.strip_prefix("::") {
            if let Some(p) = next.take() {
                finish(p)?
            }
            next = Some(header(s)?);
        } else if let Some(p) = next.as_mut() {
            p.body.push_str(line);
            p.body.push('\n');
        } else if !line.trim().is_empty() {
            return Err(Invalid(BAD));
        }
    }
    finish(next.ok_or(Invalid(BAD))?)?;
    Ok(story)
}
