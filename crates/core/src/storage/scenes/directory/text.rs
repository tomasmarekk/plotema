//! Literal paragraph search. One connection keeps a projection of at most one
//! script. Only verified immutable groups can be reused after a scene save.
use super::{Directory, Key, PAGE, PageRequest};
use crate::{
    Error::Corrupt,
    Result, Store,
    model::{MAX_LINES, PAGED_LINES, Scene, Status},
};
use serde::Deserialize;
use serde_json::{Value, json};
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
    bytes: usize,
    scenes: Vec<Passage>,
}

// Skip production metadata, translations and attachments even on a cold read.
#[derive(Deserialize)]
struct Passage {
    id: String,
    status: Status,
    #[serde(default)]
    omitted: bool,
    blocks: Vec<Paragraph>,
}

#[derive(Deserialize)]
struct Paragraph {
    id: String,
    text: String,
    #[serde(skip)]
    folded: String,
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
                    id: b.id.clone(),
                    text: b.text.clone(),
                    folded: String::new(),
                })
                .collect(),
        }
    }

    fn prepare(&mut self) {
        for line in &mut self.blocks {
            if line.text.is_ascii() {
                line.folded = line.text.to_ascii_lowercase();
            } else {
                line.text = line.text.nfc().collect();
                line.folded = fold(&line.text);
            }
        }
    }
}

impl Paragraph {
    fn excerpt(&self, at: usize, end: usize) -> Value {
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
                if self.project != req.id
                    || self.external != external
                    || (self.revision == revision && self.local != local)
                {
                    self.groups.clear();
                }
                self.project.clone_from(&req.id);
                self.external = external;
                self.local = local;
                self.revision = revision;
                let keys: HashSet<_> = manifest.keys().collect();
                self.groups.retain(|key, _| keys.contains(key));
                let mut lengths = self.groups.iter().map(|(k, g)| (*k, g.bytes)).collect();
                manifest.visit(db, &req.id, &mut lengths, |key, bytes| {
                    let data = [b"[".as_slice(), bytes, b"]"].concat();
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
                            bytes: bytes.len(),
                            scenes,
                        },
                    );
                    Ok(true)
                })?;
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
                let Some(at) = line.folded.find(&needle) else {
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
                    rows.push(row);
                }
                matches += 1;
            }
        }
        Ok((matches, rows))
    }
}
