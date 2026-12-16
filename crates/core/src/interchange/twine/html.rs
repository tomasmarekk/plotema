//! Consume only the story data tokens. Neither a browser nor a DOM sees
//! the publisher's scripts, resources, styles or passage markup.
use super::{BAD, LIMIT, Passage, Story};
use crate::{Error::Invalid, Result};
use html5ever::tokenizer::{
    BufferQueue, CharacterTokens, EndTag, StartTag, Tag, TagToken, Token, TokenSink,
    TokenSinkResult::{self, Continue, RawData},
    Tokenizer,
    states::RawKind,
};
use std::{cell::RefCell, collections::HashSet};

#[derive(Default)]
struct Archive {
    stories: Vec<Story>,
    current: Option<Story>,
    pending: Option<Passage>,
    ids: HashSet<String>,
    start: Option<String>,
    count: usize,
    error: Option<&'static str>,
    support: Option<bool>,
}

fn attr<'a>(tag: &'a Tag, key: &str) -> &'a str {
    tag.attrs
        .iter()
        .find(|a| &*a.name.local == key)
        .map_or("", |a| a.value.as_ref())
}

impl Archive {
    fn token(&mut self, token: Token) -> Result<TokenSinkResult<()>> {
        let tag = match token {
            CharacterTokens(data) => {
                if let Some(p) = &mut self.pending {
                    p.body.push_str(&data);
                } else if self.support.is_some()
                    && !data.trim().is_empty()
                    && let Some(story) = &mut self.current
                {
                    if self.support.take() == Some(true) {
                        story.scripts += 1
                    } else {
                        story.styles += 1
                    }
                }
                return Ok(Continue);
            }
            TagToken(tag) => tag,
            _ => return Ok(Continue),
        };
        let name: &str = tag.name.as_ref();
        if self.pending.is_some() && !(tag.kind == EndTag && name == "tw-passagedata") {
            return Err(Invalid(BAD));
        }
        match (tag.kind, name) {
            (StartTag, "script" | "style") => {
                self.support = Some(name == "script");
                return Ok(RawData(if name == "script" {
                    RawKind::ScriptData
                } else {
                    RawKind::Rawtext
                }));
            }
            (EndTag, "script" | "style") => self.support = None,
            (StartTag, "title" | "textarea") => return Ok(RawData(RawKind::Rcdata)),
            (StartTag, "iframe" | "xmp" | "noembed" | "noframes") => {
                return Ok(RawData(RawKind::Rawtext));
            }
            (StartTag, "tw-storydata") => {
                if self.current.is_some() || tag.self_closing {
                    return Err(Invalid(BAD));
                }
                if self.stories.len() >= 128 {
                    return Err(Invalid(LIMIT));
                }
                self.ids.clear();
                let start = attr(&tag, "startnode");
                self.start = (!start.is_empty()).then(|| start.to_owned());
                self.current = Some(Story {
                    title: attr(&tag, "name").to_owned(),
                    format: attr(&tag, "format").to_owned(),
                    ..Default::default()
                });
            }
            (EndTag, "tw-storydata") => {
                let mut story = self.current.take().ok_or(Invalid(BAD))?;
                story.missing_start = self.start.is_some() && story.start.is_none();
                self.stories.push(story);
            }
            (StartTag, "tw-tag") => {
                if let Some(story) = &mut self.current {
                    story.colors.insert(
                        attr(&tag, "name").to_owned(),
                        attr(&tag, "color").to_owned(),
                    );
                }
            }
            (StartTag, "tw-passagedata") => {
                self.count += 1;
                if self.count > 50_000 {
                    return Err(Invalid(LIMIT));
                }
                let story = self.current.as_mut().ok_or(Invalid(BAD))?;
                let pid = attr(&tag, "pid");
                if tag.self_closing || pid.is_empty() || !self.ids.insert(pid.to_owned()) {
                    return Err(Invalid(BAD));
                }
                let mut p = Passage {
                    name: attr(&tag, "name").to_owned(),
                    tags: attr(&tag, "tags")
                        .split_whitespace()
                        .map(str::to_owned)
                        .collect(),
                    ..Default::default()
                };
                if Some(pid) == self.start.as_deref() {
                    story.start = Some(p.name.clone());
                }
                let pos = attr(&tag, "position");
                if !pos.is_empty() {
                    p.place(pos)
                }
                self.pending = Some(p);
            }
            (EndTag, "tw-passagedata") => {
                let story = self.current.as_mut().ok_or(Invalid(BAD))?;
                story.add(self.pending.take().ok_or(Invalid(BAD))?)?;
            }
            _ => {}
        }
        Ok(Continue)
    }
}

#[derive(Default)]
struct Sink(RefCell<Archive>);
impl TokenSink for Sink {
    type Handle = ();
    fn process_token(&self, token: Token, _: u64) -> TokenSinkResult<()> {
        let mut data = self.0.borrow_mut();
        if data.error.is_some() {
            return Continue;
        }
        match data.token(token) {
            Ok(state) => state,
            Err(Invalid(msg)) => {
                data.error = Some(msg);
                Continue
            }
            Err(_) => {
                data.error = Some(BAD);
                Continue
            }
        }
    }
}

pub(super) fn parse(source: &str) -> Result<Vec<Story>> {
    let queue = BufferQueue::default();
    queue.push_back(source.into());
    let parser = Tokenizer::new(Sink::default(), Default::default());
    let _ = parser.feed(&queue);
    parser.end();
    let data = parser.sink.0.into_inner();
    if let Some(error) = data.error {
        return Err(Invalid(error));
    }
    if !queue.is_empty() || data.stories.is_empty() || data.current.is_some() {
        return Err(Invalid(BAD));
    }
    Ok(data.stories)
}
