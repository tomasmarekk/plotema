//! Preview and attach Word annotations without applying wording changes.
use super::{
    BAD_COPY, BAD_SELECTION, Layout, PREVIEW_LIMIT, changes, chapters,
    comments::{self, Message},
    contexts, hex, line_mark, normalize, preview, source,
};
use crate::{
    Budget, Caller,
    Error::{Conflict, Invalid},
    Result, Store,
    model::Project,
    parse,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    id: String,
    revision: i64,
    data: String,
    author: Option<String>,
    #[serde(default)]
    comment_ids: Vec<u32>,
    #[serde(default)]
    confirm_ids: Vec<u32>,
}

#[derive(PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum State {
    Ready,
    Check,
    Unlinked,
    Changed,
    Unsupported,
    Imported,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Note {
    pub id: u32,
    pub messages: Vec<Message>,
    pub done: bool,
    pub block_id: String,
    pub scene_id: String,
    pub selection: Option<(usize, usize)>,
    pub thread_id: Option<i64>,
    state: State,
    quote: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    returned: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    context: crate::review_copy::Changes,
    #[serde(skip)]
    pub key: String,
}

fn select<'a>(rows: &'a [Note], ids: &[u32], confirm: &[u32]) -> Result<Vec<&'a Note>> {
    let mut selected: HashSet<_> = ids.iter().copied().collect();
    let mut checked: HashSet<_> = confirm.iter().copied().collect();
    if ids.is_empty() || selected.len() != ids.len() || checked.len() != confirm.len() {
        return Err(Invalid(BAD_SELECTION));
    }
    let mut result = Vec::new();
    for row in rows {
        if selected.remove(&row.id) {
            match row.state {
                State::Ready => {}
                State::Check if checked.remove(&row.id) => {}
                State::Imported => {
                    checked.remove(&row.id);
                }
                _ => return Err(Invalid(BAD_SELECTION)),
            }
            result.push(row);
        }
    }
    if !selected.is_empty() || !checked.is_empty() {
        return Err(Invalid(BAD_SELECTION));
    }
    Ok(result)
}

// A browser selection counts UTF-16 code units in the saved text, including
// both halves of any CRLF. Word exposes a single line break for the pair.
fn offset(raw: &str, normalized_byte: usize) -> usize {
    let mut chars = raw.chars().peekable();
    let (mut units, mut at) = (0, 0);
    while let Some(c) = chars.next() {
        if at == normalized_byte {
            break;
        }
        if c == '\r' && chars.next_if_eq(&'\n').is_some() {
            units += 1
        }
        units += c.len_utf16();
        at += c.len_utf8();
    }
    units
}

fn locate(
    original: &str,
    range: (usize, usize),
    raw: &str,
    current: &str,
) -> Option<(usize, usize)> {
    let (a, b) = range;
    let quote = original.get(a..b)?;
    if quote.trim().is_empty() {
        return None;
    }
    let start = if original == current {
        a
    } else {
        let first = current.find(quote)?;
        // Include overlapping matches, such as "ana" in "banana".
        if current[first + quote.chars().next()?.len_utf8()..].contains(quote) {
            return None;
        }
        first
    };
    Some((offset(raw, start), offset(raw, start + quote.len())))
}

fn cast(p: &Project) -> HashMap<String, String> {
    p.characters
        .iter()
        .map(|c| (c.id.clone(), c.name.clone()))
        .collect()
}

impl Store {
    pub(crate) fn word_notes(
        &self,
        action: &str,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let q: Request = parse(payload)?;
        let importing = action == "wordNotesImport";
        if !importing
            && (!q.comment_ids.is_empty() || !q.confirm_ids.is_empty() || q.author.is_some())
        {
            return Err(Invalid(BAD_SELECTION));
        }
        let head = self.snapshot(&q.id, None, true)?;
        if head.revision != q.revision {
            return Err(Conflict);
        }
        let (incoming, discussions) = comments::document(&q.data)?;
        let (rev, first, end) = source(&incoming.revision)?;
        let historical = if head.revision == rev {
            None
        } else {
            Some(
                self.snapshot(&q.id, Some(rev), true)
                    .map_err(|_| Invalid(BAD_COPY))?,
            )
        };
        let base = historical.as_ref().unwrap_or(&head);
        // Verify provenance, range, ordering, and the same printable context
        // as the wording review, even for a document containing no edits.
        let report = preview(base, &head, &incoming)?;
        let caution = report.other != 0 || report.unlinked != 0;
        drop(report);
        let mut headings = HashMap::new();
        let mut before = HashMap::new();
        let mut active = HashMap::new();
        let layout = Layout::from_mark(&incoming.revision);
        let chapters = chapters::index(layout, base);
        let current_chapters = chapters::index(layout, &head);
        for scene in base.scenes[first..end]
            .iter()
            .filter(|s| layout.includes(s))
        {
            for ctx in contexts(scene, &mut headings) {
                before.insert(line_mark(base, &scene.blocks[ctx.index]), ctx);
            }
        }
        for scene in head.scenes.iter().filter(|s| !s.omitted) {
            for ctx in contexts(scene, &mut headings) {
                active.insert(&scene.blocks[ctx.index].id, ctx);
            }
        }
        let (old_cast, new_cast) = (cast(base), cast(&head));
        let mut budget = Budget(PREVIEW_LIMIT);
        let mut work = 64usize * 1024 * 1024;
        let mut keys = HashMap::<String, usize>::new();
        let mut rows = Vec::new();
        for d in discussions {
            let mut row = Note {
                id: d.id,
                done: d.done,
                messages: d.messages,
                block_id: String::new(),
                scene_id: String::new(),
                key: String::new(),
                selection: None,
                thread_id: None,
                state: State::Unlinked,
                quote: None,
                returned: None,
                context: Vec::new(),
            };
            if d.unsupported {
                row.state = State::Unsupported;
                rows.push(row);
                continue;
            }
            let Some(loc) = d.anchor else {
                rows.push(row);
                continue;
            };
            let line = &incoming.lines[loc.line];
            let &old = before.get(&line.mark).ok_or(Invalid(BAD_COPY))?;
            let old_block = &old.scene.blocks[old.index];
            row.block_id = old_block.id.clone();
            let current = active.get(&old_block.id).copied();
            let size = current.map_or(0, |ctx| {
                ctx.scene.blocks[ctx.index].text.len() + ctx.scene.title.len()
            });
            // Bound repeated work on a long paragraph with many annotations.
            work = work
                .checked_sub(
                    line.text.len() + old_block.text.len() + size * (row.messages.len() + 1),
                )
                .ok_or(Invalid(BAD_COPY))?;
            if let Some((a, b)) = loc.range {
                row.quote = Some(line.text[a..b].to_owned())
            }
            // Office can renumber IDs on save. Identify an imported root by
            // its source copy, paragraph, range and actual author label/text.
            // Two identical comments in one document are distinct occurrences.
            let bytes = serde_json::to_vec(&(
                &incoming.revision,
                &line.mark,
                loc.range,
                &row.quote,
                &row.messages[0],
            ))
            .map_err(|_| Invalid(BAD_COPY))?;
            let fingerprint = hex(&Sha256::digest(bytes));
            let occurrence = keys.entry(fingerprint.clone()).or_default();
            row.key = format!("word:{fingerprint}:{occurrence}");
            *occurrence += 1;
            row.thread_id = self.word_receipt(&q.id, &row.key)?;
            if let Some(new) = current {
                let b = &new.scene.blocks[new.index];
                row.scene_id = new.scene.id.clone();
                let text = normalize(&b.text);
                row.selection = loc
                    .range
                    .and_then(|r| locate(&line.text, r, &b.text, &text));
                row.context = changes(old, new, &old_cast, &new_cast, &mut budget)?;
                chapters::compare(
                    chapters.get(old.scene.id.as_str()),
                    current_chapters.get(new.scene.id.as_str()),
                    &mut row.context,
                    &mut budget,
                )?;
                if text != line.text {
                    row.returned = Some(line.text.clone())
                }
                row.state = if loc.range.is_some() && row.selection.is_none() {
                    State::Changed
                } else if caution
                    || row.done
                    || text != line.text
                    || b.text != old_block.text
                    || !row.context.is_empty()
                {
                    State::Check
                } else {
                    State::Ready
                };
            }
            if row.thread_id.is_some() {
                row.state = State::Imported
            }
            rows.push(row);
        }
        serde_json::to_writer(Budget(PREVIEW_LIMIT), &rows).map_err(|_| Invalid(BAD_COPY))?;
        if importing {
            self.import_word_threads(
                &head,
                &select(&rows, &q.comment_ids, &q.confirm_ids)?,
                caller,
                q.author,
            )
        } else {
            serde_json::to_value(rows).map_err(|_| Invalid(BAD_COPY))
        }
    }
}
