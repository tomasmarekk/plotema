mod dual;

use super::{
    CELL, Invalid, LEFT, LIMIT, Layout, Line, MAX_LINES, MAX_PAGES, MAX_TEXT, Page, Project, RIGHT,
    Result, baseline, cells,
    locks::Plan,
    measure,
    text::{self, Printed},
    wrap,
};
use crate::{
    emphasis::{self, Emphasis},
    model::{Block, Kind, Scene},
    screenplay,
};
use std::collections::{BTreeMap, HashMap};

const CHARACTER: f64 = 266.4;
const ASIDE: f64 = 223.2;
const DIALOGUE: f64 = 180.0;
const TOO_TALL: &str = "A heading, character cue or parenthetical cannot fit with its text";

pub(super) fn compose(
    layout: &mut Layout,
    project: &Project,
    show_numbers: bool,
    first: usize,
    locks: &mut Plan,
) -> Result<()> {
    let numbered = project.scenes.iter().any(|s| s.production_number.is_some());
    compose_scenes(
        layout,
        project,
        show_numbers,
        first,
        locks,
        numbered,
        project.scenes.iter().map(Ok),
    )
}

// Keep only the current scene and the bounded print layout. Ordinary and
// streamed scripts must use the same heading, cue and page-break rules.
pub(super) fn compose_scenes<S: std::borrow::Borrow<Scene>>(
    layout: &mut Layout,
    project: &Project,
    show_numbers: bool,
    first: usize,
    locks: &mut Plan,
    numbered: bool,
    scenes: impl Iterator<Item = Result<S>>,
) -> Result<()> {
    let cast: HashMap<_, _> = project
        .characters
        .iter()
        .map(|c| (c.id.as_str(), c.name.as_str()))
        .collect();
    let mut writer = Writer::new(layout, locks);
    writer.new_page()?;
    for (index, source) in scenes.enumerate() {
        let source = source?;
        let scene = source.borrow();
        writer.scene = index;
        let number = if !show_numbers {
            None
        } else if numbered {
            scene.production_number.clone()
        } else if let Some(number) = writer.locks.numbers.get(index) {
            number.clone()
        } else {
            Some(format!("{:02}", first + index))
        };
        let heading = Heading::new(
            writer.layout.width,
            screenplay::heading(scene, true).to_uppercase(),
            number,
            "",
        )?;
        let runs = (!scene.omitted).then(|| screenplay::runs(scene));
        writer.scene(scene, &cast, heading, runs.into_iter().flatten())?;
    }
    Ok(())
}

pub(super) struct Writer<'a> {
    layout: &'a mut Layout,
    locks: &'a mut Plan,
    capacity: usize,
    page: usize,
    cursor: usize,
    count: usize,
    bytes: usize,
    scene: usize,
}

pub(super) struct Heading {
    bookmark: String,
    text: Vec<String>,
    direction: Vec<String>,
    number: Option<String>,
    left: f64,
    right: f64,
    start: f64,
}

impl Heading {
    pub(super) fn new(
        width: f64,
        value: String,
        number: Option<String>,
        direction: &str,
    ) -> Result<Self> {
        // Hang short numbers outside the body. For long production identifiers,
        // inset the heading itself so both margin labels still fit on the paper.
        let w = number.as_deref().map_or(0.0, measure);
        let gap = 2.0 * CELL;
        let left = (LEFT - gap - w).max(36.0);
        let right = (width - RIGHT + gap).min(width - 36.0 - w);
        let start = (left + w + gap).max(LEFT);
        let end = (right - gap).min(width - RIGHT);
        let text = wrap(&value, cells(end - start))?;
        Ok(Self {
            bookmark: value,
            text,
            direction: wrap(direction, cells(width - LEFT - RIGHT))?,
            number,
            left,
            right,
            start,
        })
    }

    fn height(&self) -> usize {
        self.text.len() + self.direction.len() + usize::from(!self.direction.is_empty())
    }
}

struct Row {
    text: String,
    emphasis: Vec<Emphasis>,
    kind: &'static str,
    block: usize,
}

pub(super) fn lines(
    block: &Block,
    width: f64,
    paired: bool,
) -> Result<(&'static str, Vec<Printed>)> {
    let (kind, columns) = match block.kind {
        Kind::Action => ("action", cells(width - LEFT - RIGHT)),
        Kind::Transition => ("transition", cells(width - LEFT - RIGHT)),
        Kind::Parenthetical => (
            "parenthetical",
            if paired {
                dual::columns(width) - 2 * dual::INDENT
            } else {
                cells(width - ASIDE - 208.8)
            },
        ),
        Kind::Dialogue => (
            "dialogue",
            if paired {
                dual::columns(width)
            } else {
                cells(width - 2.0 * DIALOGUE)
            },
        ),
    };
    let rows = if block.kind == Kind::Parenthetical {
        let trimmed = block.text.trim();
        let value = screenplay::parenthetical(trimmed);
        let start = text::leading_units(&block.text);
        let mut styles = emphasis::slice(
            &block.emphasis,
            start,
            start + trimmed.encode_utf16().count(),
        );
        if value.len() > trimmed.len() {
            // Generated parentheses are not part of the authored selection.
            emphasis::shift(&mut styles, 1);
        }
        text::marked(&value, columns, &styles, false)?
    } else {
        text::marked(
            &block.text,
            columns,
            &block.emphasis,
            block.kind == Kind::Transition,
        )?
    };
    Ok((kind, rows))
}

/// One action, transition or uninterrupted speech, including parentheticals.
/// A break position can also start a previously issued sheet.
#[derive(Default)]
struct Run {
    rows: Vec<Row>,
    cuts: BTreeMap<usize, Option<usize>>,
    force: bool,
    spoken: bool,
    cue: Vec<String>,
    continued: Vec<String>,
}

impl Run {
    fn build(
        scene: &Scene,
        blocks: std::ops::Range<usize>,
        name: &str,
        width: f64,
        locks: &Plan,
        scene_index: usize,
        paired: bool,
    ) -> Result<Self> {
        let mut run = Run::default();
        let spoken = scene.blocks[blocks.clone()]
            .iter()
            .any(|b| b.kind == Kind::Dialogue && !b.text.trim().is_empty());
        let mut after_dialogue = 0;
        for i in blocks {
            let b = &scene.blocks[i];
            if b.page_break_before {
                // A break requested on dialogue also carries its preceding
                // parenthetical onto the new page, along with the character cue.
                if after_dialogue == 0 {
                    run.force = true;
                } else {
                    run.cuts.entry(after_dialogue).or_default();
                }
            }
            if b.text.trim().is_empty() {
                continue;
            }
            let (kind, lines) = lines(b, width, paired)?;
            if run.rows.len() + lines.len() > MAX_LINES {
                return Err(Invalid(LIMIT));
            }
            if let Some(breaks) = locks.blocks.get(&(scene_index, i)) {
                // Frozen sheets contain only printed rows. Count those rows,
                // retaining hard blank lines inside each composed fragment.
                let mut breaks = breaks.iter().copied().peekable();
                for (ordinal, (offset, _)) in lines
                    .iter()
                    .enumerate()
                    .filter(|(_, s)| !s.text.is_empty())
                    .enumerate()
                {
                    if let Some((_, slot)) = breaks.next_if(|&(row, _)| row == ordinal) {
                        let at = if offset == 0 && spoken {
                            after_dialogue
                        } else {
                            run.rows.len() + offset
                        };
                        run.cuts.insert(at, Some(slot));
                    }
                }
            }
            run.rows.extend(lines.into_iter().map(|line| Row {
                text: line.text,
                emphasis: line.emphasis,
                kind,
                block: i,
            }));
            if b.kind == Kind::Dialogue {
                after_dialogue = run.rows.len();
            }
        }
        run.cuts
            .retain(|&at, slot| at < after_dialogue || (after_dialogue == 0 && slot.is_some()));
        run.cuts.insert(run.rows.len(), None);
        run.spoken = spoken;
        if run.spoken && !name.trim().is_empty() {
            let name = name.trim().to_uppercase();
            let columns = if paired {
                dual::columns(width)
            } else {
                cells(width - RIGHT - CHARACTER)
            };
            run.cue = wrap(&name, columns)?;
            let continued = name.split('(').skip(1).any(|part| {
                matches!(
                    part.replace([' ', '.', '\'', '’'], "").as_str(),
                    "CONT)" | "CONTD)" | "CONTINUED)"
                )
            });
            run.continued = if continued {
                run.cue.clone()
            } else {
                wrap(&format!("{name} (CONT'D)"), columns)?
            };
        }
        Ok(run)
    }
}

/// Prefer complete short speeches. Where a break is necessary, leave two
/// substantive rows on either side and keep the next line's direction with it.
fn fit(rows: &[Row], room: usize, spoken: bool, marker: bool, more: bool) -> Option<usize> {
    if rows.len() + usize::from(marker && more) <= room {
        return Some(rows.len());
    }
    let limit = room
        .saturating_sub(usize::from(marker))
        .min(rows.len().saturating_sub(2));
    let substantive = |row: &Row| !row.text.is_empty() && (!spoken || row.kind == "dialogue");
    let opening = (0..limit).filter(|&i| substantive(&rows[i])).nth(1)? + 1;
    let mut fallback = None;
    for end in (opening..=limit).rev() {
        let last = &rows[end - 1];
        if !substantive(last) {
            continue;
        }
        if rows[end..]
            .iter()
            .filter(|row| substantive(row))
            .nth(1)
            .is_none()
        {
            continue;
        }
        let best = *fallback.get_or_insert(end);
        if best - end > 3 {
            break;
        }
        if last.text.ends_with(['.', '?', '!', '。', '？', '！']) || last.block != rows[end].block
        {
            return Some(end);
        }
    }
    fallback
}

impl<'a> Writer<'a> {
    pub(super) fn new(layout: &'a mut Layout, locks: &'a mut Plan) -> Self {
        Self {
            capacity: layout.capacity(),
            layout,
            locks,
            page: 0,
            cursor: 0,
            count: 0,
            bytes: 0,
            scene: 0,
        }
    }

    pub(super) fn excerpt(&mut self, index: usize) -> Result<()> {
        self.scene = index;
        self.new_page()
    }

    fn new_page(&mut self) -> Result<()> {
        self.page += 1;
        if self.page > MAX_PAGES {
            return Err(Invalid(LIMIT));
        }
        self.cursor = 0;
        self.locks.open();
        let mut page = Page {
            number: self.page,
            label: None,
            lines: Vec::new(),
        };
        if self.page > 1 {
            let folio = format!("{}.", self.page);
            let x = self.layout.width - RIGHT - measure(&folio);
            page.lines.push(Line::new("folio", folio, x, 36.0));
            self.count += 1;
        }
        self.layout.pages.push(page);
        Ok(())
    }

    fn advance(&mut self, slot: usize) -> Result<()> {
        if self.cursor != 0 {
            self.new_page()?;
        }
        self.locks.assign(slot);
        Ok(())
    }

    fn print(
        &mut self,
        kind: &'static str,
        text: &str,
        x: f64,
        block: Option<usize>,
        emphasis: &[Emphasis],
    ) -> Result<()> {
        if text.is_empty() {
            return Ok(());
        }
        self.count += 1;
        self.bytes += text.len();
        if self.bytes > MAX_TEXT || self.count > MAX_LINES {
            return Err(Invalid(LIMIT));
        }
        debug_assert!(self.cursor < self.capacity);
        let mut line = Line::new(kind, text.into(), x, baseline(self.cursor));
        line.scene = Some(self.scene);
        line.block = block;
        line.emphasis = emphasis.to_vec();
        self.layout.pages.last_mut().unwrap().lines.push(line);
        Ok(())
    }

    fn heading(&mut self, head: Heading) -> Result<()> {
        if let Some(number) = &head.number {
            self.print("number", number, head.left, None, &[])?;
            self.print("number", number, head.right, None, &[])?;
        }
        // Use the unsplit title for the outline, even if a long word wraps.
        let mut bookmark = Some(head.bookmark);
        for line in head.text {
            self.print("heading", &line, head.start, None, &[])?;
            self.layout
                .pages
                .last_mut()
                .unwrap()
                .lines
                .last_mut()
                .unwrap()
                .bookmark = bookmark.take();
            self.cursor += 1;
        }
        if !head.direction.is_empty() {
            self.cursor += 1;
            for line in head.direction {
                self.print("direction", &line, LEFT, None, &[])?;
                self.cursor += 1;
            }
        }
        Ok(())
    }

    pub(super) fn scene<'s>(
        &mut self,
        scene: &Scene,
        cast: &HashMap<&str, &str>,
        heading: Heading,
        runs: impl Iterator<Item = screenplay::Speech<'s>>,
    ) -> Result<()> {
        let width = self.layout.width;
        let mut head = Some(heading);
        if let Some(&slot) = self.locks.headings.get(&self.scene) {
            self.advance(slot)?;
        }
        if scene.page_break_before && self.cursor != 0 {
            self.new_page()?;
        }
        if !scene.omitted {
            let mut runs = runs.peekable();
            let mut pending = false;
            while let Some(left) = runs.next() {
                let right = runs.next_if(|speech| speech.right);
                let paired = right.is_some();
                let build = |speech: screenplay::Speech<'_>| {
                    let name = cast.get(speech.speaker).copied().unwrap_or_default();
                    Run::build(
                        scene,
                        speech.range,
                        &screenplay::cue_label(name, speech.extension),
                        width,
                        self.locks,
                        self.scene,
                        paired,
                    )
                };
                let run = build(left)?;
                let right = right.map(build).transpose()?;
                pending |= run.force;
                if run.rows.is_empty() {
                    continue;
                }
                if pending && self.cursor > 0 {
                    self.new_page()?;
                }
                pending = false;
                if let Some(right) = right {
                    self.dual([&run, &right], head.take())?;
                } else {
                    self.run(&run, head.take())?;
                }
            }
        }
        if let Some(head) = head {
            if head.height() > self.capacity {
                return Err(Invalid(TOO_TALL));
            }
            if self.cursor > 0 {
                if self.cursor + 2 + head.height() > self.capacity {
                    self.new_page()?;
                } else {
                    self.cursor += 2;
                }
            }
            self.heading(head)?;
        }
        Ok(())
    }

    fn run(&mut self, run: &Run, mut head: Option<Heading>) -> Result<()> {
        let marker = !run.cue.is_empty();
        let mut start = 0;
        for (&end, &slot) in &run.cuts {
            let more = end < run.rows.len();
            let mut stop = end;
            while stop > start && run.rows[stop - 1].text.is_empty() {
                stop -= 1;
            }
            while start < stop {
                let rows = &run.rows[start..stop];
                let cue = if start == 0 { &run.cue } else { &run.continued };
                let gap = if self.cursor == 0 {
                    0
                } else if head.is_some() {
                    2
                } else {
                    1
                };
                let prefix = head.as_ref().map_or(0, |h| h.height() + 1) + cue.len() + gap;
                let available = self.capacity.saturating_sub(self.cursor + prefix);
                let take = fit(rows, available, run.spoken, marker, more);
                if self.cursor > 0
                    && take.is_none_or(|n| n < rows.len() && run.spoken && rows.len() <= 6)
                {
                    self.new_page()?;
                    continue;
                }
                let take = take.ok_or(Invalid(TOO_TALL))?;
                self.cursor += gap;
                if let Some(heading) = head.take() {
                    self.heading(heading)?;
                    self.cursor += 1;
                }
                for name in cue {
                    self.print("character", name, CHARACTER, Some(rows[0].block), &[])?;
                    self.cursor += 1;
                }
                for row in &rows[..take] {
                    let x = match row.kind {
                        "dialogue" => DIALOGUE,
                        "parenthetical" => ASIDE,
                        "transition" => self.layout.width - RIGHT - measure(&row.text),
                        _ => LEFT,
                    };
                    self.print(row.kind, &row.text, x, Some(row.block), &row.emphasis)?;
                    self.cursor += 1;
                }
                start += take;
                if start < run.rows.len() {
                    if marker {
                        self.print("more", "(MORE)", CHARACTER, Some(rows[take - 1].block), &[])?;
                    }
                    self.new_page()?;
                    while start < end && run.rows[start].text.is_empty() {
                        start += 1;
                    }
                }
            }
            if let Some(slot) = slot {
                self.advance(slot)?;
            }
        }
        Ok(())
    }
}
