//! Each issued sheet owns a span of the script. Recompose the new script in
//! reading order, carrying a sheet's overflow until the next surviving anchor.
//! Prior sheets supply positions and labels only, never text for the new copy.
use super::{Invalid, LIMIT, Layout, Line, MAX_PAGES, Page, Project, RIGHT, Result, body, measure};
use crate::{
    model::{Block, Kind},
    screenplay,
};
use std::collections::{BTreeMap, HashMap, HashSet};

const BAD_BASE: &str = "The issued screenplay has inconsistent page boundaries";

#[derive(Default)]
pub(super) struct Plan {
    labels: Vec<String>,
    pub(super) headings: HashMap<usize, usize>,
    pub(super) blocks: HashMap<(usize, usize), Vec<(usize, usize)>>,
    pub(super) numbers: Vec<Option<String>>,
    // The original sheet that owns each page of the newly composed body.
    slots: Vec<usize>,
}

struct Printed<'a> {
    rows: Vec<(&'a str, usize)>,
}

struct Anchor {
    scene: usize,
    block: Option<usize>,
    row: usize,
    slot: usize,
    // At a dual-dialogue boundary the second column may have its own
    // continuation, with a different paragraph and wrapped row.
    companion: Option<(usize, usize)>,
}

/// Issued pages read down both columns, not through the entire left speech
/// before the first row on the right. Align each side in its own reading
/// order, then combine their boundaries into a single sequence of sheets.
#[derive(Default)]
struct PairedAnchors {
    sheets: BTreeMap<usize, [Option<(usize, usize)>; 2]>,
    opening: Option<(usize, usize)>,
}

impl PairedAnchors {
    fn column(&mut self, side: usize, first: usize, anchors: &[Anchor]) {
        for a in Plan::ordered(anchors) {
            let block = a.block.expect("Speech anchors always belong to paragraphs");
            if block <= first && a.row == 0 {
                // Pairing two formerly separate speeches must not postpone
                // the second speaker's entrance.
                let position = (a.slot, block);
                self.opening = Some(self.opening.map_or(position, |key| key.min(position)));
            } else {
                self.sheets.entry(a.slot).or_default()[side].get_or_insert((block, a.row));
            }
        }
    }

    fn append(mut self, scene: usize, anchors: &mut Vec<Anchor>) {
        if let Some((slot, block)) = self.opening {
            let first = self.sheets.keys().next().copied().unwrap_or(slot).min(slot);
            self.sheets.insert(first, [Some((block, 0)), None]);
        }
        for (slot, [a, b]) in self.sheets {
            let (block, row) = a.or(b).expect("A sheet has at least one column");
            anchors.push(Anchor {
                scene,
                block: Some(block),
                row,
                slot,
                companion: a.and(b),
            });
        }
    }
}

impl Plan {
    pub(super) fn new(
        project: &Project,
        layout: &Layout,
        base: Option<(&Project, &Layout)>,
        show_numbers: bool,
    ) -> Result<Self> {
        let Some((old, proof)) = base else {
            return Ok(Self::default());
        };
        if layout.width != proof.width
            || layout.height != proof.height
            || proof.pages.len() > MAX_PAGES
        {
            return Err(Invalid(BAD_BASE));
        }
        let mut plan = Self::default();
        if show_numbers && project.scenes.iter().all(|s| s.production_number.is_none()) {
            plan.numbers = scene_numbers(old, proof, project)?;
        }
        let mut headings = HashMap::new();
        let mut blocks = HashMap::new();
        let mut seen = HashSet::new();
        for page in proof.pages.iter().filter(|p| p.number != 0) {
            let slot = plan.labels.len();
            let label = page
                .label
                .clone()
                .unwrap_or_else(|| page.number.to_string());
            let suffix = label.trim_start_matches(|c: char| c.is_ascii_digit());
            if suffix == label
                || !suffix.bytes().all(|c| c.is_ascii_uppercase())
                || label.len() > 32
                || !seen.insert(label.clone())
            {
                return Err(Invalid(BAD_BASE));
            }
            plan.labels.push(label);
            for line in &page.lines {
                if !matches!(
                    line.kind.as_str(),
                    "heading" | "dialogue" | "action" | "parenthetical" | "transition"
                ) {
                    continue;
                }
                let scene = line
                    .scene
                    .and_then(|i| old.scenes.get(i))
                    .ok_or(Invalid(BAD_BASE))?;
                if line.kind == "heading" {
                    headings.entry(scene.id.as_str()).or_insert(slot);
                } else {
                    let block = line
                        .block
                        .and_then(|i| scene.blocks.get(i))
                        .ok_or(Invalid(BAD_BASE))?;
                    let printed = blocks
                        .entry(block.id.as_str())
                        .or_insert_with(|| Printed { rows: Vec::new() });
                    printed.rows.push((line.text.as_str(), slot));
                }
            }
        }

        let mut anchors = Vec::new();
        for (i, scene) in project.scenes.iter().enumerate() {
            if let Some(&slot) = headings.get(scene.id.as_str()) {
                anchors.push(Anchor {
                    scene: i,
                    block: None,
                    row: 0,
                    slot,
                    companion: None,
                });
            }
            if scene.omitted {
                continue;
            }
            let mut runs = screenplay::runs(scene).into_iter().peekable();
            while let Some(left) = runs.next() {
                let right = runs.next_if(|speech| speech.right);
                let paired = right.is_some();
                let collect =
                    |speech: screenplay::Speech<'_>, out: &mut Vec<Anchor>| -> Result<()> {
                        for j in speech.range {
                            let block = &scene.blocks[j];
                            if let Some(prior) = blocks.get(block.id.as_str())
                                && !block.text.trim().is_empty()
                            {
                                prior.anchors(block, layout.width, paired, |row, slot| {
                                    out.push(Anchor {
                                        scene: i,
                                        block: Some(j),
                                        row,
                                        slot,
                                        companion: None,
                                    })
                                })?;
                            }
                        }
                        Ok(())
                    };
                if let Some(right) = right {
                    let mut pair = PairedAnchors::default();
                    for (side, speech) in [left, right].into_iter().enumerate() {
                        let first = speech
                            .range
                            .clone()
                            .find(|&j| {
                                let b = &scene.blocks[j];
                                b.kind == Kind::Dialogue && !b.text.trim().is_empty()
                            })
                            .ok_or(Invalid(BAD_BASE))?;
                        let mut column = Vec::new();
                        collect(speech, &mut column)?;
                        pair.column(side, first, &column);
                    }
                    pair.append(i, &mut anchors);
                } else {
                    collect(left, &mut anchors)?;
                }
            }
        }
        plan.retain_ordered(&anchors);
        Ok(plan)
    }

    /// Moved blocks may disagree about the order of the issued pages. Take
    /// the longest nondecreasing subsequence in the NEW script, O(n log n).
    /// Only the first surviving position per sheet needs a hard boundary.
    fn ordered(anchors: &[Anchor]) -> Vec<&Anchor> {
        let mut tails: Vec<usize> = Vec::new();
        let mut previous = Vec::with_capacity(anchors.len());
        for (i, a) in anchors.iter().enumerate() {
            let at = tails.partition_point(|&last| anchors[last].slot <= a.slot);
            previous.push(at.checked_sub(1).map(|p| tails[p]));
            if at == tails.len() {
                tails.push(i);
            } else {
                tails[at] = i;
            }
        }
        let mut ordered = Vec::with_capacity(tails.len());
        let mut i = tails.last().copied();
        while let Some(index) = i {
            ordered.push(&anchors[index]);
            i = previous[index];
        }
        ordered.reverse();
        ordered
    }

    fn retain_ordered(&mut self, anchors: &[Anchor]) {
        let mut last_slot = 0;
        for a in Self::ordered(anchors) {
            if a.slot > last_slot {
                last_slot = a.slot;
                if let Some(j) = a.block {
                    self.blocks
                        .entry((a.scene, j))
                        .or_default()
                        .push((a.row, a.slot));
                    if let Some((other, row)) = a.companion {
                        self.blocks
                            .entry((a.scene, other))
                            .or_default()
                            .push((row, a.slot));
                    }
                } else {
                    self.headings.insert(a.scene, a.slot);
                }
            }
        }
    }

    pub(super) fn open(&mut self) {
        self.slots
            .push(self.slots.last().copied().unwrap_or_default());
    }

    pub(super) fn assign(&mut self, next: usize) {
        if let Some(slot) = self.slots.last_mut() {
            *slot = next;
        }
    }

    pub(super) fn label(self, layout: &mut Layout) -> Result<()> {
        if self.labels.is_empty() {
            for page in &mut layout.pages {
                page.label = Some(if page.number == 0 {
                    "Title".to_owned()
                } else {
                    page.number.to_string()
                });
            }
            return Ok(());
        }
        let mut pages = std::mem::take(&mut layout.pages).into_iter().peekable();
        if let Some(mut page) = pages.next_if(|p| p.number == 0) {
            page.label = Some("Title".to_owned());
            layout.pages.push(page);
        }
        let mut pages = self.slots.into_iter().zip(pages).peekable();
        let mut reserved: HashSet<_> = self.labels.iter().cloned().collect();
        let mut number = 0;
        for (slot, label) in self.labels.iter().enumerate() {
            let prefix = self
                .labels
                .get(slot + 1)
                .filter(|next| next.strip_prefix(label).is_some_and(|s| s.starts_with('A')))
                .unwrap_or(label);
            let mut ordinal = 0;
            let mut page_label = label.clone();
            loop {
                if layout.pages.len() == MAX_PAGES {
                    return Err(Invalid(LIMIT));
                }
                number += 1;
                let mut page = if let Some((_, page)) = pages.next_if(|(s, _)| *s == slot) {
                    page
                } else {
                    omitted(layout)
                };
                page.number = number;
                page.lines.retain(|line| line.kind != "folio");
                if number > 1 {
                    let folio = format!("{page_label}.");
                    let x = layout.width - RIGHT - measure(&folio);
                    page.lines.insert(0, Line::new("folio", folio, x, 36.0));
                }
                page.label = Some(page_label);
                layout.pages.push(page);
                if pages.peek().is_none_or(|(s, _)| *s != slot) {
                    break;
                }
                // Leave room for the revision header even after many nested insertions.
                page_label = supplement(prefix, &mut ordinal, &mut reserved, 20);
            }
        }
        if pages.next().is_some() {
            return Err(Invalid(BAD_BASE));
        }
        Ok(())
    }
}

/// Automatic numbers become stable at first issue. Blanks in a partially
/// numbered issue stay blank. A later explicit numbering scheme still wins.
fn scene_numbers(old: &Project, proof: &Layout, project: &Project) -> Result<Vec<Option<String>>> {
    let mut issued: HashMap<_, _> = old.scenes.iter().map(|s| (s.id.as_str(), None)).collect();
    let mut reserved = HashSet::new();
    for line in proof
        .pages
        .iter()
        .flat_map(|p| &p.lines)
        .filter(|l| l.kind == "number")
    {
        let scene = line
            .scene
            .and_then(|i| old.scenes.get(i))
            .ok_or(Invalid(BAD_BASE))?;
        issued.insert(scene.id.as_str(), Some(line.text.as_str()));
        reserved.insert(line.text.to_ascii_uppercase());
    }

    let survivors = project
        .scenes
        .iter()
        .any(|s| issued.contains_key(s.id.as_str()));
    let mut prefix = "00";
    let mut ordinal = 0;
    let mut numbers = Vec::with_capacity(project.scenes.len());
    for scene in &project.scenes {
        let number = if let Some(&prior) = issued.get(scene.id.as_str()) {
            if let Some(label) = prior {
                prefix = label;
                ordinal = 0;
            }
            prior.map(String::from)
        } else if survivors {
            Some(supplement(prefix, &mut ordinal, &mut reserved, 16))
        } else {
            loop {
                ordinal += 1;
                let label = format!("{ordinal:02}");
                if reserved.insert(label.clone()) {
                    break Some(label);
                }
            }
        };
        numbers.push(number);
    }
    Ok(numbers)
}

fn supplement(
    prefix: &str,
    ordinal: &mut usize,
    reserved: &mut HashSet<String>,
    limit: usize,
) -> String {
    loop {
        *ordinal += 1;
        let tail = suffix(*ordinal);
        let keep = limit - tail.len();
        let label = format!("{prefix:.keep$}{tail}");
        if reserved.insert(label.to_ascii_uppercase()) {
            return label;
        }
    }
}

impl Printed<'_> {
    /// Every printed row can be recovered exactly for unchanged paragraphs.
    /// On edits, align matching ends before assigning revised middle rows to
    /// their old offsets. Keep a surviving tail on its own sheet even if the
    /// first rows on that sheet were deleted.
    fn anchors(
        &self,
        block: &Block,
        width: f64,
        paired: bool,
        mut add: impl FnMut(usize, usize),
    ) -> Result<()> {
        let old = &self.rows;
        if old[0].1 == old.last().unwrap().1 {
            add(0, old[0].1);
            return Ok(());
        }
        // A paragraph can gain or lose a partner even if its wording is
        // untouched. Compare the newly wrapped rows at their actual width.
        let (old_tail, new_tail) = {
            let (_, rows) = body::lines(block, width, paired)?;
            // Styling does not change the page boundary of a printed row.
            let new: Vec<_> = rows
                .into_iter()
                .map(|line| line.text)
                .filter(|text| !text.is_empty())
                .collect();
            let prefix = old
                .iter()
                .zip(&new)
                .take_while(|((a, _), b)| a == b)
                .count();
            let tail = old[prefix..]
                .iter()
                .rev()
                .zip(new[prefix..].iter().rev())
                .take_while(|((a, _), b)| a == b)
                .count();
            (old.len() - tail, new.len() - tail)
        };
        let mut slot = None;
        for (i, &(_, sheet)) in old.iter().enumerate() {
            if i < old_tail && i >= new_tail {
                continue;
            }
            if slot != Some(sheet) {
                let row = if i < old_tail {
                    i
                } else {
                    new_tail + (i - old_tail)
                };
                add(row, sheet);
                slot = Some(sheet);
            }
        }
        Ok(())
    }
}

fn omitted(layout: &Layout) -> Page {
    let text = "PAGE OMITTED";
    let x = (layout.width - measure(text)) / 2.0;
    Page {
        number: 0,
        label: None,
        lines: vec![Line::new("omitted", text.into(), x, layout.height / 2.0)],
    }
}

fn suffix(mut n: usize) -> String {
    let mut letters = Vec::new();
    while n > 0 {
        n -= 1;
        letters.push((b'A' + (n % 26) as u8) as char);
        n /= 26;
    }
    letters.into_iter().rev().collect()
}
