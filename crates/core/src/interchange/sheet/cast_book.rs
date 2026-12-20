//! Round-trip only the requested fields. A returned cell is compared with the
//! original saved revision, regardless of sorting or subsequent cast changes.
use super::{
    Row,
    cast::{self, AMBIGUOUS, FIELDS, LIMIT, MAX_CELLS, MAX_ROWS, Report},
    review_write::{BOOK, LINKS, TYPES},
    xlsx,
};
use crate::{
    Error::{Conflict, Invalid},
    Result, Store,
    model::{Character, MAX_BYTES, Project},
    office_package::Archive,
    office_reader,
    review_copy::hex,
    spreadsheet::{self, Cell::*, Sheet},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

const BAD: &str = "Expected a character workbook from this project with its original headers, IDs, names and review keys";
const ID: &str = "Character ID";
const NAME: &str = "Character";
const KEY: &str = "Review key";
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Export {
    id: String,
    revision: i64,
    ids: Vec<String>,
    columns: Vec<String>,
}

fn header(col: &str) -> String {
    FIELDS.iter().find(|(k, _)| *k == col).map_or_else(
        || format!("Field: {}", &col[6..]),
        |(_, label)| label.to_string(),
    )
}
fn key(p: &Project, c: &Character, cols: &[String]) -> Result<String> {
    let mut sha = Sha256::new();
    let mut add = |s: &str| {
        sha.update((s.len() as u64).to_le_bytes());
        sha.update(s.as_bytes());
    };
    add(&p.id);
    add(&p.revision.to_string());
    add(&c.id);
    add(&c.name);
    for col in cols {
        add(col);
        add(cast::read(c, col).ok_or(Invalid(AMBIGUOUS))?);
    }
    Ok(format!("CAST1.{}.{}", p.revision, hex(&sha.finalize())))
}

pub(super) fn export(store: &Store, req: Export) -> Result<Value> {
    let p = store.library_snapshot(&req.id, None)?;
    if p.revision != req.revision {
        return Err(Conflict);
    }
    let cols = &req.columns;
    cast::columns(cols)?;
    let people = cast::scope(&p, &req.ids)?;
    if people.len() * cols.len() > MAX_CELLS {
        return Err(Invalid(LIMIT));
    }
    let titles = cols.iter().map(|s| header(s)).collect::<Vec<_>>();
    let mut headers = vec![(ID, 22), (NAME, 25)];
    headers.extend(titles.iter().map(|s| (s.as_str(), 32)));
    headers.push((KEY, 20));
    let mut zip = Archive::new(MAX_BYTES, office_reader::XML, LIMIT);
    spreadsheet::start(
        &mut zip,
        TYPES,
        &BOOK.replace("Dialogue", "Characters"),
        LINKS,
    )?;
    zip.part("xl/worksheets/sheet1.xml", |part| {
        let mut sheet = Sheet::start(part, &headers, 2)?;
        for c in &people {
            let stamp = key(&p, c, cols)?;
            let mut cells = vec![Text(&c.id), Label(&c.name)];
            for col in cols {
                cells.push(Editable(cast::read(c, col).ok_or(Invalid(AMBIGUOUS))?));
            }
            cells.push(Text(&stamp));
            sheet.row(&cells, 0)?;
        }
        sheet.end(Some(people.len()))
    })?;
    zip.part("xl/worksheets/sheet2.xml",|part|{
        let mut sheet=Sheet::start(part,&[("PLOTEMA",28),("Character profiles",88)],0)?;
        sheet.row(&[Label("Exported revision"),Number(p.revision)],24)?;
        sheet.row(&[Label("Characters"),Count(people.len())],24)?;
        for (title,detail) in [
            ("Edit shaded fields","Enter plain text on the Characters sheet. Clearing an existing value proposes a removal. Plotema will ask the editor to confirm it."),
            ("Keep complete rows","Sort entire rows. Keep headers, character IDs, names and review keys unchanged. Formulas and numeric cells cannot be applied."),
            ("Return an XLSX file","Unhide columns and clear filters before saving. Only visible rows are reviewed. Deleting a row leaves that character unchanged."),
            ("Review in Plotema","Open Characters and choose Character table. Import the workbook into the original project to review changes before applying them."),
        ]{sheet.row(&[Label(title),Wrap(detail)],52)?;}
        sheet.end(None)
    })?;
    let bytes = zip.finish()?;
    // Reject lossy XML conversions and packages beyond our own import limits.
    let check = xlsx::load(&bytes, Some("Characters"), true).map_err(|_| Invalid(LIMIT))?;
    if check.rows.len() != people.len() + 1
        || check.rows[0]
            .cells
            .iter()
            .map(|c| c.as_deref())
            .ne(headers.iter().map(|(h, _)| Some(*h)))
    {
        return Err(Invalid(LIMIT));
    }
    for (row, c) in check.rows.iter().skip(1).zip(people) {
        if get(row, 0)? != c.id
            || get(row, 1)? != c.name
            || cols
                .iter()
                .enumerate()
                .any(|(i, f)| get(row, i + 2).ok() != cast::read(c, f))
        {
            return Err(Invalid("Character field cannot be represented in Excel"));
        }
    }
    Ok(Value::String(STANDARD.encode(bytes)))
}

fn get(row: &Row, i: usize) -> Result<&str> {
    row.cells
        .get(i)
        .and_then(|cell| cell.as_deref())
        .ok_or(Invalid(BAD))
}
pub(super) fn review(store: &Store, head: &Project, data: &str) -> Result<Report> {
    if data.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err(Invalid(LIMIT));
    }
    let bytes = STANDARD.decode(data).map_err(|_| Invalid(BAD))?;
    let grid = xlsx::load(&bytes, Some("Characters"), true)?;
    let Some((header, rows)) = grid.rows.split_first() else {
        return Err(Invalid(BAD));
    };
    let n = header.cells.len();
    if !(4..=26).contains(&n)
        || rows.is_empty()
        || header.n != 1
        || !grid.hidden_columns.is_empty()
        || get(header, 0)? != ID
        || get(header, 1)? != NAME
        || get(header, n - 1)? != KEY
    {
        return Err(Invalid(BAD));
    }
    if rows.len() > MAX_ROWS || rows.len() * (n - 3) > MAX_CELLS {
        return Err(Invalid(LIMIT));
    }
    let mut fields = Vec::new();
    for i in 2..n - 1 {
        let name = get(header, i)?;
        if let Some((key, _)) = FIELDS.iter().find(|(_, title)| name == *title) {
            fields.push(key.to_string())
        } else {
            fields.push(format!(
                "field:{}",
                name.strip_prefix("Field: ").ok_or(Invalid(BAD))?
            ))
        }
    }
    cast::columns(&fields)?;
    let rev = get(&rows[0], n - 1)?
        .strip_prefix("CAST1.")
        .and_then(|s| s.split_once('.'))
        .and_then(|(v, _)| v.parse::<i64>().ok())
        .filter(|v| *v > 0 && *v <= head.revision)
        .ok_or(Invalid(BAD))?;
    let old = (rev != head.revision)
        .then(|| {
            store
                .library_snapshot(&head.id, Some(rev))
                .map_err(|_| Invalid(BAD))
        })
        .transpose()?;
    let base = old.as_ref().unwrap_or(head);
    let at_export: HashMap<_, _> = base.characters.iter().map(|c| (c.id.as_str(), c)).collect();
    let now: HashMap<_, _> = head.characters.iter().map(|c| (c.id.as_str(), c)).collect();
    let mut seen = HashSet::new();
    let mut report = Report::new(rev, grid.hidden_rows, fields.clone());
    for row in rows {
        let id = get(row, 0)?;
        let c = at_export.get(id).ok_or(Invalid(BAD))?;
        if row.cells.len() != n
            || !seen.insert(id)
            || get(row, 1)? != c.name
            || get(row, n - 1)? != key(base, c, &fields)?
        {
            return Err(Invalid(BAD));
        }
        report.add(row.n, c, now.get(id).copied(), &row.cells[2..n - 1])?;
    }
    Ok(report)
}
