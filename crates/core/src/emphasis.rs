//! Inline script formatting. Offsets count UTF-16 code units, just like
//! browser selections and quote anchors. Unmarked text takes no extra space.
use crate::{Error::Invalid, Result};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Default, Serialize, Deserialize, Debug, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Emphasis {
    pub start: usize,
    pub end: usize,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub bold: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub italic: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub underline: bool,
}

impl Emphasis {
    fn same_style(self, other: Self) -> bool {
        self.bold == other.bold && self.italic == other.italic && self.underline == other.underline
    }

    fn plain(self) -> bool {
        !self.bold && !self.italic && !self.underline
    }
}

pub(crate) fn validate(text: &str, marks: &[Emphasis]) -> Result<()> {
    let mut chars = text.chars();
    let mut offset = 0;
    for (i, &mark) in marks.iter().enumerate() {
        if mark.plain()
            || mark.start >= mark.end
            || mark.start < offset
            || (i > 0 && mark.start == offset && mark.same_style(marks[i - 1]))
        {
            return Err(Invalid("Expected distinct ordered emphasis spans"));
        }
        for pos in [mark.start, mark.end] {
            while offset < pos {
                let Some(ch) = chars.next() else {
                    return Err(Invalid("Emphasis exceeds its paragraph"));
                };
                offset += ch.len_utf16();
            }
            if offset != pos {
                return Err(Invalid("Emphasis splits a Unicode character"));
            }
        }
    }
    Ok(())
}

pub(crate) fn push(out: &mut Vec<Emphasis>, mark: Emphasis) {
    if mark.start >= mark.end || mark.plain() {
        return;
    }
    if let Some(last) = out.last_mut()
        && last.end == mark.start
        && last.same_style(mark)
    {
        last.end = mark.end;
        return;
    }
    out.push(mark)
}

pub(crate) fn shift(marks: &mut [Emphasis], offset: usize) {
    for mark in marks {
        mark.start += offset;
        mark.end += offset;
    }
}

fn copy_into(out: &mut Vec<Emphasis>, marks: &[Emphasis], start: usize, end: usize, to: usize) {
    if start >= end {
        return;
    }
    for &mark in &marks[marks.partition_point(|m| m.end <= start)..] {
        if mark.start >= end {
            break;
        }
        push(
            out,
            Emphasis {
                start: to + (mark.start.max(start) - start),
                end: to + (mark.end.min(end) - start),
                ..mark
            },
        );
    }
}

pub(crate) fn slice(marks: &[Emphasis], start: usize, end: usize) -> Vec<Emphasis> {
    let mut out = vec![];
    copy_into(&mut out, marks, start, end, 0);
    out
}

/// Emit the unstyled gaps as well. Walk text only once, even if every word
/// uses a different combination of styles.
pub(crate) fn runs<'a>(text: &'a str, marks: &[Emphasis]) -> Vec<(&'a str, Emphasis)> {
    let mut out = Vec::with_capacity(marks.len() * 2 + 1);
    let mut chars = text.chars();
    let mut offset = 0;
    for &mark in marks {
        for segment in [
            Emphasis {
                start: offset,
                end: mark.start,
                ..Default::default()
            },
            mark,
        ] {
            if segment.end <= offset {
                continue;
            }
            let rest = chars.as_str();
            while offset < segment.end {
                let Some(ch) = chars.next() else {
                    break;
                };
                offset += ch.len_utf16();
            }
            out.push((&rest[..rest.len() - chars.as_str().len()], segment));
        }
    }
    let rest = chars.as_str();
    if !rest.is_empty() {
        out.push((
            rest,
            Emphasis {
                start: offset,
                end: offset + rest.encode_utf16().count(),
                ..Default::default()
            },
        ));
    }
    out
}

/// Keep only the styles common to the entire selection. Insertion at
/// a boundary inherits the styles on both sides, never a one-sided style.
fn inherited(marks: &[Emphasis], start: usize, end: usize) -> Emphasis {
    let plain = Emphasis::default();
    let left = if start == end {
        let Some(left) = start.checked_sub(1) else {
            return plain;
        };
        left
    } else {
        start
    };
    let right = if start == end { end + 1 } else { end };
    let suffix = &marks[marks.partition_point(|m| m.end <= left)..];
    let Some(mut style) = suffix.first().copied() else {
        return plain;
    };
    let mut at = left;
    for &m in suffix {
        if m.start > at {
            return plain;
        }
        style.bold &= m.bold;
        style.italic &= m.italic;
        style.underline &= m.underline;
        if m.end >= right {
            return style;
        }
        at = m.end;
    }
    plain
}

#[derive(Clone, Copy, Deserialize)]
#[serde(try_from = "String")]
pub(crate) enum Neighbor {
    Left,
    Right,
    Both,
}

// Only string hints are part of the wire format, never externally tagged objects.
impl TryFrom<String> for Neighbor {
    type Error = &'static str;

    fn try_from(side: String) -> std::result::Result<Self, Self::Error> {
        match side.as_str() {
            "left" => Ok(Self::Left),
            "right" => Ok(Self::Right),
            "both" => Ok(Self::Both),
            _ => Err("Invalid text edit neighbor"),
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(untagged)]
pub(crate) enum TextEdit {
    Plain(usize, usize, usize),
    Narrow(usize, usize, usize, Neighbor),
}

impl TextEdit {
    fn range(self) -> (usize, usize, usize) {
        match self {
            Self::Plain(start, end, len) | Self::Narrow(start, end, len, _) => (start, end, len),
        }
    }

    // Marks cannot split a surrogate pair, so one UTF-16 unit on either
    // side includes the whole neighbor's style without changing its text.
    fn style(self, marks: &[Emphasis]) -> Emphasis {
        match self {
            Self::Plain(start, end, _) => inherited(marks, start, end),
            Self::Narrow(start, end, _, side) => inherited(
                marks,
                start - usize::from(!matches!(side, Neighbor::Right)),
                end + usize::from(!matches!(side, Neighbor::Left)),
            ),
        }
    }
}

pub(crate) fn replace_many(marks: &[Emphasis], edits: &[(usize, usize, usize)]) -> Vec<Emphasis> {
    replace_ranges(
        marks,
        edits.iter().map(|&(s, e, n)| TextEdit::Plain(s, e, n)),
    )
}

/// The edits are disjoint, in ascending order, relative to the original
/// text. Do not copy the full span list once per search match.
fn replace_ranges(marks: &[Emphasis], edits: impl Iterator<Item = TextEdit>) -> Vec<Emphasis> {
    if marks.is_empty() {
        return vec![];
    }
    let mut out = Vec::with_capacity(marks.len());
    let mut from = 0;
    let mut to = 0;
    for edit in edits {
        let (start, end, len) = edit.range();
        copy_into(&mut out, marks, from, start, to);
        to += start - from;
        if len > 0 {
            push(
                &mut out,
                Emphasis {
                    start: to,
                    end: to + len,
                    ..edit.style(marks)
                },
            );
        }
        to += len;
        from = end;
    }
    copy_into(&mut out, marks, from, usize::MAX, to);
    out
}

pub(crate) fn replace(
    marks: &[Emphasis],
    start: usize,
    end: usize,
    insert_len: usize,
) -> Vec<Emphasis> {
    replace_many(marks, &[(start, end, insert_len)])
}

/// Consume exactly the requested UTF-16 length, rejecting a split surrogate
/// pair or an offset past the end without allocating another copy of the text.
fn take<'a>(chars: &mut std::str::Chars<'a>, mut units: usize) -> Result<&'a str> {
    let rest = chars.as_str();
    while units > 0 {
        let ch = chars
            .next()
            .ok_or(Invalid("Text edit exceeds its paragraph"))?;
        units = units
            .checked_sub(ch.len_utf16())
            .ok_or(Invalid("Text edit splits a Unicode character"))?;
    }
    Ok(&rest[..rest.len() - chars.as_str().len()])
}

/// Verify the client's edit boundaries against both versions. Only the
/// original paragraph supplies styles, including for replacement text.
pub(crate) fn remap_edits(
    marks: &[Emphasis],
    before: &str,
    after: &str,
    edits: &[TextEdit],
) -> Result<Vec<Emphasis>> {
    let invalid = Invalid("Expected distinct text edits on a changed, formatted paragraph");
    if marks.is_empty() || edits.is_empty() || before == after {
        return Err(invalid);
    }
    let (mut old, mut new) = (before.chars(), after.chars());
    let mut at = 0;
    let mut inserted = false;
    for &edit in edits {
        let (start, end, len) = edit.range();
        if start < at || end < start || (inserted && start == at && start == end) {
            return Err(invalid);
        }
        let gap = start - at;
        if take(&mut old, gap)? != take(&mut new, gap)?
            || take(&mut old, end - start)? == take(&mut new, len)?
        {
            return Err(invalid);
        }
        if let TextEdit::Narrow(_, _, _, side) = edit
            && (start == end
                || len == 0
                || (start == 0 && !matches!(side, Neighbor::Right))
                || (old.as_str().is_empty() && !matches!(side, Neighbor::Left))
                || edit.style(marks).same_style(inherited(marks, start, end)))
        {
            return Err(Invalid(
                "Expected a replacement narrowed by adjacent formatting",
            ));
        }
        at = end;
        inserted = start == end;
    }
    if old.as_str() != new.as_str() {
        return Err(invalid);
    }
    Ok(replace_ranges(marks, edits.iter().copied()))
}

pub(crate) fn remap(marks: &[Emphasis], before: &str, after: &str) -> Vec<Emphasis> {
    if marks.is_empty() || before == after {
        return marks.to_vec();
    }
    let mut bytes = 0;
    let mut start = 0;
    for (a, b) in before.chars().zip(after.chars()) {
        if a != b {
            break;
        }
        bytes += a.len_utf8();
        start += a.len_utf16();
    }
    let old = before[bytes..].chars();
    let new = after[bytes..].chars();
    let suffix = old
        .clone()
        .rev()
        .zip(new.clone().rev())
        .take_while(|(a, b)| a == b)
        .map(|(ch, _)| ch.len_utf16())
        .sum::<usize>();
    replace(
        marks,
        start,
        start + old.as_str().encode_utf16().count() - suffix,
        new.as_str().encode_utf16().count() - suffix,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn bold(start: usize, end: usize) -> Emphasis {
        Emphasis {
            start,
            end,
            bold: true,
            ..Default::default()
        }
    }

    #[test]
    fn old_blocks_are_unchanged_and_styles_only_encode_active_attributes() {
        let old = json!({"id":"one","kind":"action","speaker":"","text":"Wait."});
        let mut b: crate::model::Block = serde_json::from_value(old.clone()).unwrap();
        assert_eq!(serde_json::to_value(&b).unwrap(), old);
        b.emphasis.push(bold(0, 4));
        let encoded = serde_json::to_value(&b).unwrap();
        assert_eq!(
            encoded["emphasis"],
            json!([{"start":0,"end":4,"bold":true}])
        );
        assert_eq!(encoded["text"], old["text"]);
    }

    #[test]
    fn malformed_styles_cannot_point_outside_a_block_or_split_a_surrogate_pair() {
        let text = "a🚢e\u{301}!";
        for marks in [
            vec![bold(0, 2)],
            vec![bold(2, 3)],
            vec![bold(4, 4)],
            vec![bold(3, 1)],
            vec![bold(0, 1), bold(1, 4)],
            vec![bold(0, 3), bold(1, 4)],
            vec![bold(0, usize::MAX)],
            vec![Emphasis {
                end: 1,
                ..Default::default()
            }],
        ] {
            assert!(validate(text, &marks).is_err());
        }
        let marks = [
            bold(1, 3),
            Emphasis {
                italic: true,
                ..bold(3, 5)
            },
        ];
        validate(text, &marks).unwrap();
        let result = runs(text, &marks);
        assert_eq!(
            result.iter().map(|(s, _)| *s).collect::<Vec<_>>(),
            ["a", "🚢", "e\u{301}", "!"]
        );
        assert_eq!(result[2].1, marks[1]);
        assert!(result[3].1.plain());
        let mut cut = slice(&marks, 1, 6);
        assert_eq!(cut[0], bold(0, 2));
        shift(&mut cut, 1);
        assert_eq!(cut, marks);
    }

    #[test]
    fn edits_keep_shared_styles_and_rebase_only_the_remaining_ranges() {
        let italic = Emphasis {
            italic: true,
            ..bold(3, 5)
        };
        let marks = [bold(1, 3), italic, bold(6, 9)];
        assert_eq!(
            replace_many(&marks, &[(0, 1, 0), (2, 5, 4), (6, 7, 2)]),
            [bold(0, 5), bold(6, 10)]
        );
        assert_eq!(replace(&marks, 1, 5, 1), [bold(1, 2), bold(3, 6)]);
        assert_eq!(replace(&marks, 0, 6, 2), [bold(2, 5)]);
        assert_eq!(replace(&[bold(0, 2), bold(4, 6)], 2, 4, 0), [bold(0, 4)]);
        assert_eq!(
            replace(&marks, 3, 3, 2),
            [
                bold(1, 5),
                Emphasis {
                    italic: true,
                    ..bold(5, 7)
                },
                bold(8, 11)
            ]
        );
        assert_eq!(replace(&[bold(1, 4)], 1, 1, 3), [bold(4, 7)]);
        assert_eq!(remap(&[bold(3, 7)], "🚢 Wait.", "⛵ Wait."), [bold(2, 6)]);
        assert_eq!(remap(&[bold(1, 3)], "a🚢!", "a🚀!"), [bold(1, 3)]);
    }

    #[test]
    fn many_search_matches_do_not_drift() {
        let marks: Vec<_> = (0..20000).map(|i| bold(i * 3, i * 3 + 2)).collect();
        let edits: Vec<_> = (0..20000).map(|i| (i * 3, i * 3 + 2, 1)).collect();
        let out = replace_many(&marks, &edits);
        assert_eq!(out.len(), 20000);
        for (i, &mark) in out.iter().enumerate() {
            assert_eq!(mark, bold(i * 2, i * 2 + 1));
        }
    }
}
