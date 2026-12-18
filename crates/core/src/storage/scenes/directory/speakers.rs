//! Ranked cue lookup across the complete cast. Priority comes from the
//! writer's unsaved scene and only breaks ties within a match class.
use super::PAGE;
use crate::{
    Error::Invalid,
    Result,
    bible::aliases,
    model::{Character, Project, valid_id},
};
use serde_json::{Value, json};
use std::collections::HashMap;
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

// Mirror navigation.fold in the local picker. Do not discard marks in
// non-Latin scripts (e.g. Japanese voicing marks change a speaker's name).
fn fold(text: &str) -> String {
    if text.is_ascii() {
        return text.trim().to_ascii_lowercase();
    }
    let mut latin = false;
    text.trim()
        .to_lowercase()
        .nfd()
        .filter(|&c| {
            if latin && is_combining_mark(c) {
                return false;
            }
            latin = c.is_ascii_lowercase();
            true
        })
        .nfc()
        .collect()
}

fn alternate(c: &Character) -> &str {
    c.profile
        .as_ref()
        .and_then(|p| p.aliases.as_deref())
        .unwrap_or_default()
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Rank {
    Exact,
    Prefix,
    Contains,
    Missing,
}

fn rank(text: &str, query: &str, is_id: bool) -> Rank {
    if text == query {
        Rank::Exact
    } else if !is_id && text.starts_with(query) {
        Rank::Prefix
    } else if text.contains(query) {
        Rank::Contains
    } else {
        Rank::Missing
    }
}

fn score(c: &Character, name: &str, query: &str) -> Rank {
    if query.is_empty() {
        return Rank::Exact;
    }
    let mut best = rank(name, query, false).min(rank(&c.id.to_ascii_lowercase(), query, true));
    for alias in aliases(alternate(c)).flat_map(|part| part.split('|')) {
        if best == Rank::Exact {
            break;
        }
        best = best.min(rank(&fold(alias), query, false));
    }
    best
}

pub(super) fn page(
    project: &Project,
    query: &str,
    offset: usize,
    priority: &[String],
) -> Result<Value> {
    if query.len() > 4096 || !offset.is_multiple_of(PAGE) {
        return Err(Invalid("Invalid speaker search"));
    }
    let mut order = HashMap::new();
    for (i, id) in priority.iter().enumerate() {
        valid_id(id)?;
        order.entry(id.as_str()).or_insert(i);
    }
    let query = fold(query);
    let mut names = HashMap::new();
    let mut matches = vec![];
    for (i, c) in project.characters.iter().enumerate() {
        let name = fold(&c.name);
        let rank = score(c, &name, &query);
        *names.entry(name).or_insert(0usize) += 1;
        if rank != Rank::Missing {
            let priority = order.get(c.id.as_str()).copied().unwrap_or(usize::MAX);
            matches.push((rank, priority, i));
        }
    }
    matches.sort_unstable();
    let rows: Vec<_> = matches
        .iter()
        .skip(offset)
        .take(PAGE)
        .map(|&(_, _, i)| {
            let c = &project.characters[i];
            json!({"id":c.id,"name":c.name,"color":c.color,"aliases":alternate(c),
               "duplicate":names[&fold(&c.name)] > 1})
        })
        .collect();
    Ok(json!({"revision":project.revision,"rows":rows,"offset":offset,"matches":matches.len()}))
}
