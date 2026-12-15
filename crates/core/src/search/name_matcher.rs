//! Literal cast names use NFC and the same locale-independent, simple Unicode
//! case folding as script search. Byte spans always refer to the original text.
use crate::{Error::Invalid, Result, model::MAX_BYTES};
use aho_corasick::{AhoCorasick, AhoCorasickKind};
use regex_syntax::{
    hir::{ClassUnicode, ClassUnicodeRange},
    is_word_character as word,
};
use std::{borrow::Cow, collections::HashMap, ops::Range};
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;

const TOO_MANY: crate::Error = Invalid("Too many name matches");
const INTERIOR: u32 = u32::MAX;

pub(super) struct NameMatcher {
    scanner: AhoCorasick,
    fold: Option<HashMap<char, char>>,
    whole_words: bool,
}

// Only scalars that can occur in a pattern need a mapping. All members of
// each equivalence class share the smallest scalar, e.g. Σ, σ and ς become Σ.
fn case_table(forms: &[String]) -> Result<HashMap<char, char>> {
    let mut table = HashMap::new();
    for c in forms.iter().flat_map(|form| form.nfc()) {
        if table.contains_key(&c) {
            continue;
        }
        let mut class = ClassUnicode::new([ClassUnicodeRange::new(c, c)]);
        class
            .try_case_fold_simple()
            .map_err(|_| Invalid("Case mapping unavailable"))?;
        let canonical = class.ranges()[0].start();
        for range in class.ranges() {
            for other in range.start()..=range.end() {
                table.insert(other, canonical);
            }
        }
    }
    Ok(table)
}

fn fold_char(c: char, table: Option<&HashMap<char, char>>) -> char {
    match table {
        None => c,
        Some(_) if c.is_ascii() => c.to_ascii_uppercase(),
        Some(table) => table.get(&c).copied().unwrap_or(c),
    }
}

fn joiner(c: char) -> bool {
    matches!(c, '-' | '\u{2010}' | '\u{2011}' | '\'' | '’')
}

// Keep interior hyphens and apostrophes in names like Anne-Marie and O'Neil.
// In Mara's and Mara’s the possessive remains outside the replacement.
fn whole(text: &str, span: &Range<usize>) -> bool {
    let mut left = text[..span.start].chars().rev();
    let mut right = text[span.end..].chars();
    let mut inside = text[span.clone()].chars();
    if inside.clone().next().is_some_and(word)
        && let Some(prev) = left.next()
        && (word(prev) || joiner(prev) && left.next().is_some_and(word))
    {
        return false;
    }
    if inside.next_back().is_some_and(word)
        && let Some(next) = right.next()
    {
        if word(next) {
            return false;
        }
        if joiner(next)
            && let Some(after) = right.next()
        {
            let possessive = matches!(next, '\'' | '’')
                && matches!(after, 's' | 'S')
                && !right.next().is_some_and(word);
            return !word(after) || possessive;
        }
    }
    true
}

impl NameMatcher {
    pub(super) fn new(forms: &[String], sensitive: bool, whole_words: bool) -> Result<Self> {
        if !(1..=24).contains(&forms.len())
            || forms.iter().any(|form| {
                form.is_empty()
                    || form.len() > 256
                    || form.trim() != form
                    || form.contains(char::is_control)
                    || form.contains(['\u{2028}', '\u{2029}'])
            })
        {
            return Err(Invalid("Invalid name forms"));
        }
        let fold = (!sensitive).then(|| case_table(forms)).transpose()?;
        let mut patterns = Vec::with_capacity(forms.len());
        for form in forms {
            let pattern: String = form.nfc().map(|c| fold_char(c, fold.as_ref())).collect();
            if patterns.contains(&pattern) {
                return Err(Invalid("Duplicate name form"));
            }
            patterns.push(pattern);
        }
        let scanner = AhoCorasick::builder()
            .kind(Some(AhoCorasickKind::ContiguousNFA))
            .build(patterns)
            .map_err(|_| Invalid("Invalid name forms"))?;
        Ok(Self {
            scanner,
            fold,
            whole_words,
        })
    }

    fn normalize<'a>(&self, text: &'a str) -> (Cow<'a, str>, Vec<u32>) {
        // ASCII offsets never change. The sole multi-byte cluster is CRLF,
        // which cannot occur in a valid name.
        if text.is_ascii() {
            return (
                if self.fold.is_none() {
                    Cow::Borrowed(text)
                } else {
                    Cow::Owned(text.to_ascii_uppercase())
                },
                Vec::new(),
            );
        }
        let mut result = String::with_capacity(text.len());
        let mut offsets = Vec::with_capacity(text.len() + 1);
        for (start, cluster) in text.grapheme_indices(true) {
            offsets.push(start as u32);
            if cluster.len() > 4096 {
                // Even fully decomposed, a 256-byte pattern cannot cover this
                // cluster. Avoid buffering pathological combining sequences.
                result.push('\0');
            } else if cluster.len() == 1 {
                result.push(fold_char(cluster.as_bytes()[0] as char, self.fold.as_ref()));
            } else {
                result.extend(cluster.nfc().map(|c| fold_char(c, self.fold.as_ref())));
            }
            offsets.resize(result.len(), INTERIOR);
        }
        offsets.push(text.len() as u32);
        (Cow::Owned(result), offsets)
    }

    pub(super) fn find(&self, text: &str) -> Result<Vec<(usize, Range<usize>)>> {
        if text.len() > MAX_BYTES {
            return Err(Invalid("Text is too large"));
        }
        let (normalized, offsets) = self.normalize(text);
        let mut hits: Vec<(usize, Range<usize>)> = Vec::new();
        // Examine overlaps before choosing a winner. A longer candidate may
        // end inside a word or grapheme even when its shorter prefix is valid.
        let budget = 2_000_000 + 2 * text.len();
        for (index, found) in self
            .scanner
            .find_overlapping_iter(normalized.as_bytes())
            .enumerate()
        {
            if index >= budget {
                return Err(TOO_MANY);
            }
            let span = if offsets.is_empty() {
                found.start()..found.end()
            } else {
                let (start, end) = (offsets[found.start()], offsets[found.end()]);
                if start == INTERIOR || end == INTERIOR {
                    continue;
                }
                start as usize..end as usize
            };
            if self.whole_words && !whole(text, &span) {
                continue;
            }
            // End offsets arrive in ascending order. An earlier start wins,
            // then the longest valid match at the same start wins.
            let i = hits.partition_point(|(_, hit)| hit.start < span.start);
            if i > 0 && hits[i - 1].1.end > span.start {
                continue;
            }
            hits.truncate(i);
            hits.push((found.pattern().as_usize(), span));
            // Only matches inside the longest pattern can still be superseded.
            if hits.len() > super::MAX_HITS + self.scanner.max_pattern_len() {
                return Err(TOO_MANY);
            }
        }
        if hits.len() > super::MAX_HITS {
            return Err(TOO_MANY);
        }
        Ok(hits)
    }
}

/// Preserve uniform casing. Mixed and uncased names keep the author's spelling.
pub(super) fn adapt_case(source: &str, replacement: &str) -> String {
    match (
        source.contains(char::is_uppercase),
        source.contains(char::is_lowercase),
    ) {
        (true, false) => replacement.to_uppercase(),
        (false, true) => replacement.to_lowercase(),
        _ => replacement.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn matcher(forms: &[&str], sensitive: bool, words: bool) -> NameMatcher {
        let forms: Vec<_> = forms.iter().map(|s| s.to_string()).collect();
        NameMatcher::new(&forms, sensitive, words).unwrap()
    }

    fn found<'a>(matcher: &NameMatcher, text: &'a str) -> Vec<(usize, &'a str)> {
        matcher
            .find(text)
            .unwrap()
            .into_iter()
            .map(|(i, span)| (i, &text[span]))
            .collect()
    }

    #[test]
    fn earliest_start_wins_then_longest_valid_form() {
        let names = matcher(
            &["Eli", "Ward", "Eli Ward", "Ward Sr.", "Eli Ward Jr."],
            false,
            true,
        );
        assert_eq!(
            found(&names, "ELI Ward Sr. Eli Ward Jr. Eli Warden"),
            [(2, "ELI Ward"), (4, "Eli Ward Jr."), (0, "Eli")]
        );
        let names = matcher(&["x", "xx"], true, false);
        assert_eq!(
            names.find("xxxxx").unwrap(),
            [(1, 0..2), (1, 2..4), (0, 4..5)]
        );
        let literal = matcher(&["M. [O.S.]", "$2"], true, false);
        assert_eq!(
            found(&literal, "Mx O.S., M. [O.S.] $2"),
            [(0, "M. [O.S.]"), (1, "$2")]
        );
    }

    #[test]
    fn whole_names_keep_possessives_and_protect_compounds() {
        let names = matcher(
            &["Mara", "Anne", "Lee", "O'Neil", "Anne-Marie"],
            false,
            true,
        );
        assert_eq!(
            found(
                &names,
                "Mara's MARA’S Mara'son Anne-Marie’s Anne-Lee O'NEIL d’Anne"
            ),
            [(0, "Mara"), (0, "MARA"), (4, "Anne-Marie"), (3, "O'NEIL")]
        );
        assert_eq!(
            found(&names, "Mara_ Anne‐Lee Anne‑Lee “Lee” ...'Anne'"),
            [(2, "Lee"), (1, "Anne")]
        );
    }

    #[test]
    fn normalized_forms_preserve_original_utf8_spans() {
        let names = matcher(&["Áda", "ΣΟΣ", "lars", "Zoë"], false, true);
        let text = "🎥 A\u{301}DA σος Larſ ZOE\u{308} áda";
        assert_eq!(
            found(&names, text),
            [
                (0, "A\u{301}DA"),
                (1, "σος"),
                (2, "Larſ"),
                (3, "ZOE\u{308}"),
                (0, "áda")
            ]
        );
        let exact = matcher(&["ZoE\u{308}"], true, true);
        assert_eq!(found(&exact, "ZoË Zoe Zoë"), [(0, "ZoË")]);
    }

    #[test]
    fn partial_matching_keeps_extended_clusters_intact() {
        let forms = ["木村", "👩", "a", "\u{315}", "👍"];
        let text = "木村さん 👩‍🚒 a\u{315} 👍🏽 木村";
        assert_eq!(found(&matcher(&forms, false, true), text), [(0, "木村")]);
        assert_eq!(
            found(&matcher(&forms, false, false), text),
            [(0, "木村"), (0, "木村")]
        );
        let large = format!("a{}a", "\u{315}".repeat(8192));
        assert_eq!(found(&matcher(&forms, false, false), &large), [(2, "a")]);
    }

    #[test]
    fn rejects_empty_oversized_and_indistinguishable_forms() {
        assert!(NameMatcher::new(&[], false, false).is_err());
        assert!(
            NameMatcher::new(
                &(0..25).map(|n| n.to_string()).collect::<Vec<_>>(),
                true,
                false
            )
            .is_err()
        );
        for bad in ["", " ", " Anne", "Anne ", "El\ni", "W\u{2028}ard", "x\0"] {
            assert!(NameMatcher::new(&[bad.to_owned()], true, false).is_err());
        }
        assert!(NameMatcher::new(&["á".repeat(128)], true, false).is_ok());
        assert!(NameMatcher::new(&["á".repeat(129)], true, false).is_err());
        assert!(NameMatcher::new(&["Á".into(), "A\u{301}".into()], true, false).is_err());
        assert!(NameMatcher::new(&["Σ".into(), "ς".into()], false, false).is_err());
        let names = matcher(&["Σ", "ς"], true, false);
        assert_eq!(found(&names, "Σςσ"), [(0, "Σ"), (1, "ς")]);
    }

    #[test]
    fn limits_apply_to_emitted_matches_without_truncating_the_last_name() {
        let names = matcher(&["a", "ab"], true, false);
        let text = format!("{}ab", "a".repeat(99_999));
        let hits = names.find(&text).unwrap();
        assert_eq!(hits.len(), 100_000);
        assert_eq!(hits.last(), Some(&(1, 99_999..100_001)));
        assert!(matches!(
            names.find(&"a".repeat(100_001)),
            Err(Invalid("Too many name matches"))
        ));
        assert!(names.find(&"z".repeat(MAX_BYTES + 1)).is_err());
    }

    #[test]
    fn case_adaptation_requires_uniformly_cased_letters() {
        assert_eq!(adapt_case("ÉLI-3", "Procházka"), "PROCHÁZKA");
        assert_eq!(adapt_case("éli-3", "Procházka"), "procházka");
        for source in ["Éli", "McBride", "123", "木村"] {
            assert_eq!(adapt_case(source, "McCoy"), "McCoy");
        }
    }
}
