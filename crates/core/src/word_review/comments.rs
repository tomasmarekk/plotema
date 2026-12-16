//! Read text and conversation links only. Names in a document are unverified
//! labels, separate from the workspace account that imports the discussion.
use super::read::{self, Content, Line, Marker, Returned, STRICT, WORD};
use crate::{Error::Invalid, Result, office_reader::parts};
use serde::Serialize;
use std::collections::{HashMap, HashSet};

const BAD: &str = "Invalid or unsupported Word comments";
const W14: &str = "http://schemas.microsoft.com/office/word/2010/wordml";
const W15: &str = "http://schemas.microsoft.com/office/word/2012/wordml";
const LIMIT: usize = 5_000;

#[derive(Debug, Serialize)]
pub(crate) struct Message {
    pub(crate) author: String,
    pub(crate) text: String,
}

#[derive(Debug)]
pub(super) struct Discussion {
    pub id: u32,
    pub messages: Vec<Message>,
    pub done: bool,
    pub unsupported: bool,
    pub anchor: Option<Location>,
}
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) struct Location {
    pub line: usize,
    // Byte offsets in the returned paragraph, after applying tracked changes.
    pub range: Option<(usize, usize)>,
}

struct Entry {
    id: u32,
    message: Message,
    unsupported: bool,
    pid: Option<u32>,
    done: bool,
    parent: Option<usize>,
}

fn xml(bytes: &[u8]) -> Result<&str> {
    std::str::from_utf8(bytes).map_err(|_| Invalid(BAD))
}

pub(super) fn document(data: &str) -> Result<(Returned, Vec<Discussion>)> {
    let archive = read::archive(data)?;
    let files = parts(&archive)?;
    let part = |name: &[u8]| {
        files
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, p)| p.read())
            .transpose()
    };
    let main = part(b"word/document.xml")?.ok_or(Invalid(BAD))?;
    let returned = read::parse_body(xml(&main)?, true, Content::Anchors)?;
    drop(main);
    let comments = part(b"word/comments.xml")?.ok_or(Invalid(BAD))?;
    let mut entries = messages(xml(&comments)?)?;
    drop(comments);
    if let Some(extended) = part(b"word/commentsExtended.xml")? {
        link(&mut entries, xml(&extended)?)?;
    }
    let rows = group(entries, &returned)?;
    Ok((returned, rows))
}

fn pid(value: &str) -> Result<u32> {
    if value.len() != 8 || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Invalid(BAD));
    }
    u32::from_str_radix(value, 16).map_err(|_| Invalid(BAD))
}

fn messages(xml: &str) -> Result<Vec<Entry>> {
    let doc = read::parse_xml(xml)?;
    let root = doc.root_element();
    let ns = root.tag_name().namespace().ok_or(Invalid(BAD))?;
    if !matches!(ns, WORD | STRICT) || !root.has_tag_name((ns, "comments")) {
        return Err(Invalid(BAD));
    }
    let mut seen = HashSet::new();
    let mut entries = Vec::new();
    for c in root.children().filter(|n| n.is_element()) {
        if !c.has_tag_name((ns, "comment")) || entries.len() >= LIMIT {
            return Err(Invalid(BAD));
        }
        let id = read::note_id(c, ns)?;
        if !seen.insert(id) {
            return Err(Invalid(BAD));
        }
        let author = c.attribute((ns, "author")).unwrap_or("").trim();
        if author.len() > 512 || author.contains(char::is_control) {
            return Err(Invalid(BAD));
        }
        let mut line = Line::default();
        let mut last = None;
        for p in c.children().filter(|n| n.is_element()) {
            if !p.has_tag_name((ns, "p")) {
                line.unsupported = true;
                continue;
            }
            if !line.text.is_empty() {
                line.text.push('\n')
            }
            read::visible(p, ns, &mut line, 0, Content::Comment)?;
            last = p.attribute((W14, "paraId")).map(pid).transpose()?;
        }
        let text = line.text.trim();
        let unsupported = line.unsupported
            || text.is_empty()
            || text.len() > 16 * 1024
            || text
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'));
        entries.push(Entry {
            id,
            message: Message {
                author: author.to_owned(),
                text: text.to_owned(),
            },
            unsupported,
            pid: last,
            done: false,
            parent: None,
        });
    }
    Ok(entries)
}

// Word links a reply by the last paragraph ID of the two comments. Never
// infer parentage from adjacency, author names, or overlapping text ranges.
fn link(entries: &mut [Entry], xml: &str) -> Result<()> {
    let doc = read::parse_xml(xml)?;
    let root = doc.root_element();
    if !root.has_tag_name((W15, "commentsEx")) {
        return Err(Invalid(BAD));
    }
    let mut by_pid = HashMap::new();
    for (i, e) in entries.iter().enumerate() {
        if let Some(p) = e.pid
            && by_pid.insert(p, i).is_some()
        {
            return Err(Invalid(BAD));
        }
    }
    let index = |v: &str| by_pid.get(&pid(v)?).copied().ok_or(Invalid(BAD));
    let mut seen = HashSet::new();
    for c in root.children().filter(|n| n.is_element()) {
        if !c.has_tag_name((W15, "commentEx")) {
            return Err(Invalid(BAD));
        }
        let i = index(c.attribute((W15, "paraId")).ok_or(Invalid(BAD))?)?;
        if !seen.insert(i) {
            return Err(Invalid(BAD));
        }
        entries[i].parent = c.attribute((W15, "paraIdParent")).map(index).transpose()?;
        entries[i].done = match c.attribute((W15, "done")) {
            Some("true" | "1" | "on") => true,
            None | Some("false" | "0" | "off") => false,
            _ => return Err(Invalid(BAD)),
        };
    }
    Ok(())
}

fn locations(returned: &Returned) -> HashMap<u32, Location> {
    let mut marks = HashMap::<u32, Vec<_>>::new();
    for (n, line) in returned.lines.iter().enumerate() {
        if line.unsupported || !line.mark.starts_with("PlB") {
            continue;
        }
        for &(id, kind, pos) in &line.markers {
            marks.entry(id).or_default().push((n, kind, pos))
        }
    }
    marks
        .into_iter()
        .filter_map(|(id, m)| {
            if returned.counts.get(&id) != Some(&m.len()) {
                return None;
            }
            match m.as_slice() {
                [(n, Marker::Reference, _)] => Some((
                    id,
                    Location {
                        line: *n,
                        range: None,
                    },
                )),
                [
                    (n, Marker::Start, a),
                    (other, Marker::End, b),
                    (last, Marker::Reference, _),
                ] if n == other && other == last && a < b => Some((
                    id,
                    Location {
                        line: *n,
                        range: Some((*a, *b)),
                    },
                )),
                _ => None,
            }
        })
        .collect()
}

fn group(entries: Vec<Entry>, returned: &Returned) -> Result<Vec<Discussion>> {
    let positions = locations(returned);
    let mut roots = Vec::new();
    for i in 0..entries.len() {
        let mut root = i;
        let mut depth = 0;
        while let Some(parent) = entries[root].parent {
            if depth >= 64 {
                return Err(Invalid(BAD));
            }
            depth += 1;
            root = parent;
        }
        roots.push(root);
    }
    // Preserve root order even when a reply precedes its parent in the XML.
    let mut rows = Vec::new();
    let mut by_root = HashMap::new();
    for (i, e) in entries
        .iter()
        .enumerate()
        .filter(|(_, e)| e.parent.is_none())
    {
        by_root.insert(i, rows.len());
        rows.push(Discussion {
            id: e.id,
            messages: Vec::new(),
            done: e.done,
            unsupported: false,
            anchor: positions.get(&e.id).copied(),
        });
    }
    for (i, e) in entries.into_iter().enumerate() {
        let row = &mut rows[by_root[&roots[i]]];
        row.unsupported |= e.unsupported;
        if roots[i] == i {
            row.messages.insert(0, e.message);
        } else {
            if returned.counts.contains_key(&e.id)
                && (!positions.contains_key(&e.id) || positions.get(&e.id) != row.anchor.as_ref())
            {
                row.anchor = None;
            }
            row.messages.push(e.message);
        }
    }
    Ok(rows)
}
