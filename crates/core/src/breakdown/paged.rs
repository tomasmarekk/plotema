//! Preview a paged edit without accepting client-supplied script text. Resolve
//! changed and historical tags by block identity in the saved manuscript.
use super::{Project, Tag, anchors, report, suggest};
use crate::{Error::Corrupt, Result, model::Scene};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashSet};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all_fields = "camelCase", deny_unknown_fields)]
pub(crate) enum Query {
    #[serde(rename = "breakdownCheck")]
    Check,
    #[serde(rename = "breakdownReport")]
    Report {
        ids: Vec<String>,
        format: report::Format,
        notes: bool,
        quotes: bool,
    },
    #[serde(rename = "breakdownSuggest")]
    Suggest {
        element_id: String,
        scene_ids: Option<Vec<String>>,
        phrase: Option<String>,
    },
}

pub(crate) fn run(
    project: Project,
    query: Query,
    position: impl Fn(&str) -> Option<usize>,
    mut read: impl FnMut(usize) -> Result<Scene>,
) -> Result<Value> {
    let ids = match &query {
        Query::Report { ids, .. } => ids.iter().map(String::as_str).collect::<HashSet<_>>(),
        _ => HashSet::new(),
    };
    let include = |tag: &&Tag| match &query {
        Query::Report { .. } => ids.contains(tag.id.as_str()),
        Query::Suggest { element_id, .. } => &tag.element_id == element_id,
        Query::Check => true,
    };
    let mut scanner = anchors::Scanner::new(project.breakdown.iter().flatten().filter(include));
    let pages: BTreeSet<_> = scanner.blocks().filter_map(position).collect();
    for pos in pages {
        let scene = read(pos)?;
        if project.scenes.get(pos).is_none_or(|s| s.id != scene.id) {
            return Err(Corrupt);
        }
        scanner.observe(pos, &scene);
    }
    let hits = scanner.hits;
    match query {
        Query::Check => {
            let rows = anchors::resolve(&project, |_| true, Some(&hits));
            let mut out = json!({"rows":rows});
            for (value, row) in out["rows"]
                .as_array_mut()
                .ok_or(Corrupt)?
                .iter_mut()
                .zip(rows)
            {
                if let Some(line) = row.block {
                    value["line"] = json!(line + 1);
                }
            }
            Ok(out)
        }
        Query::Report {
            ids,
            format,
            notes,
            quotes,
        } => report::render(
            report::Request {
                project,
                ids,
                format,
                notes,
                quotes,
            },
            Some(&hits),
        ),
        Query::Suggest {
            element_id,
            scene_ids,
            phrase,
        } => suggest::scan(
            suggest::Request {
                project,
                element_id,
                scene_ids,
                phrase,
            },
            Some(&hits),
            Some(&mut read),
        ),
    }
}
