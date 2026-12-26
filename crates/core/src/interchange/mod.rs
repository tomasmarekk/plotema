//! Editable JSON is the lossless format. Screenplays project the outline into
//! reading order. Branches become editorial notes, never executable code.
pub(crate) mod articy;
mod fdx;
mod fountain;
pub(crate) mod html;
pub(crate) mod passage;
mod paste;
mod sections;
pub(crate) mod sheet;
pub mod translations;
pub(crate) mod twine;

use crate::{
    Error::Invalid,
    Result,
    emphasis::{Emphasis, shift},
    logic::Variables,
    model::*,
    screenplay::{TitlePage, cues, heading, parenthetical, runs},
};
use std::{
    borrow::Cow,
    collections::{HashMap, HashSet},
};
use uuid::Uuid;

fn id() -> String {
    Uuid::new_v4().to_string()
}

fn import_source(text: &str) -> Result<&str> {
    let text = text.trim_start_matches('\u{feff}');
    if text.len() > MAX_BYTES || text.trim().is_empty() || text.contains('\0') {
        return Err(Invalid("Expected nonempty text up to 8 MiB"));
    }
    Ok(text)
}

pub fn import(text: &str, format: &str, title: String) -> Result<Project> {
    let text = import_source(text)?;
    if format == "json" {
        let mut project: Project =
            serde_json::from_str(text).map_err(|_| Invalid("Invalid Plotema JSON"))?;
        project.id = id();
        project.updated_at = 0;
        project.revision = 0;
        return Ok(project);
    }
    Ok(imported_script(screenplay(text, format, title, None)?))
}

fn imported_script(mut script: Script) -> Project {
    if script.project.title.trim().is_empty() {
        script.project.title = "Untitled".into();
    }
    script.project
}

pub(crate) fn inspect_fdx(input: crate::Import) -> Result<serde_json::Value> {
    if input.format != "fdx" {
        return Err(Invalid("Expected an FDX file"));
    }
    let source = import_source(&input.text)?;
    let mut script = blank_script(input.title, false);
    let mut review = fdx::Review::default();
    fdx::read(source, &mut script, Some(&mut review))?;
    for scene in &mut script.project.scenes {
        retain_pairs(scene);
    }
    let project = imported_script(script);
    project.validate()?;
    Ok(serde_json::json!({"project":project, "issues":review.finish(source)}))
}

fn blank_script(title: String, pasting: bool) -> Script {
    Script {
        project: Project {
            id: id(),
            title,
            title_page: None,
            revision: 0,
            updated_at: 0,
            scenes: vec![],
            characters: vec![],
            storylines: None,
            locations: None,
            floors: None,
            map_marks: None,
            assets: None,
            relationships: None,
            character_arcs: None,
            objectives: None,
            glossary: None,
            writing_terms: None,
            facts: None,
            elements: None,
            breakdown: None,
            outline: None,
            start_scene_id: None,
            variables: None,
            responses: None,
            world: None,
            world_tracks: None,
            line_fields: None,
            events: None,
            calendar_origin: None,
        },
        speakers: HashMap::new(),
        lines: 0,
        marks: 0,
        page_break: false,
        pasting,
        keep_cue_extensions: true,
        cue_extension: None,
        has_heading: false,
    }
}

// Paste clients using paragraph indices from older previews must explicitly
// opt into inline cues. Full imports always preserve them on the dialogue.
fn screenplay(
    text: &str,
    format: &str,
    title: String,
    paste_inline: Option<bool>,
) -> Result<Script> {
    let pasting = paste_inline.is_some();
    let mut script = blank_script(title, pasting);
    script.keep_cue_extensions = paste_inline.unwrap_or(true);
    match format {
        "fountain" => fountain::read(text, &mut script)?,
        "fdx" => fdx::read(text, &mut script, None)?,
        "plain" if pasting => paste::plain(text, &mut script)?,
        _ => return Err(Invalid("Unknown import format")),
    }
    for scene in &mut script.project.scenes {
        retain_pairs(scene);
    }
    Ok(script)
}

// Import and cast reconciliation should not create dormant links. A cue can
// become unassigned, be recast to its partner or be corrected to an action.
fn retain_pairs(scene: &mut Scene) {
    if !scene.blocks.iter().any(|b| b.dual_with.is_some()) {
        return;
    }
    let active: Vec<usize> = runs(scene)
        .into_iter()
        .filter(|run| run.right)
        .filter_map(|run| run.first)
        .collect();
    let mut active = active.into_iter().peekable();
    for (index, block) in scene.blocks.iter_mut().enumerate() {
        if active.next_if_eq(&index).is_none() {
            block.dual_with = None;
        }
    }
}

// By default keep the public screenplay free of planning material. Choice
// notes remain enabled for compatibility with existing reading copies.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub(crate) struct ScreenplayOptions {
    sections: bool,
    summaries: bool,
    branch_notes: bool,
}

impl Default for ScreenplayOptions {
    fn default() -> Self {
        Self {
            sections: false,
            summaries: false,
            branch_notes: true,
        }
    }
}

pub fn export(
    project: &Project,
    format: &str,
    line_ids: Option<&[String]>,
    locale: Option<&str>,
    first_scene_number: Option<usize>,
    screenplay: Option<ScreenplayOptions>,
) -> Result<String> {
    if screenplay.is_some() && !matches!(format, "fountain" | "fdx") {
        return Err(Invalid("Screenplay options require Fountain or FDX"));
    }
    let options = screenplay.unwrap_or_default();
    if format != "csv" && (line_ids.is_some() || locale.is_some()) {
        return Err(Invalid("Line selection and locale require CSV"));
    }
    if let Some(first) = first_scene_number {
        if !matches!(format, "fountain" | "fdx") {
            return Err(Invalid("Scene numbering requires Fountain or FDX"));
        }
        if !(1..=MAX_SCENES).contains(&first) {
            return Err(Invalid("First scene number must be between 1 and 10,000"));
        }
    }
    // Never mix generated ordinals with issued labels. Even an unlabeled
    // scene in a partially numbered draft must stay unlabeled.
    let first_scene_number =
        first_scene_number.filter(|_| project.scenes.iter().all(|s| s.production_number.is_none()));
    let names = cast(project);
    match format {
        "json" => serde_json::to_string(project).map_err(|_| Invalid("Cannot encode JSON")),
        "fountain" => fountain::write(
            project.scenes.iter().map(Ok),
            project.title_page.as_ref(),
            project,
            &names,
            first_scene_number,
            &options,
        ),
        "fdx" => fdx::write(
            project.scenes.iter().map(Ok),
            project.title_page.as_ref(),
            project,
            &names,
            first_scene_number,
            &options,
        ),
        "csv" => csv(project, &names, line_ids, locale),
        _ => Err(Invalid("Unknown export format")),
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ReadingFormat {
    Fountain,
    Fdx,
}

// A reading copy carries screenplay text and issued numbers, never branch
// notes, summaries, contact details or the enclosing outline. Keep just one
// saved scene alive at a time, even when the chapter exceeds the editor limit.
pub(crate) fn reading_copy(
    project: &Project,
    format: ReadingFormat,
    first: Option<usize>,
    scenes: impl Iterator<Item = Result<Scene>>,
) -> Result<String> {
    let names = cast(project);
    let mut title = project.title_page.clone();
    if let Some(page) = &mut title {
        page.contact.clear();
    }
    let options = ScreenplayOptions {
        branch_notes: false,
        ..Default::default()
    };
    match format {
        ReadingFormat::Fountain => {
            fountain::write(scenes, title.as_ref(), project, &names, first, &options)
        }
        ReadingFormat::Fdx => fdx::write(scenes, title.as_ref(), project, &names, first, &options),
    }
}

pub(crate) type Names<'a> = HashMap<&'a str, &'a str>;

pub(crate) fn cast(project: &Project) -> Names<'_> {
    project
        .characters
        .iter()
        .map(|c| (c.id.as_str(), c.name.as_str()))
        .collect()
}

// A tiny speaker or scene ID may expand to a long name on every line.
// Check while producing the output, before allocating the entire expansion.
pub(super) const MAX_EXPORT: usize = 64 * 1024 * 1024;
pub(super) fn check_size(out: &str) -> Result<()> {
    if out.len() > MAX_EXPORT {
        return Err(Invalid("Export exceeds 64 MiB"));
    }
    Ok(())
}

struct Script {
    project: Project,
    speakers: HashMap<String, String>,
    lines: usize,
    marks: usize,
    page_break: bool,
    pasting: bool,
    keep_cue_extensions: bool,
    cue_extension: Option<String>,
    has_heading: bool,
}

impl Script {
    fn next_block(&self) -> usize {
        self.project.scenes.last().map_or(0, |s| s.blocks.len())
    }

    // The marker belongs on spoken words, even when either side starts or
    // ends in direction. Resolve only inside this scene, never into a project
    // that happens to receive these paragraphs through Insert script.
    fn pair_right(&mut self, start: usize) {
        let Some(scene) = self.project.scenes.last_mut() else {
            return;
        };
        let (left, right) = scene.blocks.split_at_mut(start);
        if let Some(first) = right.iter_mut().find(|b| b.kind == Kind::Dialogue)
            && let Some(last) = left.iter().rev().find(|b| b.kind != Kind::Parenthetical)
            && last.kind == Kind::Dialogue
        {
            first.dual_with = Some(last.id.clone());
        }
    }

    fn heading(&mut self, heading: &str) -> Result<()> {
        self.push_scene(heading, id(), true)
    }

    fn push_scene(&mut self, heading: &str, scene_id: String, link: bool) -> Result<()> {
        if self.project.scenes.len() >= MAX_SCENES
            || (self.pasting && self.project.scenes.len() >= paste::SCENES)
        {
            return Err(Invalid("Too many scenes"));
        }
        if link && let Some(previous) = self.project.scenes.last_mut() {
            previous.choices.push(Choice {
                id: id(),
                label: String::new(),
                target: scene_id.clone(),
                condition: String::new(),
                effect: String::new(),
                once: false,
                prior: None,
                logic: None,
                translations: None,
            });
        }
        let title = if heading.trim().is_empty() {
            format!("Scene {}", self.project.scenes.len() + 1)
        } else {
            heading
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(120)
                .collect()
        };
        self.project.scenes.push(Scene {
            id: scene_id,
            title,
            production_number: None,
            omitted: false,
            page_break_before: std::mem::take(&mut self.page_break),
            section: None,
            heading: heading.to_owned(),
            synopsis: String::new(),
            notes: String::new(),
            status: Status::Draft,
            blocks: vec![],
            choices: vec![],
            shots: vec![],
            storyline_ids: None,
            cast_ids: None,
            location_id: None,
            floor_id: None,
            asset_ids: None,
            pin: None,
        });
        Ok(())
    }

    fn numbered_heading(
        &mut self,
        heading: &str,
        number: Option<&str>,
        omitted: bool,
    ) -> Result<()> {
        self.has_heading = true;
        let omitted = omitted || (number.is_some() && omission_marker(heading));
        self.heading(if omitted { "OMITTED" } else { heading })?;
        let scene = self.scene()?;
        scene.production_number = number.map(String::from);
        scene.omitted = omitted;
        Ok(())
    }

    fn omitted(&self) -> bool {
        self.project.scenes.last().is_some_and(|s| s.omitted)
    }

    fn scene(&mut self) -> Result<&mut Scene> {
        if self.project.scenes.is_empty() {
            self.heading("")?;
        }
        self.project
            .scenes
            .last_mut()
            .ok_or(Invalid("Missing scene"))
    }

    fn synopsis(&mut self, text: &str) -> Result<()> {
        if !self.omitted() {
            let synopsis = &mut self.scene()?.synopsis;
            if !synopsis.is_empty() {
                synopsis.push('\n');
            }
            synopsis.push_str(text.trim());
        }
        Ok(())
    }

    fn note(&mut self, text: &str) -> Result<()> {
        if self.omitted() {
            return Ok(());
        }
        let notes = &mut self.scene()?.notes;
        if !notes.is_empty() {
            notes.push('\n');
        }
        notes.push_str(text.trim());
        Ok(())
    }

    fn speaker(&mut self, name: &str) -> Result<String> {
        let (name, extension) = crate::screenplay::cue_parts(name);
        let speaker = if self.pasting {
            self.speaker_id(&name.split_whitespace().collect::<Vec<_>>().join(" "))?
        } else {
            self.speaker_id(name)?
        };
        if self.keep_cue_extensions {
            self.cue_extension = extension.map(str::to_owned);
        } else if let Some(text) = extension {
            self.block(Kind::Parenthetical, &speaker, text)?;
        }
        Ok(speaker)
    }

    fn speaker_id(&mut self, name: &str) -> Result<String> {
        let name = name.trim();
        if name.is_empty() || self.omitted() {
            return Ok(String::new());
        }
        if name.len() > 1024 || self.speakers.len() >= MAX_LINES {
            return Err(Invalid("Invalid character list"));
        }
        let key = if self.pasting {
            paste::normalize(name)
        } else {
            name.to_lowercase()
        };
        if let Some(existing) = self.speakers.get(&key) {
            return Ok(existing.clone());
        }
        if self.pasting && self.speakers.len() >= paste::CUES {
            return Err(Invalid("Too many character cues"));
        }
        const PALETTE: [&str; 6] = [
            "#9dd2ff", "#ffba85", "#91e2c4", "#c5a6fa", "#fc95c6", "#f7de8e",
        ];
        let speaker = id();
        self.project.characters.push(Character {
            id: speaker.clone(),
            name: name.into(),
            description: String::new(),
            color: PALETTE[self.speakers.len() % PALETTE.len()].into(),
            profile: None,
        });
        self.speakers.insert(key, speaker.clone());
        Ok(speaker)
    }

    fn block(&mut self, kind: Kind, speaker: &str, text: &str) -> Result<()> {
        self.styled_block(kind, speaker, text.to_owned(), Vec::new())
    }

    fn styled_block(
        &mut self,
        kind: Kind,
        speaker: &str,
        text: String,
        emphasis: Vec<Emphasis>,
    ) -> Result<()> {
        let page_break_before = std::mem::take(&mut self.page_break);
        if self.omitted() {
            return Ok(());
        }
        if self.lines >= MAX_LINES || (self.pasting && self.lines >= paste::BLOCKS) {
            return Err(Invalid("Too many blocks"));
        }
        self.marks += emphasis.len();
        if self.marks > MAX_MARKS {
            return Err(Invalid("Too many emphasis spans"));
        }
        self.lines += 1;
        let cue_extension = if kind == Kind::Dialogue && !speaker.is_empty() {
            self.cue_extension.clone()
        } else {
            None
        };
        self.scene()?.blocks.push(Block {
            cue_extension,
            dual_with: None,
            emphasis,
            id: id(),
            kind,
            speaker: speaker.to_owned(),
            text,
            page_break_before,
            timing: None,
            meta: None,
        });
        Ok(())
    }
}

// Each styled span needs more than 24 bytes even in compact project JSON.
// Reject very dense input before expanding the full document for validation.
const MAX_MARKS: usize = MAX_BYTES / 24;

// Parentheses added for presentation are plain. Compare passages against the
// very same projected text and offsets that the screenplay formats receive.
fn written_block(block: &Block) -> (Cow<'_, str>, Cow<'_, [Emphasis]>) {
    if block.kind == Kind::Parenthetical
        && !(block.text.starts_with('(') && block.text.ends_with(')'))
    {
        let mut marks = block.emphasis.clone();
        shift(&mut marks, 1);
        (Cow::Owned(parenthetical(&block.text)), Cow::Owned(marks))
    } else {
        (Cow::Borrowed(&block.text), Cow::Borrowed(&block.emphasis))
    }
}

fn scene_titles(project: &Project) -> Names<'_> {
    project
        .scenes
        .iter()
        .map(|s| {
            (
                s.id.as_str(),
                if s.omitted {
                    "OMITTED"
                } else {
                    s.title.as_str()
                },
            )
        })
        .collect()
}

// Keep repeated references short, preserve the stable ID for similarly
// named topics, and never quote a label from omitted material.
fn topic_labels(project: &Project) -> HashMap<&str, String> {
    let choices = project
        .scenes
        .iter()
        .filter(|s| !s.omitted)
        .flat_map(|s| &s.choices);
    if !choices.clone().any(|c| c.prior.is_some()) {
        return HashMap::new();
    }
    choices
        .filter_map(|c| {
            let mut chars = c
                .label
                .trim()
                .chars()
                .map(|ch| if ch.is_whitespace() { ' ' } else { ch });
            let mut label: String = chars.by_ref().take(96).collect();
            if label.is_empty() {
                return None;
            }
            if chars.next().is_some() {
                label.push('…');
            }
            Some((c.id.as_str(), label))
        })
        .collect()
}

fn choice_note(
    choice: &Choice,
    titles: &Names,
    next: Option<&Scene>,
    variables: &Variables,
    labels: &HashMap<&str, String>,
) -> Option<String> {
    let (condition, effect) = choice.display_rules(variables, Some(labels));
    if choice.label.is_empty()
        && effect.is_empty()
        && condition.is_empty()
        && next.is_some_and(|s| s.id == choice.target)
    {
        return None;
    }
    let mut note = format!("{} → {}", choice.label, titles[choice.target.as_str()]);
    if !condition.is_empty() {
        note.push_str(&format!(" (if {condition})"));
    }
    if !effect.is_empty() {
        if choice
            .logic
            .as_ref()
            .is_some_and(|logic| !logic.effects.is_empty())
        {
            note.push_str(&format!(" (then {effect})"));
        } else {
            note.push_str(&format!(" (set {effect})"));
        }
    }
    Some(note)
}

fn omission_marker(value: &str) -> bool {
    value.trim().eq_ignore_ascii_case("OMITTED")
}

// Both readers skip the entire body of a numbered OMITTED scene. Check the
// actual heading after title fallback and replacement of old Fountain numbers.
fn export_heading(
    scene: &Scene,
    first: Option<usize>,
    index: usize,
) -> Result<(&str, Option<String>)> {
    let label = scene
        .production_number
        .clone()
        .or_else(|| first.map(|n| format!("{:02}", n + index)));
    let value = heading(scene, label.is_some());
    if !scene.omitted && label.is_some() && omission_marker(value) {
        return Err(crate::Error::OmittedHeading);
    }
    Ok((value, label))
}

const CSV_HEADER: &str = "line_id,scene_id,scene,type,speaker_id,speaker,direction,text,target_id,condition,effect,section,listener_id,listener,assignee,tags,status,voice";
const TRANSLATION_HEADER: &str = "locale,translation,translation_status";

fn csv_guard(field: &str) -> bool {
    field
        .trim_start()
        .starts_with(['=', '+', '-', '@', '＝', '＋', '－', '＠'])
        || field.starts_with(['\t', '\r', '\n'])
}

// A cell may contain many resolved references. Check the byte budget while
// writing them, without allocating a joined copy of every target name.
pub(super) fn csv_cell(
    out: &mut String,
    parts: impl IntoIterator<Item = impl AsRef<str>>,
) -> Result<()> {
    out.push('"');
    for (i, part) in parts.into_iter().enumerate() {
        let field = part.as_ref();
        if i > 0 {
            out.push('\n');
        } else if csv_guard(field) {
            out.push('\t');
        }
        out.push_str(&field.replace('"', "\"\""));
        check_size(out)?;
    }
    out.push('"');
    Ok(())
}

pub(super) fn csv_row(out: &mut String, fields: &[&str]) -> Result<()> {
    for (i, field) in fields.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        csv_cell(out, [field])?;
    }
    out.push_str("\r\n");
    check_size(out)
}

pub(crate) fn direction(scene: &Scene, index: usize, meta: &LineMeta) -> String {
    let parenthetical = scene.blocks[..index]
        .last()
        .filter(|b| b.kind == Kind::Parenthetical)
        .map_or("", |b| b.text.trim());
    [
        scene.blocks[index]
            .cue_extension
            .as_deref()
            .unwrap_or_default(),
        parenthetical,
        meta.direction.as_deref().unwrap_or_default(),
    ]
    .into_iter()
    .filter(|v| !v.is_empty())
    .collect::<Vec<_>>()
    .join(" · ")
}

pub(crate) fn translation<'a>(meta: &'a LineMeta, locale: &str) -> Option<&'a Translation> {
    meta.translations
        .as_ref()?
        .iter()
        .find(|(tag, _)| tag.eq_ignore_ascii_case(locale))
        .map(|(_, t)| t)
        .filter(|t| !t.text.trim().is_empty())
}

// Both editors produce the same translation kit. Resolve character names,
// inherited statuses and direction once for the table and spreadsheet.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DialogueRow<'a> {
    id: &'a str,
    scene_id: &'a str,
    scene: &'a str,
    speaker_id: &'a str,
    speaker: &'a str,
    direction: String,
    text: &'a str,
    section: &'a str,
    listener_id: &'a str,
    listener: &'a str,
    assignee: &'a str,
    tags: &'a str,
    status: &'a str,
    voice: &'a str,
    locale: Option<&'a str>,
    translation: &'a str,
    translation_status: &'a str,
}

impl<'a> DialogueRow<'a> {
    pub(crate) fn new(
        scene: &'a Scene,
        index: usize,
        names: &Names<'a>,
        locale: Option<&'a str>,
    ) -> Self {
        let block = &scene.blocks[index];
        let meta = block.meta.as_ref();
        let listener = meta.and_then(|m| m.listener.as_deref()).unwrap_or_default();
        let target = locale.and_then(|tag| translation(meta?, tag));
        Self {
            id: &block.id,
            scene_id: &scene.id,
            scene: &scene.title,
            speaker_id: &block.speaker,
            speaker: names
                .get(block.speaker.as_str())
                .copied()
                .unwrap_or_default(),
            direction: direction(scene, index, meta.unwrap_or(&LineMeta::default())),
            text: &block.text,
            section: scene.section.as_deref().unwrap_or_default(),
            listener_id: listener,
            listener: names.get(listener).copied().unwrap_or_default(),
            assignee: meta.and_then(|m| m.assignee.as_deref()).unwrap_or_default(),
            tags: meta.and_then(|m| m.tags.as_deref()).unwrap_or_default(),
            status: meta.and_then(|m| m.status).unwrap_or(scene.status).label(),
            voice: meta.and_then(|m| m.voice).unwrap_or(Voice::Pending).label(),
            locale,
            translation: target.map_or("", |t| t.text.as_str()),
            translation_status: target.map_or("missing", |t| t.status.label()),
        }
    }

    pub(crate) fn write_csv(&self, out: &mut String) -> Result<()> {
        let mut fields = vec![
            self.id,
            self.scene_id,
            self.scene,
            "dialogue",
            self.speaker_id,
            self.speaker,
            &self.direction,
            self.text,
            "",
            "",
            "",
            self.section,
            self.listener_id,
            self.listener,
            self.assignee,
            self.tags,
            self.status,
            self.voice,
        ];
        if let Some(locale) = self.locale {
            fields.extend([locale, self.translation, self.translation_status]);
        }
        csv_row(out, &fields)
    }
}

pub(crate) fn csv_header(locale: Option<&str>) -> Result<String> {
    let mut out = format!("\u{feff}{CSV_HEADER}");
    if let Some(locale) = locale {
        check_locale(locale)?;
        out.push(',');
        out.push_str(TRANSLATION_HEADER);
    }
    out.push_str("\r\n");
    Ok(out)
}

fn csv(
    project: &Project,
    names: &Names,
    line_ids: Option<&[String]>,
    locale: Option<&str>,
) -> Result<String> {
    if line_ids.is_some_and(|ids| ids.len() > MAX_LINES) {
        return Err(Invalid("Too many selected lines"));
    }
    let mut selected = line_ids.map(|ids| ids.iter().map(String::as_str).collect::<HashSet<_>>());
    let mut out = csv_header(locale)?;
    let variables = project.variables();
    let labels = topic_labels(project);
    for scene in &project.scenes {
        let section = scene.section.as_deref().unwrap_or_default();
        for (index, block) in scene.blocks.iter().enumerate() {
            if block.kind == Kind::Dialogue
                && selected
                    .as_mut()
                    .is_none_or(|ids| ids.remove(block.id.as_str()))
            {
                DialogueRow::new(scene, index, names, locale).write_csv(&mut out)?;
            }
        }
        if selected.is_some() {
            continue;
        }
        for c in &scene.choices {
            if !c.label.is_empty()
                || c.once
                || c.prior.is_some()
                || c.logic
                    .as_ref()
                    .is_some_and(|logic| !logic.tests.is_empty() || !logic.effects.is_empty())
            {
                let (condition, effect) = c.display_rules(&variables, Some(&labels));
                let mut fields = vec![
                    c.id.as_str(),
                    &scene.id,
                    &scene.title,
                    "choice",
                    "",
                    "",
                    "",
                    &c.label,
                    &c.target,
                    &condition,
                    &effect,
                    section,
                    "",
                    "",
                    "",
                    "",
                    "",
                    "",
                ];
                if let Some(locale) = locale {
                    fields.extend([locale, "", ""]);
                }
                csv_row(&mut out, &fields)?;
            }
        }
    }
    if selected.is_some_and(|ids| !ids.is_empty()) {
        return Err(Invalid("Unknown dialogue line in selection"));
    }
    Ok(out)
}
