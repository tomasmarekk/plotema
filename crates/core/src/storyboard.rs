//! An independent picture track per scene. A shot's cast and a panel's cue
//! are author choices, not a projection of dialogue or its voice timing.
mod report;

use crate::{
    Error::Invalid,
    Result,
    model::{Scene, check_id},
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Shot {
    pub id: String,
    pub title: String,
    pub framing: String,
    pub movement: String,
    pub lens: String,
    pub setup: String,
    pub minutes: u16,
    pub notes: String,
    pub cast_ids: Vec<String>,
    pub panels: Vec<Panel>,
}

#[derive(Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Panel {
    pub id: String,
    pub action: String,
    pub duration_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_id: Option<String>,
}

fn long_text(text: &str) -> Result<()> {
    if text.len() > 4096
        || text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
    {
        return Err(Invalid(
            "Storyboard action and notes allow up to 4,096 bytes of text",
        ));
    }
    Ok(())
}

impl Scene {
    pub(super) fn validate_shots(
        &self,
        files: &HashSet<&str>,
        images: &HashSet<&str>,
    ) -> Result<()> {
        if self.shots.len() > 1000
            || self.shots.iter().map(|s| s.panels.len()).sum::<usize>() > 3000
        {
            return Err(Invalid(
                "Each scene allows at most 1,000 shots and 3,000 panels",
            ));
        }
        let mut ids = HashSet::new();
        for shot in &self.shots {
            check_id(&mut ids, &shot.id)?;
            if [
                &shot.title,
                &shot.framing,
                &shot.movement,
                &shot.lens,
                &shot.setup,
            ]
            .iter()
            .any(|s| s.len() > 256 || s.contains(char::is_control))
            {
                return Err(Invalid(
                    "Shot titles and camera fields allow a single line up to 256 bytes",
                ));
            }
            if shot.minutes > 9999 || shot.panels.is_empty() || shot.cast_ids.len() > 64 {
                return Err(Invalid(
                    "Each shot needs a panel and allows at most 9,999 minutes and 64 cast members",
                ));
            }
            long_text(&shot.notes)?;
            let mut cast = HashSet::new();
            for id in &shot.cast_ids {
                check_id(&mut cast, id)?;
            }
            for panel in &shot.panels {
                check_id(&mut ids, &panel.id)?;
                long_text(&panel.action)?;
                if !(1..=3_600_000).contains(&panel.duration_ms) {
                    return Err(Invalid(
                        "Panel duration must be between 1 and 3,600,000 milliseconds",
                    ));
                }
                // A deleted line, performer or frame must not invalidate a cut.
                // Keep the original ID so a restore can reconnect it.
                for id in [panel.line_id.as_ref(), panel.image_id.as_ref()]
                    .into_iter()
                    .flatten()
                    .filter(|id| !id.is_empty())
                {
                    check_id(&mut HashSet::new(), id)?;
                }
                if let Some(id) = panel.image_id.as_deref()
                    && files.contains(id)
                    && !images.contains(id)
                {
                    return Err(Invalid("A storyboard panel requires an image asset"));
                }
            }
        }
        Ok(())
    }
}

pub(crate) use report::{Format, Writer, run as report};
