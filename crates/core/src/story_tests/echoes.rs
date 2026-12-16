//! Proximity is measured in spoken lines, including voices outside the filter.
//! Index each source once. A return visit reuses its tokens and has a new position.
use super::{Key, lookup};
use crate::{
    Error::Invalid,
    Project, Result, dialogue_pass, dialogue_patterns,
    graph::regression,
    model::{Kind, MAX_SCENES},
    parse, timing,
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

const LIMIT: crate::Error = Invalid("Dialogue echo analysis exceeds limits");
const PAGE: usize = 30;
const MAX_WORK: usize = 3_000_000;

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Category {
    All,
    Same,
    Shared,
    Revisit,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    test: Option<Key>,
    character_id: String,
    compare_id: String,
    listener_id: String,
    scene_ids: Vec<String>,
    include_omitted: bool,
    width: usize,
    between: u32,
    category: Category,
    offset: usize,
    edits: Vec<dialogue_pass::Edit>,
}

#[derive(Clone, Copy)]
struct Phrase {
    id: u32,
    range: [u32; 2],
}

struct Cue<'a> {
    line_id: &'a str,
    primary: bool,
    phrases: Vec<Phrase>,
}

#[derive(Default)]
struct Vocabulary {
    keys: HashMap<Box<str>, u32>,
    bytes: usize,
    tokens: usize,
}

impl Vocabulary {
    fn line(&mut self, text: &str, width: usize, primary: bool) -> Result<Vec<Phrase>> {
        let mut phrases = Vec::new();
        dialogue_patterns::phrases(text, width, |key, range| {
            let id = if let Some(&id) = self.keys.get(key) {
                id
            } else if !primary {
                // Keep a gap in the token stream without indexing unrelated vocabulary.
                u32::MAX
            } else {
                self.bytes += key.len();
                if self.keys.len() >= 500_000 || self.bytes > 32 * 1024 * 1024 {
                    return Err(LIMIT);
                }
                let id = self.keys.len() as u32;
                self.keys.insert(key.into(), id);
                id
            };
            self.tokens += 1;
            if self.tokens > MAX_WORK {
                return Err(LIMIT);
            }
            phrases.push(Phrase {
                id,
                range: range.map(|n| n as u32),
            });
            Ok(())
        })?;
        Ok(phrases)
    }
}

#[derive(Clone, Copy, Default)]
struct Place {
    at: u32,
    step: u32,
    cue: u32,
    token: u32,
}

#[derive(Default)]
struct History {
    primary: Place,
    previous: Place,
    other: Place,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Side<'a> {
    line_id: &'a str,
    step: u32,
    range: [u32; 2],
}

#[derive(Serialize)]
struct Pair<'a> {
    category: Category,
    between: u32,
    earlier: Side<'a>,
    later: Side<'a>,
}

#[derive(Default, Serialize)]
struct Report<'a> {
    spoken: u32,
    same: usize,
    shared: usize,
    revisit: usize,
    total: usize,
    pairs: Vec<Pair<'a>>,
}

#[derive(Default)]
struct Candidate {
    old: Place,
    new: Place,
}

impl Candidate {
    fn consider(&mut self, earlier: Place, later: Place) {
        // Strict comparison breaks ties by the first match in the later line.
        if earlier.at > self.old.at {
            self.old = earlier;
            self.new = later;
        }
    }
}

impl<'a> Report<'a> {
    fn record(&mut self, pair: Candidate, category: Category, cues: &[Cue<'a>], req: &Request) {
        if pair.old.at == 0 || pair.new.at - pair.old.at - 1 > req.between {
            return;
        }
        match category {
            Category::Same => self.same += 1,
            Category::Shared => self.shared += 1,
            Category::Revisit => self.revisit += 1,
            Category::All => unreachable!(),
        }
        if req.category != Category::All && req.category != category {
            return;
        }
        self.total += 1;
        if self.total > req.offset && self.pairs.len() < PAGE {
            // Width sets a minimum. Consecutive matching windows add one word
            // each. Extend just the displayed pairs in original UTF-16 offsets.
            let tail = |p: Place| &cues[p.cue as usize].phrases[p.token as usize..];
            let extra = tail(pair.old)
                .iter()
                .zip(tail(pair.new))
                .skip(1)
                .take_while(|(a, b)| a.id == b.id)
                .count();
            let side = |p: Place| Side {
                line_id: cues[p.cue as usize].line_id,
                step: p.step,
                range: [tail(p)[0].range[0], tail(p)[extra].range[1]],
            };
            self.pairs.push(Pair {
                category,
                between: pair.new.at - pair.old.at - 1,
                earlier: side(pair.old),
                later: side(pair.new),
            });
        }
    }

    fn scan(
        &mut self,
        cues: &[Cue<'a>],
        visits: &[usize],
        scenes: &[std::ops::Range<usize>],
        words: usize,
        req: &Request,
    ) -> Result<()> {
        let mut recent = Vec::new();
        recent.resize_with(words, History::default);
        let mut seen = vec![Place::default(); cues.len()];
        let mut budget = MAX_WORK;
        for (step, &scene) in visits.iter().enumerate() {
            for i in scenes[scene].clone() {
                let cue = &cues[i];
                budget = budget.checked_sub(1 + cue.phrases.len()).ok_or(LIMIT)?;
                self.spoken += 1;
                let mut same = Candidate::default();
                let mut shared = Candidate::default();
                let mut revisit = Candidate::default();
                for (k, token) in cue.phrases.iter().enumerate() {
                    if token.id == u32::MAX {
                        continue;
                    }
                    let now = Place {
                        at: self.spoken,
                        step: step as u32 + 1,
                        cue: i as u32,
                        token: k as u32,
                    };
                    let prev = &mut recent[token.id as usize];
                    // Use the first occurrence only. A line cannot echo itself on this visit.
                    if prev.primary.at == now.at || prev.other.at == now.at {
                        continue;
                    }
                    if cue.primary {
                        shared.consider(prev.other, now);
                        // Keep the nearest *distinct* source even after a loop.
                        if prev.primary.cue != now.cue {
                            prev.previous = prev.primary;
                        }
                        same.consider(prev.previous, now);
                        prev.primary = now;
                    } else {
                        shared.consider(prev.primary, now);
                        prev.other = now;
                    }
                }
                if cue.primary && !cue.phrases.is_empty() {
                    let now = Place {
                        at: self.spoken,
                        step: step as u32 + 1,
                        cue: i as u32,
                        token: 0,
                    };
                    revisit.consider(seen[i], now);
                    seen[i] = now;
                }
                self.record(same, Category::Same, cues, req);
                self.record(shared, Category::Shared, cues, req);
                self.record(revisit, Category::Revisit, cues, req);
            }
        }
        Ok(())
    }
}

pub(super) fn report(db: &Connection, mut project: Project, payload: Value) -> Result<Value> {
    if payload["sceneIds"]
        .as_array()
        .is_none_or(|ids| ids.len() > MAX_SCENES)
        || payload["edits"]
            .as_array()
            .is_none_or(|edits| edits.len() > 1_000 || edits.iter().any(|e| !e.is_object()))
        || payload.get("test").is_some_and(|t| !t.is_object())
    {
        return Err(Invalid("Invalid dialogue echo request"));
    }
    let mut req: Request = parse(payload)?;
    let scenes: HashSet<_> = req.scene_ids.iter().map(String::as_str).collect();
    let known = |id: &str| project.characters.iter().any(|c| c.id == id);
    if !known(&req.character_id)
        || req.compare_id == req.character_id
        || (!req.compare_id.is_empty() && !known(&req.compare_id))
        || (!req.listener_id.is_empty() && !known(&req.listener_id))
        || req.width > 5
        || req.between > 100
        || !req.offset.is_multiple_of(PAGE)
        || scenes.len() != req.scene_ids.len()
        || project
            .scenes
            .iter()
            .filter(|s| scenes.contains(s.id.as_str()))
            .count()
            != scenes.len()
    {
        return Err(Invalid("Invalid dialogue echo request"));
    }

    let visits = if let Some(key) = &req.test {
        let case = lookup(db, &project.id, key)?;
        regression::trace(&project, &case.entry.baseline)?.0
    } else {
        (0..project.scenes.len()).collect()
    };
    if !req.edits.is_empty() {
        dialogue_pass::revise(
            &mut project,
            &req.character_id,
            std::mem::take(&mut req.edits),
        )?;
    }
    let reached: HashSet<_> = visits.iter().copied().collect();
    let mut cues = Vec::new();
    let mut ranges = Vec::new();
    let mut vocabulary = Vocabulary::default();
    let mut others = Vec::new();
    for (index, scene) in project.scenes.iter().enumerate() {
        let start = cues.len();
        if reached.contains(&index) && (!scene.omitted || req.include_omitted || req.test.is_some())
        {
            for b in &scene.blocks {
                if b.kind != Kind::Dialogue || timing::blank(&b.text) {
                    continue;
                }
                let primary = b.speaker == req.character_id;
                let mut phrases = Vec::new();
                if scenes.contains(scene.id.as_str())
                    && !b.speaker.is_empty()
                    && (req.include_omitted || !scene.omitted)
                    && (req.listener_id.is_empty()
                        || b.meta.as_ref().and_then(|m| m.listener.as_ref())
                            == Some(&req.listener_id))
                {
                    if primary {
                        phrases = vocabulary.line(&b.text, req.width, true)?;
                    } else if req.compare_id.is_empty() || b.speaker == req.compare_id {
                        others.push((cues.len(), &b.text));
                    }
                }
                cues.push(Cue {
                    line_id: &b.id,
                    primary,
                    phrases,
                });
            }
        }
        ranges.push(start..cues.len());
    }
    for (index, text) in others {
        cues[index].phrases = vocabulary.line(text, req.width, false)?;
    }
    let words = vocabulary.keys.len();
    drop(vocabulary);
    let mut report = Report::default();
    report.scan(&cues, &visits, &ranges, words, &req)?;
    serde_json::to_value(report).map_err(|_| LIMIT)
}
