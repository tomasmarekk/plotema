use super::{
    Checked, MAX_HITS, MAX_ORDINALS, Problem, Query, Selection, fields::Field, matcher::Matcher,
};
use crate::model::{MAX_BYTES, Project};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    ops::Range,
};

struct Pick {
    all: bool,
    exceptions: HashSet<usize>,
}

impl Pick {
    fn new(selection: Selection) -> Checked<Self> {
        let length = selection.ordinals.len();
        if length > MAX_ORDINALS {
            return Err(Problem::Limit);
        }
        let exceptions: HashSet<_> = selection.ordinals.into_iter().collect();
        if exceptions.len() != length || exceptions.iter().any(|&v| v >= MAX_HITS) {
            return Err(Problem::Selection);
        }
        Ok(Self {
            all: selection.all,
            exceptions,
        })
    }

    fn includes(&self, ordinal: usize) -> bool {
        self.all != self.exceptions.contains(&ordinal)
    }
}

pub(super) struct Scan<'a> {
    query: &'a Query,
    matcher: Matcher,
    pick: Option<Pick>,
    replace: bool,
    offset: usize,
    limit: usize,
    seen: usize,
    total: usize,
    hits: Vec<Value>,
    areas: BTreeMap<&'static str, usize>,
    truncated: bool,
    changed: usize,
    fields: usize,
    written: usize,
}

impl<'a> Scan<'a> {
    pub fn new(
        query: &'a Query,
        selection: Option<Selection>,
        replace: bool,
        offset: usize,
        limit: usize,
    ) -> Checked<Self> {
        query.validate()?;
        if !(1..=100).contains(&limit) || offset > MAX_HITS {
            return Err(Problem::Limit);
        }
        if replace && selection.is_none() {
            return Err(Problem::Selection);
        }
        Ok(Self {
            query,
            matcher: Matcher::new(query)?,
            pick: selection.map(Pick::new).transpose()?,
            replace,
            offset,
            limit,
            seen: 0,
            total: 0,
            hits: Vec::new(),
            areas: BTreeMap::new(),
            truncated: false,
            changed: 0,
            fields: 0,
            written: 0,
        })
    }

    pub fn visit(&mut self, field: Field<'_>, text: &str) -> Checked<Option<String>> {
        if self.truncated || text.is_empty() || !self.query.includes(&field) {
            return Ok(None);
        }
        // Facets ignore the area filter when browsing, so users can switch
        // areas without losing the counts in the other categories.
        let in_area = self.query.areas.is_empty() || self.query.areas.contains(field.area);
        if !in_area
            && (self.replace
                || self.pick.is_some()
                || self.areas.get(field.area) == Some(&MAX_HITS))
        {
            return Ok(None);
        }
        let mut offsets = Utf16::default();
        let mut output = String::new();
        let mut copied = 0;
        let mut count = 0;
        self.matcher.matches(text, |range| {
            if !in_area {
                let count = self.areas.entry(field.area).or_default();
                *count += 1;
                return Ok(*count < MAX_HITS);
            }
            if self.seen == MAX_HITS {
                self.truncated = true;
                return Ok(false);
            }
            let ordinal = self.seen;
            self.seen += 1;
            if self.pick.as_ref().is_some_and(|s| !s.includes(ordinal)) {
                return Ok(true);
            }
            self.total += 1;
            if self.replace {
                let replacement = self.query.replacement.as_deref().unwrap();
                if &text[range.clone()] != replacement {
                    // Bound materialized copies even for a one-character query
                    // with a very large replacement. The final model validation
                    // also accounts for escaping and all untouched content.
                    self.written += replacement.len();
                    if self.written > MAX_BYTES {
                        return Err(Problem::Limit);
                    }
                    count += 1;
                    output.push_str(&text[copied..range.start]);
                    output.push_str(replacement);
                    copied = range.end;
                }
            } else {
                *self.areas.entry(field.area).or_default() += 1;
                if self.total > self.offset && self.hits.len() < self.limit {
                    self.hits.push(offsets.hit(&field, text, range, ordinal));
                }
            }
            Ok(true)
        })?;
        if copied == 0 {
            return Ok(None);
        }
        output.push_str(&text[copied..]);
        // Adjacent matches with different widths may cancel each other.
        if output == text {
            return Ok(None);
        }
        self.changed += count;
        self.fields += 1;
        Ok(Some(output))
    }

    pub fn finish(self, project: Project) -> Checked<Value> {
        if self
            .pick
            .as_ref()
            .is_some_and(|p| p.exceptions.iter().any(|&n| n >= self.seen))
        {
            return Err(Problem::Selection);
        }
        if !self.replace {
            return Ok(
                json!({"total":self.total,"hits":self.hits,"areas":self.areas,"truncated":self.truncated}),
            );
        }
        if self.truncated && self.pick.is_some_and(|p| p.all) {
            return Err(Problem::Limit);
        }
        if self.total == 0 {
            return Err(Problem::Selection);
        }
        project.validate().map_err(|_| Problem::Invalid)?;
        Ok(json!({"project":project,"changed":self.changed,"fields":self.fields}))
    }
}

// Convert only the requested page to browser offsets. Each prefix is walked
// at most once per field, including when a match is too long to display.
#[derive(Default)]
struct Utf16 {
    bytes: usize,
    units: usize,
}

fn prefix(text: &str, length: usize) -> &str {
    let end = text
        .char_indices()
        .nth(length)
        .map_or(text.len(), |(i, _)| i);
    &text[..end]
}

impl Utf16 {
    fn hit(&mut self, f: &Field<'_>, text: &str, range: Range<usize>, ordinal: usize) -> Value {
        let start = self.units + text[self.bytes..range.start].encode_utf16().count();
        let original = &text[range.clone()];
        self.units = start + original.encode_utf16().count();
        self.bytes = range.end;
        let before = &text[..range.start];
        let first = before.char_indices().rev().nth(89).map_or(0, |(i, _)| i);
        let excerpt = prefix(original, 320);
        let mut hit = json!({
            "ordinal":ordinal,"id":f.id,"area":f.area,"kind":f.kind,"field":f.field,
            "title":prefix(f.title,240),"editable":f.editable,"start":start,"end":self.units,
            "before":&before[first..],"match":excerpt,"after":prefix(&text[range.end..],90)
        });
        if excerpt.len() != original.len() {
            hit["match"] = json!(format!("{excerpt}…"));
        }
        for (key, value) in [
            ("blockKind", f.block_kind),
            ("sceneId", f.scene_id),
            ("parentId", f.parent_id),
            ("locale", f.locale),
            ("detail", f.detail.map(|s| prefix(s, 240))),
        ] {
            if let Some(value) = value {
                hit[key] = json!(value);
            }
        }
        hit
    }
}
