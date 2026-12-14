use super::{CELL, Invalid, LIMIT, MAX_LINES, Result};
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

pub(super) fn measure(text: &str) -> f64 {
    text.graphemes(true)
        .map(UnicodeWidthStr::width)
        .sum::<usize>() as f64
        * CELL
}

/// Keep authored line breaks, including internal blank lines. Wrapping makes
/// one pass over extended grapheme clusters, even for an unbroken CJK speech.
pub(super) fn wrap(value: &str, width: usize) -> Result<Vec<String>> {
    let value = value.trim();
    if value.is_empty() {
        return Ok(Vec::new());
    }
    let mut result = Vec::new();
    // Print canonical equivalents identically. Only this borrowed projection
    // is composed, leaving editable text and revision offsets untouched.
    let composed;
    let value = if value.is_ascii() {
        value
    } else {
        composed = value.nfc().collect::<String>();
        composed.as_str()
    };
    let cleaned = value.replace("\r\n", "\n");
    for hard in cleaned.split(['\r', '\n', '\u{2028}', '\u{2029}']) {
        if result.len() >= MAX_LINES {
            return Err(Invalid(LIMIT));
        }
        let hard = hard.trim();
        if hard.is_empty() {
            result.push(String::new());
            continue;
        }
        let normalized;
        let text = if hard.contains(char::is_control) {
            normalized = hard.replace('\t', "    ").replace(char::is_control, " ");
            normalized.as_str()
        } else {
            hard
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
                    if result.len() >= MAX_LINES {
                        return Err(Invalid(LIMIT));
                    }
                    result.push(row.to_string());
                }
                begin = next;
                used -= consumed;
            }
            used += size;
        }
        result.push(text[begin..].to_string());
    }
    Ok(result)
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
