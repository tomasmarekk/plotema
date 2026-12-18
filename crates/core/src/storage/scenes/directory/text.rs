//! Literal paragraph search. One connection keeps a projection of at most one
//! script. Only verified immutable groups can be reused after a scene save.
use super::{Directory, Key, PAGE, PageRequest};
use crate::{
    Error::{Corrupt, Invalid},
    Result, Store,
    model::{Kind, MAX_LINES, PAGED_LINES, Project, Scene, Status, Voice, valid_id},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;

#[derive(Default)]
pub(in crate::storage) struct TextIndex {
    project: String,
    revision: i64,
    external: i64,
    local: u64,
    groups: HashMap<Key, Group>,
}

struct Group {
    stored_hash: Key,
    bytes: usize,
    scenes: Vec<Passage>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Filter {
    kind: Option<Kind>,
    speaker: Option<String>,
    listener: Option<String>,
    voice: Option<Voice>,
    #[serde(default)]
    both_ways: bool,
}

impl Filter {
    pub(super) fn validate(&self) -> Result<()> {
        for id in [&self.speaker, &self.listener].into_iter().flatten() {
            valid_id(id)?;
        }
        if self.both_ways
            && (self.speaker.is_none() || self.listener.is_none() || self.speaker == self.listener)
        {
            return Err(Invalid("A conversation requires two different characters"));
        }
        if (self.speaker.is_some() || self.listener.is_some() || self.voice.is_some())
            && self.kind.is_some_and(|kind| kind != Kind::Dialogue)
        {
            return Err(Invalid(
                "Speaker, listener and recording filters require dialogue",
            ));
        }
        Ok(())
    }

    fn matches(&self, line: &Paragraph) -> bool {
        if self.kind.is_some_and(|kind| kind != line.kind) {
            return false;
        }
        if self.speaker.is_none() && self.listener.is_none() && self.voice.is_none() {
            return true;
        }
        if line.kind != Kind::Dialogue
            || self
                .voice
                .is_some_and(|v| v.label() != line.voice().label())
        {
            return false;
        }
        let speaker = line.speaker.as_ref();
        let listener = line
            .meta
            .as_ref()
            .and_then(|m| m.listener.as_deref())
            .unwrap_or_default();
        let pair = |a: &str, b: &str| {
            self.speaker.as_deref().is_none_or(|id| id == a)
                && self.listener.as_deref().is_none_or(|id| id == b)
        };
        pair(speaker, listener) || self.both_ways && pair(listener, speaker)
    }
}

pub(super) fn add_speakers(rows: &mut [Value], project: &Project) {
    let names: HashMap<_, _> = project
        .characters
        .iter()
        .map(|person| (person.id.as_str(), person.name.as_str()))
        .collect();
    for row in rows {
        if let Some(name) = row["line"]["speaker"].as_str().and_then(|id| names.get(id)) {
            row["line"]["name"] = json!(name);
        }
    }
}

// Skip translations, production notes and attachments even on a cold read.
#[derive(Deserialize)]
struct Passage {
    id: String,
    status: Status,
    #[serde(default)]
    omitted: bool,
    blocks: Box<[Paragraph]>,
}

#[derive(Deserialize)]
struct Cue {
    listener: Option<Box<str>>,
    voice: Option<Voice>,
}

#[derive(Deserialize)]
struct Paragraph {
    // A cached group is immutable. Keep the exact slice sizes rather than
    // spare capacity for three strings and a growable list per scene.
    id: Box<str>,
    kind: Kind,
    speaker: Box<str>,
    meta: Option<Cue>,
    text: Box<str>,
    #[serde(skip)]
    folded: Box<str>,
}

fn fold(text: &str) -> String {
    text.chars().flat_map(char::to_lowercase).collect()
}

impl Passage {
    fn inline(scene: &Scene) -> Self {
        Self {
            id: scene.id.clone(),
            status: scene.status,
            omitted: scene.omitted,
            blocks: scene
                .blocks
                .iter()
                .map(|b| Paragraph {
                    id: b.id.as_str().into(),
                    kind: b.kind,
                    speaker: b.speaker.as_str().into(),
                    meta: b.meta.as_ref().map(|m| Cue {
                        listener: m.listener.as_deref().map(Into::into),
                        voice: m.voice,
                    }),
                    text: b.text.as_str().into(),
                    folded: Box::default(),
                })
                .collect(),
        }
    }

    fn prepare(&mut self) {
        for line in &mut self.blocks {
            if line.text.is_ascii() {
                line.folded = line.text.to_ascii_lowercase().into_boxed_str();
            } else {
                line.text = line.text.nfc().collect::<String>().into_boxed_str();
                line.folded = fold(&line.text).into_boxed_str();
            }
        }
    }
}

impl Paragraph {
    fn voice(&self) -> Voice {
        self.meta
            .as_ref()
            .and_then(|m| m.voice)
            .unwrap_or(Voice::Pending)
    }

    fn excerpt(&self, at: usize, end: usize) -> Value {
        if at == end {
            let stop = self
                .text
                .char_indices()
                .nth(76)
                .map_or(self.text.len(), |(i, _)| i);
            return json!({"before":"","match":"","after":&self.text[..stop],
                "left":false,"right":stop != self.text.len()});
        }
        // A lowercased scalar can expand. Locate its original byte range before
        // slicing so the snippet stays intact even around multi-byte characters.
        let mut offset = 0;
        let mut first = 0;
        let mut last = 0;
        for (i, c) in self.text.char_indices() {
            if offset <= at {
                first = i;
            }
            offset += c.to_lowercase().map(char::len_utf8).sum::<usize>();
            if offset >= end {
                last = i + c.len_utf8();
                break;
            }
        }
        let start = self.text[..first]
            .char_indices()
            .rev()
            .nth(23)
            .map_or(0, |(i, _)| i);
        let stop = self.text[last..]
            .char_indices()
            .nth(52)
            .map_or(self.text.len(), |(i, _)| last + i);
        json!({"before": &self.text[start..first], "match": &self.text[first..last],
               "after": &self.text[last..stop], "left":start != 0, "right":stop != self.text.len()})
    }
}

impl TextIndex {
    pub(super) fn search(
        &mut self,
        store: &Store,
        directory: &Directory,
        req: &PageRequest,
        revision: i64,
    ) -> Result<(usize, Vec<Value>)> {
        let db = &store.0;
        let inline;
        let scenes: Vec<&Passage> = match directory {
            Directory::Inline(project) => {
                inline = project
                    .scenes
                    .iter()
                    .map(|scene| {
                        let mut entry = Passage::inline(scene);
                        entry.prepare();
                        entry
                    })
                    .collect::<Vec<_>>();
                inline.iter().collect()
            }
            Directory::Shared { manifest, .. } => {
                let local = store.script_changes();
                let external =
                    db.pragma_query_value(None, "data_version", |r| r.get::<_, i64>(0))?;
                if self.project != req.id || (self.revision == revision && self.local != local) {
                    self.groups.clear();
                }
                let keys: HashSet<_> = manifest.keys().collect();
                self.groups.retain(|key, _| keys.contains(key));
                // A save on the server's writer connection changes data_version
                // for this reader. Recheck every referenced row in this snapshot.
                // Only identical bytes under an already verified key may skip
                // decompression and parsing. A missing row is still corruption.
                let mut lengths = if self.external == external {
                    self.groups.iter().map(|(k, g)| (*k, g.bytes)).collect()
                } else {
                    HashMap::new()
                };
                let checked =
                    manifest.visit_stored(db, &req.id, &mut lengths, |key, stored, limit| {
                        let stored_hash: Key = Sha256::digest(stored).into();
                        if let Some(group) = self.groups.get(key)
                            && group.stored_hash == stored_hash
                        {
                            return Ok((group.bytes, true));
                        }
                        let bytes = super::super::decode_scene(stored, key, limit)?;
                        let data = [b"[".as_slice(), &bytes, b"]"].concat();
                        let mut scenes: Vec<Passage> =
                            serde_json::from_slice(&data).map_err(|_| Corrupt)?;
                        if !(1..=super::GROUP_LIMIT).contains(&scenes.len()) {
                            return Err(Corrupt);
                        }
                        for scene in &mut scenes {
                            scene.prepare();
                        }
                        self.groups.insert(
                            *key,
                            Group {
                                stored_hash,
                                bytes: bytes.len(),
                                scenes,
                            },
                        );
                        Ok((bytes.len(), true))
                    });
                if let Err(error) = checked {
                    self.groups.clear();
                    return Err(error);
                }
                self.project.clone_from(&req.id);
                self.external = external;
                self.local = local;
                self.revision = revision;
                let mut order = Vec::with_capacity(directory.count());
                for key in manifest.keys() {
                    order.extend(&self.groups.get(key).ok_or(Corrupt)?.scenes);
                }
                order
            }
        };
        let limit = match directory {
            Directory::Shared { manifest, .. } if manifest.paged => PAGED_LINES,
            _ => MAX_LINES,
        };
        if scenes.len() != directory.count()
            || scenes.iter().map(|s| s.blocks.len()).sum::<usize>() > limit
        {
            return Err(Corrupt);
        }
        let needle = fold(&req.query.trim().nfc().collect::<String>());
        let mut matches = 0;
        let mut rows = Vec::new();
        let mut entries = Vec::new();
        let mut page = None;
        for (position, scene) in scenes.iter().enumerate() {
            if scene.omitted
                || req
                    .status
                    .is_some_and(|s| scene.status.label() != s.label())
            {
                continue;
            }
            for (index, line) in scene.blocks.iter().enumerate() {
                if req.line_filter.as_ref().is_some_and(|f| !f.matches(line)) {
                    continue;
                }
                let at = if needle.is_empty() {
                    0
                } else if let Some(at) = line.folded.find(&needle) {
                    at
                } else {
                    continue;
                };
                if matches >= req.offset && rows.len() < PAGE {
                    if page != Some(position / PAGE) {
                        entries = directory.page(db, &req.id, position / PAGE)?;
                        page = Some(position / PAGE);
                    }
                    let entry = entries.get(position % PAGE).ok_or(Corrupt)?;
                    if entry.id != scene.id
                        || entry.omitted
                        || entry.blocks != scene.blocks.len()
                        || entry.status.label() != scene.status.label()
                    {
                        return Err(Corrupt);
                    }
                    let mut row = entry.summary(position);
                    row["line"] = json!({"id":line.id, "index":index, "excerpt":line.excerpt(at,at+needle.len())});
                    if req.line_filter.is_some() {
                        row["line"]["kind"] = json!(line.kind);
                        if line.kind == Kind::Dialogue {
                            row["line"]["speaker"] = json!(line.speaker);
                            row["line"]["voice"] = json!(line.voice());
                        }
                    }
                    rows.push(row);
                }
                matches += 1;
            }
        }
        Ok((matches, rows))
    }
}
