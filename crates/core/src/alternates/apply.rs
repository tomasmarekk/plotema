use super::{
    AlternateLimit, Invalid, Library, Pick, Result,
    library::{Candidate, kind},
};
use crate::{
    emphasis::{Emphasis, remap},
    merge::approvals::invalidate_words,
    model::{Kind, Project, Status},
};
use std::collections::HashMap;

impl Library<'_> {
    pub(super) fn apply(&self, project: &mut Project, picks: Vec<Pick>) -> Result<()> {
        if picks.is_empty() {
            return Err(Invalid("Select at least one alternative"));
        }
        if picks.len() > 256 {
            return Err(AlternateLimit);
        }
        let mut pending = HashMap::with_capacity(picks.len());
        for pick in picks {
            let candidate = self.candidate(&pick)?;
            if pending.insert(candidate.line.clone(), candidate).is_some() {
                return Err(Invalid("Select only one wording per line"));
            }
        }

        // Match across all scenes once by stable ID. A failed quota check,
        // incompatible kind or a missing target rolls back retained rows too.
        for scene in &mut project.scenes {
            let mut cue_changed = false;
            for line in &mut scene.blocks {
                let mut invalidate = cue_changed && line.kind == Kind::Dialogue;
                cue_changed = false;
                if let Some(candidate) = pending.remove(&line.id) {
                    cue_changed = line.kind == Kind::Parenthetical
                        && line.text.trim() != candidate.text.trim();
                    self.replace(
                        &mut line.text,
                        Some(&mut line.emphasis),
                        kind(line.kind),
                        candidate,
                    )?;
                    invalidate = true;
                }
                if invalidate {
                    invalidate_words(line, scene.status);
                }
            }
            for choice in &mut scene.choices {
                if let Some(candidate) = pending.remove(&choice.id) {
                    self.replace(&mut choice.label, None, "choices", candidate)?;
                    for target in choice.translations.iter_mut().flat_map(|t| t.values_mut()) {
                        if matches!(target.status, Status::Final) {
                            target.status = Status::Review;
                        }
                    }
                }
            }
        }
        if !pending.is_empty() {
            return Err(Invalid("The original line is missing"));
        }
        Ok(())
    }

    fn replace(
        &self,
        source: &mut String,
        emphasis: Option<&mut Vec<Emphasis>>,
        kind: &str,
        candidate: Candidate,
    ) -> Result<()> {
        if candidate.kind != kind {
            return Err(Invalid("The original line changed kind"));
        }
        if *source == candidate.text {
            return Err(Invalid("The selected wording is already current"));
        }
        self.retain(
            &candidate.line,
            kind,
            source,
            emphasis.as_deref().map(Vec::as_slice),
        )?;
        if let Some(runs) = emphasis {
            *runs = candidate
                .emphasis
                .unwrap_or_else(|| remap(runs, source, &candidate.text));
        }
        *source = candidate.text;
        Ok(())
    }
}
