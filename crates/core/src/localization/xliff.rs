//! Plain-text XLIFF 2.0. A file belongs to one project and language pair.
//! Each unit has one non-resegmentable segment, whose ID binds the original
//! source and context. Neither translator notes nor segment state grant approval.
use super::{Key, Kind, Unit, selected, units};
use crate::{
    Error::Invalid,
    Result,
    model::{MAX_BYTES, MAX_ID_BYTES, Project, Status, Voice, check_locale},
    timing,
};
use roxmltree::{Document, Node, ParsingOptions};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fmt::Write;

const NS: &str = "urn:oasis:names:tc:xliff:document:2.0";
const XML: &str = "http://www.w3.org/XML/1998/namespace";
const BAD: &str = "Expected a plain-text Plotema XLIFF 2.0 file";
const LIMIT: &str = "XLIFF exceeds 8 MiB. Export a smaller selection.";

fn file_id(project: &Project, source: &str, locale: &str) -> Result<String> {
    check_locale(source)?;
    if source.eq_ignore_ascii_case(locale) {
        return Err(Invalid("Choose different source and target languages"));
    }
    let identity = format!(
        "plotema-xliff-1/{}/{}/{}",
        project.id,
        source.to_ascii_lowercase(),
        locale.to_ascii_lowercase()
    );
    let mut id = String::from("p-");
    for byte in Sha256::digest(identity.as_bytes()) {
        write!(&mut id, "{byte:02x}").unwrap();
    }
    Ok(id)
}

fn escape(out: &mut String, text: &str) -> Result<()> {
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            // Preserve CR and CRLF even in processors normalizing XML newlines.
            '\r' => out.push_str("&#13;"),
            '\t' | '\n' => out.push(ch),
            '\0'..='\u{1f}' | '\u{fffe}' | '\u{ffff}' => {
                return Err(Invalid(
                    "The text contains a character unavailable in XML 1.0",
                ));
            }
            _ => out.push(ch),
        }
        if out.len() > MAX_BYTES {
            return Err(Invalid(LIMIT));
        }
    }
    Ok(())
}

type Names<'a> = HashMap<&'a str, &'a str>;

fn notes(out: &mut String, unit: &Unit<'_>, cast: &Names<'_>, scenes: &Names<'_>) -> Result<()> {
    let labels = [
        ("Scene", unit.scene.map(|s| s.title.as_str())),
        ("Speaker", cast.get(unit.speaker).copied()),
        (
            "Cue extension",
            unit.block.and_then(|b| b.cue_extension.as_deref()),
        ),
        ("Listener", cast.get(unit.listener).copied()),
        ("Cue", Some(unit.cue)),
        ("Direction", Some(unit.direction)),
        ("Destination", scenes.get(unit.destination).copied()),
        (
            "Objective",
            unit.stage.and(unit.objective).map(|o| o.title.as_str()),
        ),
    ];
    let mut started = false;
    for (name, value) in labels {
        if let Some(value) = value.filter(|v| !v.is_empty()) {
            if !started {
                out.push_str("<notes>");
                started = true;
            }
            write!(out, r#"<note category="{name}">"#).unwrap();
            escape(out, value)?;
            out.push_str("</note>");
        }
    }
    if started {
        out.push_str("</notes>");
    }
    Ok(())
}

pub(super) fn export(
    project: &Project,
    locale: &str,
    selection: Option<&[Key]>,
    context: bool,
    source: &str,
    include_private: bool,
) -> Result<String> {
    let scenes = context.then(|| {
        project
            .scenes
            .iter()
            .map(|s| (s.id.as_str(), s.title.as_str()))
            .collect()
    });
    let mut writer = Writer::new(project, locale, source, include_private, scenes)?;
    for unit in selected(project, selection)? {
        writer.push(unit)?;
    }
    writer.finish()
}

// The paged writer borrows context labels and consumes one scene at a time.
// The exact XML, privacy switches and 8 MiB limit are common to both desks.
pub(super) struct Writer<'a> {
    out: String,
    locale: &'a str,
    include_private: bool,
    cast: Names<'a>,
    scenes: Option<Names<'a>>,
    any: bool,
}

impl<'a> Writer<'a> {
    pub(super) fn new(
        project: &'a Project,
        locale: &'a str,
        source: &str,
        include_private: bool,
        scenes: Option<Names<'a>>,
    ) -> Result<Self> {
        let file = file_id(project, source, locale)?;
        let out = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<xliff xmlns="{NS}" version="2.0" srcLang="{source}" trgLang="{locale}" xml:space="preserve">
<file id="{file}" canResegment="no">
"#
        );
        let mut cast = Names::new();
        if scenes.is_some() {
            cast.extend(
                project
                    .characters
                    .iter()
                    .map(|c| (c.id.as_str(), c.name.as_str())),
            );
        }
        Ok(Self {
            out,
            locale,
            include_private,
            cast,
            scenes,
            any: false,
        })
    }

    pub(super) fn push(&mut self, unit: Unit<'_>) -> Result<()> {
        if !self.include_private && unit.objective.is_some_and(|o| !o.published) {
            return Ok(());
        }
        self.any = true;
        let out = &mut self.out;
        let kind = match unit.kind {
            Kind::Block => "block",
            Kind::Choice => "choice",
            Kind::Objective => "objective",
            Kind::Stage => "stage",
        };
        write!(out, r#"<unit id="{kind}.{}">"#, unit.id).unwrap();
        if let Some(scenes) = &self.scenes {
            notes(out, &unit, &self.cast, scenes)?;
        }
        let target = unit.target(self.locale);
        let state = match target {
            None => "initial",
            Some(t) if timing::blank(&t.text) => "initial",
            Some(t) if matches!(t.status, Status::Final) => "final",
            Some(_) => "translated",
        };
        write!(
            out,
            r#"<segment id="{}" state="{state}"><source>"#,
            unit.context_hash()
        )
        .unwrap();
        escape(out, unit.source)?;
        out.push_str("</source><target>");
        if let Some(t) = target {
            escape(out, &t.text)?;
        }
        out.push_str("</target></segment></unit>\n");
        Ok(())
    }

    pub(super) fn finish(self) -> Result<String> {
        let Self { mut out, any, .. } = self;
        if !any {
            return Err(Invalid("Select at least one translation unit for export"));
        }
        out.push_str("</file>\n</xliff>\n");
        if out.len() > MAX_BYTES {
            return Err(Invalid(LIMIT));
        }
        Ok(out)
    }
}
fn element(node: Node<'_, '_>, name: &str) -> Result<()> {
    if !node.has_tag_name((NS, name))
        || node.children().any(|c| {
            c.text()
                .is_some_and(|s| c.is_text() && !s.trim().is_empty())
        })
    {
        return Err(Invalid(BAD));
    }
    Ok(())
}

fn content<'a>(node: Node<'a, '_>, name: &str, lang: &str) -> Result<&'a str> {
    if !node.has_tag_name((NS, name))
        || node
            .attribute((XML, "lang"))
            .is_some_and(|l| !l.eq_ignore_ascii_case(lang))
        || node.children().any(|c| !c.is_text())
    {
        return Err(Invalid(
            "Only plain text in the declared XLIFF language is supported",
        ));
    }
    Ok(node.text().unwrap_or_default())
}

fn key(node: Node<'_, '_>) -> Result<Key> {
    let (kind, id) = node
        .attribute("id")
        .and_then(|s| s.split_once('.'))
        .ok_or(Invalid(BAD))?;
    let kind = match kind {
        "block" => Kind::Block,
        "choice" => Kind::Choice,
        "objective" => Kind::Objective,
        "stage" => Kind::Stage,
        _ => return Err(Invalid(BAD)),
    };
    if id.is_empty()
        || id.len() > MAX_ID_BYTES
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    {
        return Err(Invalid(BAD));
    }
    Ok(Key {
        kind,
        id: id.to_owned(),
    })
}

struct Segment<'a> {
    hash: &'a str,
    source: &'a str,
    target: &'a str,
}

fn segment<'a>(unit: Node<'a, '_>, source: &str, locale: &str) -> Result<Segment<'a>> {
    let mut rows = unit.children().filter(Node::is_element);
    let mut segment = rows.next().ok_or(Invalid(BAD))?;
    if segment.has_tag_name((NS, "notes")) {
        element(segment, "notes")?;
        for note in segment.children().filter(Node::is_element) {
            if !note.has_tag_name((NS, "note")) || note.children().any(|c| !c.is_text()) {
                return Err(Invalid(BAD));
            }
        }
        segment = rows.next().ok_or(Invalid(BAD))?;
    }
    element(segment, "segment")?;
    let hash = segment.attribute("id").ok_or(Invalid(BAD))?;
    if rows.next().is_some() || hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Invalid(BAD));
    }
    let mut texts = segment.children().filter(Node::is_element);
    let source = content(texts.next().ok_or(Invalid(BAD))?, "source", source)?;
    let target = match texts.next() {
        Some(n) => content(n, "target", locale)?,
        None => "",
    };
    if texts.next().is_some() {
        return Err(Invalid(BAD));
    }
    if target.len() > 65_536 {
        return Err(Invalid("Translation exceeds 64 KiB"));
    }
    Ok(Segment {
        hash,
        source,
        target,
    })
}

// A plain segment needs no deep namespace stacks or large attribute lists.
// Bound markup work before the DOM parser performs duplicate-attribute checks.
// Leave actual well-formedness, names, character references and escaping to it.
fn bound_markup(mut text: &str) -> Result<()> {
    let mut depth = 0u32;
    while let Some((_, tag)) = text.split_once('<') {
        if let Some(comment) = tag.strip_prefix("!--") {
            text = comment.split_once("-->").ok_or(Invalid(BAD))?.1;
            continue;
        }
        if let Some(cdata) = tag.strip_prefix("![CDATA[") {
            text = cdata.split_once("]]>").ok_or(Invalid(BAD))?.1;
            continue;
        }
        let (head, rest) = tag.split_once('>').ok_or(Invalid(BAD))?;
        if head.starts_with('!') || head.len() > 2048 || head.matches('=').count() > 24 {
            return Err(Invalid(BAD));
        }
        if head.starts_with('/') {
            depth = depth.checked_sub(1).ok_or(Invalid(BAD))?;
        } else if !head.starts_with('?') && !head.ends_with('/') {
            depth += 1;
            if depth > 8 {
                return Err(Invalid(BAD));
            }
        }
        text = rest;
    }
    Ok(())
}

#[derive(Serialize)]
pub(super) struct Row {
    #[serde(flatten)]
    pub(super) key: Key,
    source: String,
    #[serde(skip)]
    hash: String,
    before: String,
    pub(super) after: String,
    pub(super) status: &'static str,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pickup: bool,
}

#[derive(Serialize)]
pub(super) struct Review {
    locale: String,
    source: String,
    pub(super) rows: Vec<Row>,
    #[serde(skip)]
    index: HashMap<Key, usize>,
    #[serde(skip)]
    remaining: usize,
}

impl Review {
    pub(super) fn compare(&mut self, units: Vec<Unit<'_>>) -> Result<()> {
        for unit in units {
            let Some(&index) = self.index.get(&unit.key()) else {
                continue;
            };
            let row = &mut self.rows[index];
            let before = unit.target(&self.locale).map_or("", |t| t.text.as_str());
            self.remaining = self.remaining.checked_sub(before.len()).ok_or(Invalid(
                "Existing translations exceed the preview limit. Review a smaller file.",
            ))?;
            row.before = before.to_owned();
            row.status = if unit.source != row.source || unit.context_hash() != row.hash {
                "stale"
            } else if timing::blank(&row.after) {
                "empty"
            } else if before == row.after {
                "unchanged"
            } else if !timing::blank(before) {
                "conflict"
            } else {
                "ready"
            };
            // Both editors apply selected targets as drafts, even if the file says final.
            row.pickup = matches!(row.status, "ready" | "conflict")
                && unit.block.is_some_and(|block| {
                    block.recording_voice(&self.locale) == Some(Voice::Recorded)
                });
        }
        Ok(())
    }

    pub(super) fn value(&self) -> Result<Value> {
        serde_json::to_value(self).map_err(|_| Invalid(BAD))
    }
}

pub(super) fn preview(project: &Project, text: &str, locale: &str) -> Result<Value> {
    let mut review = read(project, text, locale)?;
    review.compare(units(project))?;
    review.value()
}

pub(super) fn read(project: &Project, text: &str, locale: &str) -> Result<Review> {
    if text.len() > MAX_BYTES {
        return Err(Invalid(LIMIT));
    }
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    bound_markup(text)?;
    if let Some(decl) = text
        .strip_prefix("<?xml")
        .and_then(|s| s.split_once("?>").map(|(d, _)| d))
        && let Some((_, tail)) = decl.split_once("encoding")
        && !tail
            .split(['\'', '"'])
            .nth(1)
            .is_some_and(|enc| enc.eq_ignore_ascii_case("UTF-8"))
    {
        return Err(Invalid("XLIFF must be UTF-8"));
    }
    let doc = Document::parse_with_options(
        text,
        ParsingOptions {
            allow_dtd: false,
            nodes_limit: 500_000,
            entity_resolver: None,
        },
    )
    .map_err(|_| Invalid(BAD))?;
    if doc.descendants().any(|n| n.is_pi()) {
        return Err(Invalid(BAD));
    }
    let root = doc.root_element();
    element(root, "xliff")?;
    if root.attribute("version") != Some("2.0") {
        return Err(Invalid(BAD));
    }
    let source = root.attribute("srcLang").ok_or(Invalid(BAD))?;
    let target = root.attribute("trgLang").ok_or(Invalid(BAD))?;
    if !target.eq_ignore_ascii_case(locale) {
        return Err(Invalid("XLIFF target language does not match"));
    }
    let mut files = root.children().filter(Node::is_element);
    let file = files.next().ok_or(Invalid(BAD))?;
    element(file, "file")?;
    if files.next().is_some()
        || file.attribute("id") != Some(file_id(project, source, locale)?.as_str())
    {
        return Err(Invalid(
            "XLIFF does not match this project and language pair",
        ));
    }
    let mut index = HashMap::new();
    let mut rows = Vec::new();
    for node in file.children().filter(Node::is_element) {
        element(node, "unit")?;
        let key = key(node)?;
        if index.insert(key.clone(), rows.len()).is_some() {
            return Err(Invalid("Duplicate XLIFF translation unit"));
        }
        let row = segment(node, source, locale)?;
        rows.push(Row {
            key,
            source: row.source.to_owned(),
            before: String::new(),
            after: row.target.to_owned(),
            hash: row.hash.to_owned(),
            status: "unknown",
            pickup: false,
        });
    }
    if rows.is_empty() {
        return Err(Invalid("No XLIFF translation units"));
    }
    Ok(Review {
        locale: locale.to_owned(),
        source: source.to_owned(),
        rows,
        index,
        remaining: 2 * MAX_BYTES,
    })
}
