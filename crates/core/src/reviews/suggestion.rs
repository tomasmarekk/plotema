//! A proposal stores only the review-visible replacement. Resolve its original
//! speaker or destination from the saved script when an editor accepts it.
use super::{Anchor, Kind, MAX_TEXT, State, Thread, load_thread, quote_range, state};
use crate::{
    Caller,
    Error::{CorruptReview, Invalid, ReviewConflict},
    Result, Store, emphasis, line_history,
    model::{Project, Scene},
    storage::Commit,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};

#[derive(Serialize, Deserialize)]
pub(super) struct Suggestion {
    pub(super) text: String,
    #[serde(flatten)]
    pub(super) status: Status,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub(super) enum Status {
    Pending,
    Accepted { revision: i64 },
    Declined,
}

struct Wording {
    bytes: std::ops::Range<usize>,
    start: usize,
    end: usize,
    inserted: usize,
}

impl Suggestion {
    pub(super) fn new(anchor: &Anchor, text: &str) -> Result<Self> {
        wording(anchor, text)?;
        Ok(Self {
            text: text.to_owned(),
            status: Status::Pending,
        })
    }
}

fn combine(changes: &mut [(&Anchor, Wording, &str)]) -> Result<String> {
    changes.sort_by_key(|(_, w, _)| w.start);
    let anchor = changes.first().ok_or(CorruptReview)?.0;
    if changes.iter().any(|(a, _, _)| a.text != anchor.text) {
        return Err(ReviewConflict);
    }
    if changes.len() > 1
        && (changes.iter().any(|(a, _, _)| a.input.start.is_none())
            || changes.windows(2).any(|p| p[0].1.end > p[1].1.start))
    {
        return Err(ReviewConflict);
    }
    let mut result = anchor.text.clone();
    for (_, w, text) in changes.iter().rev() {
        result.replace_range(w.bytes.clone(), text);
    }
    if result == anchor.text || result.trim().is_empty() || result.len() > MAX_TEXT {
        return Err(Invalid("Invalid combined wording"));
    }
    Ok(result)
}

// Replay a sealed decision for the Edited filter using the same UTF-16
// ranges, overlap checks and replacement order as the original acceptance.
pub(super) fn accepted_text(batch: &[&Thread]) -> Result<String> {
    let mut changes = Vec::with_capacity(batch.len());
    for thread in batch {
        let text = thread
            .suggestion
            .as_ref()
            .ok_or(CorruptReview)?
            .text
            .as_str();
        changes.push((
            &thread.anchor,
            wording(&thread.anchor, text).map_err(|_| CorruptReview)?,
            text,
        ));
    }
    combine(&mut changes).map_err(|_| CorruptReview)
}

fn wording(anchor: &Anchor, text: &str) -> Result<Wording> {
    if text.len() > 65_536
        || text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
    {
        return Err(Invalid("Invalid suggested text"));
    }
    let input = &anchor.input;
    let source = &anchor.text;
    let (bytes, start, end) = match (input.kind, input.start, input.end) {
        (Kind::Block, Some(a), Some(b)) => (
            quote_range(source, a, b).ok_or(Invalid("Invalid review selection"))?,
            a,
            b,
        ),
        (Kind::Block | Kind::Choice, None, None) => {
            (0..source.len(), 0, source.encode_utf16().count())
        }
        _ => return Err(Invalid("Select a paragraph or choice to suggest a change")),
    };
    if &source[bytes.clone()] == text {
        return Err(Invalid("The proposed wording is unchanged"));
    }
    let mut result = source.clone();
    result.replace_range(bytes.clone(), text);
    if result.trim().is_empty() || result.len() > MAX_TEXT {
        return Err(Invalid(
            "The resulting line must be nonblank and at most 256 KiB",
        ));
    }
    Ok(Wording {
        bytes,
        start,
        end,
        inserted: text.encode_utf16().count(),
    })
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Selection {
    pub(super) thread_id: i64,
    pub(super) version: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Batch {
    pub(super) id: String,
    pub(super) revision: i64,
    pub(super) items: Vec<Selection>,
}

enum Draft {
    Full(Box<Project>),
    Paged(Vec<Scene>),
}

pub(super) struct Plan {
    draft: Draft,
    pub(super) threads: Vec<(Thread, i64)>,
    lines: Vec<Value>,
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum Passage {
    Block(usize),
    Choice(usize),
}

// Check the complete wording (including text outside the quote), paragraph
// type and stable speaker ID or choice destination. Scene moves are safe.
fn locate(scenes: &[Scene], source: Option<&[Scene]>, anchor: &Anchor) -> Result<(usize, Passage)> {
    let input = &anchor.input;
    let id = &input.target_id;
    let original = source
        .map(|p| {
            p.iter()
                .find(|scene| scene.id == input.scene_id)
                .ok_or(CorruptReview)
        })
        .transpose()?;
    match input.kind {
        Kind::Scene => Err(CorruptReview),
        Kind::Block => {
            let (si, index) = scenes
                .iter()
                .enumerate()
                .find_map(|(si, s)| {
                    let i = s.blocks.iter().position(|b| b.id == *id)?;
                    Some((si, i))
                })
                .ok_or(ReviewConflict)?;
            let current = &scenes[si].blocks[index];
            if current.text != anchor.text {
                return Err(ReviewConflict);
            }
            if let Some(scene) = original {
                let old = scene
                    .blocks
                    .iter()
                    .find(|b| b.id == *id)
                    .ok_or(CorruptReview)?;
                if old.text != current.text
                    || old.kind != current.kind
                    || old.speaker != current.speaker
                    || old.cue_extension != current.cue_extension
                {
                    return Err(ReviewConflict);
                }
            }
            Ok((si, Passage::Block(index)))
        }
        Kind::Choice => {
            let (si, index) = scenes
                .iter()
                .enumerate()
                .find_map(|(si, s)| Some((si, s.choices.iter().position(|c| c.id == *id)?)))
                .ok_or(ReviewConflict)?;
            let current = &scenes[si].choices[index];
            if current.label != anchor.text {
                return Err(ReviewConflict);
            }
            if let Some(scene) = original {
                let old = scene
                    .choices
                    .iter()
                    .find(|c| c.id == *id)
                    .ok_or(CorruptReview)?;
                if old.label != current.label || old.target != current.target {
                    return Err(ReviewConflict);
                }
            }
            Ok((si, Passage::Choice(index)))
        }
    }
}

impl Store {
    fn revise_passages(
        &self,
        id: &str,
        head: i64,
        scenes: &mut [Scene],
        mut edits: Vec<(&Anchor, &str)>,
    ) -> Result<Vec<Value>> {
        // Load any one historical snapshot at most once and keep only one in memory.
        edits.sort_by_key(|(anchor, _)| anchor.input.revision);
        let mut groups = BTreeMap::new();
        for group in edits.chunk_by(|a, b| a.0.input.revision == b.0.input.revision) {
            let revision = group[0].0.input.revision;
            let source = (revision != head)
                .then(|| {
                    self.suggestion_sources(
                        id,
                        revision,
                        group.iter().map(|(a, _)| a.input.position),
                    )
                })
                .transpose()?;
            for &(anchor, text) in group {
                let key = locate(scenes, source.as_deref(), anchor)?;
                groups.entry(key).or_insert_with(Vec::new).push((
                    anchor,
                    wording(anchor, text)?,
                    text,
                ));
            }
        }

        let mut lines = Vec::new();
        for ((si, passage), mut changes) in groups {
            let result = combine(&mut changes)?;
            let anchor = changes[0].0;
            let scene = &mut scenes[si];
            lines.push(json!({"kind":anchor.input.kind,"targetId":anchor.input.target_id,"sceneId":scene.id,"text":result}));
            match passage {
                Passage::Block(index) => {
                    let current = &scene.blocks[index];
                    // Ranges count UTF-16 units in the same original paragraph.
                    // Working backwards keeps the offsets of earlier edits intact.
                    let marks = if anchor.input.start.is_none() {
                        emphasis::remap(&current.emphasis, &current.text, &result)
                    } else {
                        changes
                            .iter()
                            .rev()
                            .fold(current.emphasis.clone(), |marks, (_, w, _)| {
                                emphasis::replace(&marks, w.start, w.end, w.inserted)
                            })
                    };
                    line_history::revise_block(scene, index, result, marks);
                }
                Passage::Choice(index) => {
                    line_history::revise_choice(&mut scene.choices[index], result)
                }
            }
        }
        Ok(lines)
    }

    pub(super) fn plan_batch(&self, batch: Batch, current: &State) -> Result<Plan> {
        if current.revision != batch.revision {
            return Err(crate::Error::Conflict);
        }
        if !(1..=128).contains(&batch.items.len()) {
            return Err(Invalid("Select 1 to 128 suggestions"));
        }
        let mut seen = HashSet::new();
        let mut threads = Vec::new();
        for item in batch.items {
            if !seen.insert(item.thread_id) {
                return Err(Invalid("Repeated suggestion"));
            }
            let (thread, bytes) =
                load_thread(&self.0, &batch.id, item.thread_id, Some(item.version))?;
            if thread.id != item.thread_id {
                return Err(CorruptReview);
            }
            if thread.resolved
                || !matches!(
                    thread.suggestion.as_ref().map(|s| &s.status),
                    Some(Status::Pending)
                )
            {
                return Err(ReviewConflict);
            }
            threads.push((thread, bytes));
        }
        let edits = threads
            .iter()
            .map(|(thread, _)| {
                Ok((
                    &thread.anchor,
                    thread
                        .suggestion
                        .as_ref()
                        .ok_or(CorruptReview)?
                        .text
                        .as_str(),
                ))
            })
            .collect::<Result<Vec<_>>>()?;
        let targets = edits
            .iter()
            .map(|(a, _)| a.input.target_id.as_str())
            .collect::<Vec<_>>();
        let mut draft = match self.paged_suggestion_targets(&batch.id, batch.revision, &targets)? {
            Some(scenes) => Draft::Paged(scenes),
            None => Draft::Full(Box::new(self.snapshot(&batch.id, None, true)?)),
        };
        let scenes = match &mut draft {
            Draft::Full(project) => &mut project.scenes,
            Draft::Paged(scenes) => scenes,
        };
        let lines = self.revise_passages(&batch.id, batch.revision, scenes, edits)?;
        if let Draft::Full(project) = &draft {
            project.validate()?;
        }
        Ok(Plan {
            draft,
            threads,
            lines,
        })
    }

    pub(crate) fn review_batch_preview(&self, batch: Batch) -> Result<Value> {
        let current = state(&self.0, &batch.id)?;
        let plan = self.plan_batch(batch, &current)?;
        Ok(json!({"revision":current.revision,"lines":plan.lines}))
    }

    pub(super) fn suggestion_receipt(&self, id: &str, thread: i64, revision: i64) -> Result<Value> {
        let (prefix, updated): (Vec<u8>, i64) = self.0.query_row(
            "SELECT substr(document,1,8),updated_at FROM revisions WHERE id=?1 AND revision=?2",
            rusqlite::params![id, revision],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if crate::storage::scenes::paged::is_paged(&prefix) {
            Ok(json!({"threadId":thread,"paged":{"id":id,"revision":revision,"updatedAt":updated}}))
        } else {
            Ok(json!({"threadId":thread,"project":self.snapshot(id,Some(revision),true)?}))
        }
    }
}

impl Plan {
    pub(super) fn save(
        self,
        store: &Store,
        id: &str,
        revision: i64,
        single: bool,
        caller: Caller<'_>,
    ) -> Result<(Value, Vec<(Thread, i64)>)> {
        let first = &self.threads[0].0;
        let source = if single {
            first.anchor.input.revision
        } else {
            revision
        };
        let response = match self.draft {
            Draft::Full(project) => {
                let saved = store.write(*project, Commit::Suggestion(source), caller)?;
                json!({"threadId":first.id,"project":saved})
            }
            Draft::Paged(scenes) => {
                let saved =
                    store.save_reviewed_wording(id, revision, scenes, caller, Some(source))?;
                json!({"threadId":first.id,"paged":saved})
            }
        };
        Ok((response, self.threads))
    }
}
