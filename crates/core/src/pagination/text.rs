use super::{CELL, Invalid, LIMIT, MAX_LINES, Result};
use crate::emphasis::{self, Emphasis};
use std::borrow::Cow;
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

pub(super) fn measure(text: &str) -> f64 {
    text.graphemes(true)
        .map(UnicodeWidthStr::width)
        .sum::<usize>() as f64
        * CELL
}

pub(super) struct Printed {
    pub text: String,
    pub emphasis: Vec<Emphasis>,
}

/// A printable glyph can be shorter than its source (NFC), longer (tabs,
/// uppercase expansions), or made up of several separately styled scalars.
/// Keep the union of those styles together on the whole visible cluster.
fn prepare(text: &str, marks: Vec<Emphasis>, upper: bool) -> (Cow<'_, str>, Vec<Emphasis>) {
    if text.is_ascii() && !text.contains(char::is_control) {
        let value = if upper {
            Cow::Owned(text.to_ascii_uppercase())
        } else {
            Cow::Borrowed(text)
        };
        return (value, marks);
    }
    if marks.is_empty() {
        let mut value = if upper {
            text.to_uppercase()
        } else {
            text.to_string()
        };
        if !value.is_ascii() {
            value = value.nfc().collect();
        }
        if value.contains(char::is_control) {
            value = value.replace('\t', "    ").replace(char::is_control, " ");
        }
        return (Cow::Owned(value), Vec::new());
    }
    let mut value = String::with_capacity(text.len());
    let mut result = Vec::new();
    let (mut input, mut output) = (0, 0);
    let mut remaining = marks.as_slice();
    for glyph in text.graphemes(true) {
        let old = value.len();
        if glyph == "\t" {
            value.push_str("    ");
        } else if glyph.starts_with(char::is_control) {
            value.push(' ');
        } else if upper {
            value.extend(glyph.chars().flat_map(char::to_uppercase).nfc());
        } else {
            value.extend(glyph.nfc());
        }
        let end = output + value[old..].encode_utf16().count();
        input += glyph.encode_utf16().count();
        let mut style = Emphasis {
            start: output,
            end,
            ..Emphasis::default()
        };
        while let Some(mark) = remaining.first().filter(|m| m.start < input) {
            style.bold |= mark.bold;
            style.italic |= mark.italic;
            style.underline |= mark.underline;
            if mark.end > input {
                break;
            }
            remaining = &remaining[1..];
        }
        emphasis::push(&mut result, style);
        output = end;
    }
    (Cow::Owned(value), result)
}

pub(super) fn wrap(value: &str, width: usize) -> Result<Vec<String>> {
    wrap_with(value, width, &[], false, |text, _| text)
}

pub(super) fn marked(
    value: &str,
    width: usize,
    marks: &[Emphasis],
    upper: bool,
) -> Result<Vec<Printed>> {
    wrap_with(value, width, marks, upper, |text, emphasis| Printed {
        text,
        emphasis,
    })
}

/// Keep authored line breaks, including internal blank lines. Track the
/// source cursor separately from the UTF-16 offsets of each printed row.
fn wrap_with<T>(
    value: &str,
    width: usize,
    marks: &[Emphasis],
    upper: bool,
    line: impl Fn(String, Vec<Emphasis>) -> T,
) -> Result<Vec<T>> {
    let mut result = Vec::new();
    let mut source = if marks.is_empty() {
        0
    } else {
        leading_units(value)
    };
    let mut cr = false;
    for raw in value
        .trim()
        .split_inclusive(['\r', '\n', '\u{2028}', '\u{2029}'])
    {
        let hard = raw.trim();
        let styles = if marks.is_empty() {
            Vec::new()
        } else {
            let from = source + leading_units(raw);
            source += raw.encode_utf16().count();
            emphasis::slice(marks, from, from + hard.encode_utf16().count())
        };
        let merged = cr && raw == "\n";
        cr = raw.ends_with('\r');
        if merged {
            continue;
        }
        if result.len() >= MAX_LINES {
            return Err(Invalid(LIMIT));
        }
        if hard.is_empty() {
            result.push(line(String::new(), Vec::new()));
            continue;
        }
        let (text, styles) = prepare(hard, styles, upper);
        let (mut byte, mut units) = (0, 0);
        let mut emit = |begin: usize, row: &str| -> Result<()> {
            if result.len() >= MAX_LINES {
                return Err(Invalid(LIMIT));
            }
            let mut row_marks = Vec::new();
            if !styles.is_empty() {
                let from = units + text[byte..begin].encode_utf16().count();
                units = from + row.encode_utf16().count();
                byte = begin + row.len();
                row_marks = emphasis::slice(&styles, from, units);
            }
            result.push(line(row.to_string(), row_marks));
            Ok(())
        };
        let (mut begin, mut used) = (0, 0);
        let mut space = None;
        for (i, glyph) in text.grapheme_indices(true) {
            let size = glyph.width();
            if size > width {
                return Err(Invalid("A text cluster is too wide for the printed column"));
            }
            if glyph.starts_with(char::is_whitespace) && !matches!(glyph, "\u{a0}" | "\u{202f}") {
                used += size;
                space = Some((i + glyph.len(), used));
                continue;
            }
            if used + size > width {
                let (next, consumed) = space.take().unwrap_or((i, used));
                let row = text[begin..next].trim_end();
                if !row.is_empty() {
                    emit(begin, row)?;
                }
                begin = next;
                used -= consumed;
            }
            used += size;
        }
        emit(begin, &text[begin..])?;
    }
    Ok(result)
}

pub(super) fn leading_units(text: &str) -> usize {
    text[..text.len() - text.trim_start().len()]
        .encode_utf16()
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wraps_at_spaces_and_preserves_breaks_and_spacing() {
        assert_eq!(
            wrap("One  two three\r\n\r\nFour.\rFive.", 8).unwrap(),
            ["One  two", "three", "", "Four.", "Five."]
        );
        assert_eq!(wrap("A\tB", 8).unwrap(), ["A    B"]);
        assert_eq!(wrap("A\tB", 3).unwrap(), ["A", "B"]);
        assert_eq!(
            wrap("abc 12abcdefgh", 6).unwrap(),
            ["abc", "12abcd", "efgh"]
        );
        assert!(wrap("\r\n  ", 8).unwrap().is_empty());
    }

    #[test]
    fn extended_graphemes_are_indivisible_and_double_width_clusters_count_twice() {
        let family = "👨‍👩‍👧‍👦";
        assert_eq!(measure(family), 2. * CELL);
        assert_eq!(wrap("船と灯台", 5).unwrap(), ["船と", "灯台"]);
        assert_eq!(wrap("a\u{301}e\u{308}zo", 2).unwrap(), ["áë", "zo"]);
        assert_eq!(wrap("e\u{301}q\u{308}zo", 2).unwrap(), ["éq\u{308}", "zo"]);
        let text = format!("ABC{family}DE");
        let wrapped = wrap(&text, 4).unwrap();
        assert_eq!(wrapped, ["ABC", &format!("{family}DE")]);
        assert_eq!(wrapped.concat(), text);
        assert!(wrap(family, 1).is_err());
    }
}
