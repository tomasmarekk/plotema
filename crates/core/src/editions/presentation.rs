//! Compare the actual printed rows. Metadata, internal IDs and off-page
//! edits do not mark a page. An unchanged page carries its previous stamp.
use super::{PageChange, Summary};
use crate::{
    Error, Result,
    model::Project,
    pagination::{self, Layout, Line, Page},
};
use std::collections::{BTreeSet, HashMap};
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

fn stamp(line: &Line) -> bool {
    matches!(line.kind.as_str(), "mark" | "revision")
}

fn content(page: &Page) -> Vec<&Line> {
    page.lines
        .iter()
        .filter(|l| !stamp(l) && l.kind != "folio")
        .collect()
}

fn equal(a: &Line, b: &Line) -> bool {
    a.kind == b.kind
        && a.bold == b.bold
        && a.text == b.text
        && a.x == b.x
        && a.emphasis == b.emphasis
}

fn same(a: &[&Line], b: &[&Line]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| equal(x, y) && x.y == y.y)
}

// A page contains at most a few dozen baselines. Align equal lines within
// that page so that inserting a row does not star every following row.
// Deletion-only gaps are marked at the nearest surviving row.
fn changed_rows(old: &[&Line], new: &[&Line]) -> BTreeSet<usize> {
    let mut rows = BTreeSet::new();
    let m = old.len();
    let n = new.len();
    let stride = n + 1;
    let mut table = vec![0usize; (m + 1) * stride];
    for i in (0..m).rev() {
        for j in (0..n).rev() {
            let k = i * stride + j;
            table[k] = if equal(old[i], new[j]) {
                1 + table[k + stride + 1]
            } else {
                table[k + stride].max(table[k + 1])
            };
        }
    }
    let (mut i, mut j) = (0, 0);
    let mut deleted = false;
    let mut gap_added = false;
    let y = |line: &Line| line.y.round() as usize;
    while i < m || j < n {
        let k = i * stride + j;
        if i < m && j < n && equal(old[i], new[j]) {
            if deleted && !gap_added {
                rows.insert(y(new[j]));
            }
            deleted = false;
            gap_added = false;
            i += 1;
            j += 1;
        } else if i < m && (j == n || table[k + stride] >= table[k + 1]) {
            deleted = true;
            i += 1;
        } else {
            rows.insert(y(new[j]));
            gap_added = true;
            j += 1;
        }
    }
    if deleted
        && !gap_added
        && let Some(last) = new.last()
    {
        rows.insert(y(last));
    }
    if rows.is_empty() {
        // A spacing change or a page which has lost every line.
        rows.insert(
            old.iter()
                .zip(new)
                .find_map(|(a, b)| (a.y != b.y).then_some(y(b)))
                .unwrap_or(81),
        );
    }
    rows
}

fn header(page: &mut Page, summary: &Summary) {
    let color = summary.color.to_ascii_uppercase();
    let text = format!("{color}  /  {}  /  #{}", summary.date, summary.seq);
    let name = summary.name.nfc().collect::<String>();
    let mut display = String::new();
    let mut width = 0;
    for cluster in name.graphemes(true) {
        let advance = cluster.width();
        if width + advance > 48 {
            display.push('…');
            break;
        }
        width += advance;
        display.push_str(cluster);
    }
    page.lines.push(Line::new("revision", text, 108.0, 36.0));
    page.lines.push(Line::new("revision", display, 108.0, 50.0));
}

pub(super) fn present(
    project: &Project,
    summary: &Summary,
    base: Option<(&Project, &Layout, &[PageChange])>,
) -> Result<(Layout, Vec<PageChange>)> {
    let mut layout = pagination::locked(
        project,
        &summary.paper,
        summary.include_title,
        summary.show_numbers,
        base.map(|(p, l, _)| (p, l)),
    )?;
    let mut prior = HashMap::new();
    if let Some((_, layout, changes)) = base {
        if layout.pages.len() != changes.len() {
            return Err(Error::Corrupt);
        }
        for (p, c) in layout.pages.iter().zip(changes) {
            let label = p.label.as_deref().ok_or(Error::Corrupt)?;
            if prior.insert(label, (p, c)).is_some() {
                return Err(Error::Corrupt);
            }
        }
    }
    let mut changes = Vec::with_capacity(layout.pages.len());
    for page in &mut layout.pages {
        let label = page.label.as_deref().ok_or(Error::Corrupt)?;
        let old = prior.remove(label);
        let current = content(page);
        let previous = old.map(|(p, _)| content(p)).unwrap_or_default();
        if let Some((p, c)) = old
            && same(&previous, &current)
        {
            page.lines
                .extend(p.lines.iter().filter(|l| stamp(l)).cloned());
            changes.push(PageChange {
                number: page.number,
                kind: "unchanged".into(),
                marks: c.marks,
                issued: c.issued,
            });
            continue;
        }
        let kind = if base.is_none() {
            "original"
        } else if current.iter().any(|l| l.kind == "omitted") {
            "omitted"
        } else if old.is_none() {
            "inserted"
        } else {
            "revised"
        };
        let rows = if base.is_some() {
            changed_rows(&previous, &current)
        } else {
            BTreeSet::new()
        };
        changes.push(PageChange {
            number: page.number,
            kind: kind.into(),
            marks: rows.len(),
            issued: summary.seq,
        });
        header(page, summary);
        for y in rows {
            let mut mark = Line::new("mark", "*".into(), layout.width - 24.0, y as f64);
            mark.bold = true;
            page.lines.push(mark);
        }
    }
    if !prior.is_empty() {
        return Err(Error::Invalid("The new edition would lose a locked page"));
    }
    Ok((layout, changes))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn lines(values: &[&str]) -> Vec<Line> {
        values
            .iter()
            .enumerate()
            .map(|(i, s)| Line::new("action", s.to_string(), 108.0, 81.0 + (i as f64) * 12.0))
            .collect()
    }
    fn marks(a: &[&str], b: &[&str]) -> Vec<usize> {
        let a = lines(a);
        let b = lines(b);
        changed_rows(&a.iter().collect::<Vec<_>>(), &b.iter().collect::<Vec<_>>())
            .into_iter()
            .collect()
    }
    #[test]
    fn inserted_and_rewritten_lines_do_not_mark_the_unchanged_tail() {
        assert_eq!(marks(&["A", "C", "D"], &["A", "B", "C", "D"]), [93]);
        assert_eq!(marks(&["A", "B", "C", "D"], &["A", "B2", "C", "D"]), [93]);
        assert_eq!(marks(&["A", "B", "C"], &["B", "C"]), [81]);
        assert_eq!(marks(&["A", "B", "C"], &["A", "B"]), [93]);
        assert_eq!(marks(&["A", "B", "C", "D"], &["A", "X", "D"]), [93]);
        assert_eq!(marks(&[], &["A", "B", "C"]), [81, 93, 105]);
        assert_eq!(marks(&["A"], &[]), [81]);
    }
    #[test]
    fn scene_ids_and_metadata_are_not_printed_changes() {
        let a = lines(&["A"]);
        let mut b = lines(&["A"]);
        b[0].scene = Some(54);
        b[0].block = Some(199);
        assert!(same(&[&a[0]], &[&b[0]]));
        b[0].y += 12.0;
        assert!(!same(&[&a[0]], &[&b[0]]));
        assert_eq!(changed_rows(&[&a[0]], &[&b[0]]), BTreeSet::from([93]));
    }
}
