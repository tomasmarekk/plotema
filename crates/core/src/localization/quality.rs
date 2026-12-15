use super::{Key, Kind, Unit, glossary::Glossary, placeholders, select, units};
use crate::{
    Error::Invalid,
    Result,
    model::{Kind as BlockKind, Project, Status, check_locale},
    timing,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use unicode_segmentation::UnicodeSegmentation;

const CAP: usize = 5_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    project: Project,
    locale: String,
    units: Option<Vec<Key>>,
    max_dialogue: Option<usize>,
    max_choice: Option<usize>,
    max_reading_speed: Option<usize>,
}

#[derive(Default)]
struct Results {
    issues: Vec<Value>,
    matches: Vec<Value>,
    truncated: bool,
}

impl Results {
    fn issue(&mut self, unit: &Unit<'_>, code: &str, mut details: Value) {
        if self.issues.len() == CAP {
            self.truncated = true;
            return;
        }
        details["kind"] = json!(unit.kind);
        details["id"] = json!(unit.id);
        details["code"] = json!(code);
        self.issues.push(details);
    }

    fn limits(&mut self, unit: &Unit<'_>, target: &str, request: &Request) {
        let dialogue = unit.block.filter(|b| b.kind == BlockKind::Dialogue);
        let max = if dialogue.is_some() {
            request.max_dialogue
        } else if unit.kind == Kind::Choice {
            request.max_choice
        } else {
            None
        };
        let duration = dialogue.and_then(|b| b.timing.as_ref()?.duration_ms);
        let speed = duration.zip(request.max_reading_speed);
        if max.is_none() && speed.is_none() {
            return;
        }
        let length = target.graphemes(true).count();
        if let Some(limit) = max.filter(|&limit| length > limit) {
            self.issue(unit, "length", json!({"actual":length, "limit":limit}));
        }
        if let Some((ms, limit)) = speed
            && length * 1000 > limit * ms as usize
        {
            // Round upwards to prevent apparent equality at the threshold.
            let actual = (length as f64 * 100_000.0 / ms as f64).ceil() / 100.0;
            self.issue(unit, "speed", json!({"actual":actual, "limit":limit}));
        }
    }
}

// Two representatives with different wording suffice to give every member
// a specific counterexample. Avoid enumerating pairs in repeated dialogue.
struct Group<'a> {
    id: &'a str,
    text: &'a str,
    different: Option<&'a str>,
}

fn approved<'a>(list: &[Unit<'a>], locale: &str) -> HashMap<[&'a str; 8], Group<'a>> {
    let mut groups = HashMap::new();
    for unit in list {
        if let Some(t) = unit.target(locale)
            && matches!(t.status, Status::Final)
            && !timing::blank(&t.text)
        {
            let group = groups.entry(unit.context()).or_insert(Group {
                id: unit.id,
                text: &t.text,
                different: None,
            });
            if group.text != t.text && group.different.is_none() {
                group.different = Some(unit.id);
            }
        }
    }
    groups
}

pub(super) fn check(request: Request) -> Result<Value> {
    let project = &request.project;
    let locale = &request.locale;
    project.validate()?;
    check_locale(locale)?;
    if [request.max_dialogue, request.max_choice]
        .into_iter()
        .flatten()
        .any(|n| !(1..=65_536).contains(&n))
        || request
            .max_reading_speed
            .is_some_and(|n| !(1..=100).contains(&n))
    {
        return Err(Invalid("Invalid localization check limits"));
    }
    let mut list = units(project);
    let approved = approved(&list, locale);
    select(&mut list, request.units.as_deref())?;
    let mut glossary = Glossary::new(project, locale)?;
    let mut results = Results::default();
    let mut tokens = 250_000;
    let mut checked = 0;
    for unit in &list {
        let target = unit.target(locale).filter(|t| !timing::blank(&t.text));
        let Some(matches) = glossary.check(unit.source, target.map(|t| t.text.as_str())) else {
            results.truncated = true;
            break;
        };
        for (term, used) in matches {
            if results.matches.len() < CAP {
                results
                    .matches
                    .push(json!({"kind":unit.kind,"id":unit.id,"termId":term}));
            } else {
                results.truncated = true;
            }
            if !used {
                results.issue(unit, "term", json!({"termId":term}));
            }
        }
        if let Some(t) = target {
            let Some(reordered) =
                placeholders::compare(unit.source, &t.text, &mut tokens, |code, token, count| {
                    results.issue(unit, code, json!({"token":token, "count":count}))
                })
            else {
                results.truncated = true;
                break;
            };
            if reordered {
                results.issue(unit, "placeholderOrder", json!({}));
            }
            results.limits(unit, &t.text, &request);
            if matches!(t.status, Status::Final)
                && let Some(group) = approved.get(&unit.context())
                && let Some(different) = group.different
            {
                let id = if group.text == t.text {
                    different
                } else {
                    group.id
                };
                results.issue(
                    unit,
                    "inconsistent",
                    json!({"other":{"kind":unit.kind,"id":id}}),
                );
            }
        }
        checked += 1;
    }
    Ok(json!({
        "issues":results.issues,
        "matches":results.matches,
        "checked":checked,
        "truncated":results.truncated
    }))
}
