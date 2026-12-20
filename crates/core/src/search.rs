//! General search and replacement operate on drafts. Cast renaming reuses the
//! field visitor but can also commit a reviewed selection against a saved head.
mod cast_name;
mod fields;
mod matcher;
mod name_matcher;
mod paged;
mod scan;

use crate::{
    Error::{Conflict, Invalid, NotFound},
    Result, Store,
    model::{MAX_ID_BYTES, MAX_SCENES, Project, check_locale},
};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

const MAX_HITS: usize = 100_000;
const MAX_ORDINALS: usize = 10_000;
const AREAS: &[&str] = &[
    "script",
    "scenes",
    "choices",
    "production",
    "translations",
    "characters",
    "locations",
    "assets",
    "storylines",
    "relationships",
    "objectives",
    "knowledge",
    "breakdown",
    "chronology",
    "structure",
    "world",
    "variables",
];
const KINDS: &[&str] = &["dialogue", "action", "parenthetical", "transition"];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    id: String,
    revision: i64,
    project: Option<Project>,
    query: Query,
    offset: Option<usize>,
    limit: Option<usize>,
    selection: Option<Selection>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Query {
    text: String,
    #[serde(default)]
    sensitive: bool,
    #[serde(default)]
    regex: bool,
    #[serde(default)]
    words: bool,
    #[serde(default)]
    areas: HashSet<String>,
    #[serde(default)]
    kinds: HashSet<String>,
    #[serde(default)]
    scene_ids: HashSet<String>,
    #[serde(default)]
    speaker_id: String,
    #[serde(default)]
    locale: String,
    replacement: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    all: bool,
    ordinals: Vec<usize>,
}

#[derive(Serialize, Debug, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Problem {
    Pattern,
    Limit,
    Empty,
    Invalid,
    Selection,
}

type Checked<T> = std::result::Result<T, Problem>;

impl Query {
    fn validate(&self) -> Checked<()> {
        if self.text.is_empty() {
            return Err(Problem::Empty);
        }
        if self.text.len() > 1024
            || self.replacement.as_ref().is_some_and(|s| s.len() > 8192)
            || self.scene_ids.len() > MAX_SCENES
        {
            return Err(Problem::Limit);
        }
        if self.areas.iter().any(|a| !AREAS.contains(&a.as_str()))
            || self.kinds.iter().any(|k| !KINDS.contains(&k.as_str()))
            || self
                .scene_ids
                .iter()
                .any(|s| s.is_empty() || s.len() > MAX_ID_BYTES)
            || self.speaker_id.len() > MAX_ID_BYTES
            || !self.locale.is_empty() && check_locale(&self.locale).is_err()
        {
            return Err(Problem::Invalid);
        }
        Ok(())
    }

    fn includes(&self, field: &fields::Field<'_>) -> bool {
        (self.replacement.is_none() || field.editable)
            && (self.kinds.is_empty() || field.block_kind.is_some_and(|k| self.kinds.contains(k)))
            && (self.scene_ids.is_empty()
                || field.scene_id.is_some_and(|s| self.scene_ids.contains(s)))
            && (self.speaker_id.is_empty() || field.speaker_id == Some(self.speaker_id.as_str()))
            && (self.locale.is_empty()
                || field
                    .locale
                    .is_some_and(|l| l.eq_ignore_ascii_case(&self.locale)))
    }
}

impl Store {
    pub(super) fn search(&self, action: &str, request: Request) -> Result<Value> {
        let Request {
            id,
            revision,
            project,
            query,
            offset,
            limit,
            selection,
        } = request;
        // Check the authorized envelope first. A supplied unsaved draft can
        // never select another project or bypass the latest revision check.
        let mut project = if let Some(draft) = project {
            if draft.id != id || draft.revision != revision {
                return Err(Invalid("The draft must match the project and revision"));
            }
            let current: i64 = self
                .0
                .query_row(
                    "SELECT revision FROM projects WHERE id=?1 AND archived=0",
                    [&id],
                    |row| row.get(0),
                )
                .optional()?
                .ok_or(NotFound)?;
            if current != revision {
                return Err(Conflict);
            }
            draft.validate()?;
            draft
        } else {
            let saved = self.snapshot(&id, None, true)?;
            if saved.revision != revision {
                return Err(Conflict);
            }
            saved
        };
        let replace = action == "projectReplace";
        if replace && (limit.is_some() || offset.is_some() || query.replacement.is_none()) {
            return Err(Invalid(
                "Replacement requires a replacement string and no page bounds",
            ));
        }
        let mut scan = match scan::Scan::new(
            &query,
            selection,
            replace,
            offset.unwrap_or(0),
            limit.unwrap_or(40),
        ) {
            Ok(scan) => scan,
            Err(error) => return Ok(json!({"error":error})),
        };
        let mut stopped = None;
        let result = fields::visit(&mut project, |field, text, emphasis| {
            scan.visit(field, text, emphasis).map_err(|why| {
                stopped = Some(why);
                Invalid("Search stopped")
            })
        });
        if let Some(error) = stopped {
            return Ok(json!({"error":error}));
        }
        result?;
        Ok(scan
            .finish(project)
            .unwrap_or_else(|error| json!({"error":error})))
    }
}
