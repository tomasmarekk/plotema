//! Lossless three-way text comparison for one field selected by the writer.
//! No document reads or decisions here. The result is a suggestion and the
//! existing custom resolution still has to pass the revision and review checks.
use crate::{Error::Invalid, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use unicode_segmentation::UnicodeSegmentation;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    id: String,
    base: String,
    local: String,
    latest: String,
}

pub(crate) fn preview(request: Request) -> Result<Value> {
    let Request {
        id,
        base,
        local,
        latest,
    } = request;
    if id.is_empty()
        || [&base, &local, &latest]
            .iter()
            .any(|s| s.len() > 512 * 1024)
    {
        return Err(Invalid("Invalid wording comparison"));
    }
    Ok(json!(compare(&base, &local, &latest)))
}

#[derive(Serialize, Debug)]
struct Comparison {
    coarse: bool,
    parts: Vec<Part>,
}

#[derive(Serialize, Debug)]
#[serde(untagged)]
enum Part {
    Same(String),
    Change {
        base: String,
        local: String,
        latest: String,
    },
}

// Use Unicode word boundaries, but never offer half a grapheme (e.g. an
// Indic conjunct or a family emoji) as an independent editorial decision.
fn words(text: &str) -> Option<Vec<&str>> {
    let mut boundaries = text.grapheme_indices(true).map(|(i, _)| i).peekable();
    let mut tokens = Vec::new();
    let mut start = 0;
    for (i, _) in text.split_word_bound_indices().skip(1) {
        while boundaries.peek().is_some_and(|&p| p < i) {
            boundaries.next();
        }
        if boundaries.peek() == Some(&i) {
            tokens.push(&text[start..i]);
            start = i;
            if tokens.len() >= 16384 {
                return None;
            }
        }
    }
    if start < text.len() {
        tokens.push(&text[start..]);
    }
    Some(tokens)
}

struct Edit {
    start: usize,
    end: usize,
    text: String,
    mine: bool,
}

// Anchor on words in preference to matching incidental spaces. Trim common
// ends before budgeting the matrix so long lines with small edits stay precise.
fn edits(a: &[&str], b: &[&str], mine: bool) -> Option<Vec<Edit>> {
    let offset = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    let (a, b) = (&a[offset..], &b[offset..]);
    let tail = a
        .iter()
        .rev()
        .zip(b.iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    let (a, b) = (&a[..a.len() - tail], &b[..b.len() - tail]);
    let width = b.len() + 1;
    let size = (a.len() + 1) * width;
    if size > 1_500_000 {
        return None;
    }
    let mut score = vec![0u32; size];
    for i in (0..a.len()).rev() {
        let weight = if a[i].trim().is_empty() { 1 } else { 4 };
        for j in (0..b.len()).rev() {
            let k = i * width + j;
            score[k] = if a[i] == b[j] {
                weight + score[k + width + 1]
            } else {
                score[k + width].max(score[k + 1])
            };
        }
    }
    let mut changes = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < a.len() || j < b.len() {
        let (from, start) = (i, j);
        while i < a.len() || j < b.len() {
            if i < a.len() && j < b.len() && a[i] == b[j] {
                break;
            }
            let k = i * width + j;
            if j == b.len() || (i < a.len() && score[k + width] >= score[k + 1]) {
                i += 1;
            } else {
                j += 1;
            }
        }
        if i != from || j != start {
            changes.push(Edit {
                start: offset + from,
                end: offset + i,
                text: b[start..j].concat(),
                mine,
            });
            if changes.len() > 512 {
                return None;
            }
        }
        // Advance past the next common token, if any.
        i += 1;
        j += 1;
    }
    Some(changes)
}

fn changed(base: &[&str], start: usize, end: usize, group: &[Edit], mine: bool) -> String {
    let mut text = String::new();
    let mut pos = start;
    for edit in group.iter().filter(|e| e.mine == mine) {
        text.push_str(&base[pos..edit.start].concat());
        text.push_str(&edit.text);
        pos = edit.end;
    }
    text.push_str(&base[pos..end].concat());
    text
}

fn align(base: &str, local: &str, latest: &str) -> Option<Vec<Part>> {
    let base = words(base)?;
    let mut changes = edits(&base, &words(local)?, true)?;
    changes.extend(edits(&base, &words(latest)?, false)?);
    changes.sort_by_key(|e| (e.start, e.end));

    let mut parts = Vec::new();
    let mut pos = 0;
    let mut remaining = changes.as_slice();
    while let Some(first) = remaining.first() {
        let (start, mut end) = (first.start, first.end);
        let mut count = 1;
        // Grow the entire connected overlap, including insertions in the
        // middle of a replacement or two insertions at exactly the same gap.
        for edit in &remaining[1..] {
            if edit.start >= end && !(start == end && edit.start == start && edit.end == end) {
                break;
            }
            end = end.max(edit.end);
            count += 1;
        }
        let (group, tail) = remaining.split_at(count);
        remaining = tail;
        if pos < start {
            parts.push(Part::Same(base[pos..start].concat()));
        }
        parts.push(Part::Change {
            base: base[start..end].concat(),
            local: changed(&base, start, end, group, true),
            latest: changed(&base, start, end, group, false),
        });
        pos = end;
    }
    if pos < base.len() {
        parts.push(Part::Same(base[pos..].concat()));
    }
    Some(parts)
}

fn compare(base: &str, local: &str, latest: &str) -> Comparison {
    match align(base, local, latest) {
        Some(parts) => Comparison {
            coarse: false,
            parts,
        },
        None => Comparison {
            coarse: true,
            parts: vec![Part::Change {
                base: base.into(),
                local: local.into(),
                latest: latest.into(),
            }],
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(base: &str, local: &str, latest: &str) -> (String, usize) {
        let result = compare(base, local, latest);
        let mut originals: [String; 3] = Default::default();
        let mut proposed = String::new();
        let mut conflicts = 0;
        for part in &result.parts {
            let fields = match part {
                Part::Same(text) => [text; 3],
                Part::Change {
                    base,
                    local,
                    latest,
                } => [base, local, latest],
            };
            for (out, &s) in originals.iter_mut().zip(&fields) {
                out.push_str(s);
            }
            let [a, b, c] = fields;
            proposed.push_str(if b == c || c == a {
                b
            } else if b == a {
                c
            } else {
                conflicts += 1;
                a
            });
        }
        assert_eq!(originals, [base, local, latest]);
        (proposed, conflicts)
    }

    #[test]
    fn shared_edits_are_counted_once_and_overlaps_need_a_choice() {
        let original = "We leave at noon. Wait here until then.";
        let mine = "We sail at noon. Wait inside until then!";
        let theirs = "We sail at dawn. Wait outside until then?";
        let result = check(original, mine, theirs);
        assert_eq!(result, ("We sail at dawn. Wait here until then.".into(), 2));
        assert_eq!(
            check("Wait here.", "Wait inside!", "Wait outside?"),
            ("Wait here.".into(), 1)
        );
        assert_eq!(result, check(original, theirs, mine));
        assert_eq!(
            check("Red lamp.", "Blue lamp.", "Red lamp!"),
            ("Blue lamp!".into(), 0)
        );
        assert_eq!(
            check("Wait.", "Wait here.", "Wait there."),
            ("Wait.".into(), 1)
        );
        assert_eq!(check("", "Then", "Now"), ("".into(), 1));
        assert_eq!(
            check("Stay here", "", "Stay there"),
            ("Stay here".into(), 1)
        );
    }

    #[test]
    fn round_trip_repetition_newlines_graphemes_and_empty_sections() {
        for g in ["👩🏽‍🚀", "a\u{301}", "🇦🇺", "क्‍ष"] {
            assert_eq!(words(g).unwrap(), [g]);
        }
        let samples = [
            "",
            "We wait",
            "Wait. Wait.",
            "Wait.",
            "We wait\t ",
            "\r\nWe\n wait.",
            "\u{a0}👩🏽‍🚀",
            "東京の駅",
            "سَلام",
            "शब्द",
            "Next! We wait.",
            "We wait. Next.",
        ];
        for base in samples {
            for local in samples {
                for latest in samples {
                    assert_eq!(check(base, local, latest), check(base, latest, local));
                }
            }
        }
        assert_eq!(check("白猫走", "黑猫走", "白猫跑"), ("黑猫跑".into(), 0));
        assert_eq!(
            check("Eli\r\nwait.", "Eli\r\nstay.", "Eli\nwait."),
            ("Eli\nstay.".into(), 0)
        );
    }

    #[test]
    fn bounded_alignment_keeps_all_input_and_trims_unchanged_ends() {
        let long = "Here ".repeat(2000);
        let changed = "There ".repeat(2000);
        let end = format!("{long}Wait!");
        let start = format!("Look! {long}");
        assert!(!compare(&long, &start, &end).coarse);
        assert_eq!(check(&long, &start, &end), (format!("Look! {end}"), 0));
        assert!(compare(&long, &changed, "Done").coarse);
        assert_eq!(check(&long, &changed, "Done"), (long, 1));
        assert!(compare(&"Word ".repeat(50000), "", "End").coarse);
    }
}
