//! World suggestions use the author's draft names, but scan only complete,
//! revision-bound script fields. No link is ever created by this read.
use super::{Directory, LOOKUP, decode_group, paged, read_scene};
use crate::{
    Error::{Corrupt, Invalid},
    Result, Store,
    model::{Scene, check_name},
    parse,
};
use regex::Regex;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashSet, ops::Range, sync::LazyLock};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    offset: usize,
    name: String,
    aliases: String,
}

// The Full editor asks for letter, mark and number boundaries, except at
// the CJK ends of a literal. Underscores and apostrophes separate tokens.
static BOUNDARY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[\p{L}\p{M}\p{N}--[\p{scx:Han}\p{scx:Hiragana}\p{scx:Katakana}\p{scx:Hangul}]]")
        .expect("world name boundary")
});
const EDGE: &str = r"[^\p{L}\p{M}\p{N}]";

struct Names(Vec<Regex>);

impl Names {
    fn new(name: &str, aliases: &str) -> Result<Self> {
        check_name(name)?;
        if aliases.len() > 1024 || aliases.contains(char::is_control) {
            return Err(Invalid("Invalid world aliases"));
        }
        let mut seen = HashSet::new();
        let mut groups: [Vec<String>; 4] = Default::default();
        for word in std::iter::once(name).chain(aliases.split([',', ';', '，', '、'])) {
            let word = word
                .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
                .to_lowercase();
            if word.is_empty() || !seen.insert(word.clone()) {
                continue;
            }
            let left = BOUNDARY.is_match(&word[..word.chars().next().unwrap().len_utf8()]);
            let right = BOUNDARY.is_match(&word[word.char_indices().next_back().unwrap().0..]);
            groups[usize::from(left) + 2 * usize::from(right)].push(regex::escape(&word));
        }
        // Group by edge type to keep the compiled Unicode classes bounded
        // even for hundreds of aliases. The right edge is part of the match
        // so a shorter alias cannot shadow a valid longer one.
        let mut patterns = Vec::new();
        for (i, names) in groups.into_iter().enumerate() {
            if names.is_empty() {
                continue;
            }
            let mut pattern = String::new();
            if i & 1 != 0 {
                pattern.push_str(&format!("(?:^|{EDGE})"));
            }
            pattern.push_str(&format!("(?i:({}))", names.join("|")));
            if i & 2 != 0 {
                pattern.push_str(&format!("(?:$|{EDGE})"));
            }
            patterns.push(Regex::new(&pattern).map_err(|_| Invalid("Invalid world names"))?);
        }
        Ok(Self(patterns))
    }

    fn find(&self, text: &str) -> Option<String> {
        let span = self
            .0
            .iter()
            .filter_map(|re| Some(re.captures(text)?.get(1)?.range()))
            .min_by_key(|r| r.start)?;
        Some(excerpt(text, span))
    }

    fn first(&self, scene: &Scene) -> Option<Value> {
        for text in [&scene.title, &scene.heading, &scene.synopsis] {
            if let Some(text) = self.find(text) {
                return Some(json!({"text": text}));
            }
        }
        for block in &scene.blocks {
            if let Some(text) = self.find(&block.text) {
                return Some(json!({"text": text, "block": block.id}));
            }
        }
        for choice in &scene.choices {
            if let Some(text) = self.find(&choice.label) {
                return Some(json!({"text": text, "choice": choice.id}));
            }
        }
        None
    }
}

// Use the same context budget as the browser without splitting a surrogate pair.
fn excerpt(text: &str, span: Range<usize>) -> String {
    let mut start = span.start;
    let mut end = span.end;
    let mut remaining = 38;
    for c in text[..start].chars().rev() {
        if c.len_utf16() > remaining {
            break;
        }
        remaining -= c.len_utf16();
        start -= c.len_utf8();
    }
    remaining = 74;
    for c in text[end..].chars() {
        if c.len_utf16() > remaining {
            break;
        }
        remaining -= c.len_utf16();
        end += c.len_utf8();
    }
    let mut s = String::new();
    if start > 0 {
        s.push('…');
    }
    s.push_str(&text[start..end]);
    if end < text.len() {
        s.push('…');
    }
    s
}

impl Store {
    pub(crate) fn script_world_mentions(&self, payload: Value) -> Result<Value> {
        let Request {
            id,
            revision,
            offset,
            name,
            aliases,
        } = parse(payload)?;
        let (_, directory, _) = self.read_script_metadata(&id, revision)?;
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        let total = directory.count();
        if offset >= total {
            return Err(Invalid("Invalid mention offset"));
        }
        let names = Names::new(&name, &aliases)?;
        let mut lookup = self.0.prepare_cached(LOOKUP)?;
        let mut scanned = 0;
        let mut size = 0;
        let mut rows = Vec::new();
        for key in manifest.keys().skip(offset).take(512) {
            let raw = read_scene(&mut lookup, &id, key, paged::SCENE)?.ok_or(Corrupt)?;
            size += raw.len();
            let scenes = decode_group(&raw)?;
            let [scene] = scenes.as_slice() else {
                return Err(Corrupt);
            };
            if let Some(mut found) = names.first(scene) {
                found["position"] = json!(offset + scanned);
                found["scene"] = json!({"id":scene.id, "title":scene.title, "productionNumber":scene.production_number});
                rows.push(found);
            }
            scanned += 1;
            if size >= 4 * 1024 * 1024 {
                break;
            }
        }
        Ok(
            json!({"id":id, "revision":revision, "offset":offset, "scanned":scanned, "total":total, "rows":rows}),
        )
    }
}
