//! Read one visible sheet and prepare a new, unsaved project. The table
//! itself and columns that were not mapped do not enter project history.
pub(crate) mod build;
mod cast;
pub(crate) use cast::columns as check_cast_columns;
mod cast_book;
#[cfg(test)]
mod cast_tests;
mod dialogue;
#[cfg(test)]
mod dialogue_tests;
mod review;
#[cfg(test)]
mod review_tests;
mod review_write;
#[cfg(test)]
mod tests;
mod xlsx;

use crate::{
    Error::Invalid,
    Result,
    model::{MAX_BYTES, MAX_LINES},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const LIMIT: &str = "Worksheet exceeds import limits";
const BAD: &str = "Cannot read worksheet";
const QUOTE: &str = "Invalid quoting or delimiter";
const WIDTH: usize = 128;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Source {
    data: String,
    format: Format,
    sheet: Option<String>,
}
#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Format {
    Auto,
    Comma,
    Tab,
    Semicolon,
    Xlsx,
}
impl Format {
    fn delimiter(self) -> char {
        match self {
            Self::Tab => '\t',
            Self::Semicolon => ';',
            _ => ',',
        }
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Grid {
    format: Format,
    sheets: Vec<String>,
    sheet: Option<String>,
    hidden_sheets: usize,
    hidden_rows: usize,
    hidden_columns: Vec<usize>,
    numeric: usize,
    rows: Vec<Row>,
    width: usize,
    #[serde(skip)]
    cells: usize,
    #[serde(skip)]
    bytes: usize,
}
#[derive(Serialize)]
struct Row {
    n: usize,
    // Empty string means blank. A null is a formula, error or unsupported cell.
    cells: Vec<Option<String>>,
}
impl Grid {
    fn new(format: Format) -> Self {
        Self {
            format,
            sheets: vec![],
            sheet: None,
            hidden_sheets: 0,
            hidden_rows: 0,
            hidden_columns: vec![],
            numeric: 0,
            rows: vec![],
            width: 0,
            cells: 0,
            bytes: 0,
        }
    }
    fn push(&mut self, row: Row) -> Result<()> {
        if row
            .cells
            .iter()
            .all(|c| c.as_ref().is_some_and(|s| s.trim().is_empty()))
        {
            return Ok(());
        }
        self.cells += row.cells.len();
        self.bytes += row.cells.iter().flatten().map(String::len).sum::<usize>();
        if self.bytes > MAX_BYTES
            || self.cells > 750_000
            || row.cells.len() > WIDTH
            || self.rows.len() > MAX_LINES
        {
            return Err(Invalid(LIMIT));
        }
        self.width = self.width.max(row.cells.len());
        self.rows.push(row);
        Ok(())
    }
}
impl Source {
    fn load(&self) -> Result<Grid> {
        if self.data.len() > MAX_BYTES.div_ceil(3) * 4 {
            return Err(Invalid(LIMIT));
        }
        let bytes = STANDARD.decode(&self.data).map_err(|_| Invalid(BAD))?;
        if bytes.len() > MAX_BYTES {
            return Err(Invalid(LIMIT));
        }
        if self.format == Format::Xlsx {
            return xlsx::read(&bytes, self.sheet.as_deref());
        }
        if self.sheet.is_some() {
            return Err(Invalid(BAD));
        }
        let text = std::str::from_utf8(&bytes).map_err(|_| Invalid("Expected UTF-8 table"))?;
        let mut input = text.strip_prefix('\u{feff}').unwrap_or(text);
        if input.contains('\0') {
            return Err(Invalid("Expected UTF-8 table"));
        }
        let mut out = Grid::new(if self.format == Format::Auto {
            detect(input)
        } else {
            self.format
        });
        let mut n = 0;
        while !input.is_empty() {
            n += 1;
            if n > 1_048_576 {
                return Err(Invalid(LIMIT));
            }
            out.push(Row {
                n,
                cells: record(&mut input, out.format.delimiter())?,
            })?;
        }
        Ok(out)
    }
}
pub(crate) fn read(source: Source) -> Result<Value> {
    let grid = source.load()?;
    // Bound the returned JSON as well as the decoded input.
    if serde_json::to_vec(&grid).map_err(|_| Invalid(BAD))?.len() > 16 * 1024 * 1024 {
        return Err(Invalid(LIMIT));
    }
    Ok(json!(grid))
}

fn detect(input: &str) -> Format {
    let mut ranked = (0, 0);
    let mut best = Format::Comma;
    for format in [Format::Tab, Format::Comma, Format::Semicolon] {
        let mut tail = input;
        let mut counts = [0usize; WIDTH + 1];
        for _ in 0..32 {
            if tail.is_empty() {
                break;
            }
            let Ok(row) = record(&mut tail, format.delimiter()) else {
                break;
            };
            let n = row.len();
            if n > 1 {
                counts[n] += 1;
                if (counts[n], n) > ranked {
                    best = format;
                    ranked = (counts[n], n);
                }
            }
        }
    }
    best
}

// Clipboard data uses the same escaped quotes and embedded newlines as CSV.
// Keep empty records in the numbering so errors match the source application.
fn record(input: &mut &str, delimiter: char) -> Result<Vec<Option<String>>> {
    let mut cells = Vec::new();
    loop {
        if cells.len() == WIDTH {
            return Err(Invalid(LIMIT));
        }
        let mut cell = String::new();
        if let Some(mut tail) = input.strip_prefix('"') {
            loop {
                let (s, rest) = tail.split_once('"').ok_or(Invalid(QUOTE))?;
                cell.push_str(s);
                if let Some(after) = rest.strip_prefix('"') {
                    cell.push('"');
                    tail = after;
                } else {
                    *input = rest;
                    break;
                }
            }
        } else {
            let end = input
                .find([delimiter, '\r', '\n', '"'])
                .unwrap_or(input.len());
            cell.push_str(&input[..end]);
            *input = &input[end..];
        }
        cells.push(Some(cell));
        if let Some(next) = input.strip_prefix(delimiter) {
            *input = next
        } else if input.is_empty() {
            return Ok(cells);
        } else if let Some(next) = input
            .strip_prefix("\r\n")
            .or_else(|| input.strip_prefix(['\n', '\r']))
        {
            *input = next;
            return Ok(cells);
        } else {
            return Err(Invalid(QUOTE));
        }
    }
}

pub(super) fn articy_strings(
    books: Vec<String>,
) -> Result<std::collections::HashMap<String, String>> {
    let mut strings = std::collections::HashMap::new();
    let mut bytes = 0;
    let invalid = Invalid("Expected an articy LocaID workbook");
    for data in books {
        let grid = Source {
            data,
            format: Format::Xlsx,
            sheet: None,
        }
        .load()?;
        bytes += grid.bytes;
        if bytes > MAX_BYTES || grid.sheets.len() != 1 || grid.hidden_columns.iter().any(|&n| n < 2)
        {
            return Err(invalid);
        }
        let mut rows = grid.rows.into_iter();
        let Some(header) = rows.next() else {
            return Err(invalid);
        };
        if !matches!(&header.cells[..], [Some(a),Some(b),..] if a=="LocaID" && b=="Value") {
            return Err(invalid);
        }
        for row in rows {
            let mut cells = row.cells.into_iter();
            let Some(Some(key)) = cells.next() else {
                return Err(invalid);
            };
            if key.trim().is_empty() {
                continue;
            }
            let Some(value) = cells.next().unwrap_or_else(|| Some(String::new())) else {
                return Err(invalid);
            };
            if let Some(previous) = strings.get(&key) {
                if previous != &value {
                    return Err(Invalid("Conflicting articy translations"));
                }
            } else {
                strings.insert(key, value);
            }
            if strings.len() > MAX_LINES {
                return Err(Invalid(LIMIT));
            }
        }
    }
    Ok(strings)
}
