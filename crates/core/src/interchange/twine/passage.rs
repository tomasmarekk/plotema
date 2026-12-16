//! Static wiki links form choices. If an expression or a broken delimiter
//! can change the meaning of a passage, preserve the whole source as notes.
use super::{LIMIT, Passage};
use crate::{
    Error::Invalid,
    Result,
    interchange::paste,
    model::{MAX_LINES, check_name},
};
use regex::Regex;
use serde::Serialize;
use std::{collections::HashMap, sync::LazyLock};

#[derive(Serialize)]
pub(super) struct Link {
    label: String,
    pub target: String,
    pub to: Option<usize>,
}

#[derive(Serialize)]
pub(super) struct Line {
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cue: Option<String>,
}

static DYNAMIC: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(?i)(?:<<|>>|<%|%>|<!--|</?[a-z][^>]*>|\([\w-]+\s*:",
        r"|(?:^|[^\w])[$_][\pL_]|(?:^|\n)--(?:\n|$)|\{|/\*)"
    ))
    .unwrap()
});

fn link(raw: &str, names: &HashMap<String, usize>) -> Option<Link> {
    let raw = raw.trim();
    if raw.contains(['[', ']', '\n', '\\']) {
        return None;
    }
    let (label, target) = if let Some((a, b)) = raw.split_once("->") {
        (a, b)
    } else if let Some((a, b)) = raw.split_once("<-") {
        (b, a)
    } else if let Some((a, b)) = raw.split_once('|') {
        (a, b)
    } else {
        (raw, raw)
    };
    let (label, target) = (label.trim(), target.trim());
    if [label, target]
        .iter()
        .any(|s| check_name(s).is_err() || s.contains("->") || s.contains("<-") || s.contains('|'))
        || target.contains("://")
        || target.starts_with("//")
        || target.to_ascii_lowercase().starts_with("mailto:")
    {
        return None;
    }
    Some(Link {
        label: label.to_owned(),
        target: target.to_owned(),
        to: names.get(target).copied(),
    })
}

impl Passage {
    pub(super) fn analyze(
        &mut self,
        names: &HashMap<String, usize>,
        remaining: &mut usize,
    ) -> Result<()> {
        self.review = DYNAMIC.is_match(&self.body);
        if !self.review {
            for line in self.body.lines().map(str::trim).filter(|s| !s.is_empty()) {
                let mut rest = line;
                let mut clean = String::new();
                let mut embedded = false;
                let before = self.links.len();
                while let Some((prefix, after)) = rest.split_once("[[") {
                    let Some((raw, tail)) = after.split_once("]]") else {
                        self.review = true;
                        break;
                    };
                    let Some(link) = link(raw, names) else {
                        self.review = true;
                        break;
                    };
                    // Single brackets outside a link can be Harlowe hooks
                    // or Chapbook modifiers guarding a subsequent choice.
                    if prefix.contains(['[', ']'])
                        || prefix.ends_with('\\')
                        || tail.starts_with(']')
                    {
                        self.review = true;
                        break;
                    }
                    embedded |= !prefix.trim().is_empty();
                    clean.push_str(prefix);
                    clean.push_str(&link.label);
                    self.links.push(link);
                    if self.links.len() > MAX_LINES {
                        return Err(Invalid(LIMIT));
                    }
                    rest = tail;
                }
                if self.review || rest.contains(['[', ']']) {
                    self.review = true;
                    break;
                }
                if self.links.len() != before {
                    if !embedded && rest.is_empty() {
                        continue;
                    }
                    self.inline = true;
                }
                clean.push_str(rest);
                let cue = paste::speech(&clean).map(|(name, _)| name.to_string());
                self.lines.push(Line { text: clean, cue });
                if self.lines.len() > MAX_LINES {
                    return Err(Invalid(LIMIT));
                }
            }
        }
        if self.review {
            self.lines.clear();
            self.links.clear();
            self.inline = false;
        }
        *remaining = remaining
            .checked_sub(self.links.len() + self.lines.len())
            .ok_or(Invalid(LIMIT))?;
        Ok(())
    }
}

impl Link {
    pub(super) fn choice(&self, target: String) -> crate::model::Choice {
        crate::model::Choice {
            id: super::id(),
            label: self.label.clone(),
            target,
            condition: String::new(),
            effect: String::new(),
            once: false,
            prior: None,
            logic: None,
            translations: None,
        }
    }
}
