//! Production elements are project data. Their occurrences survive rewrites,
//! deletion and scene moves, so an editor can explicitly review or repair them.
pub(crate) mod anchors;
mod changes;
pub(crate) mod paged;
mod report;
mod suggest;

use crate::{
    Error::Invalid,
    Result,
    model::{MAX_BYTES, Project, check_id, check_name},
    parse,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

const MAX_QUOTE: usize = 4096;
const MAX_TAGS: usize = 30_000;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Element {
    pub id: String,
    pub name: String,
    pub category: String,
    pub notes: String,
    pub owner: String,
    pub status: Readiness,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry_id: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Readiness {
    Planned,
    Active,
    Ready,
}

impl Readiness {
    fn label(&self) -> &'static str {
        match self {
            Self::Planned => "planned",
            Self::Active => "active",
            Self::Ready => "ready",
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Tag {
    pub id: String,
    pub element_id: String,
    quantity: u16,
    notes: String,
    pub anchor: Anchor,
}

#[derive(Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Anchor {
    pub scene_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub block_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    start: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    quote: Option<String>,
}

fn notes(value: &str) -> Result<()> {
    if value.len() > 65_536
        || value
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\r' | '\t' | '\n'))
    {
        return Err(Invalid(
            "Invalid production notes or notes exceed 65,536 bytes",
        ));
    }
    Ok(())
}

impl Project {
    pub(super) fn validate_breakdown(&self) -> Result<()> {
        let elements = self.elements.as_deref().unwrap_or_default();
        let tags = self.breakdown.as_deref().unwrap_or_default();
        if elements.is_empty() && tags.is_empty() {
            return Ok(());
        }
        if elements.len() > 5000 || tags.len() > MAX_TAGS {
            return Err(Invalid(
                "A project allows up to 5,000 elements and 30,000 tags",
            ));
        }
        let entries: HashSet<_> = self
            .world
            .iter()
            .flat_map(|w| &w.entries)
            .map(|e| &e.id)
            .collect();
        let mut ids = HashSet::new();
        let mut names = HashSet::new();
        for element in elements {
            check_id(&mut ids, &element.id)?;
            check_name(&element.name)?;
            check_name(&element.category)?;
            if !names.insert((
                element.category.trim().to_lowercase(),
                element.name.trim().to_lowercase(),
            )) {
                return Err(Invalid("Duplicate element name within a category"));
            }
            if element.owner.len() > 1024 || element.owner.contains(char::is_control) {
                return Err(Invalid("Invalid production owner"));
            }
            notes(&element.notes)?;
            if let Some(id) = &element.entry_id
                && !id.is_empty()
                && !entries.contains(id)
            {
                return Err(Invalid("Unknown production world entry"));
            }
        }
        let mut tag_ids = HashSet::new();
        let mut anchors = HashSet::new();
        for tag in tags {
            check_id(&mut tag_ids, &tag.id)?;
            if !ids.contains(tag.element_id.as_str()) {
                return Err(Invalid("Unknown production element"));
            }
            if !(1..=9999).contains(&tag.quantity) {
                return Err(Invalid("Quantity must be between 1 and 9,999"));
            }
            notes(&tag.notes)?;
            let a = &tag.anchor;
            // Validate ID shape without requiring that this revision still
            // contains the target. For a passage only the block identifies it.
            check_id(&mut HashSet::new(), &a.scene_id)?;
            let key = match (&a.block_id, a.start, a.quote.as_deref()) {
                (None, None, None) => &a.scene_id,
                (Some(block), Some(start), Some(quote))
                    if start <= MAX_BYTES
                        && quote.len() <= MAX_QUOTE
                        && !quote.trim().is_empty() =>
                {
                    check_id(&mut HashSet::new(), block)?;
                    block
                }
                _ => return Err(Invalid("Invalid production tag anchor")),
            };
            if !anchors.insert((&tag.element_id, key, a.start, &a.quote)) {
                return Err(Invalid("Duplicate production tag"));
            }
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Check {
    project: Project,
}

pub(super) fn run(action: &str, payload: Value) -> Result<Value> {
    match action {
        "breakdownSuggest" => suggest::run(parse(payload)?),
        "breakdownReport" => report::run(parse(payload)?),
        _ => {
            let Check { project } = parse(payload)?;
            project.validate()?;
            Ok(json!({"rows": anchors::resolve(&project, |_| true, None)}))
        }
    }
}
