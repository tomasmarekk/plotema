use super::{Key, Kind, Unit, glossary::Glossary, placeholders, select, units};
use crate::{
    Error::Invalid,
    Result,
    model::{Kind as BlockKind, Project, Status, check_locale},
    timing,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use unicode_segmentation::UnicodeSegmentation;

const CAP: usize = 5_000;
const TOKENS: usize = 250_000;

#[derive(Serialize)]
pub(crate) struct PlaceholderCheck {
    #[serde(skip)]
    tokens: usize,
    checked: usize,
    pub truncated: bool,
}

#[derive(Serialize)]
pub(crate) struct PlaceholderIssue<'a> {
    code: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    token: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    count: Option<i32>,
    others: usize,
}

impl PlaceholderCheck {
    pub fn new() -> Self {
        Self {
            tokens: TOKENS,
            checked: 0,
            truncated: false,
        }
    }

    // Keep only the first distinct discrepancy, in the same order as Full.
    pub fn issue<'a>(&mut self, source: &'a str, target: &'a str) -> Option<PlaceholderIssue<'a>> {
        let mut first: Option<PlaceholderIssue<'a>> = None;
        let Some(reordered) =
            placeholders::compare(source, target, &mut self.tokens, |code, token, count| {
                if let Some(issue) = &mut first {
                    issue.others += 1;
                } else {
                    first = Some(PlaceholderIssue {
                        code,
                        token: Some(token),
                        count: Some(count),
                        others: 0,
                    });
                }
            })
        else {
            self.truncated = true;
            return None;
        };
        self.checked += 1;
        if reordered {
            return Some(PlaceholderIssue {
                code: "placeholderOrder",
                token: None,
                count: None,
                others: 0,
            });
        }
        first
    }
}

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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TranslationLimits {
    max_dialogue: Option<usize>,
    max_choice: Option<usize>,
    max_reading_speed: Option<usize>,
}

#[derive(Serialize)]
#[serde(tag = "code", rename_all = "lowercase")]
pub(crate) enum LimitIssue {
    Length { actual: usize, limit: usize },
    Speed { actual: f64, limit: usize },
}

impl TranslationLimits {
    pub fn validate(&self, required: bool) -> Result<()> {
        if (required
            && self.max_dialogue.is_none()
            && self.max_choice.is_none()
            && self.max_reading_speed.is_none())
            || [self.max_dialogue, self.max_choice]
                .into_iter()
                .flatten()
                .any(|n| !(1..=65_536).contains(&n))
            || self
                .max_reading_speed
                .is_some_and(|n| !(1..=100).contains(&n))
        {
            return Err(Invalid("Invalid localization check limits"));
        }
        Ok(())
    }

    // None means no configured rule applied. Keep both possible violations
    // on the stack until the caller decides whether to display this unit.
    pub fn evaluate(
        &self,
        target: &str,
        dialogue: bool,
        choice: bool,
        duration_ms: Option<i64>,
    ) -> Option<[Option<LimitIssue>; 2]> {
        let max = if dialogue {
            self.max_dialogue
        } else if choice {
            self.max_choice
        } else {
            None
        };
        let speed = duration_ms.filter(|_| dialogue).zip(self.max_reading_speed);
        if max.is_none() && speed.is_none() {
            return None;
        }
        let length = target.graphemes(true).count();
        let long = max
            .filter(|&limit| length > limit)
            .map(|limit| LimitIssue::Length {
                actual: length,
                limit,
            });
        let fast = speed
            .filter(|&(ms, limit)| length * 1000 > limit * ms as usize)
            .map(|(ms, limit)| LimitIssue::Speed {
                // Round upwards to prevent apparent equality at the threshold.
                actual: (length as f64 * 100_000.0 / ms as f64).ceil() / 100.0,
                limit,
            });
        Some([long, fast])
    }
}

#[derive(Default)]
struct Results {
    issues: Vec<Value>,
    matches: Vec<Value>,
    truncated: bool,
}

impl Results {
    fn issue(&mut self, unit: &Unit<'_>, code: &str, mut details: Value) {
        details["code"] = json!(code);
        self.push_issue(unit, details);
    }

    fn push_issue(&mut self, unit: &Unit<'_>, mut details: Value) {
        if self.issues.len() == CAP {
            self.truncated = true;
            return;
        }
        details["kind"] = json!(unit.kind);
        details["id"] = json!(unit.id);
        self.issues.push(details);
    }

    // Both the full desk and a single unsaved translation use the same
    // terminology, placeholder rules and resource limits.
    fn wording(
        &mut self,
        unit: &Unit<'_>,
        target: Option<&str>,
        glossary: &mut Glossary<'_>,
        tokens: &mut usize,
    ) -> Option<()> {
        for (term, used) in glossary.check(unit.source, target)? {
            let term = term.id.as_str();
            if self.matches.len() < CAP {
                self.matches
                    .push(json!({"kind":unit.kind,"id":unit.id,"termId":term}));
            } else {
                self.truncated = true;
            }
            if !used {
                self.issue(unit, "term", json!({"termId":term}));
            }
        }
        if let Some(text) = target {
            let reordered =
                placeholders::compare(unit.source, text, tokens, |code, token, count| {
                    self.issue(unit, code, json!({"token":token, "count":count}))
                })?;
            if reordered {
                self.issue(unit, "placeholderOrder", json!({}));
            }
        }
        Some(())
    }

    fn limits(&mut self, unit: &Unit<'_>, target: &str, limits: &TranslationLimits) {
        if let Some(issues) = limits.evaluate(
            target,
            unit.block.is_some_and(|b| b.kind == BlockKind::Dialogue),
            unit.kind == Kind::Choice,
            unit.block.and_then(|b| b.timing.as_ref()?.duration_ms),
        ) {
            for issue in issues.into_iter().flatten() {
                self.push_issue(unit, json!(issue));
            }
        }
    }
}

// Two representatives with different wording suffice to give every member
// a specific counterexample. Avoid enumerating pairs in repeated dialogue.
struct Group<'a, L> {
    first: L,
    text: &'a str,
    different: Option<L>,
}

pub(crate) struct Approved<'a, K, L>(HashMap<K, Group<'a, L>>);

impl<'a, K: Eq + std::hash::Hash, L: Copy> Approved<'a, K, L> {
    pub fn new() -> Self {
        Self(HashMap::new())
    }

    pub fn add(&mut self, context: K, location: L, text: &'a str) {
        let group = self.0.entry(context).or_insert(Group {
            first: location,
            text,
            different: None,
        });
        if group.different.is_none() && group.text != text {
            group.different = Some(location);
        }
    }

    pub fn other(&self, context: &K, text: &str) -> Option<L> {
        let group = self.0.get(context)?;
        let different = group.different?;
        Some(if group.text == text {
            different
        } else {
            group.first
        })
    }
}

fn approved<'a>(list: &[Unit<'a>], locale: &str) -> Approved<'a, [&'a str; 9], &'a str> {
    let mut groups = Approved::new();
    for unit in list {
        if let Some(t) = unit.target(locale)
            && matches!(t.status, Status::Final)
            && !timing::blank(&t.text)
        {
            groups.add(unit.context(), unit.id, &t.text);
        }
    }
    groups
}

pub(super) fn check_translation(
    project: &Project,
    unit: &Unit<'_>,
    locale: &str,
    text: &str,
) -> Result<Value> {
    let mut results = Results::default();
    let mut glossary = Glossary::new(project, locale)?;
    let mut tokens = TOKENS;
    let target = (!timing::blank(text)).then_some(text);
    if results
        .wording(unit, target, &mut glossary, &mut tokens)
        .is_none()
    {
        results.truncated = true;
    }
    let ids: HashSet<_> = results
        .matches
        .iter()
        .filter_map(|m| m["termId"].as_str())
        .collect();
    let terms: Vec<_> = project
        .glossary
        .iter()
        .flatten()
        .filter(|t| ids.contains(t.id.as_str()))
        .collect();
    Ok(json!({"revision":project.revision,"terms":terms,
        "issues":results.issues,"truncated":results.truncated}))
}

pub(super) fn check(request: Request) -> Result<Value> {
    let project = &request.project;
    let locale = &request.locale;
    project.validate()?;
    check_locale(locale)?;
    let limits = TranslationLimits {
        max_dialogue: request.max_dialogue,
        max_choice: request.max_choice,
        max_reading_speed: request.max_reading_speed,
    };
    limits.validate(false)?;
    let mut list = units(project);
    let approved = approved(&list, locale);
    select(&mut list, request.units.as_deref())?;
    let mut glossary = Glossary::new(project, locale)?;
    let mut results = Results::default();
    let mut tokens = TOKENS;
    let mut checked = 0;
    for unit in &list {
        let target = unit.target(locale).filter(|t| !timing::blank(&t.text));
        if results
            .wording(
                unit,
                target.map(|t| t.text.as_str()),
                &mut glossary,
                &mut tokens,
            )
            .is_none()
        {
            results.truncated = true;
            break;
        }
        if let Some(t) = target {
            results.limits(unit, &t.text, &limits);
            if matches!(t.status, Status::Final)
                && let Some(id) = approved.other(&unit.context(), &t.text)
            {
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
