//! Review an interactive story before creating a new project. Preview and
//! creation use the same source parser. Neither command writes to the store.
mod html;
mod passage;
mod twee;

use super::{blank_script, id, paste};
use crate::{
    Error::Invalid,
    Result,
    bible::Storyline,
    model::{Kind, MAX_LINES, MAX_SCENES, Status, check_name},
};
use passage::{Line, Link};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

const BAD: &str = "Invalid Twine source";
const LIMIT: &str = "Twine import limit reached";
const MAP: &str = "Invalid Twine mapping";
const MAX_SOURCE: usize = 6 * 1024 * 1024;

#[derive(Default, Serialize)]
struct Passage {
    name: String,
    tags: Vec<String>,
    position: Option<(f64, f64)>,
    body: String,
    lines: Vec<Line>,
    links: Vec<Link>,
    review: bool,
    inline: bool,
    #[serde(skip)]
    bad_metadata: bool,
}

impl Passage {
    fn place(&mut self, position: &str) {
        let parse = |s: &str| {
            s.trim()
                .parse::<f64>()
                .ok()
                .filter(|v| v.abs() <= 1_000_000.0)
        };
        self.position = position
            .split_once(',')
            .and_then(|(x, y)| Some((parse(x)?, parse(y)?)));
        self.bad_metadata = self.position.is_none();
    }
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Story {
    title: String,
    format: String,
    #[serde(skip)]
    start: Option<String>,
    entry: Option<usize>,
    missing_start: bool,
    bad_metadata: bool,
    scripts: usize,
    styles: usize,
    excluded: Vec<String>,
    passages: Vec<Passage>,
    colors: BTreeMap<String, String>,
    tags: BTreeMap<String, usize>,
    cues: BTreeMap<String, usize>,
}

impl Story {
    fn add(&mut self, mut p: Passage) -> Result<()> {
        if self.passages.len() + self.excluded.len() >= MAX_SCENES {
            return Err(Invalid(LIMIT));
        }
        let tagged = |name: &str| p.tags.iter().any(|t| t == name);
        if tagged("script") {
            self.scripts += 1;
        } else if tagged("stylesheet") {
            self.styles += 1;
        } else if p.tags.iter().any(|t| {
            matches!(
                t.as_str(),
                "Twine.private"
                    | "Twine.annotation"
                    | "startup"
                    | "header"
                    | "footer"
                    | "debug-startup"
                    | "debug-header"
                    | "debug-footer"
                    | "init"
                    | "widget"
            )
        }) || matches!(
            p.name.as_str(),
            "StoryInit"
                | "StoryAuthor"
                | "StoryCaption"
                | "StoryMenu"
                | "StorySubtitle"
                | "StoryBanner"
                | "StoryInterface"
                | "StoryDisplayTitle"
                | "PassageHeader"
                | "PassageFooter"
                | "PassageReady"
                | "PassageDone"
                | "StoryShare"
                | "StorySettings"
        ) {
            self.excluded.push(p.name);
        } else {
            check_name(&p.name)?;
            if p.tags.len() > 256 || p.tags.iter().any(|t| check_name(t).is_err()) {
                return Err(Invalid(LIMIT));
            }
            let mut known = HashSet::new();
            p.tags.retain(|tag| known.insert(tag.clone()));
            self.bad_metadata |= p.bad_metadata;
            self.passages.push(p);
        }
        Ok(())
    }

    fn analyze(&mut self, edits: Vec<Edit>) -> Result<()> {
        if self.passages.is_empty() {
            return Err(Invalid("No playable Twine passages"));
        }
        let mut names = HashMap::new();
        for (i, p) in self.passages.iter().enumerate() {
            if names.insert(p.name.clone(), i).is_some() {
                return Err(Invalid("Duplicate Twine passage name"));
            }
        }
        self.entry = match &self.start {
            Some(name) => names.get(name).copied(),
            None if self.missing_start => None,
            None => names.get("Start").copied().or(Some(0)),
        };
        self.missing_start = self.entry.is_none();
        let mut changed = HashSet::new();
        for edit in edits {
            if !changed.insert(edit.passage) || edit.body.contains('\0') {
                return Err(Invalid(MAP));
            }
            self.passages
                .get_mut(edit.passage)
                .ok_or(Invalid(MAP))?
                .body = edit.body;
        }
        let mut remaining = MAX_LINES;
        let mut bytes = MAX_SOURCE;
        for p in &mut self.passages {
            bytes = bytes.checked_sub(p.body.len()).ok_or(Invalid(LIMIT))?;
            p.analyze(&names, &mut remaining)?;
            for tag in &p.tags {
                *self.tags.entry(tag.to_owned()).or_default() += 1;
            }
            for cue in p.lines.iter().filter_map(|l| l.cue.as_ref()) {
                *self.cues.entry(cue.to_owned()).or_default() += 1;
            }
        }
        if self.tags.len() > 10_000 || self.cues.len() > 10_000 {
            return Err(Invalid(LIMIT));
        }
        self.colors.retain(|tag, _| self.tags.contains_key(tag));
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Format {
    Twee,
    Html,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    passage: usize,
    body: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Source {
    text: String,
    format: Format,
    story: Option<usize>,
    #[serde(default)]
    edits: Vec<Edit>,
}

fn read(source: Source) -> Result<(Vec<String>, Option<Story>)> {
    let text = source.text.trim_start_matches('\u{feff}');
    if text.len() > MAX_SOURCE || source.edits.len() > MAX_SCENES {
        return Err(Invalid(LIMIT));
    }
    if text.trim().is_empty() || text.contains('\0') {
        return Err(Invalid(BAD));
    }
    let mut stories = match source.format {
        Format::Twee => vec![twee::parse(
            &text.replace("\r\n", "\n").replace('\r', "\n"),
        )?],
        Format::Html => html::parse(text)?,
    };
    let titles = stories.iter().map(|s| s.title.clone()).collect();
    if stories.len() > 1 && source.story.is_none() {
        return Ok((titles, None));
    }
    let selected = source.story.unwrap_or(0);
    if selected >= stories.len() {
        return Err(Invalid(MAP));
    }
    let mut story = stories.swap_remove(selected);
    story.analyze(source.edits)?;
    Ok((titles, Some(story)))
}

pub(crate) fn preview(source: Source) -> Result<Value> {
    let (titles, story) = read(source)?;
    Ok(json!({"titles":titles,"story":story}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Mapping {
    name: String,
    as_name: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Fix {
    name: String,
    to: Option<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Build {
    source: Source,
    title: String,
    entry: usize,
    #[serde(default)]
    cast: Vec<Mapping>,
    #[serde(default)]
    threads: Vec<Mapping>,
    #[serde(default)]
    fixes: Vec<Fix>,
    #[serde(default)]
    reviewed: bool,
}

fn color(name: &str) -> &'static str {
    match name {
        "gray" => "#94a3b8",
        "red" => "#f87171",
        "yellow" => "#eab308",
        "orange" => "#fb923c",
        "green" => "#34d399",
        "blue" => "#60a5fa",
        "purple" => "#c084fc",
        _ => "#38bebe",
    }
}

fn mappings(
    items: Vec<Mapping>,
    available: &BTreeMap<String, usize>,
) -> Result<BTreeMap<String, String>> {
    let mut result = BTreeMap::new();
    for item in items {
        let name = item.as_name.trim();
        check_name(name)?;
        if !available.contains_key(&item.name)
            || result.insert(item.name, name.to_owned()).is_some()
        {
            return Err(Invalid(MAP));
        }
    }
    Ok(result)
}

pub(crate) fn build(request: Build) -> Result<Value> {
    let (_, story) = read(request.source)?;
    let story = story.ok_or(Invalid(MAP))?;
    check_name(&request.title)?;
    if !request.reviewed
        && (story.passages.iter().any(|p| p.review)
            || story.scripts > 0
            || story.styles > 0
            || !story.excluded.is_empty())
    {
        return Err(Invalid("Review Twine source before importing"));
    }
    let cast = mappings(request.cast, &story.cues)?;
    let threads = mappings(request.threads, &story.tags)?;
    let missing: HashSet<_> = story
        .passages
        .iter()
        .flat_map(|p| &p.links)
        .filter(|l| l.to.is_none())
        .map(|l| l.target.as_str())
        .collect();
    let ids: Vec<_> = story.passages.iter().map(|_| id()).collect();
    let mut project = blank_script(request.title.trim().into(), false);
    project.project.start_scene_id = Some(ids.get(request.entry).ok_or(Invalid(MAP))?.clone());
    let mut targets = HashMap::new();
    let mut stubs = Vec::new();
    for fix in request.fixes {
        if !missing.contains(fix.name.as_str()) || targets.contains_key(&fix.name) {
            return Err(Invalid(MAP));
        }
        let target = if let Some(index) = fix.to {
            ids.get(index).ok_or(Invalid(MAP))?.clone()
        } else {
            let key = id();
            stubs.push((fix.name.clone(), key.clone()));
            key
        };
        targets.insert(fix.name, target);
    }
    if targets.len() != missing.len() {
        return Err(Invalid("Resolve missing Twine links"));
    }

    let mut thread_ids = HashMap::new();
    let mut by_title = HashMap::new();
    for (tag, title) in threads {
        let key = by_title.entry(title.to_lowercase()).or_insert_with(|| {
            let key = id();
            project
                .project
                .storylines
                .get_or_insert_default()
                .push(Storyline {
                    id: key.clone(),
                    title,
                    color: color(story.colors.get(&tag).map_or("", String::as_str)).into(),
                    summary: String::new(),
                    status: Status::Draft,
                    beats: vec![],
                });
            key
        });
        thread_ids.insert(tag, key.clone());
    }
    for (passage, key) in story.passages.into_iter().zip(ids.iter()) {
        project.push_scene("", key.clone(), false)?;
        let scene = project.scene()?;
        scene.title = passage.name;
        let mut assigned = HashSet::new();
        let mut unmapped = Vec::new();
        for tag in &passage.tags {
            if let Some(key) = thread_ids.get(tag) {
                if assigned.insert(key) {
                    scene
                        .storyline_ids
                        .get_or_insert_default()
                        .push(key.clone())
                }
            } else {
                unmapped.push(tag.as_str())
            }
        }
        if !unmapped.is_empty() {
            scene.notes = format!("Twine tags · {}", unmapped.join(" "));
        }
        if passage.review {
            if !scene.notes.is_empty() {
                scene.notes.push_str("\n\n")
            }
            scene.notes.push_str(&passage.body);
            continue;
        }
        for link in passage.links {
            let target = match link.to {
                Some(index) => &ids[index],
                None => targets.get(&link.target).ok_or(Invalid(MAP))?,
            };
            scene.choices.push(link.choice(target.clone()));
        }
        for line in passage.lines {
            if let Some(name) = line.cue.as_ref().and_then(|c| cast.get(c)) {
                let speaker = project.speaker_id(name)?;
                let (_, words) = paste::speech(&line.text).ok_or(Invalid(MAP))?;
                project.block(Kind::Dialogue, &speaker, words)?;
            } else {
                project.block(Kind::Action, "", &line.text)?;
            }
        }
    }
    for (name, key) in stubs {
        project.push_scene("", key, false)?;
        project.scene()?.title = name;
    }
    project.project.validate()?;
    Ok(json!(project.project))
}
