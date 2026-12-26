//! Cue clocks use integer milliseconds. Preview and both subtitle formats
//! share one source-language clock even when the displayed wording changes.
use crate::{
    Error::Invalid,
    Result,
    model::{Block, Kind, MAX_LINES, MAX_SCENES, Project, Scene, check_locale},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    borrow::Cow,
    collections::{HashMap, HashSet},
};
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

const HOUR: i64 = 3_600_000;
const MAX_OUTPUT: usize = 16 * 1024 * 1024;
const LIMIT: &str = "Subtitle export exceeds 16 MiB";

#[derive(Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Timing {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) duration_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    gap_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) audio_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) offset_ms: Option<i64>,
}

impl Timing {
    pub(super) fn validate(&self, audio: &HashSet<&str>) -> Result<()> {
        if self.duration_ms.is_some_and(|v| !(100..=HOUR).contains(&v)) {
            return Err(Invalid("Cue duration must be between 100 ms and one hour"));
        }
        if self.gap_ms.is_some_and(|v| !(-HOUR..=HOUR).contains(&v)) {
            return Err(Invalid("Cue gap or overlap cannot exceed one hour"));
        }
        if self
            .audio_id
            .as_deref()
            .is_some_and(|id| !audio.contains(id))
        {
            return Err(Invalid("A cue needs an existing audio asset"));
        }
        if self
            .offset_ms
            .is_some_and(|v| self.audio_id.is_none() || !(0..=HOUR).contains(&v))
        {
            return Err(Invalid(
                "A clip offset requires audio and must be between zero and one hour",
            ));
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Preview {
    project: Project,
    scene_id: String,
    locale: Option<String>,
    dub_locale: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Format {
    Srt,
    Vtt,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Export {
    project: Project,
    scene_ids: Vec<String>,
    locale: Option<String>,
    format: Format,
    speakers: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Cue<'a> {
    line_id: &'a str,
    pub(super) start_ms: i64,
    pub(super) end_ms: i64,
    pub(super) estimated: bool,
    clamped: bool,
    pub(super) text: &'a str,
    pub(super) missing: bool,
    #[serde(skip)]
    subtitle: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Timeline<'a> {
    pub(super) duration_ms: i64,
    pub(super) cues: Vec<Cue<'a>>,
}

pub(super) fn locale(tag: Option<&str>) -> Result<Option<&str>> {
    let tag = tag.filter(|tag| !tag.is_empty());
    if let Some(tag) = tag {
        check_locale(tag)?;
    }
    Ok(tag)
}

// A reading-time estimate, not the length of any attached audio. Words
// model speech with spaces. Graphemes cover unspaced and mixed scripts
// without charging separate time for accents or joined emoji components.
pub(super) fn estimate(source: &str) -> i64 {
    let mut narrow = 0;
    let mut wide = 0;
    for cluster in source.graphemes(true) {
        if cluster.trim().is_empty() {
            continue;
        }
        match cluster.width() {
            0 => continue,
            1 => narrow += 65,
            _ => wide += 200,
        }
        if narrow + wide >= HOUR {
            return HOUR;
        }
    }
    let words = source
        .unicode_words()
        .filter(|word| !word.graphemes(true).any(|g| g.width() > 1))
        .count() as i64;
    (wide + narrow.max(words * 375)).clamp(1000, HOUR)
}

pub(super) fn blank(text: &str) -> bool {
    text.chars().all(|c| c.is_whitespace() || c.is_control())
}

fn wording<'a>(block: &'a Block, locale: Option<&str>) -> (&'a str, bool) {
    let Some(tag) = locale else {
        return (&block.text, false);
    };
    let translation = block
        .meta
        .as_ref()
        .and_then(|m| m.translations.as_ref())
        .and_then(|t| t.iter().find(|(k, _)| k.eq_ignore_ascii_case(tag)))
        .map(|(_, t)| t.text.as_str())
        .filter(|text| !blank(text));
    (translation.unwrap_or(&block.text), translation.is_none())
}

pub(super) fn timeline<'a>(scene: &'a Scene, locale: Option<&str>) -> Timeline<'a> {
    let mut cues = Vec::with_capacity(scene.blocks.len());
    let (mut previous_start, mut previous_end, mut duration_ms) = (0, 0, 0);
    for block in &scene.blocks {
        let timing = block.timing.as_ref();
        let duration = timing.and_then(|t| t.duration_ms);
        let requested = previous_end + timing.and_then(|t| t.gap_ms).unwrap_or_default();
        let start_ms = requested.max(previous_start);
        let end_ms = start_ms + duration.unwrap_or_else(|| estimate(&block.text));
        let subtitle = block.kind == Kind::Dialogue && !blank(&block.text);
        let (text, missing) = wording(block, locale.filter(|_| subtitle));
        cues.push(Cue {
            line_id: &block.id,
            start_ms,
            end_ms,
            estimated: duration.is_none(),
            clamped: requested != start_ms,
            text,
            missing,
            subtitle,
        });
        previous_start = start_ms;
        previous_end = end_ms;
        duration_ms = duration_ms.max(end_ms);
    }
    Timeline { duration_ms, cues }
}

pub(super) fn preview(request: Preview) -> Result<Value> {
    request.project.validate()?;
    let lang = locale(request.locale.as_deref())?;
    let scene = request
        .project
        .scenes
        .iter()
        .find(|scene| scene.id == request.scene_id)
        .ok_or(Invalid("Unknown scene for timing"))?;
    if let Some(tag) = request.dub_locale {
        if request.locale.is_some() {
            return Err(Invalid("Request timing and dubbing separately"));
        }
        return dubs(&request.project, scene, &tag);
    }
    Ok(json!(timeline(scene, lang)))
}

// A separate read keeps the source clock and clip editor independent of
// the selected language. Only the current scene's playable hashes leave it.
pub(super) fn dubs(project: &Project, scene: &Scene, tag: &str) -> Result<Value> {
    check_locale(tag)?;
    if scene.omitted {
        return Err(Invalid("Cannot time an omitted scene"));
    }
    let sounds: HashMap<_, _> = project
        .assets
        .iter()
        .flatten()
        .filter(|a| a.mime.starts_with("audio/"))
        .map(|a| (a.id.as_str(), a.hash.as_str()))
        .collect();
    let mut spoken = 0;
    let mut dubs = serde_json::Map::new();
    for block in &scene.blocks {
        if block.kind != Kind::Dialogue || blank(&block.text) {
            continue;
        }
        spoken += 1;
        if let Some(id) = crate::packet::recorded_dub(block, tag) {
            let hash = sounds.get(id).ok_or(crate::Error::Corrupt)?;
            dubs.insert(block.id.clone(), json!(hash));
        }
    }
    let view = json!({"spoken": spoken, "dubs": dubs});
    if serde_json::to_vec(&view)
        .map_err(|_| crate::Error::Corrupt)?
        .len()
        > crate::model::MAX_BYTES
    {
        return Err(Invalid("Timing source exceeds 8 MiB"));
    }
    Ok(view)
}

pub(super) fn timestamp(ms: i64, point: char) -> String {
    format!(
        "{:02}:{:02}:{:02}{point}{:03}",
        ms / HOUR,
        ms / 60_000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}

// Keep cue boundaries under writer control. Literal markup and "-->" must
// remain visible text, even when a performer line resembles subtitle syntax.
fn literal(out: &mut String, text: &str) -> Result<()> {
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ if c.is_control() => out.push(' '),
            _ => out.push(c),
        }
        if out.len() > MAX_OUTPUT {
            return Err(Invalid(LIMIT));
        }
    }
    Ok(())
}

fn caption(text: &str, speaker: Option<&str>, newline: &str) -> Result<String> {
    let mut out = String::new();
    if let Some(name) = speaker {
        literal(&mut out, name.trim())?;
        out.push_str(": ");
    }
    for line in text
        .split(['\n', '\r', '\u{2028}', '\u{2029}'])
        .map(str::trim)
        .filter(|s| !blank(s))
    {
        literal(&mut out, line)?;
        out.push_str(newline);
    }
    out.push_str(newline);
    Ok(out)
}

pub(super) fn subtitles(request: Export) -> Result<String> {
    let Export {
        project,
        scene_ids,
        locale,
        format,
        speakers,
    } = request;
    project.validate()?;
    if !(1..=MAX_SCENES).contains(&scene_ids.len()) {
        return Err(Invalid("Select between 1 and 10,000 scene occurrences"));
    }
    let scenes = project
        .scenes
        .iter()
        .map(|s| (s.id.as_str(), s))
        .collect::<HashMap<_, _>>();
    let ids = scene_ids.iter().map(String::as_str).collect::<Vec<_>>();
    SubtitleOptions {
        locale,
        format,
        speakers,
    }
    .render(&project, &ids, None, |id| {
        scenes
            .get(id)
            .copied()
            .map(Cow::Borrowed)
            .ok_or(Invalid("Unknown subtitle scene"))
    })
    .map(|part| part.text)
}

const PAGE_BYTES: usize = 4 * 1024 * 1024;
const FILE_BYTES: usize = 128 * 1024 * 1024;

// These values resume formatting, never authorize reading a scene. Every
// request must independently resolve access, revision, selection and bounds.
#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct SubtitleCursor {
    visit: usize,
    line: usize,
    offset_ms: i64,
    index: usize,
    bytes: usize,
}

#[derive(Serialize)]
pub(crate) struct SubtitlePart {
    text: String,
    next: Option<SubtitleCursor>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SubtitleOptions {
    locale: Option<String>,
    format: Format,
    speakers: bool,
}

struct Segment {
    blocks: usize,
    duration_ms: i64,
    lines: Vec<(i64, i64, String)>,
}

impl SubtitleOptions {
    // Keep only escaped dialogue and relative times for a repeated visit.
    // The paged reader drops each decoded scene before opening the next one.
    pub(crate) fn render<'a>(
        &self,
        project: &Project,
        ids: &[&str],
        page: Option<SubtitleCursor>,
        mut load: impl FnMut(&str) -> Result<Cow<'a, Scene>>,
    ) -> Result<SubtitlePart> {
        let lang = locale(self.locale.as_deref())?;
        let paged = page.is_some();
        let limit = if paged {
            crate::model::PAGED_LINES
        } else {
            MAX_LINES
        };
        let cursor = page.unwrap_or_default();
        if cursor.visit >= ids.len()
            || cursor.index > limit
            || cursor.bytes > FILE_BYTES
            || cursor.offset_ms < 0
            || cursor.offset_ms > 2 * HOUR * limit as i64
        {
            return Err(Invalid("Invalid subtitle position"));
        }
        let cast = project
            .characters
            .iter()
            .filter(|_| self.speakers)
            .map(|c| (c.id.as_str(), c.name.as_str()))
            .collect::<HashMap<_, _>>();
        let (newline, point, mut out) = match self.format {
            Format::Srt => ("\r\n", ',', String::new()),
            Format::Vtt => ("\n", '.', String::from("WEBVTT\n\n")),
        };
        let mut seen = HashSet::new();
        let repeated: HashSet<_> = ids.iter().copied().filter(|id| !seen.insert(*id)).collect();
        let mut cache: HashMap<&str, Segment> = HashMap::new();
        if cursor.index != 0 {
            out.clear();
        }
        let (mut visited, mut offset, mut index) = (0, cursor.offset_ms, cursor.index);
        for (visit, &id) in ids.iter().enumerate().skip(cursor.visit) {
            let single;
            let section = if let Some(section) = cache.get(id) {
                section
            } else {
                let scene = load(id)?;
                let clock = timeline(&scene, lang);
                let mut lines = Vec::new();
                let mut size = 0;
                for (block, cue) in scene.blocks.iter().zip(clock.cues) {
                    if !cue.subtitle {
                        continue;
                    }
                    if cue.missing {
                        return Err(Invalid(
                            "Translate all nonempty dialogue before exporting subtitles",
                        ));
                    }
                    let name = cast.get(block.speaker.as_str()).copied();
                    let body = caption(cue.text, name, newline)?;
                    size += body.len();
                    if size > MAX_OUTPUT {
                        return Err(Invalid(LIMIT));
                    }
                    lines.push((cue.start_ms, cue.end_ms, body));
                }
                single = Segment {
                    blocks: scene.blocks.len(),
                    duration_ms: clock.duration_ms,
                    lines,
                };
                if repeated.contains(id) {
                    cache.entry(id).or_insert(single)
                } else {
                    &single
                }
            };
            visited += section.blocks;
            if visited > limit {
                return Err(Invalid(if limit == MAX_LINES {
                    "Subtitle sequence exceeds 100,000 blocks"
                } else {
                    "Subtitle sequence exceeds 400,000 blocks"
                }));
            }
            let first = if visit == cursor.visit {
                cursor.line
            } else {
                0
            };
            if first > 0 && first >= section.lines.len() {
                return Err(Invalid("Invalid subtitle line"));
            }
            for (line, (start, end, body)) in section.lines.iter().enumerate().skip(first) {
                // Leave room for the counter and both timestamps. Never split
                // a caption or re-emit the WebVTT header at a page boundary.
                if paged && out.len() + body.len() + 128 > PAGE_BYTES {
                    if index == cursor.index {
                        return Err(Invalid("A single subtitle exceeds 4 MiB"));
                    }
                    let bytes = cursor.bytes + out.len();
                    return Ok(SubtitlePart {
                        text: out,
                        next: Some(SubtitleCursor {
                            visit,
                            line,
                            offset_ms: offset,
                            index,
                            bytes,
                        }),
                    });
                }
                index += 1;
                if matches!(self.format, Format::Srt) {
                    out.push_str(&index.to_string());
                    out.push_str(newline);
                }
                out.push_str(&timestamp(offset + start, point));
                out.push_str(" --> ");
                out.push_str(&timestamp(offset + end, point));
                out.push_str(newline);
                if cursor.bytes + out.len() + body.len() > FILE_BYTES {
                    return Err(Invalid("Subtitle export exceeds 128 MiB"));
                }
                if out.len() + body.len() > MAX_OUTPUT {
                    return Err(Invalid(LIMIT));
                }
                out.push_str(body);
            }
            offset += section.duration_ms;
        }
        if index == 0 {
            return Err(Invalid("Select a sequence with nonempty dialogue"));
        }
        Ok(SubtitlePart {
            text: out,
            next: None,
        })
    }
}
