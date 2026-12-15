use super::{Checked, Problem, Query};
use regex::{Regex, RegexBuilder};
use regex_syntax::{ParserBuilder, hir::HirKind};
use std::ops::Range;
use unicode_segmentation::UnicodeSegmentation;

// Linked names may be repeated across many rows in an otherwise small project.
// Bound them separately from repeated regex searches over the same suffix.
const SCAN_BYTES: usize = 192 * 1024 * 1024;
const RESCAN_BYTES: usize = 96 * 1024 * 1024;
const MAX_CANDIDATES: usize = 2_000_000;

pub(super) struct Matcher {
    regex: Regex,
    words: bool,
    max_width: usize,
    scan: usize,
    rescan: usize,
    candidates: usize,
}

fn charge(left: &mut usize, amount: usize) -> Checked<()> {
    *left = left.checked_sub(amount).ok_or(Problem::Limit)?;
    Ok(())
}

impl Matcher {
    pub fn new(query: &Query) -> Checked<Self> {
        let expression = if query.regex {
            query.text.clone()
        } else {
            regex::escape(&query.text)
        };
        let regex = RegexBuilder::new(&expression)
            .case_insensitive(!query.sensitive)
            .nest_limit(64)
            .size_limit(512 * 1024)
            .dfa_size_limit(2 * 1024 * 1024)
            .build()
            .map_err(|_| Problem::Pattern)?;
        let max_width = if query.regex {
            let tree = ParserBuilder::new()
                .case_insensitive(!query.sensitive)
                .nest_limit(64)
                .build()
                .parse(&expression)
                .map_err(|_| Problem::Pattern)?;
            // Testing the empty string alone misses context-sensitive empty
            // expressions such as word boundaries. Reject them before scanning.
            if tree.properties().minimum_len() == Some(0) {
                return Err(Problem::Pattern);
            }
            match tree.kind() {
                // A single repeated class or literal can only look one item
                // past a successful match, even on a very long paragraph.
                HirKind::Repetition(r)
                    if matches!(r.sub.kind(), HirKind::Class(_) | HirKind::Literal(_)) =>
                {
                    r.sub.properties().maximum_len().unwrap_or(0)
                }
                _ => tree.properties().maximum_len().unwrap_or(usize::MAX),
            }
        } else {
            0
        };
        Ok(Self {
            regex,
            words: query.words,
            max_width,
            scan: SCAN_BYTES,
            rescan: RESCAN_BYTES,
            candidates: MAX_CANDIDATES,
        })
    }

    pub fn matches(
        &mut self,
        text: &str,
        mut emit: impl FnMut(Range<usize>) -> Checked<bool>,
    ) -> Checked<()> {
        charge(&mut self.scan, text.len())?;
        let mut boundaries = text
            .split_word_bound_indices()
            .map(|(start, _)| start)
            .chain(std::iter::once(text.len()))
            .peekable();
        let mut cursor = 0;
        while cursor < text.len() {
            let Some(found) = self.regex.find_at(text, cursor) else {
                break;
            };
            charge(&mut self.candidates, 1)?;
            // Iterating an expression like "a.*z|a" can repeatedly scan to
            // the field's end. Cap the possible lookahead on every match.
            charge(
                &mut self.rescan,
                self.max_width.min(text.len() - found.start()),
            )?;
            if found.is_empty() {
                return Err(Problem::Pattern);
            }
            if self.words {
                while boundaries
                    .next_if(|&offset| offset < found.start())
                    .is_some()
                {}
                if boundaries.peek() != Some(&found.start()) {
                    // Retry at the next possible start. Discarding the entire
                    // rejected match could hide an overlapping whole phrase.
                    cursor = boundaries.peek().copied().unwrap_or(text.len());
                    charge(&mut self.rescan, found.end().saturating_sub(cursor))?;
                    continue;
                }
                let mut end = boundaries.clone();
                while end.next_if(|&offset| offset < found.end()).is_some() {}
                if end.peek() != Some(&found.end()) {
                    boundaries.next();
                    cursor = boundaries.peek().copied().unwrap_or(text.len());
                    charge(&mut self.rescan, found.end().saturating_sub(cursor))?;
                    continue;
                }
                boundaries = end;
            }
            cursor = found.end();
            if !emit(found.range())? {
                break;
            }
        }
        Ok(())
    }
}
