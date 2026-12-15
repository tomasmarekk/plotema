//! A proposal stores only the review-visible replacement. Resolve its original
//! speaker or destination from the saved script when an editor accepts it.
use super::{Anchor, Kind, MAX_TEXT, quote_range};
use crate::{
    Caller,
    Error::{CorruptReview, Invalid, ReviewConflict},
    Result, Store, emphasis, line_history,
    model::Project,
    storage::Commit,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize)]
pub(super) struct Suggestion {
    text: String,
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
    text: String,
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
    result.replace_range(bytes, text);
    if result.trim().is_empty() || result.len() > MAX_TEXT {
        return Err(Invalid(
            "The resulting line must be nonblank and at most 256 KiB",
        ));
    }
    Ok(Wording {
        text: result,
        start,
        end,
        inserted: text.encode_utf16().count(),
    })
}

// Check the complete wording (including text outside the quote), paragraph
// type and stable speaker ID or choice destination. Scene moves are safe.
fn revise(
    project: &mut Project,
    source: Option<&Project>,
    anchor: &Anchor,
    replacement: Wording,
) -> Result<()> {
    let input = &anchor.input;
    let id = &input.target_id;
    let original = source
        .map(|p| {
            p.scenes
                .iter()
                .find(|scene| scene.id == input.scene_id)
                .ok_or(CorruptReview)
        })
        .transpose()?;
    match input.kind {
        Kind::Scene => return Err(CorruptReview),
        Kind::Block => {
            let (scene, index) = project
                .scenes
                .iter_mut()
                .find_map(|s| {
                    let i = s.blocks.iter().position(|b| b.id == *id)?;
                    Some((s, i))
                })
                .ok_or(ReviewConflict)?;
            let current = &scene.blocks[index];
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
                {
                    return Err(ReviewConflict);
                }
            }
            // An explicit selection may refer to a particular repeated word.
            // With a whole paragraph, keep styling on both unchanged edges.
            let marks = if input.start.is_none() {
                emphasis::remap(&current.emphasis, &current.text, &replacement.text)
            } else {
                emphasis::replace(
                    &current.emphasis,
                    replacement.start,
                    replacement.end,
                    replacement.inserted,
                )
            };
            line_history::revise_block(scene, index, replacement.text, marks);
        }
        Kind::Choice => {
            let current = project
                .scenes
                .iter_mut()
                .flat_map(|s| &mut s.choices)
                .find(|c| c.id == *id)
                .ok_or(ReviewConflict)?;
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
            line_history::revise_choice(current, replacement.text);
        }
    }
    project.validate()
}

impl Store {
    pub(super) fn accept_suggestion(
        &self,
        id: &str,
        anchor: &Anchor,
        suggestion: &mut Suggestion,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let revision = anchor.input.revision;
        let mut current = self.snapshot(id, None, true)?;
        let source = (revision != current.revision)
            .then(|| self.snapshot(id, Some(revision), true))
            .transpose()?;
        revise(
            &mut current,
            source.as_ref(),
            anchor,
            wording(anchor, &suggestion.text)?,
        )?;
        let saved = self.write(current, Commit::Suggestion(revision), caller)?;
        suggestion.status = Status::Accepted {
            revision: saved["revision"].as_i64().ok_or(CorruptReview)?,
        };
        Ok(saved)
    }
}
