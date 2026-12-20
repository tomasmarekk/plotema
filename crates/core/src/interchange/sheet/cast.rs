//! All bulk edits resolve to individual character fields in a saved revision.
//! The client can select proposals, but cannot supply replacement profiles.
use super::{cast_book, record};
use crate::{
    Budget, Caller, Commit,
    Error::{Conflict, Invalid},
    Result, Store,
    bible::Field,
    model::{Character, MAX_BYTES, Project},
    parse,
    review_copy::normalize,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub(super) const LIMIT: &str =
    "Character table exceeds its limit. Select fewer characters or fields";
const PICK: &str = "Confirm the selected character changes again";
const FIELD: &str = "Select distinct character fields";
pub(super) const AMBIGUOUS: &str =
    "A character has duplicate custom fields. Rename them in the profile first";
pub(super) const MAX_ROWS: usize = 20_000;
pub(super) const MAX_CELLS: usize = 100_000;
pub(super) const MAX_COLS: usize = 23;

// Both directions share a closed list. Links, portraits, identity and profile
// metadata have their own editors and must not be writable as plain text.
macro_rules! properties {
    ($($key:ident => $title:literal),+) => {
        pub(super) const FIELDS: &[(&str,&str)] = &[("description","Description"), $((stringify!($key),$title)),+];
        pub(super) fn read<'a>(c:&'a Character,col:&str)->Option<&'a str>{
            if col=="description" {return Some(&c.description)}
            let Some(p)=&c.profile else{return Some("")};
            match col {
                $(stringify!($key)=>Some(p.$key.as_deref().unwrap_or_default()),)+
                _=>{
                    let name=col.strip_prefix("field:")?;
                    let mut matches=p.fields.iter().flatten().filter(|f| f.name==name);
                    let value=matches.next().map_or("",|f| f.value.as_str());
                    matches.next().is_none().then_some(value)
                }
            }
        }
        fn write(c:&mut Character,col:&str,value:String)->Result<()> {
            if col=="description" {c.description=value;return Ok(())}
            let p=c.profile.get_or_insert_default();
            match col {
                $(stringify!($key)=>p.$key=Some(value),)+
                _=>{
                    let name=col.strip_prefix("field:").ok_or(Invalid(FIELD))?;
                    let fields=p.fields.get_or_insert_default();
                    if let Some(f)=fields.iter_mut().find(|f| f.name==name){ f.value=value }
                    else {fields.push(Field{name:name.into(),value})}
                }
            }
            Ok(())
        }
    };
}
properties!(role=>"Role",age=>"Age",gender=>"Gender",aliases=>"Aliases",occupation=>"Occupation",goals=>"Goals",conflict=>"Conflict",arc=>"Character arc",backstory=>"Backstory",personality=>"Personality",voice=>"Voice direction",actor=>"Voice actor",pronunciation=>"Pronunciation",notes=>"Private notes");

pub(crate) fn columns(cols: &[String]) -> Result<()> {
    let mut seen = HashSet::new();
    if cols.is_empty()
        || cols.len() > MAX_COLS
        || cols.iter().any(|c| {
            !seen.insert(c)
                || !(FIELDS.iter().any(|(k, _)| c == k)
                    || c.strip_prefix("field:").is_some_and(|s| {
                        !s.trim().is_empty() && s.len() <= 240 && !s.contains(char::is_control)
                    }))
        })
    {
        return Err(Invalid(FIELD));
    }
    Ok(())
}
pub(super) fn scope<'a>(p: &'a Project, ids: &[String]) -> Result<Vec<&'a Character>> {
    if ids.is_empty() || ids.len() > MAX_ROWS {
        return Err(Invalid(LIMIT));
    }
    let mut cast: HashMap<_, _> = p.characters.iter().map(|c| (c.id.as_str(), c)).collect();
    ids.iter()
        .map(|id| {
            cast.remove(id.as_str())
                .ok_or(Invalid("Select distinct, existing characters"))
        })
        .collect()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    source: Source,
    #[serde(default)]
    picks: Vec<usize>,
    #[serde(default)]
    overrides: Vec<usize>,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Source {
    Workbook {
        data: String,
    },
    Paste {
        ids: Vec<String>,
        columns: Vec<String>,
        text: String,
    },
    Fill {
        ids: Vec<String>,
        column: String,
        value: String,
        blanks: bool,
    },
}

#[derive(Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum State {
    Ready,
    Clear,
    Conflict,
    Renamed,
    Missing,
    Ambiguous,
    Invalid,
}

#[derive(Serialize)]
struct Edit {
    row: usize,
    // Index into the report's people and fields, never an index into the project.
    person: usize,
    field: usize,
    before: String,
    current: Option<String>,
    proposed: Option<String>,
    state: State,
}
#[derive(Serialize)]
pub(super) struct Report {
    revision: i64,
    hidden: usize,
    fields: Vec<String>,
    people: Vec<(String, String)>,
    edits: Vec<Edit>,
    #[serde(skip)]
    remaining: usize,
}
impl Report {
    pub(super) fn new(revision: i64, hidden: usize, fields: Vec<String>) -> Self {
        Self {
            revision,
            hidden,
            fields,
            people: vec![],
            edits: vec![],
            remaining: 16 * 1024 * 1024,
        }
    }
    pub(super) fn add(
        &mut self,
        row: usize,
        original: &Character,
        current: Option<&Character>,
        values: &[Option<String>],
    ) -> Result<()> {
        let person = self.people.len();
        self.people
            .push((original.id.clone(), original.name.clone()));
        for (field, raw) in values.iter().enumerate() {
            let col = &self.fields[field];
            let before = normalize(read(original, col).ok_or(Invalid(AMBIGUOUS))?);
            let proposed = raw.as_deref().map(normalize);
            if proposed.as_ref() == Some(&before) {
                continue;
            }
            let now = current.and_then(|c| read(c, col)).map(normalize);
            if proposed.is_some() && proposed == now {
                continue;
            }
            let state = match (current, &now, &proposed) {
                (None, ..) => State::Missing,
                (_, None, _) => State::Ambiguous,
                (_, _, None) => State::Invalid,
                (_, _, Some(s)) if !valid_value(s) => State::Invalid,
                (Some(c), _, _) if c.name != original.name => State::Renamed,
                (_, Some(value), _) if value != &before => State::Conflict,
                (_, _, Some(s)) if s.trim().is_empty() => State::Clear,
                _ => State::Ready,
            };
            let size = before.len()
                + now.as_ref().map_or(0, String::len)
                + proposed.as_ref().map_or(0, String::len);
            self.remaining = self.remaining.checked_sub(size).ok_or(Invalid(LIMIT))?;
            self.edits.push(Edit {
                row,
                person,
                field,
                before,
                current: now,
                proposed,
                state,
            });
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Cells {
    id: String,
    revision: i64,
    cells: Vec<Cell>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Cell {
    id: String,
    column: String,
    value: String,
}

fn valid_value(s: &str) -> bool {
    s.len() <= 65_536
        && !s
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\n'))
}

// Direct edits use a fixed base revision. Only table fields are writable,
// even when a client supplies a forged column or an ambiguous custom field.
fn edit_cells(project: &mut Project, cells: Vec<Cell>) -> Result<()> {
    if cells.is_empty() || cells.len() > MAX_CELLS {
        return Err(Invalid(LIMIT));
    }
    let mut cast: HashMap<_, _> = project
        .characters
        .iter_mut()
        .map(|c| (c.id.clone(), c))
        .collect();
    let mut seen = HashSet::new();
    let mut bytes = 0;
    for Cell { id, column, value } in cells {
        columns(std::slice::from_ref(&column))?;
        bytes += value.len();
        if bytes > MAX_BYTES || !valid_value(&value) {
            return Err(Invalid(LIMIT));
        }
        let person = cast.get_mut(&id).ok_or(Invalid(PICK))?;
        if read(person, &column).is_none() {
            return Err(Invalid(AMBIGUOUS));
        }
        write(person, &column, value)?;
        if !seen.insert((id, column)) {
            return Err(Invalid(PICK));
        }
    }
    Ok(())
}

fn local(project: &Project, source: Source) -> Result<Report> {
    match source {
        Source::Fill {
            ids,
            column,
            value,
            blanks,
        } => {
            columns(std::slice::from_ref(&column))?;
            let people = scope(project, &ids)?;
            if value.len().saturating_mul(people.len()) > MAX_BYTES {
                return Err(Invalid(LIMIT));
            }
            let mut r = Report::new(project.revision, 0, vec![column]);
            let cells = [Some(value)];
            for (i, c) in people.into_iter().enumerate() {
                if blanks
                    && !read(c, &r.fields[0])
                        .ok_or(Invalid(AMBIGUOUS))?
                        .trim()
                        .is_empty()
                {
                    continue;
                }
                r.add(i + 1, c, Some(c), &cells)?;
            }
            Ok(r)
        }
        Source::Paste {
            ids,
            columns: cols,
            text,
        } => {
            columns(&cols)?;
            if text.len() > MAX_BYTES {
                return Err(Invalid(LIMIT));
            }
            let people = scope(project, &ids)?;
            let mut input = text.strip_prefix('\u{feff}').unwrap_or(&text);
            let mut r = Report::new(project.revision, 0, cols);
            let mut width = None;
            while !input.is_empty() {
                let row = r.people.len();
                let c = people
                    .get(row)
                    .ok_or(Invalid("Pasted rows extend past the last character"))?;
                let values = record(&mut input, '\t')?;
                if values.len() != *width.get_or_insert(values.len())
                    || values.len() > r.fields.len()
                {
                    return Err(Invalid("Paste a rectangle within the visible fields"));
                }
                if (row + 1) * values.len() > MAX_CELLS {
                    return Err(Invalid(LIMIT));
                }
                r.add(row + 1, c, Some(c), &values)?;
            }
            Ok(r)
        }
        Source::Workbook { .. } => unreachable!(),
    }
}

fn apply(
    head: &mut Project,
    report: Report,
    picks: Vec<usize>,
    overrides: Vec<usize>,
) -> Result<()> {
    let mut chosen = picks.iter().copied().collect::<HashSet<_>>();
    let mut confirmed = overrides.iter().copied().collect::<HashSet<_>>();
    if chosen.is_empty() || chosen.len() != picks.len() || confirmed.len() != overrides.len() {
        return Err(Invalid(PICK));
    }
    let mut cast: HashMap<_, _> = head
        .characters
        .iter_mut()
        .map(|c| (c.id.clone(), c))
        .collect();
    for (i, edit) in report.edits.into_iter().enumerate() {
        if !chosen.remove(&i) {
            continue;
        }
        match edit.state {
            State::Ready => {}
            State::Clear | State::Conflict | State::Renamed if confirmed.remove(&i) => {}
            _ => return Err(Invalid(PICK)),
        }
        let c = cast
            .get_mut(&report.people[edit.person].0)
            .ok_or(Invalid(PICK))?;
        write(
            c,
            &report.fields[edit.field],
            edit.proposed.ok_or(Invalid(PICK))?,
        )?;
    }
    if !chosen.is_empty() || !confirmed.is_empty() {
        return Err(Invalid(PICK));
    }
    Ok(())
}

impl Store {
    fn cast_report(&self, head: &Project, source: Source) -> Result<Report> {
        let report = match source {
            Source::Workbook { data } => cast_book::review(self, head, &data)?,
            _ => local(head, source)?,
        };
        serde_json::to_writer(Budget(16 * 1024 * 1024), &report).map_err(|_| Invalid(LIMIT))?;
        Ok(report)
    }

    pub(crate) fn cast_sheet(
        &self,
        action: &str,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        if action == "castSheetExport" {
            return cast_book::export(self, parse(payload)?);
        }
        if action == "applyScriptCast" && payload.get("cells").is_some() {
            let Cells {
                id,
                revision,
                cells,
            } = parse(payload)?;
            return self.edit_script_cast(&id, revision, caller, |head| edit_cells(head, cells));
        }
        let Request {
            id,
            revision,
            source,
            picks,
            overrides,
        } = parse(payload)?;
        if action == "applyScriptCast" {
            return self.edit_script_cast(&id, revision, caller, |head| {
                let report = self.cast_report(head, source)?;
                apply(head, report, picks, overrides)
            });
        }
        let mut head = if action == "castSheetPreview" {
            self.library_snapshot(&id, None)?
        } else {
            self.snapshot(&id, None, true)?
        };
        if head.revision != revision {
            return Err(Conflict);
        }
        let report = self.cast_report(&head, source)?;
        if action == "castSheetPreview" {
            if !picks.is_empty() || !overrides.is_empty() {
                return Err(Invalid(PICK));
            }
            return serde_json::to_value(report).map_err(|_| Invalid(LIMIT));
        }
        apply(&mut head, report, picks, overrides)?;
        head.validate()?;
        self.write(head, Commit::Save, caller)
    }
}
