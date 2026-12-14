//! A single coordinate system for the screen proof and the print file. Positions
//! are PDF points, with the baseline measured down from the top of the sheet.
mod body;
mod text;

use crate::{Error::Invalid, Result, model::Project};
use serde::{Deserialize, Serialize};
use text::{measure, wrap};

const CELL: f64 = 7.2;
const STEP: f64 = 12.0;
const LEFT: f64 = 108.0;
const RIGHT: f64 = 72.0;
const TOP: f64 = 72.0;
const BOTTOM: f64 = 72.0;
const MAX_PAGES: usize = 2_000;
const MAX_LINES: usize = 125_000;
const MAX_TEXT: usize = 12 * 1024 * 1024;
const LIMIT: &str = "The screenplay exceeds the print layout limit";

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Paper {
    Letter,
    A4,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Request {
    project: Project,
    paper: Paper,
    include_title: bool,
    show_numbers: bool,
    first_scene_number: Option<usize>,
}

#[derive(Serialize)]
pub(super) struct Layout {
    pub(super) width: f64,
    pub(super) height: f64,
    pub(super) pages: Vec<Page>,
}

#[derive(Serialize)]
pub(super) struct Page {
    pub(super) number: usize,
    pub(super) lines: Vec<Line>,
}

#[derive(Serialize)]
pub(super) struct Line {
    pub(super) x: f64,
    pub(super) y: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) width: Option<f64>,
    pub(super) text: String,
    pub(super) kind: &'static str,
    #[serde(skip)]
    pub(super) bookmark: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(super) bold: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) scene: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) block: Option<usize>,
}

fn baseline(row: usize) -> f64 {
    TOP + 9.0 + STEP * row as f64
}

fn cells(points: f64) -> usize {
    ((points + 0.0001) / CELL).floor() as usize
}

impl Line {
    fn new(kind: &'static str, text: String, x: f64, y: f64) -> Self {
        let advance = measure(&text);
        Self {
            kind,
            bookmark: None,
            width: (advance > 0.0).then_some((advance * 100.0).round() / 100.0),
            text,
            x: (x * 100.0).round() / 100.0,
            y,
            bold: matches!(kind, "title" | "heading" | "number"),
            scene: None,
            block: None,
        }
    }
}

pub(super) fn paginate(request: Request) -> Result<Layout> {
    let Request {
        project,
        paper,
        include_title,
        show_numbers,
        first_scene_number,
    } = request;
    project.validate()?;
    let first = first_scene_number.unwrap_or(1);
    if !(1..=10_000).contains(&first) {
        return Err(Invalid("First scene number must be between 1 and 10,000"));
    }
    let (width, height) = match paper {
        Paper::Letter => (612.0, 792.0),
        Paper::A4 => (595.28, 841.89),
    };
    let mut layout = Layout {
        width,
        height,
        pages: Vec::new(),
    };
    let capacity = ((height - TOP - BOTTOM) / STEP).floor() as usize;
    if include_title {
        layout.pages.push(title(&project, width, capacity)?);
    }
    body::compose(&mut layout, capacity, &project, show_numbers, first)?;
    Ok(layout)
}

fn title(project: &Project, width: f64, rows: usize) -> Result<Page> {
    let mut page = Page {
        number: 0,
        lines: Vec::new(),
    };
    let blank = Default::default();
    let details = project.title_page.as_ref().unwrap_or(&blank);
    let center = [
        ("title", project.title.to_uppercase(), 0),
        ("credit", details.credit.clone(), 2),
        ("authors", details.authors.clone(), 1),
        ("source", details.source.clone(), 2),
    ];
    let mut middle = Vec::new();
    for (kind, content, gap) in center {
        let lines = wrap(&content, cells(width - 2.0 * LEFT))?;
        if !lines.is_empty() {
            middle.extend(std::iter::repeat_n((kind, String::new()), gap));
            middle.extend(lines.into_iter().map(|line| (kind, line)));
        }
    }
    let columns = cells(width - LEFT - RIGHT);
    let dates = wrap(&details.draft_date, columns / 2 - 1)?;
    let contact_width = if dates.is_empty() {
        columns
    } else {
        columns / 2 - 1
    };
    let contact = wrap(&details.contact, contact_width)?;
    let notes = wrap(&details.notes, columns)?;
    let note_gap = usize::from(!notes.is_empty() && (!dates.is_empty() || !contact.is_empty()));
    let footer = dates.len().max(contact.len()) + notes.len() + note_gap;
    let reserved = footer + usize::from(footer > 0) * 2;
    if reserved + middle.len() > rows {
        return Err(Invalid("The title page does not fit on one sheet"));
    }
    let top = (rows / 3).min(rows - reserved - middle.len());
    for (i, (kind, line)) in middle.into_iter().enumerate() {
        if !line.is_empty() {
            let x = (width - measure(&line)) / 2.0;
            page.lines.push(Line::new(kind, line, x, baseline(top + i)));
        }
    }
    for (kind, content, start) in [
        ("notes", &notes, rows - footer),
        ("contact", &contact, rows - contact.len()),
        ("draftDate", &dates, rows - dates.len()),
    ] {
        for (i, line) in content.iter().enumerate() {
            if !line.is_empty() {
                let x = if kind == "draftDate" {
                    width - RIGHT - measure(line)
                } else {
                    LEFT
                };
                page.lines
                    .push(Line::new(kind, line.clone(), x, baseline(start + i)));
            }
        }
    }
    Ok(page)
}
