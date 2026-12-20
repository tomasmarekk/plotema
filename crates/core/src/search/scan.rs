use super::{
    Checked, MAX_HITS, MAX_ORDINALS, Problem, Query, Selection, fields::Field, matcher::Matcher,
};
use crate::{
    emphasis::{Emphasis, replace_many},
    model::{MAX_BYTES, Project},
};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    ops::Range,
};

const CONTEXT: usize = 90;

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
    first_page: bool,
    replacement_units: usize,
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
            first_page: false,
            replacement_units: query
                .replacement
                .as_deref()
                .map_or(0, |s| s.encode_utf16().count()),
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

    // On large scripts the projection and approval totals must describe
    // the same read. Capture a page while computing the exact changes.
    pub fn include_first_page(&mut self) {
        self.first_page = true;
    }

    pub fn visit(
        &mut self,
        field: Field<'_>,
        text: &str,
        emphasis: Option<&mut Vec<Emphasis>>,
    ) -> Checked<Option<String>> {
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
        let list = !self.replace || self.first_page;
        let mut offsets = Utf16::default();
        let mut styles = Utf16::default();
        let emphasis = emphasis.filter(|runs| !runs.is_empty());
        let mut edits = Vec::new();
        let mut output = String::new();
        let mut copied = 0;
        let mut count = 0;
        let page_start = self.hits.len();
        let mut preview = self
            .query
            .replacement
            .as_deref()
            .filter(|_| self.pick.is_some() && list && page_start < self.limit)
            .map(|replacement| Preview::new(text, replacement));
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
                    if emphasis.is_some() {
                        // Only actual replacements move formatting. Keep every
                        // offset in the original text so repeated matches and
                        // skipped ordinals need just one pass over its runs.
                        let start = styles.advance(text, &range);
                        edits.push((start, styles.units, self.replacement_units));
                    }
                    output.push_str(&text[copied..range.start]);
                    output.push_str(replacement);
                    copied = range.end;
                }
            }
            if list {
                *self.areas.entry(field.area).or_default() += 1;
                let visible = self.total > self.offset && self.hits.len() < self.limit;
                if let Some(preview) = &mut preview {
                    preview.include(&range, visible);
                }
                if visible {
                    self.hits.push(offsets.hit(&field, text, range, ordinal));
                }
            }
            Ok(true)
        })?;
        if let Some(preview) = preview {
            preview.finish(&mut self.hits[page_start..]);
        }
        if copied == 0 {
            return Ok(None);
        }
        output.push_str(&text[copied..]);
        // Adjacent matches with different widths may cancel each other.
        if output == text {
            return Ok(None);
        }
        if let Some(runs) = emphasis {
            *runs = replace_many(runs, &edits);
        }
        self.changed += count;
        self.fields += 1;
        Ok(Some(output))
    }

    pub fn counts(&self) -> (usize, usize) {
        (self.changed, self.fields)
    }

    pub fn finish(self, project: Project) -> Checked<Value> {
        self.finish_for(Some(project))
    }

    pub fn finish_for(self, project: Option<Project>) -> Checked<Value> {
        if self
            .pick
            .as_ref()
            .is_some_and(|p| p.exceptions.iter().any(|&n| n >= self.seen))
        {
            return Err(Problem::Selection);
        }
        let results = || json!({"total":self.total,"hits":self.hits,"areas":self.areas,"truncated":self.truncated});
        if !self.replace {
            return Ok(results());
        }
        if self.truncated && self.pick.is_some_and(|p| p.all) {
            return Err(Problem::Limit);
        }
        if self.total == 0 {
            return Err(Problem::Selection);
        }
        let Some(project) = project else {
            let mut report = json!({"changed":self.changed,"fields":self.fields});
            if self.first_page {
                report["firstPage"] = results();
            }
            return Ok(report);
        };
        project.validate().map_err(|_| Problem::Invalid)?;
        Ok(json!({"project":project,"changed":self.changed,"fields":self.fields}))
    }
}

// A field can have 100,000 matches and an 8 KiB replacement. Keep at most
// two borrowed slices per match, even for matches outside the requested page.
// Empty spans are skipped so adjacent deletions cost no extra work per excerpt.
struct Preview<'a> {
    original: &'a str,
    replacement: &'a str,
    cursor: usize,
    parts: Vec<&'a str>,
    visible: Vec<(usize, usize)>,
}

impl<'a> Preview<'a> {
    fn new(original: &'a str, replacement: &'a str) -> Self {
        Self {
            original,
            replacement,
            cursor: 0,
            parts: Vec::new(),
            visible: Vec::new(),
        }
    }

    fn include(&mut self, range: &Range<usize>, visible: bool) {
        if self.cursor < range.start {
            self.parts.push(&self.original[self.cursor..range.start]);
        }
        let left = self.parts.len();
        if !self.replacement.is_empty() {
            self.parts.push(self.replacement);
        }
        if visible {
            self.visible.push((left, self.parts.len()));
        }
        self.cursor = range.end;
    }

    fn finish(mut self, hits: &mut [Value]) {
        self.parts.push(&self.original[self.cursor..]);
        for (hit, (left, right)) in hits.iter_mut().zip(self.visible) {
            let before: String = self.parts[..left]
                .iter()
                .rev()
                .flat_map(|part| part.chars().rev())
                .take(CONTEXT)
                .collect();
            let after: String = self.parts[right..]
                .iter()
                .flat_map(|part| part.chars())
                .take(CONTEXT)
                .collect();
            hit["rewrittenBefore"] = Value::String(before.chars().rev().collect());
            hit["rewrittenAfter"] = Value::String(after);
        }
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
    fn advance(&mut self, text: &str, range: &Range<usize>) -> usize {
        let start = self.units + text[self.bytes..range.start].encode_utf16().count();
        self.units = start + text[range.clone()].encode_utf16().count();
        self.bytes = range.end;
        start
    }

    fn hit(&mut self, f: &Field<'_>, text: &str, range: Range<usize>, ordinal: usize) -> Value {
        let start = self.advance(text, &range);
        let original = &text[range.clone()];
        let before = &text[..range.start];
        let first = before
            .char_indices()
            .rev()
            .nth(CONTEXT - 1)
            .map_or(0, |(i, _)| i);
        let excerpt = prefix(original, 320);
        let mut hit = json!({
            "ordinal":ordinal,"id":f.id,"area":f.area,"kind":f.kind,"field":f.field,
            "title":prefix(f.title,240),"editable":f.editable,"start":start,"end":self.units,
            "before":&before[first..],"match":excerpt,"after":prefix(&text[range.end..],CONTEXT)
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
