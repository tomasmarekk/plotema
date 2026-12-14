use super::{
    CELL, Invalid, LEFT, LIMIT, Layout, Line, MAX_LINES, MAX_PAGES, MAX_TEXT, Page, Project, RIGHT,
    Result, baseline, cells, measure, wrap,
};
use crate::{
    model::{Kind, Scene},
    screenplay,
};
use std::collections::HashMap;

const CHARACTER: f64 = 266.4;
const ASIDE: f64 = 223.2;
const DIALOGUE: f64 = 180.0;
const TOO_TALL: &str = "A heading, character cue or parenthetical cannot fit with its text";

pub(super) fn compose(
    layout: &mut Layout,
    capacity: usize,
    project: &Project,
    show_numbers: bool,
    first: usize,
) -> Result<()> {
    let cast: HashMap<_, _> = project
        .characters
        .iter()
        .map(|c| (c.id.as_str(), c.name.as_str()))
        .collect();
    let locked = project.scenes.iter().any(|s| s.production_number.is_some());
    let mut writer = Writer {
        layout,
        capacity,
        page: 0,
        cursor: 0,
        count: 0,
        bytes: 0,
        scene: 0,
    };
    writer.new_page()?;
    for (index, scene) in project.scenes.iter().enumerate() {
        writer.scene = index;
        let number = if !show_numbers {
            None
        } else if locked {
            scene.production_number.clone()
        } else {
            Some(format!("{:02}", first + index))
        };
        writer.scene(scene, &cast, number)?;
    }
    Ok(())
}

struct Writer<'a> {
    layout: &'a mut Layout,
    capacity: usize,
    page: usize,
    cursor: usize,
    count: usize,
    bytes: usize,
    scene: usize,
}

struct Heading {
    bookmark: String,
    text: Vec<String>,
    number: Option<String>,
    left: f64,
    right: f64,
    start: f64,
}

impl Heading {
    fn new(width: f64, scene: &Scene, number: Option<String>) -> Result<Self> {
        // Hang short numbers outside the body. For long production identifiers,
        // inset the heading itself so both margin labels still fit on the paper.
        let w = number.as_deref().map_or(0.0, measure);
        let gap = 2.0 * CELL;
        let left = (LEFT - gap - w).max(36.0);
        let right = (width - RIGHT + gap).min(width - 36.0 - w);
        let start = (left + w + gap).max(LEFT);
        let end = (right - gap).min(width - RIGHT);
        let value = screenplay::heading(scene, true).to_uppercase();
        let text = wrap(&value, cells(end - start))?;
        Ok(Self {
            bookmark: value,
            text,
            number,
            left,
            right,
            start,
        })
    }
}

struct Row {
    text: String,
    kind: &'static str,
    block: usize,
}

/// One action, transition or uninterrupted speech, including parentheticals.
/// Explicit breaks within a speech are recorded as forced fragment boundaries.
#[derive(Default)]
struct Run {
    rows: Vec<Row>,
    cuts: Vec<usize>,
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
    ) -> Result<Self> {
        let mut run = Run::default();
        let mut after_dialogue = 0;
        for i in blocks {
            let b = &scene.blocks[i];
            if b.page_break_before {
                // A break requested on dialogue also carries its preceding
                // parenthetical onto the new page, along with the character cue.
                if after_dialogue == 0 {
                    run.force = true;
                } else if run.cuts.last() != Some(&after_dialogue) {
                    run.cuts.push(after_dialogue);
                }
            }
            if b.text.trim().is_empty() {
                continue;
            }
            let (kind, lines) = match b.kind {
                Kind::Action => ("action", wrap(&b.text, cells(width - LEFT - RIGHT))?),
                Kind::Transition => (
                    "transition",
                    wrap(&b.text.to_uppercase(), cells(width - LEFT - RIGHT))?,
                ),
                Kind::Parenthetical => (
                    "parenthetical",
                    wrap(
                        &screenplay::parenthetical(b.text.trim()),
                        cells(width - ASIDE - 208.8),
                    )?,
                ),
                Kind::Dialogue => ("dialogue", wrap(&b.text, cells(width - 2.0 * DIALOGUE))?),
            };
            if run.rows.len() + lines.len() > MAX_LINES {
                return Err(Invalid(LIMIT));
            }
            run.rows.extend(lines.into_iter().map(|text| Row {
                text,
                kind,
                block: i,
            }));
            if b.kind == Kind::Dialogue {
                after_dialogue = run.rows.len();
            }
        }
        run.cuts.retain(|&at| at < after_dialogue);
        run.cuts.push(run.rows.len());
        run.spoken = after_dialogue > 0;
        if run.spoken && !name.trim().is_empty() {
            let name = name.trim().to_uppercase();
            let columns = cells(width - RIGHT - CHARACTER);
            run.cue = wrap(&name, columns)?;
            run.continued = wrap(&format!("{name} (CONT'D)"), columns)?;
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

impl Writer<'_> {
    fn new_page(&mut self) -> Result<()> {
        self.page += 1;
        if self.page > MAX_PAGES {
            return Err(Invalid(LIMIT));
        }
        self.cursor = 0;
        let mut page = Page {
            number: self.page,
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

    fn print(
        &mut self,
        kind: &'static str,
        text: &str,
        x: f64,
        block: Option<usize>,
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
        self.layout.pages.last_mut().unwrap().lines.push(line);
        Ok(())
    }

    fn heading(&mut self, head: Heading) -> Result<()> {
        if let Some(number) = &head.number {
            self.print("number", number, head.left, None)?;
            self.print("number", number, head.right, None)?;
        }
        // Use the unsplit title for the outline, even if a long word wraps.
        let mut bookmark = Some(head.bookmark);
        for line in head.text {
            self.print("heading", &line, head.start, None)?;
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
        Ok(())
    }

    fn scene(
        &mut self,
        scene: &Scene,
        cast: &HashMap<&str, &str>,
        number: Option<String>,
    ) -> Result<()> {
        let width = self.layout.width;
        let mut head = Some(Heading::new(width, scene, number)?);
        if scene.page_break_before && self.cursor != 0 {
            self.new_page()?;
        }
        if !scene.omitted {
            // Resolve runs in linear time even when several parentheticals
            // precede the same speech and only the dialogue names a speaker.
            let mut ids = Vec::with_capacity(scene.blocks.len());
            let mut next = "";
            for (i, b) in scene.blocks.iter().enumerate().rev() {
                let key = screenplay::cue(scene, i);
                next = match b.kind {
                    Kind::Parenthetical if key.is_empty() => next,
                    Kind::Dialogue | Kind::Parenthetical => key,
                    _ => "",
                };
                ids.push(next);
            }
            ids.reverse();
            let mut i = 0;
            let mut pending = false;
            while i < scene.blocks.len() {
                let start = i;
                i += 1;
                if speech(scene.blocks[start].kind) {
                    while i < scene.blocks.len()
                        && speech(scene.blocks[i].kind)
                        && ids[start] == ids[i]
                    {
                        i += 1;
                    }
                }
                let name = cast.get(ids[start]).copied().unwrap_or_default();
                let run = Run::build(scene, start..i, name, width)?;
                pending |= run.force;
                if run.rows.is_empty() {
                    continue;
                }
                if pending && self.cursor > 0 {
                    self.new_page()?;
                }
                pending = false;
                self.run(&run, head.take())?;
            }
        }
        if let Some(head) = head {
            if head.text.len() > self.capacity {
                return Err(Invalid(TOO_TALL));
            }
            if self.cursor > 0 {
                if self.cursor + 2 + head.text.len() > self.capacity {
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
        for &end in &run.cuts {
            let more = end < run.rows.len();
            while start < end {
                let rows = &run.rows[start..end];
                let cue = if start == 0 { &run.cue } else { &run.continued };
                let gap = if self.cursor == 0 {
                    0
                } else if head.is_some() {
                    2
                } else {
                    1
                };
                let prefix = head.as_ref().map_or(0, |h| h.text.len() + 1) + cue.len() + gap;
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
                    self.print("character", name, CHARACTER, Some(rows[0].block))?;
                    self.cursor += 1;
                }
                for row in &rows[..take] {
                    let x = match row.kind {
                        "dialogue" => DIALOGUE,
                        "parenthetical" => ASIDE,
                        "transition" => self.layout.width - RIGHT - measure(&row.text),
                        _ => LEFT,
                    };
                    self.print(row.kind, &row.text, x, Some(row.block))?;
                    self.cursor += 1;
                }
                start += take;
                if start < run.rows.len() {
                    if marker {
                        self.print("more", "(MORE)", CHARACTER, Some(rows[take - 1].block))?;
                    }
                    self.new_page()?;
                    while start < end && run.rows[start].text.is_empty() {
                        start += 1;
                    }
                }
            }
        }
        Ok(())
    }
}

fn speech(kind: Kind) -> bool {
    matches!(kind, Kind::Dialogue | Kind::Parenthetical)
}
