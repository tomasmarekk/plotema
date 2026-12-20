//! A cast name is a property of a stable identity. Mentions in prose, unlike
//! references to that identity, require individual editorial decisions.
mod paged;
use super::{
    MAX_HITS,
    fields::{self, Field},
    name_matcher::{NameMatcher, adapt_case},
};
use crate::{
    Caller,
    Error::{Conflict, Invalid},
    Result, Store,
    bible::{aliases, cast_key},
    emphasis::{Emphasis, replace_many},
    model::{Character, MAX_BYTES, Project, check_name},
    parse,
    storage::Commit,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{borrow::Cow, collections::HashMap};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    character_id: String,
    name: String,
    keep_alias: bool,
    sensitive: bool,
    whole_words: bool,
    adapt_case: bool,
    forms: Vec<Form>,
    ordinals: Option<Vec<usize>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Form {
    from: String,
    to: String,
}

impl Request {
    fn read(payload: Value, scan: bool) -> Result<Self> {
        if payload["forms"]
            .as_array()
            .is_none_or(|forms| forms.len() > 24 || forms.iter().any(|form| !form.is_object()))
        {
            return Err(Invalid("Expected a list of up to 24 name forms"));
        }
        match (scan, payload.get("ordinals")) {
            (true, None) => {}
            (false, Some(Value::Array(entries))) if entries.len() <= MAX_HITS => {}
            _ => return Err(Invalid("Invalid name selection")),
        }
        let req: Self = parse(payload)?;
        check_name(&req.name)?;
        if req.name.contains(['\u{2028}', '\u{2029}']) {
            return Err(Invalid("Expected a single-line name"));
        }
        for form in &req.forms {
            for value in [&form.from, &form.to] {
                check_name(value)?;
                if value.len() > 256
                    || value.trim() != value
                    || value.contains(['\u{2028}', '\u{2029}'])
                {
                    return Err(Invalid(
                        "Name forms must be trimmed, single-line and at most 256 bytes",
                    ));
                }
            }
        }
        if req.ordinals.as_ref().is_some_and(|selected| {
            selected.last().is_some_and(|&n| n >= MAX_HITS)
                || selected.windows(2).any(|pair| pair[0] >= pair[1])
        }) {
            return Err(Invalid("Select distinct name matches in ascending order"));
        }
        Ok(req)
    }

    fn matcher(&self) -> Result<Option<NameMatcher>> {
        if self.forms.is_empty() {
            return Ok(None);
        }
        let forms: Vec<_> = self.forms.iter().map(|form| form.from.clone()).collect();
        NameMatcher::new(&forms, self.sensitive, self.whole_words).map(Some)
    }
}

fn prior_names(person: &Character) -> impl Iterator<Item = &str> {
    aliases(
        person
            .profile
            .as_ref()
            .and_then(|p| p.aliases.as_deref())
            .unwrap_or_default(),
    )
    .filter(|s| !s.trim().is_empty())
}

#[derive(Default)]
struct Identity {
    changed: bool,
    alias_added: bool,
    collisions: Vec<String>,
    shared_forms: Vec<usize>,
}

impl Identity {
    fn report(&self) -> Value {
        json!({"collisions":self.collisions,"sharedForms":self.shared_forms,"aliasAdded":self.alias_added})
    }
}

fn rename(cast: &mut [Character], req: &Request) -> Result<Identity> {
    let person = cast
        .iter_mut()
        .find(|c| c.id == req.character_id)
        .ok_or(Invalid("Unknown cast member"))?;
    // A wording-only edit should not tidy up whitespace in a legacy cast.
    let name = if req.name == person.name {
        req.name.as_str()
    } else {
        req.name.trim()
    };
    let key = cast_key(name);
    let old_name = person.name.trim();
    let old_key = cast_key(old_name);
    let mut result = Identity {
        changed: person.name != name,
        ..Identity::default()
    };
    if result.changed && req.keep_alias && key != old_key {
        // Paste and the speaker picker both consume the free-form alias list.
        // They do not have an escape syntax for a delimiter inside a name.
        if old_name.contains('|') || aliases(old_name).nth(1).is_some() {
            return Err(Invalid("The former name cannot be a single alias"));
        }
        if !prior_names(person).any(|alias| cast_key(alias) == old_key) {
            let profile = match &mut person.profile {
                Some(profile) => profile,
                None => person.profile.insert(parse(json!({}))?),
            };
            let names = profile.aliases.get_or_insert_default();
            if !names.trim().is_empty() {
                names.push_str(", ");
            }
            names.push_str(old_name);
            result.alias_added = true;
        }
    }
    person.name = name.to_owned();

    // Keep an index of the small request, not every alias in the manuscript.
    let mut forms = HashMap::<_, Vec<usize>>::new();
    for (i, form) in req.forms.iter().enumerate() {
        forms.entry(cast_key(&form.from)).or_default().push(i);
    }
    for other in cast.iter().filter(|c| c.id != req.character_id) {
        let mut collision = false;
        for value in std::iter::once(other.name.as_str()).chain(prior_names(other)) {
            let candidate = cast_key(value);
            collision |= candidate == key;
            if let Some(matches) = forms.remove(&candidate) {
                result.shared_forms.extend(matches);
            }
        }
        if collision {
            result.collisions.push(other.id.clone());
        }
    }
    result.shared_forms.sort_unstable();
    Ok(result)
}

fn prose(f: Field<'_>) -> bool {
    f.editable
        && matches!(
            (f.area, f.field),
            ("script", "text")
                | ("production", "direction")
                | ("choices", "label")
                | ("scenes", "heading" | "synopsis" | "notes")
                | (
                    "characters",
                    "description"
                        | "goals"
                        | "conflict"
                        | "arc"
                        | "backstory"
                        | "personality"
                        | "notes"
                )
                | ("locations" | "world" | "chronology", "description")
                | ("relationships", "label" | "description")
                | ("storylines", "summary" | "description")
                | ("structure", "summary")
                | ("objectives", "title" | "text" | "notes")
                | ("knowledge", "title" | "notes")
                | ("translations", "translation")
        )
}

fn field_value(f: Field<'_>, text: &str, matches: Vec<Value>) -> Value {
    let mut result = json!({"area":f.area,"kind":f.kind,"id":f.id,"field":f.field,"text":text});
    for (key, value) in [
        ("sceneId", f.scene_id),
        ("parentId", f.parent_id),
        ("blockKind", f.block_kind),
        ("locale", f.locale),
    ] {
        if let Some(value) = value {
            result[key] = json!(value);
        }
    }
    result["matches"] = Value::Array(matches);
    result
}

struct Scan<'a> {
    request: &'a Request,
    matcher: NameMatcher,
    selection: &'a [usize],
    seen: usize,
    bytes: usize,
    fields: Vec<Value>,
    changed: bool,
}

impl Scan<'_> {
    fn visit(
        &mut self,
        field: Field<'_>,
        text: &str,
        marks: Option<&mut Vec<Emphasis>>,
    ) -> Result<Option<String>> {
        if !prose(field) {
            return Ok(None);
        }
        let ranges = self.matcher.find(text)?;
        if ranges.is_empty() {
            return Ok(None);
        }
        if ranges.len() > MAX_HITS - self.seen {
            return Err(Invalid("Too many name matches"));
        }
        let scan = self.request.ordinals.is_none();
        let mut matches = Vec::new();
        let mut edits = Vec::new();
        let mut rewritten = String::new();
        let mut copied = 0;
        let (mut cursor, mut units) = (0, 0);
        for (form, range) in ranges {
            let original = &text[range.clone()];
            let pair = &self.request.forms[form];
            let replacement = if field.locale.is_some() || pair.from == pair.to {
                Cow::Borrowed(original)
            } else if self.request.adapt_case {
                Cow::Owned(adapt_case(original, &pair.to))
            } else {
                Cow::Borrowed(pair.to.as_str())
            };
            self.bytes += replacement.len();
            if self.bytes > MAX_BYTES {
                return Err(Invalid("Too many name matches"));
            }
            // Both the UI and emphasis spans use UTF-16 offsets in the original
            // text. Move forward once even when neighboring replacements differ.
            let start = units + text[cursor..range.start].encode_utf16().count();
            let end = start + original.encode_utf16().count();
            (cursor, units) = (range.end, end);
            if scan {
                matches
                    .push(json!({"form":form,"start":start,"end":end,"replacement":replacement}));
            } else if self.selection.first() == Some(&self.seen) {
                if replacement == original {
                    return Err(Invalid(
                        "Choose editable name matches that change the wording",
                    ));
                }
                self.selection = &self.selection[1..];
                rewritten.push_str(&text[copied..range.start]);
                rewritten.push_str(&replacement);
                copied = range.end;
                if marks.as_deref().is_some_and(|m| !m.is_empty()) {
                    edits.push((start, end, replacement.encode_utf16().count()));
                }
            }
            self.seen += 1;
        }
        if scan {
            self.fields.push(field_value(field, text, matches));
        }
        if copied == 0 {
            return Ok(None);
        }
        rewritten.push_str(&text[copied..]);
        if rewritten == text {
            return Ok(None);
        }
        if let Some(marks) = marks {
            *marks = replace_many(marks, &edits);
        }
        self.changed = true;
        Ok(Some(rewritten))
    }
}

impl<'a> Scan<'a> {
    fn new(req: &'a Request) -> Result<Option<Self>> {
        let selection = req.ordinals.as_deref().unwrap_or_default();
        let Some(matcher) = req.matcher()? else {
            if !selection.is_empty() {
                return Err(Invalid("Unknown name match"));
            }
            return Ok(None);
        };
        Ok(Some(Self {
            request: req,
            matcher,
            selection,
            seen: 0,
            bytes: 0,
            fields: Vec::new(),
            changed: false,
        }))
    }
}

fn mentions(project: &mut Project, req: &Request) -> Result<(Vec<Value>, bool)> {
    let Some(mut scan) = Scan::new(req)? else {
        return Ok((Vec::new(), false));
    };
    fields::visit(project, |f, text, marks| scan.visit(f, text, marks))?;
    if !scan.selection.is_empty() {
        return Err(Invalid("Unknown name match"));
    }
    Ok((scan.fields, scan.changed))
}

impl Store {
    pub(crate) fn cast_name(
        &self,
        action: &str,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let scan = action == "castNameScan";
        let request = Request::read(payload, scan)?;
        let mut project = self.snapshot(&request.id, None, true)?;
        if request.revision != project.revision {
            return Err(Conflict);
        }
        let identity = rename(&mut project.characters, &request)?;
        let (fields, edited) = mentions(&mut project, &request)?;
        if !scan {
            if !identity.changed && !edited {
                return Err(Invalid("No name or wording changes selected"));
            }
            project.validate()?;
            if action == "castNameApply" {
                return self.write(project, Commit::Save, caller);
            }
        }
        let mut response = identity.report();
        response["fields"] = Value::Array(fields);
        if !scan {
            response["project"] = json!(project);
        }
        Ok(response)
    }
}
