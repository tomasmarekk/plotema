//! A plan is private production data. Only the explicit projection below can
//! reach a performer. Neither renderer has access to a project or a plan.
use crate::{
    Error::Invalid,
    Result,
    emphasis::{Emphasis, runs},
    interchange::{check_size, csv_cell},
    model::{Block, Kind, MAX_BYTES, MAX_ID_BYTES, Project, Status, Voice, check_locale},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fmt::{self, Write},
};
use uuid::Uuid;

pub(crate) const MAX_READS: usize = 2_000;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Plan {
    pub(crate) alias: String,
    pub(crate) role: String,
    pub(crate) brief: String,
    pub(crate) locale: String,
    pub(crate) fps: u32,
    pub(crate) picture: String,
    pub(crate) reads: Vec<Read>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Read {
    pub(crate) read_id: String,
    pub(crate) line_id: String,
    pub(crate) cue_id: String,
    pub(crate) direction: String,
    pub(crate) listener: String,
    pub(crate) variant: String,
    pub(crate) sync: String,
    pub(crate) in_time: String,
    pub(crate) out_time: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Packet {
    pub(crate) alias: String,
    pub(crate) role: String,
    pub(crate) brief: String,
    pub(crate) locale: String,
    pub(crate) fps: u32,
    pub(crate) picture: String,
    pub(crate) revision: i64,
    pub(crate) reads: Vec<Row>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Row {
    pub(crate) read_id: String,
    pub(crate) filename: String,
    pub(crate) scene: usize,
    pub(crate) cue: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) cue_emphasis: Vec<Emphasis>,
    pub(crate) text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) emphasis: Vec<Emphasis>,
    pub(crate) direction: String,
    pub(crate) listener: String,
    pub(crate) variant: String,
    pub(crate) sync: String,
    pub(crate) in_time: String,
    pub(crate) out_time: String,
}

#[derive(Clone, Copy)]
struct Located<'a> {
    scene_id: &'a str,
    number: usize,
    block: &'a Block,
    parenthetical: &'a str,
}

struct Index<'a> {
    blocks: HashMap<&'a str, Located<'a>>,
    names: HashMap<&'a str, &'a str>,
}

impl<'a> Index<'a> {
    fn new(project: &'a Project, positions: &[usize]) -> Self {
        let mut blocks = HashMap::new();
        for (i, scene) in project.scenes.iter().enumerate() {
            let mut parenthetical = "";
            for block in &scene.blocks {
                blocks.insert(
                    block.id.as_str(),
                    Located {
                        scene_id: &scene.id,
                        number: positions.get(i).copied().unwrap_or(i) + 1,
                        block,
                        parenthetical,
                    },
                );
                parenthetical = if block.kind == Kind::Parenthetical {
                    block.text.trim()
                } else {
                    ""
                };
            }
        }
        let names = project
            .characters
            .iter()
            .map(|c| (c.id.as_str(), c.name.as_str()))
            .collect();
        Self { blocks, names }
    }

    fn line(&self, id: &str) -> Result<Located<'a>> {
        self.blocks
            .get(id)
            .copied()
            .filter(|l| l.block.kind == Kind::Dialogue)
            .ok_or(Invalid("Select a dialogue line for each read"))
    }

    fn cue(&self, read: &Read) -> Result<Option<&'a Block>> {
        if read.cue_id.is_empty() {
            return Ok(None);
        }
        self.blocks
            .get(read.cue_id.as_str())
            .filter(|c| c.block.kind != Kind::Transition && c.block.id != read.line_id)
            .map(|c| Some(c.block))
            .ok_or(Invalid(
                "Select a different dialogue, action or parenthetical as a cue",
            ))
    }
}

fn field(value: &str, limit: usize, multiline: bool) -> bool {
    value.chars().count() <= limit
        && !value.chars().any(|c| {
            (c.is_control() && !(multiline && matches!(c, '\t' | '\n' | '\r')))
                || (!multiline && matches!(c, '\u{2028}' | '\u{2029}'))
        })
}

fn json_bytes(value: &impl Serialize) -> Result<usize> {
    serde_json::to_vec(value)
        .map(|bytes| bytes.len())
        .map_err(|_| Invalid("Cannot encode recording session"))
}

pub(crate) fn check_plan(plan: &Plan) -> Result<()> {
    if plan.reads.len() > MAX_READS {
        return Err(Invalid("A session can contain up to 2,000 reads"));
    }
    if !matches!(plan.fps, 24 | 25 | 30 | 48 | 50 | 60) {
        return Err(Invalid("Unsupported frame rate"));
    }
    if !field(&plan.alias, 120, false)
        || !field(&plan.role, 120, false)
        || !field(&plan.brief, 4_000, true)
        || !field(&plan.picture, 128, false)
        || !field(&plan.locale, 64, false)
    {
        return Err(Invalid("Invalid recording session details"));
    }
    let mut ids = HashSet::new();
    for read in &plan.reads {
        let uuid = Uuid::parse_str(&read.read_id).map_err(|_| Invalid("Invalid read ID"))?;
        if uuid.is_nil() || read.read_id.len() != 36 || !ids.insert(uuid) {
            return Err(Invalid("Each read requires a unique UUID"));
        }
        for id in [&read.line_id, &read.cue_id] {
            if id.len() > MAX_ID_BYTES
                || !id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            {
                return Err(Invalid("Invalid recording line or cue ID"));
            }
        }
        if !field(&read.variant, 128, false)
            || !field(&read.listener, 128, false)
            || !field(&read.direction, 2_000, true)
            || !field(&read.in_time, 11, false)
            || !field(&read.out_time, 11, false)
            || !matches!(read.sync.as_str(), "free" | "timed" | "lip")
        {
            return Err(Invalid("Invalid recording read details"));
        }
    }
    if json_bytes(plan)? > MAX_BYTES {
        return Err(Invalid("Recording plan exceeds 8 MiB"));
    }
    Ok(())
}

// A draft may lack a role, approved translations or complete timecodes. Its
// references still have to belong to the same project.
pub(crate) fn validate_draft(project: &Project, plan: &Plan) -> Result<()> {
    check_plan(plan)?;
    let index = Index::new(project, &[]);
    for read in &plan.reads {
        if !read.line_id.is_empty() {
            index.line(&read.line_id)?;
        }
        index.cue(read)?;
    }
    Ok(())
}

fn timecode(value: &str, fps: u32) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 11
        || !bytes.iter().enumerate().all(|(i, b)| match i {
            2 | 5 | 8 => *b == b':',
            _ => b.is_ascii_digit(),
        })
    {
        return false;
    }
    let pair = |i: usize| u32::from((bytes[i] - b'0') * 10 + bytes[i + 1] - b'0');
    pair(3) < 60 && pair(6) < 60 && pair(9) < fps
}

fn check_timing(read: &Read, fps: u32) -> Result<()> {
    if read.sync == "free" && read.in_time.is_empty() && read.out_time.is_empty() {
        return Ok(());
    }
    // Fixed-width, non-drop-frame timecodes sort in timeline order.
    if !timecode(&read.in_time, fps)
        || !timecode(&read.out_time, fps)
        || read.in_time >= read.out_time
    {
        return Err(Invalid(
            "Expected valid HH:MM:SS:FF timecodes with out after in",
        ));
    }
    Ok(())
}

// A linked file may be retained after a rewrite or a pickup request.
// Rehearsal and delivery count only takes for final, speakable words.
pub(crate) fn recorded_dub<'a>(block: &'a Block, locale: &str) -> Option<&'a str> {
    if locale.is_empty() || block.recording_voice(locale) != Some(Voice::Recorded) {
        return None;
    }
    let audio = block.recording_audio(locale)?;
    let text = words(block, locale).ok()?;
    (!crate::timing::blank(text)).then_some(audio)
}

pub(crate) fn words<'a>(block: &'a Block, locale: &str) -> Result<&'a str> {
    let text = if locale.is_empty() {
        &block.text
    } else {
        if block.kind != Kind::Dialogue {
            return Err(Invalid("Translated cues must be dialogue"));
        }
        &block
            .meta
            .as_ref()
            .and_then(|meta| meta.translations.as_ref())
            .and_then(|map| map.iter().find(|(tag, _)| tag.eq_ignore_ascii_case(locale)))
            .map(|(_, t)| t)
            .filter(|t| matches!(t.status, Status::Final))
            .ok_or(Invalid(
                "Every localized read and cue needs a final translation",
            ))?
            .text
    };
    if text.trim().is_empty() || text.contains('\0') {
        return Err(Invalid(
            "Recording dialogue and selected cues must contain text",
        ));
    }
    Ok(text)
}

#[cfg(test)]
fn project(project: &Project, plan: &Plan) -> Result<Packet> {
    project_at(project, &[], plan)
}

pub(crate) fn project_at(project: &Project, positions: &[usize], plan: &Plan) -> Result<Packet> {
    check_plan(plan)?;
    if plan.alias.trim().is_empty() || plan.role.trim().is_empty() || plan.reads.is_empty() {
        return Err(Invalid("Provide an alias, role and at least one read"));
    }
    let suffix = if plan.locale.is_empty() {
        String::new()
    } else {
        check_locale(&plan.locale)?;
        format!("_{}", plan.locale.to_ascii_lowercase())
    };
    let mut packet = Packet {
        alias: plan.alias.clone(),
        role: plan.role.clone(),
        brief: plan.brief.clone(),
        locale: plan.locale.clone(),
        fps: plan.fps,
        picture: plan.picture.clone(),
        revision: project.revision,
        reads: Vec::with_capacity(plan.reads.len()),
    };
    let index = Index::new(project, positions);
    let mut speaker = None;
    let mut variants = HashSet::new();
    let mut size = json_bytes(&packet)?;
    for read in &plan.reads {
        check_timing(read, plan.fps)?;
        let line = index.line(&read.line_id)?;
        let who = line.block.speaker.as_str();
        if who.is_empty() || !index.names.contains_key(who) || *speaker.get_or_insert(who) != who {
            return Err(Invalid("Record one assigned speaking role per session"));
        }
        if !variants.insert((&read.line_id, read.variant.trim().to_lowercase())) {
            return Err(Invalid(
                "Use different variants for repeated reads of a line",
            ));
        }
        let text = words(line.block, &plan.locale)?;
        let cue_block = index.cue(read)?;
        let cue = cue_block
            .map(|block| words(block, &plan.locale))
            .transpose()?
            .unwrap_or_default();
        // A short ID can refer to megabytes of text. Bound expansion before
        // cloning, then account for JSON escaping and punctuation exactly.
        if size + text.len() + cue.len() > MAX_BYTES {
            return Err(Invalid("Recording packet exceeds 8 MiB"));
        }
        let row = Row {
            read_id: read.read_id.clone(),
            filename: format!("read_{}{suffix}.wav", read.read_id.to_ascii_lowercase()),
            scene: line.number,
            cue: cue.into(),
            text: text.into(),
            // Styling is part of the issued wording. Source offsets cannot
            // describe a translation, even if it happens to have the same size.
            emphasis: if plan.locale.is_empty() {
                line.block.emphasis.clone()
            } else {
                Vec::new()
            },
            cue_emphasis: cue_block
                .filter(|_| plan.locale.is_empty())
                .map(|b| b.emphasis.clone())
                .unwrap_or_default(),
            direction: match line.block.cue_extension.as_deref() {
                Some(cue) if read.direction.is_empty() => cue.to_owned(),
                Some(cue) => format!("{cue} · {}", read.direction),
                None => read.direction.clone(),
            },
            listener: read.listener.clone(),
            variant: read.variant.clone(),
            sync: read.sync.clone(),
            in_time: read.in_time.clone(),
            out_time: read.out_time.clone(),
        };
        size += json_bytes(&row)? + usize::from(!packet.reads.is_empty());
        if size > MAX_BYTES {
            return Err(Invalid("Recording packet exceeds 8 MiB"));
        }
        packet.reads.push(row);
    }
    Ok(packet)
}

fn direction(block: &Block) -> &str {
    block
        .meta
        .as_ref()
        .and_then(|m| m.direction.as_deref())
        .unwrap_or_default()
}

fn listener(block: &Block) -> &str {
    block
        .meta
        .as_ref()
        .and_then(|m| m.listener.as_deref())
        .unwrap_or_default()
}

// Compare the two script snapshots, independently of any direction, role or
// listener the director chose to disclose in the issued packet.
#[cfg(test)]
fn changes(
    original: &Project,
    current: &Project,
    plan: &Plan,
) -> Result<BTreeMap<String, Vec<String>>> {
    changes_at((original, &[]), (current, &[]), plan)
}

pub(crate) fn changes_at(
    original: (&Project, &[usize]),
    current: (&Project, &[usize]),
    plan: &Plan,
) -> Result<BTreeMap<String, Vec<String>>> {
    check_plan(plan)?;
    let old = Index::new(original.0, original.1);
    let new = Index::new(current.0, current.1);
    let renamed = |a: &str, b: &str| a != b || old.names.get(a) != new.names.get(b);
    let mut result = BTreeMap::new();
    let mut directions = HashMap::new();
    for read in &plan.reads {
        let before = old.line(&read.line_id)?;
        let mut reasons = Vec::new();
        if let Ok(after) = new.line(&read.line_id) {
            let a = before.block;
            let b = after.block;
            if renamed(&a.speaker, &b.speaker) {
                reasons.push("speaker".into());
            }
            if a.text != b.text {
                reasons.push("text".into());
            }
            if !plan.locale.is_empty()
                && words(b, &plan.locale).ok() != Some(words(a, &plan.locale)?)
            {
                reasons.push("translation".into());
            }
            // A long private parenthetical can precede a short line with
            // many variants. Compare that shared text only once per line.
            if *directions.entry(&read.line_id).or_insert_with(|| {
                direction(a) != direction(b)
                    || a.cue_extension != b.cue_extension
                    || before.parenthetical != after.parenthetical
            }) {
                reasons.push("direction".into());
            }
            if renamed(listener(a), listener(b)) {
                reasons.push("listener".into());
            }
            if before.scene_id != after.scene_id || before.number != after.number {
                reasons.push("scene".into());
            }
        } else {
            reasons.push("missing".into());
        }
        if let Some(a) = old.cue(read)? {
            let prior = words(a, &plan.locale)?;
            if new.cue(read).ok().flatten().is_none_or(|b| {
                a.kind != b.kind
                    || a.text != b.text
                    || a.cue_extension != b.cue_extension
                    || renamed(&a.speaker, &b.speaker)
                    || words(b, &plan.locale).ok() != Some(prior)
            }) {
                reasons.push("cue".into());
            }
        }
        result.insert(read.read_id.clone(), reasons);
    }
    Ok(result)
}

const HEADER: &str = "order,read_id,filename,scene,role,listener,cue,text,direction,variant,sync,in_time,out_time,fps,picture,locale,revision,alias,brief";

fn csv(packet: &Packet) -> Result<String> {
    let mut out = format!("\u{feff}{HEADER}\r\n");
    let fps = packet.fps.to_string();
    let revision = packet.revision.to_string();
    for (i, row) in packet.reads.iter().enumerate() {
        csv_cell(&mut out, [(i + 1).to_string()])?;
        for field in [
            &row.read_id,
            &row.filename,
            &row.scene.to_string(),
            &packet.role,
            &row.listener,
            &row.cue,
            &row.text,
            &row.direction,
            &row.variant,
            &row.sync,
            &row.in_time,
            &row.out_time,
            &fps,
            &packet.picture,
            &packet.locale,
            &revision,
            &packet.alias,
            &packet.brief,
        ] {
            out.push(',');
            csv_cell(&mut out, [field])?;
        }
        out.push_str("\r\n");
        check_size(&out)?;
    }
    Ok(out)
}

pub(crate) fn export(packet: &Packet, format: &str) -> Result<String> {
    match format {
        "csv" => csv(packet),
        "html" => html(packet),
        _ => Err(Invalid("Expected HTML or CSV for recording sides")),
    }
}

// Escape every field, including the public title and generated filenames.
// Write slices directly so a long line needs no second encoded copy.
struct Esc<'a>(&'a str);

impl fmt::Display for Esc<'_> {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut start = 0;
        for (i, c) in self.0.char_indices() {
            let entity = match c {
                '&' => "&amp;",
                '<' => "&lt;",
                '>' => "&gt;",
                '"' => "&quot;",
                '\'' => "&#39;",
                _ => continue,
            };
            out.write_str(&self.0[start..i])?;
            out.write_str(entity)?;
            start = i + 1;
        }
        out.write_str(&self.0[start..])
    }
}

struct Styled<'a>(&'a str, &'a [Emphasis]);

impl fmt::Display for Styled<'_> {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.1.is_empty() {
            return Esc(self.0).fmt(out);
        }
        for (text, mark) in runs(self.0, self.1) {
            if mark.bold {
                out.write_str("<strong>")?;
            }
            if mark.italic {
                out.write_str("<em>")?;
            }
            if mark.underline {
                out.write_str("<u>")?;
            }
            write!(out, "{}", Esc(text))?;
            if mark.underline {
                out.write_str("</u>")?;
            }
            if mark.italic {
                out.write_str("</em>")?;
            }
            if mark.bold {
                out.write_str("</strong>")?;
            }
        }
        Ok(())
    }
}

const STYLES: &str = r#"
*{box-sizing:border-box}
body{margin:0;color:#141e25;background:#edf0f2;font:11pt/1.45 Arial,Helvetica,sans-serif;overflow-wrap:anywhere}
main{max-width:215mm;margin:28px auto;background:#fff;padding:15mm;box-shadow:0 6px 26px #16263314}
header{border-top:4px solid #134c5a;padding-top:10px}
h1,h2,p,dl,dd{margin:0}
h1,h2{font:700 25pt/1.1 Georgia,serif;letter-spacing:-.02em;margin:.6em 0 .45em}
h2{font-size:21pt}
.kicker,dt,th,.label{font-size:8pt;line-height:1.35;font-weight:700;letter-spacing:.095em;text-transform:uppercase;color:#40535d}
.kicker{color:#134c5a;letter-spacing:.14em}
a{float:right;text-decoration:none;color:#134c5a;font-size:10pt}
a:hover,a:focus{text-decoration:underline}
dl{display:flex;flex-wrap:wrap;gap:8px 26px;margin-bottom:16px}
dd{margin-top:3px;font-size:10pt;font-weight:bold}
.brief{padding:10px 14px;border-left:3px solid #47717d;background:#f1f5f6}
.brief,.note,.words{white-space:pre-wrap;orphans:3;widows:3}
article{border-top:1px solid #c1cdd2;margin-top:16px;padding-top:12px;break-inside:avoid}
.read{display:flex;gap:6px 14px;align-items:baseline;flex-wrap:wrap;color:#40535d;font-size:10pt;break-after:avoid}
.no{font-weight:bold;font-variant-numeric:tabular-nums;color:#134c5a}
.timing{margin-left:auto;font-size:9pt}
.note{margin:6px 0;color:#40535d;font-size:10.5pt}
.note .label{margin-right:9px}
.role{font-weight:700;color:#134c5a;font-size:10pt;margin-top:9px;break-after:avoid}
.to{font-weight:400;color:#40535d}
.words{font:15pt/1.4 Georgia,serif;margin:3px 0 8px}
.file,code{font:8.5pt/1.35 Consolas,"Liberation Mono",monospace}
.file{color:#40535d}
#delivery{margin-top:36px;break-before:page}
.summary{font-size:10pt;margin-bottom:16px}
table{width:100%;border-collapse:collapse;table-layout:fixed;text-align:left;font-size:9.5pt}
th,td{padding:9px 5px;vertical-align:top;border-bottom:1px solid #c1cdd2}
th{border-bottom:1.5px solid #40535d}
th:first-child,td:first-child{padding-left:0;width:10%}
th:nth-child(2){width:23%}
th:last-child{width:12%}
thead{display:table-header-group}
tr{break-inside:avoid}
.take{height:1.45em;border-bottom:1px solid #84949b}
@media(max-width:620px){
  main{margin:0;padding:24px 16px}
  h1{font-size:21pt}
  .timing{margin-left:0}
  table,th,td{font-size:8pt}
  code{font-size:8pt}
  th:first-child,td:first-child{width:14%}
}
@page{
  size:auto;margin:15mm 15mm 18mm;
  @bottom-left{content:"PLOTEMA   /   RECORDING";font:8pt Arial,sans-serif;color:#40535d}
  @bottom-right{content:"Packet page " counter(page) " of " counter(pages);font:8pt Arial,sans-serif;color:#40535d}
}
@media print{
  body,main{background:white}
  main{margin:0;padding:0;box-shadow:none;max-width:none}
  a{display:none}
  header{break-after:avoid}
  article{page-break-inside:avoid}
  #delivery{margin-top:0;page-break-before:always}
}
"#;

fn html(packet: &Packet) -> Result<String> {
    let mut out = String::new();
    let locale = if packet.locale.is_empty() {
        "Source"
    } else {
        &packet.locale
    };
    let lang = if packet.locale.is_empty() {
        "und"
    } else {
        &packet.locale
    };
    write!(out, r##"<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>{}</title><style>{STYLES}</style></head>
<body><main id="sides">
<header><a href="#delivery">Delivery sheet ↓</a><p class="kicker">Plotema &nbsp; / &nbsp; Recording sides</p>
<h1 dir="auto">{}</h1>
<dl><div><dt>Role</dt><dd dir="auto">{}</dd></div>
<div><dt>Language</dt><dd>{}</dd></div>
<div><dt>Revision</dt><dd>{}</dd></div>
<div><dt>Reads</dt><dd>{}</dd></div>
<div><dt>Frame rate</dt><dd>{} fps</dd></div>"##,
        Esc(&packet.alias), Esc(&packet.alias), Esc(&packet.role), Esc(locale),
        packet.revision, packet.reads.len(), packet.fps
    ).unwrap();
    if !packet.picture.is_empty() {
        write!(
            out,
            r#"<div><dt>Picture</dt><dd dir="auto">{}</dd></div>"#,
            Esc(&packet.picture)
        )
        .unwrap();
    }
    out.push_str("</dl>");
    if !packet.brief.is_empty() {
        write!(
            out,
            r#"<p class="brief" dir="auto">{}</p>"#,
            Esc(&packet.brief)
        )
        .unwrap();
    }
    out.push_str("</header>\n");
    for (i, row) in packet.reads.iter().enumerate() {
        let sync = match row.sync.as_str() {
            "free" => "Free",
            "timed" => "Timed",
            "lip" => "Lip sync",
            _ => return Err(Invalid("Unknown recording sync type")),
        };
        write!(
            out,
            r#"<article><div class="read"><span class="no">Read {:03}</span><span>Scene {}</span>"#,
            i + 1,
            row.scene
        )
        .unwrap();
        if !row.variant.is_empty() {
            write!(out, r#"<bdi>{}</bdi>"#, Esc(&row.variant)).unwrap();
        }
        write!(out, r#"<span class="timing">{sync}"#).unwrap();
        if !row.in_time.is_empty() {
            write!(
                out,
                " &nbsp; <code>{} – {}</code>",
                Esc(&row.in_time),
                Esc(&row.out_time)
            )
            .unwrap();
        }
        out.push_str("</span></div>");
        if !row.cue.is_empty() {
            write!(
                out,
                r#"<p class="note"><span class="label">Cue</span><bdi lang="{}">{}</bdi></p>"#,
                Esc(lang),
                Styled(&row.cue, &row.cue_emphasis)
            )
            .unwrap();
        }
        if !row.direction.is_empty() {
            write!(
                out,
                r#"<p class="note"><span class="label">Direction</span><bdi>{}</bdi></p>"#,
                Esc(&row.direction)
            )
            .unwrap();
        }
        write!(out, r#"<p class="role"><bdi>{}</bdi>"#, Esc(&packet.role)).unwrap();
        if !row.listener.is_empty() {
            write!(
                out,
                r#"<span class="to"> to <bdi>{}</bdi></span>"#,
                Esc(&row.listener)
            )
            .unwrap();
        }
        writeln!(
            out,
            r#"</p><p class="words" dir="auto" lang="{}">{}</p><p class="file">{}</p></article>"#,
            Esc(lang),
            Styled(&row.text, &row.emphasis),
            Esc(&row.filename)
        )
        .unwrap();
        check_size(&out)?;
    }
    write!(out, r##"<section id="delivery"><header><a href="#sides">Recording sides ↑</a>
<p class="kicker">Plotema &nbsp; / &nbsp; Recording</p><h2>Delivery sheet</h2>
<p class="summary"><bdi>{}</bdi> · <bdi>{}</bdi> · {} · Revision {} · {} fps</p></header>
<table><thead><tr><th>Read</th><th>Scene / variant</th><th>Audio filename</th><th>Take</th></tr></thead><tbody>"##,
        Esc(&packet.alias),Esc(&packet.role),Esc(locale),packet.revision,packet.fps).unwrap();
    for (i, row) in packet.reads.iter().enumerate() {
        write!(
            out,
            r#"<tr><td class="no">{:03}</td><td>{}"#,
            i + 1,
            row.scene
        )
        .unwrap();
        if !row.variant.is_empty() {
            write!(out, " · <bdi>{}</bdi>", Esc(&row.variant)).unwrap();
        }
        writeln!(
            out,
            r#"</td><td><code>{}</code></td><td><div class="take"></div></td></tr>"#,
            Esc(&row.filename)
        )
        .unwrap();
        check_size(&out)?;
    }
    out.push_str("</tbody></table></section></main></body></html>\n");
    check_size(&out)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn script() -> Project {
        let project: Project = serde_json::from_value(json!({
            "id":"private-id","title":"private-title","revision":17,"updatedAt":1,
            "characters":[
                {"id":"private-a","name":"private-speaker","description":"private-bio","color":"#000000",
                    "profile":{"actor":"private-actor","voice":"private-vocal-notes"}},
                {"id":"private-b","name":"private-listener","description":"","color":"#abcdef"}
            ],
            "scenes":[
                {"id":"private-s1","title":"private-title1","status":"draft","synopsis":"private-plot",
                 "heading":"private-heading","notes":"private-notes","blocks":[
                    {"id":"private-cue","speaker":"private-b","kind":"dialogue","text":"Are we clear?",
                     "meta":{"translations":{"pt-br":{"text":"Tudo bem?","status":"final"}}}},
                    {"id":"private-act","speaker":"","kind":"action","text":"A bell rings."},
                    {"id":"private-cut","speaker":"","kind":"transition","text":"private-transition"}
                 ],"choices":[{"id":"private-branch","label":"private-outcome","target":"private-s2","condition":"","effect":""}]},
                {"id":"private-s2","title":"private-title2","status":"draft","synopsis":"","heading":"","notes":"",
                 "blocks":[
                    {"id":"private-neighbor","speaker":"","kind":"parenthetical","text":"private-adjacent"},
                    {"id":"private-line","speaker":"private-a","kind":"dialogue","text":"All clear.",
                     "meta":{"listener":"private-b","direction":"private-direction","tags":"private-tag","assignee":"private-person",
                        "translations":{"pt-BR":{"text":"Tudo certo.","status":"final"},"fr":{"text":"private-first-pass","status":"review"}}}},
                    {"id":"private-other","speaker":"private-a","kind":"dialogue","text":"Go."}
                 ],"choices":[]}
            ]
        })).unwrap();
        project.validate().unwrap();
        project
    }

    fn plan() -> Plan {
        serde_json::from_value(json!({
            "alias":"Blackbird","role":"Pilot","brief":"Hold the silence.","picture":"V04",
            "locale":"","fps":24,"reads":[{"readId":"840a7270-8dcb-4313-961a-262500ea57dd",
            "lineId":"private-line","cueId":"private-cue","variant":"","sync":"free",
            "inTime":"","outTime":"","direction":"Softly.","listener":"Control"}]
        }))
        .unwrap()
    }

    #[test]
    fn only_the_issued_source_wording_and_selected_cue_carry_styles() {
        let mut source = script();
        let mut plan = plan();
        let unstyled = project(&source, &plan).unwrap();
        let baseline = csv(&unstyled).unwrap();
        let plain = serde_json::to_value(&unstyled).unwrap();
        assert_eq!(serde_json::from_value::<Packet>(plain).unwrap(), unstyled);
        source.scenes[1].blocks[1].emphasis = vec![Emphasis {
            start: 4,
            end: 9,
            bold: true,
            italic: true,
            underline: true,
        }];
        source.scenes[0].blocks[0].emphasis = vec![Emphasis {
            start: 7,
            end: 12,
            italic: true,
            ..Emphasis::default()
        }];
        let issue = project(&source, &plan).unwrap();
        let paper = html(&issue).unwrap();
        assert!(paper.contains("All <strong><em><u>clear</u></em></strong>."));
        assert!(paper.contains("Are we <em>clear</em>?"));
        assert_eq!(csv(&issue).unwrap(), baseline);
        assert!(
            changes(&script(), &source, &plan)
                .unwrap()
                .values()
                .all(Vec::is_empty)
        );
        plan.locale = "pt-BR".to_owned();
        let translated = project(&source, &plan).unwrap();
        assert!(
            translated.reads[0].emphasis.is_empty() && translated.reads[0].cue_emphasis.is_empty()
        );
        assert!(html(&translated).unwrap().contains("Tudo certo."));
        plan.locale.clear();
        plan.reads[0].cue_id.clear();
        source.scenes[1].blocks[1].text = "All <end>.".into();
        let redacted = project(&source, &plan).unwrap();
        assert!(redacted.reads[0].cue_emphasis.is_empty());
        assert!(html(&redacted).unwrap().contains("<u>&lt;end&gt;</u>"));
        assert_eq!(html(&issue).unwrap(), paper);
    }

    #[test]
    fn only_approved_fields_reach_the_performer_in_any_format() {
        let source = script();
        let mut plan = plan();
        let packet = project(&source, &plan).unwrap();
        let row = &packet.reads[0];
        assert_eq!(
            serde_json::to_value(row).unwrap(),
            json!({
                "readId":plan.reads[0].read_id,"filename":"read_840a7270-8dcb-4313-961a-262500ea57dd.wav",
                "scene":2,"cue":"Are we clear?","text":"All clear.","listener":"Control",
                "direction":"Softly.","variant":"","sync":"free","inTime":"","outTime":""
            })
        );
        for output in [
            serde_json::to_string(&packet).unwrap(),
            html(&packet).unwrap(),
            csv(&packet).unwrap(),
        ] {
            for secret in ["private-", "A bell rings.", "Tudo certo.", "Go."] {
                assert!(!output.contains(secret));
            }
        }
        assert!(export(&packet, "log").is_err());
        for (id, expected) in [
            ("", ""),
            ("private-neighbor", "private-adjacent"),
            ("private-act", "A bell rings."),
        ] {
            plan.reads[0].cue_id = id.into();
            assert_eq!(project(&source, &plan).unwrap().reads[0].cue, expected);
        }
        for id in ["private-line", "private-cut", "private-branch", "absent"] {
            plan.reads[0].cue_id = id.into();
            assert!(project(&source, &plan).is_err());
        }
    }

    #[test]
    fn preserves_read_order_and_identical_dialogue_for_named_variants_of_one_role() {
        let mut source = script();
        let mut plan = plan();
        let mut second = plan.reads[0].clone();
        second.read_id = Uuid::new_v4().to_string();
        second.variant = "Quiet".into();
        plan.reads.push(second);
        let first = project(&source, &plan).unwrap();
        assert_ne!(first.reads[0].filename, first.reads[1].filename);
        plan.reads.reverse();
        assert_eq!(project(&source, &plan).unwrap().reads[0], first.reads[1]);
        plan.reads[1].variant = "  QUIET  ".into();
        assert!(project(&source, &plan).is_err());
        plan.reads[1].line_id = "private-other".into();
        assert!(project(&source, &plan).is_ok());
        plan.reads[1].cue_id.clear();
        plan.reads[1].line_id = "private-cue".into();
        assert!(project(&source, &plan).is_err());
        plan.reads.pop();
        let read = &mut source.scenes[1].blocks[1];
        read.speaker.clear();
        assert!(project(&source, &plan).is_err());
        source.scenes[1].blocks[1].speaker = "private-a".into();
        source.scenes[1].blocks[1].text = " \n".into();
        assert!(project(&source, &plan).is_err());
    }

    #[test]
    fn translation_and_cue_both_require_approved_text_without_source_fallback() {
        let mut source = script();
        let mut plan = plan();
        plan.locale = "PT-Br".into();
        let packet = project(&source, &plan).unwrap();
        assert_eq!(packet.locale, "PT-Br");
        assert_eq!(packet.reads[0].text, "Tudo certo.");
        assert_eq!(packet.reads[0].cue, "Tudo bem?");
        assert!(packet.reads[0].filename.ends_with("_pt-br.wav"));
        for text in [html(&packet).unwrap(), csv(&packet).unwrap()] {
            assert!(!text.contains("All clear."));
            assert!(!text.contains("Are we clear?"));
        }
        for invalid in ["private-act", "private-neighbor"] {
            plan.reads[0].cue_id = invalid.into();
            assert!(project(&source, &plan).is_err());
        }
        plan.reads[0].cue_id = "private-cue".into();
        source.scenes[0].blocks[0]
            .meta
            .as_mut()
            .unwrap()
            .translations
            .as_mut()
            .unwrap()
            .get_mut("pt-br")
            .unwrap()
            .status = Status::Review;
        assert!(project(&source, &plan).is_err());
        plan.reads[0].cue_id.clear();
        for locale in ["fr", "en", "pt_BR", "pt/../es"] {
            plan.locale = locale.into();
            assert!(project(&source, &plan).is_err());
        }
        plan.locale = "pt".into();
        source.scenes[1].blocks[1]
            .meta
            .as_mut()
            .unwrap()
            .translations =
            Some(serde_json::from_value(json!({"pt":{"text":"  ","status":"final"}})).unwrap());
        assert!(project(&source, &plan).is_err());
    }

    #[test]
    fn frame_bounds_and_chronology_apply_to_all_sync_modes() {
        let mut plan = plan();
        let read = &mut plan.reads[0];
        for mode in ["free", "timed", "lip"] {
            read.sync = mode.into();
            read.in_time.clear();
            read.out_time.clear();
            assert_eq!(check_timing(read, 24).is_ok(), mode == "free");
            read.in_time = "00:00:00:00".into();
            for out in [
                "",
                "00:00:00:00",
                "00:00:00:24",
                "00:00:60:00",
                "00:60:00:00",
                "0:00:00:01",
                "00:00:01;02",
                "０0:00:01:00",
            ] {
                read.out_time = out.into();
                assert!(check_timing(read, 24).is_err());
            }
            for fps in [24, 25, 30, 48, 50, 60] {
                read.in_time = format!("01:59:59:{:02}", fps - 1);
                read.out_time = "02:00:00:00".into();
                check_timing(read, fps).unwrap();
                std::mem::swap(&mut read.in_time, &mut read.out_time);
                assert!(check_timing(read, fps).is_err());
            }
        }
    }

    #[test]
    fn draft_limits_and_ids_are_checked_even_before_issue() {
        let source = script();
        let mut plan = plan();
        plan.alias.clear();
        plan.role.clear();
        plan.reads[0].sync = "timed".into();
        plan.reads[0].in_time = "01:".into();
        validate_draft(&source, &plan).unwrap();
        assert!(project(&source, &plan).is_err());
        let mut other = plan.reads[0].clone();
        other.read_id = other.read_id.to_ascii_uppercase();
        plan.reads.push(other);
        assert!(validate_draft(&source, &plan).is_err());
        plan.reads.pop();
        for invalid in [
            "",
            "not-a-uuid",
            "00000000-0000-0000-0000-000000000000",
            "../../a.wav",
        ] {
            plan.reads[0].read_id = invalid.into();
            assert!(validate_draft(&source, &plan).is_err());
        }
        plan.reads.clear();
        validate_draft(&source, &plan).unwrap();
        plan.alias = "灯".repeat(120);
        validate_draft(&source, &plan).unwrap();
        plan.alias.push('灯');
        assert!(validate_draft(&source, &plan).is_err());
        plan.alias.clear();
        plan.fps = 29;
        assert!(validate_draft(&source, &plan).is_err());
    }

    #[test]
    fn bounds_repeated_escaped_cue_expansion_before_it_can_exhaust_memory() {
        let mut source = script();
        let mut plan = plan();
        let template = plan.reads[0].clone();
        for i in 1..MAX_READS {
            plan.reads.push(Read {
                read_id: Uuid::new_v4().to_string(),
                variant: i.to_string(),
                ..template.clone()
            });
        }
        assert_eq!(project(&source, &plan).unwrap().reads.len(), MAX_READS);
        source.scenes[0].blocks[0].text = "\"".repeat(3_000);
        assert!(project(&source, &plan).is_err());
        plan.reads.push(Read {
            read_id: Uuid::new_v4().to_string(),
            ..template
        });
        assert!(validate_draft(&source, &plan).is_err());
    }

    #[test]
    fn voice_extension_changes_the_read_but_never_the_words_or_role() {
        let a = script();
        let mut b = script();
        b.scenes[1].blocks[1].cue_extension = Some("(O.S.)".into());
        let plan = plan();
        let first = &plan.reads[0];
        let issue = project(&b, &plan).unwrap();
        assert_eq!(
            issue.reads[0].direction,
            format!("(O.S.) · {}", first.direction)
        );
        assert_eq!(
            issue.reads[0].text,
            project(&a, &plan).unwrap().reads[0].text
        );
        assert_eq!(
            changes(&a, &b, &plan).unwrap()[&first.read_id],
            ["direction"]
        );
    }

    #[test]
    fn changed_source_direction_or_listener_is_detected_under_an_approved_override() {
        let a = script();
        let mut b = script();
        let mut plan = plan();
        let key = plan.reads[0].read_id.clone();
        assert!(changes(&a, &b, &plan).unwrap()[&key].is_empty());
        b.scenes[1].blocks[1].meta.as_mut().unwrap().direction = Some("Whisper.".into());
        b.characters[1].name = "New listener".into();
        assert_eq!(
            changes(&a, &b, &plan).unwrap()[&key],
            ["direction", "listener", "cue"]
        );
        b.scenes.swap(0, 1);
        b.scenes[0].blocks[1].speaker = "private-b".into();
        b.scenes[0].blocks[1].text = "Clear.".into();
        b.scenes[1].blocks.remove(0);
        assert_eq!(
            changes(&a, &b, &plan).unwrap()[&key],
            ["speaker", "text", "direction", "listener", "scene", "cue"]
        );
        b.scenes[0].blocks.remove(1);
        assert_eq!(changes(&a, &b, &plan).unwrap()[&key], ["missing", "cue"]);
        plan.locale = "pt-br".into();
        let mut b = script();
        b.scenes[1].blocks[1]
            .meta
            .as_mut()
            .unwrap()
            .translations
            .as_mut()
            .unwrap()
            .get_mut("pt-BR")
            .unwrap()
            .status = Status::Review;
        assert_eq!(changes(&a, &b, &plan).unwrap()[&key], ["translation"]);
    }

    #[test]
    fn only_a_changed_immediately_preceding_parenthetical_affects_direction() {
        let original = script();
        let mut current = script();
        let plan = plan();
        let key = &plan.reads[0].read_id;
        current.scenes[1].blocks[0].text = "  private-adjacent\n".into();
        assert!(changes(&original, &current, &plan).unwrap()[key].is_empty());
        current.scenes[1].blocks[0].text = "Whisper".into();
        assert_eq!(
            changes(&original, &current, &plan).unwrap()[key],
            ["direction"]
        );
        current.scenes[1].blocks[0].kind = Kind::Action;
        assert_eq!(
            changes(&original, &current, &plan).unwrap()[key],
            ["direction"]
        );
        let mut no_direction = script();
        no_direction.scenes[1].blocks.remove(0);
        assert!(changes(&no_direction, &current, &plan).unwrap()[key].is_empty());
    }

    #[test]
    fn html_escapes_all_public_copy_and_csv_guards_spreadsheet_formulas() {
        let mut source = script();
        let mut plan = plan();
        plan.alias = "</title><script>1</script>".into();
        plan.role = "  +Pilot & Co".into();
        plan.brief = "A\n\"B\"".into();
        plan.reads[0].listener = "＠Control".into();
        source.scenes[0].blocks[0].text = "<img src='/x'>".into();
        source.scenes[1].blocks[1].text = "=A1,\"B\"\r\nNext".into();
        let packet = project(&source, &plan).unwrap();
        let html = export(&packet, "html").unwrap();
        assert!(html.contains("<title>&lt;/title&gt;&lt;script&gt;1&lt;/script&gt;</title>"));
        assert!(html.contains("Pilot &amp; Co"));
        assert!(!html.contains("<script"));
        assert!(!html.contains("<img"));
        assert!(html.contains("&lt;img src=&#39;/x&#39;&gt;"));
        assert!(html.contains("@media print"));
        assert!(html.contains("Delivery sheet"));
        let csv = export(&packet, "csv").unwrap();
        assert!(csv.starts_with('\u{feff}'));
        assert!(csv.contains("\"\t=A1,\"\"B\"\"\r\nNext\""));
        assert!(csv.contains("\"\t  +Pilot & Co\""));
        assert!(csv.contains("\"\t＠Control\""));
        assert!(csv.ends_with("\"A\n\"\"B\"\"\"\r\n"));
    }
}
