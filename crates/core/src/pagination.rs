//! A single coordinate system for the screen proof and the print file. Positions
//! are PDF points, with the baseline measured down from the top of the sheet.
mod body;
#[cfg(test)]
mod locked_tests;
mod locks;
mod sides;
mod text;

use crate::{Error::Invalid, Result, emphasis::Emphasis, model::Project};
use serde::{Deserialize, Serialize};
pub(crate) use sides::{sides, sides_text};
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

#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Layout {
    pub(crate) width: f64,
    pub(crate) height: f64,
    pub(crate) pages: Vec<Page>,
}

#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Page {
    pub(crate) number: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) label: Option<String>,
    pub(crate) lines: Vec<Line>,
}

#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Line {
    pub(crate) x: f64,
    pub(crate) y: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) width: Option<f64>,
    pub(crate) text: String,
    pub(crate) kind: String,
    #[serde(skip)]
    pub(crate) bookmark: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) bold: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) highlight: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) emphasis: Vec<Emphasis>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) scene: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) block: Option<usize>,
}

fn baseline(row: usize) -> f64 {
    TOP + 9.0 + STEP * row as f64
}

fn cells(points: f64) -> usize {
    ((points + 0.0001) / CELL).floor() as usize
}

impl Line {
    pub(crate) fn new(kind: &str, text: String, x: f64, y: f64) -> Self {
        let advance = measure(&text);
        Self {
            kind: kind.to_string(),
            bookmark: None,
            width: (advance > 0.0).then_some((advance * 100.0).round() / 100.0),
            text,
            x: (x * 100.0).round() / 100.0,
            y,
            bold: matches!(kind, "title" | "heading" | "number"),
            highlight: false,
            emphasis: Vec::new(),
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
    let mut layout = Layout::empty(paper);
    if include_title {
        layout
            .pages
            .push(title(&project, layout.width, layout.capacity(), true)?);
    }
    body::compose(
        &mut layout,
        &project,
        show_numbers,
        first,
        &mut locks::Plan::default(),
    )?;
    Ok(layout)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct ProofOptions {
    paper: Paper,
    include_title: bool,
    show_numbers: bool,
    #[serde(default)]
    contact: bool,
}

// The paged reader has already authenticated the project and checked the
// requested range. Never apply the full-document input limit to that range.
pub(crate) fn saved_proof(
    project: &Project,
    options: ProofOptions,
    first: usize,
    numbered: bool,
    scenes: impl Iterator<Item = Result<crate::model::Scene>>,
) -> Result<Layout> {
    let mut layout = Layout::empty(options.paper);
    if options.include_title {
        layout.pages.push(title(
            project,
            layout.width,
            layout.capacity(),
            options.contact,
        )?);
    }
    body::compose_scenes(
        &mut layout,
        project,
        options.show_numbers,
        first,
        &mut locks::Plan::default(),
        numbered,
        scenes,
    )?;
    Ok(layout)
}

impl Layout {
    fn empty(paper: Paper) -> Self {
        let (width, height) = match paper {
            Paper::Letter => (612.0, 792.0),
            Paper::A4 => (595.28, 841.89),
        };
        Layout {
            width,
            height,
            pages: Vec::new(),
        }
    }

    fn capacity(&self) -> usize {
        ((self.height - TOP - BOTTOM) / STEP).floor() as usize
    }
}

pub(crate) fn locked(
    project: &Project,
    paper: &str,
    include_title: bool,
    show_numbers: bool,
    base: Option<(&Project, &Layout)>,
) -> Result<Layout> {
    // Issued pages only accept authenticated storage snapshots. Their source
    // has already passed the correct Full or Paged validation and size limits.
    let mut layout = Layout::empty(match paper {
        "letter" => Paper::Letter,
        "a4" => Paper::A4,
        _ => return Err(Invalid("Unknown paper size")),
    });
    let mut locks = locks::Plan::new(project, &layout, base, show_numbers)?;
    if include_title {
        layout
            .pages
            .push(title(project, layout.width, layout.capacity(), false)?);
    }
    body::compose(&mut layout, project, show_numbers, 1, &mut locks)?;
    if layout.pages.len() > MAX_PAGES {
        return Err(Invalid(LIMIT));
    }
    locks.label(&mut layout)?;
    Ok(layout)
}

fn title(project: &Project, width: f64, rows: usize, contact: bool) -> Result<Page> {
    let mut page = Page {
        number: 0,
        label: None,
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
    let contact = wrap(if contact { &details.contact } else { "" }, contact_width)?;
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
