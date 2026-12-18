//! A slow reader may miss several edits between two polls. Track which
//! intervals survived, without keeping deleted words or past drafts.
use std::collections::VecDeque;
use unicode_segmentation::UnicodeSegmentation;

const LIMIT: usize = 32;

#[derive(Default)]
pub(super) struct Changes(VecDeque<Edit>);

// All lengths are textarea offsets (UTF-16). A single offer can replace an
// arbitrary range. Treat its entire middle as edited, even on a paste.
struct Edit {
    start: u32,
    end: u32,
    added: u32,
    before: u32,
}

fn length(text: &str) -> u32 {
    text.encode_utf16().count() as u32
}

fn edit(before: &str, after: &str) -> Edit {
    let common = |(a, b): &(&str, &str)| a == b;
    let prefix: usize = before
        .graphemes(true)
        .zip(after.graphemes(true))
        .take_while(common)
        .map(|(s, _)| s.len())
        .sum();
    let (old, new) = (&before[prefix..], &after[prefix..]);
    let suffix: usize = old
        .graphemes(true)
        .rev()
        .zip(new.graphemes(true).rev())
        .take_while(common)
        .map(|(s, _)| s.len())
        .sum();
    let start = length(&before[..prefix]);
    let end = start + length(&old[..old.len() - suffix]);
    Edit {
        start,
        end,
        added: length(&new[..new.len() - suffix]),
        before: end + length(&old[old.len() - suffix..]),
    }
}

// A half-open interval still present in both copies.
#[derive(Clone, Copy)]
struct Kept {
    original: u32,
    current: u32,
    len: u32,
}

impl Changes {
    pub(super) fn push(&mut self, before: &str, after: &str) {
        if self.0.len() == LIMIT {
            self.0.pop_front();
        }
        self.0.push_back(edit(before, after));
    }

    // Only send net ranges, never the intermediate positions. A reader
    // outside the window falls back to the complete current paragraph.
    pub(super) fn ranges(&self, count: u64) -> Option<Vec<[u32; 4]>> {
        if count < 2 || count > self.0.len() as u64 {
            return None;
        }
        let start = self.0.len() - count as usize;
        let before = self.0[start].before;
        let mut kept = vec![Kept {
            original: 0,
            current: 0,
            len: before,
        }];
        let mut next = Vec::new();
        let mut after = before;
        for step in self.0.iter().skip(start) {
            after = step.before - (step.end - step.start) + step.added;
            for region in kept.drain(..) {
                let end = region.current + region.len;
                if region.current < step.start {
                    next.push(Kept {
                        len: end.min(step.start) - region.current,
                        ..region
                    });
                }
                if end > step.end {
                    let from = region.current.max(step.end);
                    next.push(Kept {
                        original: region.original + (from - region.current),
                        current: from - step.end + step.start + step.added,
                        len: end - from,
                    });
                }
            }
            std::mem::swap(&mut kept, &mut next);
        }
        let mut ranges = Vec::new();
        let (mut a, mut b) = (0, 0);
        kept.push(Kept {
            original: before,
            current: after,
            len: 0,
        });
        for k in kept {
            if a < k.original || b < k.current {
                ranges.push([a, k.original, b, k.current]);
            }
            a = k.original + k.len;
            b = k.current + k.len;
        }
        (ranges.len() > 1).then_some(ranges)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_the_gap_between_remote_edits_and_forgets_old_coordinates() {
        let mut history = Changes::default();
        history.push("A B C", "A B DE");
        history.push("A B DE", "XX B DE");
        assert_eq!(history.ranges(2), Some(vec![[0, 1, 0, 2], [4, 5, 5, 7]]));
        assert_eq!(history.ranges(1), None);
        history.push("XX B DE", "XX B F");
        assert_eq!(history.ranges(3), Some(vec![[0, 1, 0, 2], [4, 5, 5, 6]]));
        history.push("XX B F", "one edit");
        assert_eq!(history.ranges(4), None);
        for _ in 0..LIMIT {
            history.push("one edit", "one edit");
        }
        assert_eq!(history.0.len(), LIMIT);
        assert_eq!(history.ranges(LIMIT as u64 + 1), None);
    }

    #[test]
    fn intervals_never_split_accents_or_joined_emoji() {
        let mut history = Changes::default();
        history.push("e\u{301} and 👩‍🚀", "e\u{308} and 👩‍🚀");
        history.push("e\u{308} and 👩‍🚀", "e\u{308} and 👩‍🔬");
        assert_eq!(history.ranges(2), Some(vec![[0, 2, 0, 2], [7, 12, 7, 12]]));
    }

    #[test]
    fn recent_ranges_reconstruct_the_exact_latest_copy_from_any_window() {
        let mut history = Changes::default();
        let mut texts = vec![String::from("The lamp is still lit. 🛶")];
        let mut seed = 41_u32;
        let mut pick = |n: usize| {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            seed as usize % n
        };
        let pieces = ["", " ", "船", "blue", "🙂", "e\u{301}", "🧑‍🎨", "\n", "a"];
        let mut checked = 0;
        for _ in 0..400 {
            let last = texts.last().unwrap();
            let bounds: Vec<_> = last
                .char_indices()
                .map(|(i, _)| i)
                .chain([last.len()])
                .collect();
            let i = pick(bounds.len());
            let j = (i + pick(4)).min(bounds.len() - 1);
            let mut current = last.clone();
            current.replace_range(bounds[i]..bounds[j], pieces[pick(pieces.len())]);
            history.push(last, &current);
            let next: Vec<_> = current.encode_utf16().collect();
            for (index, old) in texts.iter().rev().take(LIMIT).enumerate() {
                let Some(ranges) = history.ranges(index as u64 + 1) else {
                    continue;
                };
                let mut original: Vec<_> = old.encode_utf16().collect();
                for [a, b, c, d] in ranges.into_iter().rev() {
                    original.splice(
                        a as usize..b as usize,
                        next[c as usize..d as usize].iter().copied(),
                    );
                }
                assert_eq!(original, next);
                checked += 1;
            }
            texts.push(current);
        }
        assert!(checked > 1000);
    }
}
