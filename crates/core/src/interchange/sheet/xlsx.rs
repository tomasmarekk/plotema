//! SpreadsheetML value reader. Select the worksheet by workbook relationship,
//! not its filename, and do not read external resources or cached formulas.
use super::{BAD, Format, Grid, LIMIT, Row, WIDTH};
use crate::{
    Error::Invalid,
    Result,
    office_reader::{self, Part},
};
use roxmltree::{Document, Node, ParsingOptions};
use std::collections::{HashMap, HashSet};

const SS: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const STRICT: &str = "http://purl.oclc.org/ooxml/spreadsheetml/main";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const STRICT_REL: &str = "http://purl.oclc.org/ooxml/officeDocument/relationships";
const PACKAGE_REL: &str = "http://schemas.openxmlformats.org/package/2006/relationships";

struct Book<'a> {
    parts: HashMap<&'a [u8], Part<'a>>,
    budget: usize,
}
impl Book<'_> {
    fn part(&mut self, path: &str) -> Result<String> {
        let bytes = self
            .parts
            .get(path.as_bytes())
            .ok_or(Invalid(BAD))?
            .read()
            .map_err(|_| Invalid(BAD))?;
        self.budget = self.budget.checked_sub(bytes.len()).ok_or(Invalid(LIMIT))?;
        String::from_utf8(bytes).map_err(|_| Invalid(BAD))
    }
}
fn parse<'a>(s: &'a str, name: &str) -> Result<Document<'a>> {
    if s.as_bytes().iter().filter(|&&c| c == b'=').count() > 1_500_000 {
        return Err(Invalid(LIMIT));
    }
    for chunk in s.split('<').skip(1) {
        if let Some((tag, _)) = chunk.split_once('>')
            && (tag.len() > 16 * 1024 || tag.matches('=').count() > 192)
        {
            return Err(Invalid(LIMIT));
        }
    }
    let doc = Document::parse_with_options(
        s,
        ParsingOptions {
            allow_dtd: false,
            nodes_limit: 1_000_000,
            ..Default::default()
        },
    )
    .map_err(|_| Invalid(BAD))?;
    let tag = doc.root_element().tag_name();
    if tag.name() != name || !matches!(tag.namespace(), Some(SS | STRICT | PACKAGE_REL)) {
        return Err(Invalid(BAD));
    }
    Ok(doc)
}
fn children<'a, 'b>(node: Node<'a, 'b>, name: &'static str) -> impl Iterator<Item = Node<'a, 'b>> {
    node.children().filter(move |c| {
        c.is_element()
            && c.tag_name().name() == name
            && c.tag_name().namespace() == node.tag_name().namespace()
    })
}
fn only<'a, 'b>(n: Node<'a, 'b>, name: &'static str) -> Result<Node<'a, 'b>> {
    let mut list = children(n, name);
    let node = list.next().ok_or(Invalid(BAD))?;
    if list.next().is_some() {
        return Err(Invalid(BAD));
    }
    Ok(node)
}
fn path(target: &str) -> Result<String> {
    let s = target.strip_prefix("/xl/").unwrap_or(target);
    if s.contains([':', '\\', '?', '#']) || s.split('/').any(|p| matches!(p, "" | "." | "..")) {
        return Err(Invalid(BAD));
    }
    Ok(format!("xl/{s}"))
}
pub(super) fn read(bytes: &[u8], name: Option<&str>) -> Result<Grid> {
    load(bytes, name, false)
}

// A returned review may contain dates and auto-converted IDs. Refuse numeric
// values in editable cells instead of turning a serial date into dialogue.
pub(super) fn review(bytes: &[u8]) -> Result<Grid> {
    load(bytes, Some("Dialogue"), true)
}
pub(super) fn load(bytes: &[u8], name: Option<&str>, text_only: bool) -> Result<Grid> {
    let mut book = Book {
        parts: office_reader::parts(bytes).map_err(|_| Invalid(BAD))?,
        budget: 48 * 1024 * 1024,
    };
    let mut grid = Grid::new(Format::Xlsx);
    let mut refs = HashMap::new();
    let mut shared = None;
    let rels = book.part("xl/_rels/workbook.xml.rels")?;
    if rels.len() > 1024 * 1024 {
        return Err(Invalid(LIMIT));
    }
    let rel_doc = parse(&rels, "Relationships")?;
    let mut ids = HashSet::new();
    for rel in children(rel_doc.root_element(), "Relationship") {
        let id = rel.attribute("Id").ok_or(Invalid(BAD))?;
        if !ids.insert(id) {
            return Err(Invalid(BAD));
        }
        if rel.attribute("TargetMode").is_some_and(|s| s != "Internal") {
            continue;
        }
        let kind = rel.attribute("Type").unwrap_or_default();
        let kind = kind
            .rsplit_once('/')
            .and_then(|(base, k)| matches!(base, REL | STRICT_REL).then_some(k));
        if !matches!(kind, Some("sharedStrings" | "worksheet")) {
            continue;
        }
        let file = path(rel.attribute("Target").ok_or(Invalid(BAD))?)?;
        if kind == Some("sharedStrings") {
            if shared.replace(file).is_some() {
                return Err(Invalid(BAD));
            }
        } else {
            refs.insert(id, file);
        }
    }
    let workbook = book.part("xl/workbook.xml")?;
    if workbook.len() > 2 * 1024 * 1024 {
        return Err(Invalid(LIMIT));
    }
    let doc = parse(&workbook, "workbook")?;
    let mut selected = None;
    let mut names = HashSet::new();
    for node in children(only(doc.root_element(), "sheets")?, "sheet") {
        if node.attribute("state").is_some_and(|s| s != "visible") {
            grid.hidden_sheets += 1;
            continue;
        }
        let id = node
            .attribute((REL, "id"))
            .or_else(|| node.attribute((STRICT_REL, "id")))
            .ok_or(Invalid(BAD))?;
        let Some(file) = refs.get(id) else { continue };
        let title = node.attribute("name").ok_or(Invalid(BAD))?;
        if title.is_empty() || title.len() > 256 || !names.insert(title.to_lowercase()) {
            return Err(Invalid(BAD));
        }
        if grid.sheets.len() >= 256 {
            return Err(Invalid(LIMIT));
        }
        if name.map_or(selected.is_none(), |s| s == title) {
            selected = Some(file);
            grid.sheet = Some(title.to_owned());
        }
        grid.sheets.push(title.to_owned());
    }
    let selected = selected.ok_or(Invalid("No visible worksheet"))?;
    let strings = if let Some(part) = shared {
        let xml = book.part(&part)?;
        let strings = parse(&xml, "sst")?;
        children(strings.root_element(), "si")
            .map(rich)
            .collect::<Result<Vec<_>>>()?
    } else {
        vec![]
    };
    let xml = book.part(selected)?;
    let doc = parse(&xml, "worksheet")?;
    values(&mut grid, doc.root_element(), &strings, text_only)?;
    Ok(grid)
}

fn rich(n: Node) -> Result<String> {
    let mut text = String::new();
    // Exclude phonetic guides, formatting, comments and extension fields.
    for child in n
        .children()
        .filter(|c| c.is_element() && c.tag_name().namespace() == n.tag_name().namespace())
    {
        let run = match child.tag_name().name() {
            "t" => child,
            "r" => only(child, "t")?,
            _ => continue,
        };
        text.push_str(run.text().unwrap_or_default());
    }
    if text.len() > 262_144 {
        return Err(Invalid(LIMIT));
    }
    if !text.contains("_x") {
        return Ok(text);
    }
    // Decode each OOXML escape once. A quoted underscore may introduce
    // literal text such as "_x0041_" rather than a second escape.
    let mut rest = text.as_str();
    let mut buf = Vec::new();
    while let Some((before, after)) = rest.split_once("_x") {
        buf.extend(before.encode_utf16());
        if let Some(code) = after.get(..4)
            && after.as_bytes().get(4) == Some(&b'_')
            && code.bytes().all(|c| c.is_ascii_hexdigit())
        {
            let unit = u16::from_str_radix(code, 16).map_err(|_| Invalid(BAD))?;
            if unit == 0 {
                return Err(Invalid(BAD));
            }
            buf.push(unit);
            rest = &after[5..];
        } else {
            buf.extend("_x".encode_utf16());
            rest = after;
        }
    }
    buf.extend(rest.encode_utf16());
    String::from_utf16(&buf).map_err(|_| Invalid(BAD))
}

fn index(s: &str, limit: usize) -> Result<usize> {
    s.parse()
        .ok()
        .filter(|i| (1..=limit).contains(i))
        .ok_or(Invalid(BAD))
}
fn position(s: &str, n: usize) -> Result<usize> {
    let at = s
        .find(|c: char| !c.is_ascii_uppercase())
        .ok_or(Invalid(BAD))?;
    if !(1..=3).contains(&at) || index(&s[at..], 1_048_576)? != n {
        return Err(Invalid(BAD));
    }
    let col = s[..at]
        .bytes()
        .fold(0usize, |x, b| x * 26 + (b - b'A' + 1) as usize);
    if col > 16_384 {
        return Err(Invalid(BAD));
    }
    Ok(col)
}
fn hidden(n: Node) -> bool {
    n.attribute("hidden")
        .is_some_and(|s| !matches!(s, "0" | "false"))
}
fn values(grid: &mut Grid, ws: Node, strings: &[String], text_only: bool) -> Result<()> {
    let mut mask = [false; WIDTH];
    for col in children(ws, "cols")
        .flat_map(|cols| children(cols, "col"))
        .filter(|c| hidden(*c))
    {
        let a = index(col.attribute("min").unwrap_or_default(), 16_384)?;
        let b = index(col.attribute("max").unwrap_or_default(), 16_384)?;
        if b < a {
            return Err(Invalid(BAD));
        }
        if a <= WIDTH {
            mask[a - 1..b.min(WIDTH)].fill(true)
        }
    }
    grid.hidden_columns = (0..WIDTH).filter(|&i| mask[i]).collect();
    let mut n = 0;
    for row in children(only(ws, "sheetData")?, "row") {
        let current = match row.attribute("r") {
            Some(s) => index(s, 1_048_576)?,
            None => n + 1,
        };
        if current <= n || current > 1_048_576 {
            return Err(Invalid(BAD));
        }
        n = current;
        if hidden(row) {
            grid.hidden_rows += 1;
            continue;
        }
        let mut cells = Vec::new();
        let mut prev = 0;
        for cell in children(row, "c") {
            let pos = match cell.attribute("r") {
                Some(s) => position(s, current)?,
                None => prev + 1,
            };
            if pos <= prev {
                return Err(Invalid(BAD));
            }
            prev = pos;
            if mask.get(pos - 1) == Some(&true) {
                continue;
            }
            // Empty formatted cells beyond the actual range are common.
            if !cell.children().any(|e| e.is_element()) {
                continue;
            }
            if pos > WIDTH {
                return Err(Invalid(LIMIT));
            }
            let raw = children(cell, "v")
                .next()
                .and_then(|v| v.text())
                .unwrap_or_default();
            if raw.len() > 262_144 {
                return Err(Invalid(LIMIT));
            }
            let value = if children(cell, "f").next().is_some() {
                None
            } else {
                match cell.attribute("t").unwrap_or("n") {
                    "s" => {
                        let key = raw.parse::<usize>().map_err(|_| Invalid(BAD))?;
                        Some(strings.get(key).ok_or(Invalid(BAD))?.clone())
                    }
                    "inlineStr" => Some(rich(only(cell, "is")?)?),
                    "n" | "b" | "d" if text_only && !raw.is_empty() => None,
                    "n" | "b" | "d" => {
                        if !raw.is_empty() {
                            grid.numeric += 1;
                        }
                        Some(raw.to_owned())
                    }
                    // String results of formulas can be cached without an
                    // expression in this cell (including array output).
                    _ => None,
                }
            };
            cells.resize_with(pos - 1, || Some(String::new()));
            cells.push(value);
        }
        grid.push(Row { n, cells })?;
    }
    Ok(())
}
