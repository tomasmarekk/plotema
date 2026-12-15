//! Fountain uses independent *italic*, **bold** and _underline_ delimiters.
//! A triple star can open both styles, close both, or switch between them.
use crate::{
    Error::Invalid,
    Result,
    emphasis::{Emphasis, push, runs},
    interchange::MAX_MARKS,
};
use std::borrow::Cow;

const ITALIC: u8 = 1;
const BOLD: u8 = 2;
const UNDERLINE: u8 = 4;
const SKIP: u8 = 8;

// Only consume paired delimiters. A byte map lets unresolved punctuation
// remain literal without rewinding, recursing, or rescanning long paragraphs.
fn delimiters(input: &str, include: impl Fn(usize, usize, u8) -> bool) -> Vec<u8> {
    let mut matched = vec![0; input.len()];
    let mut open = [None; 3];
    let mut chars = input.char_indices().peekable();
    while let Some((at, c)) = chars.next() {
        match c {
            '\n' | '\r' => open = [None; 3],
            '\\' => {
                if chars
                    .next_if(|(_, next)| matches!(next, '*' | '_' | '\\'))
                    .is_some()
                {
                    matched[at] = SKIP;
                }
            }
            '*' | '_' => {
                let mut count = 1usize;
                while chars.next_if(|&(_, next)| next == c).is_some() {
                    count += 1;
                }
                let mask = match (c, count) {
                    ('*', 1..=3) => count as u8,
                    ('_', 1) => UNDERLINE,
                    _ => continue,
                };
                let closes = input[..at]
                    .chars()
                    .next_back()
                    .is_some_and(|c| !c.is_whitespace());
                let opens = chars.peek().is_some_and(|(_, c)| !c.is_whitespace());
                for (i, start) in open.iter_mut().enumerate() {
                    let bit = 1 << i;
                    if mask & bit == 0 {
                        continue;
                    }
                    if closes && let Some(left) = start.take() {
                        if include(left, at, bit) {
                            matched[left] |= bit;
                            matched[at] |= bit;
                        }
                    } else if opens {
                        *start = Some(at);
                    }
                }
            }
            _ => {}
        }
    }
    matched
}

pub(super) fn read(input: &str) -> Result<(String, Vec<Emphasis>)> {
    if !input.contains(['*', '_', '\\']) {
        return Ok((input.to_owned(), vec![]));
    }
    let tokens = delimiters(input, |_, _, _| true);
    let mut marks = Vec::new();
    let mut text = String::with_capacity(input.len());
    let mut skip = 0;
    let mut mask = 0;
    let mut start = 0;
    let mut offset = 0;
    for (index, c) in input.char_indices() {
        if index < skip || tokens[index] == SKIP {
            continue;
        }
        let token = tokens[index];
        if token == 0 {
            text.push(c);
            offset += c.len_utf16();
        } else {
            push(&mut marks, style(mask, start, offset));
            if marks.len() > MAX_MARKS {
                return Err(Invalid("Too many emphasis spans"));
            }
            mask ^= token;
            start = offset;
            // The bits for italic, bold and both equal their star counts.
            if c == '*' {
                skip = index + usize::from(token);
            }
        }
    }
    Ok((text, marks))
}

fn style(mask: u8, start: usize, end: usize) -> Emphasis {
    Emphasis {
        start,
        end,
        bold: mask & BOLD != 0,
        italic: mask & ITALIC != 0,
        underline: mask & UNDERLINE != 0,
    }
}

fn change(out: &mut String, state: &mut u8, next: u8) {
    if *state == next {
        return;
    }
    let closed = *state & !next;
    let opened = next & !*state;
    // Keep underline outside the stars for a fully nested phrase. Emit only
    // the changing styles when ranges overlap or adjacent words differ.
    const STARS: [&str; 4] = ["", "*", "**", "***"];
    out.push_str(STARS[usize::from(closed & 3)]);
    if (closed | opened) & UNDERLINE != 0 {
        out.push('_');
    }
    out.push_str(STARS[usize::from(opened & 3)]);
    *state = next;
}

fn literal(out: &mut String, ch: char) {
    if matches!(ch, '*' | '_' | '\\') {
        out.push('\\');
    }
    out.push(ch);
}

pub(super) fn write<'a>(input: &'a str, marks: &[Emphasis]) -> Cow<'a, str> {
    if marks.is_empty() && !input.contains(['*', '_']) && !input.contains("\\\\") {
        return Cow::Borrowed(input);
    }
    let mut out = String::with_capacity(input.len());
    let mut state = 0;
    let mut common = 0;
    let mut emitted = 0;
    let mut at = 0;
    for (part, mark) in runs(input, marks) {
        let mask =
            u8::from(mark.italic) | (u8::from(mark.bold) << 1) | (u8::from(mark.underline) << 2);
        for ch in part.chars() {
            if ch.is_whitespace() {
                common &= if matches!(ch, '\r' | '\n') { 0 } else { mask };
            } else {
                // Delimiters cannot enclose leading/trailing whitespace. Keep
                // styles over an interior space only if they span both sides.
                if emitted < at {
                    change(&mut out, &mut state, common & mask);
                    out.push_str(&input[emitted..at]);
                }
                change(&mut out, &mut state, mask);
                literal(&mut out, ch);
                common = mask;
                emitted = at + ch.len_utf8();
            }
            at += ch.len_utf8();
        }
    }
    change(&mut out, &mut state, 0);
    out.push_str(&input[emitted..]);
    // A star after '/' starts a Fountain boneyard. Remove only the conflicting
    // marker pair, keeping all literal text, escapes and independent styles.
    if out.contains("/*") {
        let unsafe_stars = delimiters(&out, |left, right, bit| {
            bit != UNDERLINE && (out[..left].ends_with('/') || out[..right].ends_with('/'))
        });
        let mut at = 0;
        let mut skip = 0;
        out.retain(|ch| {
            let token = unsafe_stars[at];
            if token != 0 && token != SKIP {
                skip = at + usize::from(token);
            }
            at += ch.len_utf8();
            at > skip
        });
    }
    Cow::Owned(out)
}
