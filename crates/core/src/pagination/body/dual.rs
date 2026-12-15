//! Both speeches share a top edge and a page, but wrap, break, and carry
//! continuation cues independently. The following paragraph clears both.
use super::{
    CELL, Heading, Invalid, LEFT, RIGHT, Result, Row, Run, TOO_TALL, Writer, cells, fit, measure,
};
use std::collections::BTreeMap;

pub(super) const INDENT: usize = 2;

pub(super) fn columns(width: f64) -> usize {
    // Three cells of clear space at minimum, including on narrower A4 paper.
    cells((width - LEFT - RIGHT - 3.0 * CELL) / 2.0)
}

struct Fragment<'a> {
    cue: &'a [String],
    rows: &'a [Row],
    more: bool,
}

fn fragment(run: &Run, start: usize, end: usize, room: usize, fresh: bool) -> Option<Fragment<'_>> {
    if start == end {
        return Some(Fragment {
            cue: &[],
            rows: &[],
            more: false,
        });
    }
    let rows = &run.rows[start..end];
    let cue = if start == 0 { &run.cue } else { &run.continued };
    let limit = room.checked_sub(cue.len())?;
    let take = fit(rows, limit, true, true, end < run.rows.len())?;
    if !fresh && take < rows.len() && rows.len() <= 6 {
        return None;
    }
    Some(Fragment {
        cue,
        rows: &rows[..take],
        more: start + take < run.rows.len(),
    })
}

impl Writer<'_> {
    fn column(&mut self, x: f64, part: &Fragment<'_>) -> Result<()> {
        let Some(first) = part.rows.first() else {
            return Ok(());
        };
        let width = columns(self.layout.width) as f64 * CELL;
        let center = |s: &str| x + (width - measure(s)) / 2.0;
        for line in part.cue {
            self.print("character", line, center(line), Some(first.block), &[])?;
            self.cursor += 1;
        }
        for row in part.rows {
            let inset = if row.kind == "parenthetical" {
                INDENT as f64 * CELL
            } else {
                0.0
            };
            self.print(
                row.kind,
                &row.text,
                x + inset,
                Some(row.block),
                &row.emphasis,
            )?;
            self.cursor += 1;
        }
        if part.more {
            let block = part.rows.last().unwrap().block;
            self.print("more", "(MORE)", center("(MORE)"), Some(block), &[])?;
            self.cursor += 1;
        }
        Ok(())
    }

    pub(super) fn dual(&mut self, runs: [&Run; 2], mut head: Option<Heading>) -> Result<()> {
        let mut cuts: BTreeMap<usize, [Option<usize>; 2]> = BTreeMap::new();
        for (side, run) in runs.iter().enumerate() {
            for (&row, &slot) in &run.cuts {
                if let Some(slot) = slot {
                    cuts.entry(slot).or_default()[side] = Some(row);
                }
            }
        }
        // For each locked sheet, stop each column at its own next anchor.
        // A column can skip a supplement occupied entirely by its partner.
        let mut sheets = Vec::with_capacity(cuts.len() + 1);
        let mut stop = runs.map(|r| r.rows.len());
        for (slot, offsets) in cuts.into_iter().rev() {
            sheets.push((Some(slot), stop));
            if offsets.contains(&Some(0)) {
                stop = [0; 2];
                break;
            }
            for side in 0..2 {
                if let Some(row) = offsets[side] {
                    stop[side] = row;
                }
            }
        }
        sheets.push((None, stop));
        let right = self.layout.width - RIGHT - columns(self.layout.width) as f64 * CELL;
        let mut start = [0; 2];
        for (slot, mut end) in sheets.into_iter().rev() {
            if let Some(slot) = slot {
                self.advance(slot)?;
            }
            for side in 0..2 {
                while end[side] > start[side] && runs[side].rows[end[side] - 1].text.is_empty() {
                    end[side] -= 1;
                }
            }
            while start != end {
                let fresh = self.cursor == 0;
                let gap = if fresh {
                    0
                } else if head.is_some() {
                    2
                } else {
                    1
                };
                let prefix = gap + head.as_ref().map_or(0, |h| h.text.len() + 1);
                let room = self.capacity.saturating_sub(self.cursor + prefix);
                let [Some(a), Some(b)] =
                    [0, 1].map(|i| fragment(runs[i], start[i], end[i], room, fresh))
                else {
                    if fresh {
                        return Err(Invalid(TOO_TALL));
                    }
                    self.new_page()?;
                    continue;
                };
                self.cursor += gap;
                if let Some(heading) = head.take() {
                    self.heading(heading)?;
                    self.cursor += 1;
                }
                let top = self.cursor;
                self.column(LEFT, &a)?;
                let bottom = self.cursor;
                self.cursor = top;
                self.column(right, &b)?;
                self.cursor = self.cursor.max(bottom);
                for (i, part) in [a, b].iter().enumerate() {
                    start[i] += part.rows.len();
                    while start[i] < end[i] && runs[i].rows[start[i]].text.is_empty() {
                        start[i] += 1;
                    }
                }
                if start != end {
                    self.new_page()?;
                }
            }
            // Advance over authored blank rows trimmed at a locked boundary.
            for i in 0..2 {
                while start[i] < runs[i].rows.len() && runs[i].rows[start[i]].text.is_empty() {
                    start[i] += 1;
                }
            }
        }
        Ok(())
    }
}
