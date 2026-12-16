//! Every inferred pair must be one-to-one. Manual choices run before the
//! inference passes, so the writer can disambiguate reused headings or cues.
use super::{BAD, Document, Method};
use crate::{
    Error::Invalid,
    Result,
    model::{Project, Scene},
};
use std::{collections::HashMap, hash::Hash};
use unicode_normalization::UnicodeNormalization;

pub(super) fn key(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .nfc()
        .flat_map(char::to_lowercase)
        .collect()
}

pub(super) struct Pairs {
    pub found: Vec<Option<(usize, Method)>>,
    pub taken: Vec<bool>,
}
impl Pairs {
    fn new(old: usize, new: usize, links: &[[usize; 2]]) -> Result<Self> {
        let mut pairs = Self {
            found: vec![None; new],
            taken: vec![false; old],
        };
        for &[n, b] in links {
            if n >= new || b >= old || pairs.taken[b] || pairs.found[n].is_some() {
                return Err(Invalid(BAD));
            }
            pairs.set(n, b, Method::Manual);
        }
        Ok(pairs)
    }
    fn set(&mut self, n: usize, b: usize, method: Method) {
        self.found[n] = Some((b, method));
        self.taken[b] = true;
    }
    fn unique<K: Eq + Hash>(
        &mut self,
        old: impl Iterator<Item = (K, usize)>,
        new: impl Iterator<Item = (K, usize)>,
        method: Method,
    ) {
        fn index<K: Eq + Hash>(
            items: impl Iterator<Item = (K, usize)>,
        ) -> HashMap<K, Option<usize>> {
            let mut keys = HashMap::new();
            for (key, i) in items {
                keys.entry(key).and_modify(|v| *v = None).or_insert(Some(i));
            }
            keys
        }
        // Count occurrences before removing earlier matches. After matching
        // unchanged dialogue, the last remaining line of a repeated speaker
        // is still ambiguous: it could be an insertion and a deletion.
        let before = index(old);
        let after = index(new);
        for (key, right) in after {
            if let (Some(n), Some(&Some(b))) = (right, before.get(&key))
                && self.found[n].is_none()
                && !self.taken[b]
            {
                self.set(n, b, method)
            }
        }
    }
}

fn keys(project: &Project, method: Method) -> impl Iterator<Item = (String, usize)> + '_ {
    project.scenes.iter().enumerate().filter_map(move |(i, s)| {
        let value = match method {
            Method::Id => s.id.clone(),
            Method::Number => key(s.production_number.as_deref().unwrap_or_default()),
            Method::Heading => key(&s.heading),
            // Generic generated titles must not connect two different slug lines.
            Method::Title if s.heading.trim().is_empty() => key(&s.title),
            _ => return None,
        };
        (!value.is_empty()).then_some((value, i))
    })
}

fn numbered(s: &Scene) -> Option<String> {
    s.production_number
        .as_deref()
        .map(key)
        .filter(|v| !v.is_empty())
}
pub(super) fn scenes(base: &Project, incoming: &Project, links: &[[usize; 2]]) -> Result<Pairs> {
    let mut matched = Pairs::new(base.scenes.len(), incoming.scenes.len(), links)?;
    for method in [Method::Id, Method::Number, Method::Heading, Method::Title] {
        matched.unique(keys(base, method), keys(incoming, method), method)
    }
    for (i, slot) in matched.found.iter_mut().enumerate() {
        if let Some((b, Method::Heading | Method::Title)) = *slot
            && let (Some(left), Some(right)) =
                (numbered(&base.scenes[b]), numbered(&incoming.scenes[i]))
            && left != right
        {
            *slot = None;
            matched.taken[b] = false;
        }
    }
    Ok(matched)
}

pub(super) fn lines(
    old: &Document<'_>,
    new: &Document<'_>,
    scenes: &Pairs,
    links: &[[usize; 2]],
) -> Result<Pairs> {
    let mut matched = Pairs::new(old.lines.len(), new.lines.len(), links)?;
    for &[n, b] in links {
        let (a, z) = (&old.lines[b], &new.lines[n]);
        if a.kind != z.kind || scenes.found[z.scene].map(|m| m.0) != Some(a.scene) {
            return Err(Invalid(BAD));
        }
    }
    matched.unique(
        old.lines.iter().enumerate().map(|(i, l)| (l.id, i)),
        new.lines.iter().enumerate().map(|(i, l)| (l.id, i)),
        Method::Id,
    );
    for (i, pair) in scenes.found.iter().enumerate() {
        let Some((b, method)) = *pair else { continue };
        // A shared scene identity carries stable line IDs. A deleted line plus a
        // newly inserted line in that scene must never look like a rewrite.
        if method == Method::Id {
            continue;
        }
        let a = &old.spans[b];
        let z = &new.spans[i];
        for (left, right) in [
            (a.blocks.clone(), z.blocks.clone()),
            (a.choices.clone(), z.choices.clone()),
        ] {
            if left.is_empty() || right.is_empty() {
                continue;
            }
            let old_keys = left.clone().map(|k| {
                let l = &old.lines[k];
                ((l.channel(), l.text), k)
            });
            let new_keys = right.clone().map(|k| {
                let l = &new.lines[k];
                ((l.channel(), l.text), k)
            });
            matched.unique(old_keys, new_keys, Method::Words);
            matched.unique(
                left.clone().map(|k| (old.lines[k].channel(), k)),
                right.clone().map(|k| (new.lines[k].channel(), k)),
                Method::Cue,
            );
            // Pair equal-sized gaps between exact anchors only. Never zip the
            // tail after an insertion, or infer positions across a moved anchor.
            let mut start = Some((left.start, right.start));
            for n in right.clone().chain([right.end]) {
                let end = if n == right.end {
                    left.end
                } else if let Some((b, _)) = matched.found[n] {
                    b
                } else {
                    continue;
                };
                if let Some((from, to)) = start
                    && end >= from
                    && end <= left.end
                    && end - from == n - to
                    && (from..end).all(|k| !matched.taken[k])
                {
                    for (b, k) in (from..end).zip(to..n) {
                        if old.lines[b].channel() == new.lines[k].channel() {
                            matched.set(k, b, Method::Position)
                        }
                    }
                }
                start = left.contains(&end).then_some((end + 1, n + 1));
            }
        }
    }
    Ok(matched)
}
