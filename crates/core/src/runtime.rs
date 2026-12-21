//! Compile a delivery package by projecting only fields needed by the player.
//! The CLI, native app and remote workspace share this path, including preview.
mod catalog;
mod saved;
pub(crate) use saved::Prepared;
pub(crate) mod journal;
pub(crate) mod responses;

use crate::{
    Error::Invalid,
    Result, graph,
    logic::{ChoiceLogic, Mode, Prior, VariableKind},
    model::{Kind, MAX_LINES, Project, Scene},
    timing,
};
use catalog::{Catalog, Report};
use plotema_runtime::Story;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

const MAX_PACKAGE: usize = plotema_runtime::MAX_BYTES;
const TOO_LARGE: &str =
    "Runtime package exceeds 16 MiB. Select a smaller reachable branch or fewer languages.";
const MAX_FLAG: usize = 1_024;

#[derive(Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum AudioPolicy {
    // Existing plans deliver every linked clip, including work in progress.
    #[default]
    Linked,
    Recorded,
    Complete,
}

#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Options {
    start_scene_id: String,
    reachable_only: bool,
    directions: bool,
    audio: bool,
    #[serde(default)]
    audio_policy: AudioPolicy,
    locales: Vec<String>,
    require_final: bool,
    allow_fallback: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Build {
    project: Project,
    options: Options,
    emit: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Play {
    project: Project,
    options: Options,
    path: Vec<String>,
    locale: String,
    feedback: Option<plotema_runtime::playtest::Feedback>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Package<'a> {
    format: &'static str,
    project_id: &'a str,
    revision: i64,
    title: &'a str,
    start_scene_id: &'a str,
    variables: Vec<Variable<'a>>,
    characters: Vec<Character<'a>>,
    scenes: Vec<RuntimeScene<'a>>,
    strings: BTreeMap<&'a str, &'a str>,
    translations: BTreeMap<String, BTreeMap<&'a str, &'a str>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    objectives: Vec<plotema_runtime::Objective>,
}

#[derive(Serialize)]
pub(crate) struct Variable<'a> {
    id: &'a str,
    name: &'a str,
    kind: VariableKind,
    initial: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    min: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    options: Option<&'a [String]>,
}

impl<'a> From<&'a crate::logic::Variable> for Variable<'a> {
    fn from(v: &'a crate::logic::Variable) -> Self {
        Variable {
            id: &v.id,
            name: &v.name,
            kind: v.kind,
            initial: v.initial,
            min: v.min,
            max: v.max,
            options: v.options.as_deref(),
        }
    }
}

#[derive(Serialize)]
struct Character<'a> {
    id: &'a str,
    name: &'a str,
}

#[derive(Serialize)]
struct RuntimeScene<'a> {
    id: &'a str,
    title: &'a str,
    lines: Vec<Line<'a>>,
    choices: Vec<Choice<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Line<'a> {
    id: &'a str,
    kind: Kind,
    speaker: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    listener: Option<&'a str>,
    start_ms: i64,
    duration_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    audio: Option<Audio<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Audio<'a> {
    hash: &'a str,
    mime: &'a str,
    offset_ms: i64,
}

#[derive(Serialize)]
struct Choice<'a> {
    id: &'a str,
    target: &'a str,
    condition: &'a str,
    effect: &'a str,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    once: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    prior: Option<plotema_runtime::Prior>,
    #[serde(skip_serializing_if = "Option::is_none")]
    logic: Option<&'a ChoiceLogic>,
}

// A choice omitted from this package can never have been selected in it.
// Preserve the truth of negative predicates and the order of mixed groups
// without disclosing any ID from excluded material.
fn compile_prior(prior: &Prior, included: Option<&HashSet<&str>>) -> plotema_runtime::Prior {
    use plotema_runtime::PriorTest;
    plotema_runtime::Prior {
        mode: match prior.mode {
            Mode::All => plotema_runtime::Mode::All,
            Mode::Any => plotema_runtime::Mode::Any,
        },
        tests: prior
            .tests
            .iter()
            .map(|test| {
                if included.is_some_and(|ids| !ids.contains(test.choice.as_str())) {
                    PriorTest::Constant {
                        constant: !test.taken,
                    }
                } else {
                    PriorTest::Choice {
                        choice: test.choice.clone(),
                        taken: test.taken,
                    }
                }
            })
            .collect(),
    }
}

// Use structural reachability regardless of initial flags, variable values
// or loops. The engine is allowed to supply a different initial state.
pub(crate) fn reachable<'a>(start: &'a str, scenes: &[&'a Scene]) -> Result<HashSet<&'a str>> {
    let index = scenes
        .iter()
        .map(|s| (s.id.as_str(), *s))
        .collect::<HashMap<_, _>>();
    if !index.contains_key(start) {
        return Err(Invalid("Unknown runtime entry scene"));
    }
    let mut known = HashSet::from([start]);
    let mut stack = vec![start];
    while let Some(id) = stack.pop() {
        for choice in &index[id].choices {
            if known.insert(choice.target.as_str()) {
                stack.push(&choice.target);
            }
        }
    }
    Ok(known)
}

impl Options {
    fn entry<'a>(&'a self, project: &'a Project) -> &'a str {
        if self.start_scene_id.is_empty() {
            project
                .start_scene_id
                .as_deref()
                .unwrap_or(&project.scenes[0].id)
        } else {
            &self.start_scene_id
        }
    }
}

// Callers must validate the entire submitted snapshot or verify the stored
// revision before passing the selected runtime input to this projection.
fn project<'a>(project: &'a Project, options: &'a Options) -> Result<(Report, Package<'a>)> {
    let start = options.entry(project);
    let mut source = project.scenes.iter().collect::<Vec<_>>();
    let connected = reachable(start, &source)?;
    if options.reachable_only {
        source.retain(|s| connected.contains(s.id.as_str()));
    }
    let included = (source.len() != project.scenes.len()).then(|| {
        source
            .iter()
            .flat_map(|s| &s.choices)
            .map(|c| c.id.as_str())
            .collect::<HashSet<_>>()
    });
    let mut catalog = Catalog::new(options)?;
    let mut cast = HashSet::new();
    let mut clips = HashSet::new();
    let assets = project
        .assets
        .iter()
        .flatten()
        .map(|a| (a.id.as_str(), a))
        .collect::<HashMap<_, _>>();
    let mut scenes = Vec::with_capacity(source.len());
    for scene in source {
        if scene.omitted {
            catalog.report.issue("omitted", &scene.id, None, false);
        }
        let mut lines = Vec::new();
        // Compute timing on the full scene. Removing directions must not
        // shift spoken lines or disclose the text that filled a pause.
        let timeline = timing::timeline(scene, None);
        for (block, cue) in scene.blocks.iter().zip(timeline.cues) {
            if block.kind != Kind::Dialogue && !options.directions {
                continue;
            }
            if block.kind == Kind::Dialogue {
                catalog.report.dialogue += 1;
                if block.speaker.is_empty() {
                    catalog
                        .report
                        .issue("speaker", &scene.id, Some(&block.id), false);
                }
                if timing::blank(&block.text) {
                    catalog
                        .report
                        .issue("empty", &scene.id, Some(&block.id), false);
                }
            }
            let meta = block.meta.as_ref();
            let listener = meta
                .and_then(|m| m.listener.as_deref())
                .filter(|s| !s.is_empty());
            if !block.speaker.is_empty() {
                cast.insert(block.speaker.as_str());
            }
            cast.extend(listener);
            let include_audio = options.audio
                && (block.kind != Kind::Dialogue || catalog.include_voice(&scene.id, block));
            let audio = block
                .timing
                .as_ref()
                .filter(|_| include_audio)
                .and_then(|t| {
                    let clip = assets[t.audio_id.as_deref()?];
                    clips.insert(clip.hash.as_str());
                    Some(Audio {
                        hash: &clip.hash,
                        mime: &clip.mime,
                        offset_ms: t.offset_ms.unwrap_or_default(),
                    })
                });
            lines.push(Line {
                id: &block.id,
                kind: block.kind,
                speaker: &block.speaker,
                listener,
                start_ms: cue.start_ms,
                duration_ms: cue.end_ms - cue.start_ms,
                audio,
            });
            catalog.insert(
                &scene.id,
                &block.id,
                &block.text,
                meta.and_then(|m| m.translations.as_ref()),
            );
        }
        let mut choices = Vec::with_capacity(scene.choices.len());
        for choice in &scene.choices {
            let condition = choice.condition.trim();
            let effect = choice.effect.trim();
            if [condition, effect]
                .iter()
                .any(|s| s.len() > MAX_FLAG || !graph::valid_flag(s))
            {
                catalog
                    .report
                    .issue("flag", &scene.id, Some(&choice.id), true);
            }
            choices.push(Choice {
                id: &choice.id,
                target: &choice.target,
                condition,
                effect,
                once: choice.once,
                prior: choice
                    .prior
                    .as_ref()
                    .map(|p| compile_prior(p, included.as_ref())),
                logic: choice.logic.as_ref(),
            });
            catalog.insert(
                &scene.id,
                &choice.id,
                &choice.label,
                choice.translations.as_ref(),
            );
        }
        catalog.report.choices += choices.len();
        catalog.report.lines += lines.len();
        scenes.push(RuntimeScene {
            id: &scene.id,
            title: &scene.title,
            lines,
            choices,
        });
    }
    let characters = project
        .characters
        .iter()
        .filter(|c| cast.contains(c.id.as_str()))
        .map(|c| Character {
            id: &c.id,
            name: &c.name,
        })
        .collect::<Vec<_>>();
    let variables = project
        .variables
        .iter()
        .flatten()
        .map(Variable::from)
        .collect();
    catalog.report.characters = characters.len();
    catalog.report.audio = clips.len();
    catalog.report.scenes = scenes.len();
    catalog.report.excluded = project.scenes.len() - scenes.len();
    let objectives = journal::project(project, &scenes, &mut catalog);
    let package = Package {
        format: "plotema-runtime-1",
        project_id: &project.id,
        revision: project.revision,
        title: &project.title,
        start_scene_id: start,
        variables,
        characters,
        scenes,
        strings: catalog.strings,
        translations: catalog.translations,
        objectives,
    };
    Ok((catalog.report, package))
}

fn compile(package: &Package<'_>) -> Result<(String, Story)> {
    let content =
        serde_json::to_string(package).map_err(|_| Invalid("Cannot encode runtime package"))?;
    if content.len() > MAX_PACKAGE {
        return Err(Invalid(TOO_LARGE));
    }
    let story = Story::from_json(content.as_bytes())
        .map_err(|_| Invalid("Runtime rejected the compiled story"))?;
    Ok((content, story))
}

pub(super) fn build_paged(
    input: impl std::io::BufRead,
    revision: Option<i64>,
    options: Value,
    emit: bool,
) -> Result<Value> {
    let options = crate::parse(options)?;
    let (source, original) = crate::storage::scenes::paged::read_delivery(input, revision)?;
    let prepared = Prepared::paged(source, &options, original)?;
    let mut result = json!({"report":prepared.report});
    if emit && let Some((content, _)) = prepared.output {
        result["content"] = Value::String(content);
    }
    Ok(result)
}

pub(super) fn build(request: Build) -> Result<Value> {
    request.project.validate()?;
    let (mut report, package) = project(&request.project, &request.options)?;
    if report.blocked {
        return Ok(json!({"report":report}));
    }
    let (content, story) = compile(&package)?;
    report.bytes = content.len();
    report.sha256 = story.fingerprint().to_owned();
    let mut result = json!({"report":report});
    if request.emit {
        result["content"] = Value::String(content);
    }
    Ok(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct UpdateRequest {
    id: String,
    from_revision: i64,
    revision: i64,
    sha256: String,
    options: Options,
    emit: bool,
}

impl crate::Store {
    pub(super) fn runtime_update(&self, payload: Value) -> Result<Value> {
        let request: UpdateRequest = crate::parse(payload)?;
        if request.from_revision < 1 || request.from_revision >= request.revision {
            return Err(Invalid("Select an earlier saved revision"));
        }
        let current = self.saved_runtime(&request.id, request.revision, &request.options, false)?;
        let (target, story) = current
            .output
            .as_ref()
            .ok_or(Invalid("Resolve blocking runtime issues before exporting"))?;
        if story.fingerprint() != request.sha256 {
            return Err(crate::Error::Conflict);
        }

        // Recreate both exports with identical settings, even when the
        // earlier revision uses a different storage format.
        let previous =
            match self.saved_runtime(&request.id, request.from_revision, &request.options, true) {
                Ok(data) => data,
                Err(Invalid(_)) => return Ok(json!({"status":"baseBlocked"})),
                Err(e) => return Err(e),
            };
        let Some((base, story)) = previous.output.as_ref() else {
            return Ok(json!({"status":"baseBlocked"}));
        };
        let mut result = json!({
            "status":"full", "fromRevision":request.from_revision, "revision":request.revision,
            "baseSha256":story.fingerprint(), "sha256":request.sha256,
            "baseBytes":base.len(), "targetBytes":target.len()
        });
        if let Some(data) = plotema_runtime::update::create(base.as_bytes(), target.as_bytes())
            .map_err(|_| Invalid("Cannot create a story update"))?
        {
            result["updateBytes"] = json!(data.len());
            if data.len() < target.len() {
                result["status"] = json!("ready");
                if request.emit {
                    result["content"] = Value::String(
                        String::from_utf8(data)
                            .map_err(|_| Invalid("Cannot encode a story update"))?,
                    );
                }
            }
        }
        Ok(result)
    }
}

pub(super) fn play(request: Play) -> Result<Value> {
    if request.path.len() > MAX_LINES {
        return Err(Invalid("Runtime playback exceeds the step limit"));
    }
    request.project.validate()?;
    let (report, package) = project(&request.project, &request.options)?;
    if report.blocked {
        return Err(Invalid("Resolve blocking runtime issues before playback"));
    }
    let (_, story) = compile(&package)?;
    replay(
        &story,
        &request.path,
        &request.locale,
        request.feedback,
        false,
    )
}

fn replay(
    story: &Story,
    path: &[String],
    locale: &str,
    feedback: Option<plotema_runtime::playtest::Feedback>,
    paged: bool,
) -> Result<Value> {
    let locale = locale.to_ascii_lowercase();
    if !locale.is_empty() && !story.locales().any(|tag| tag == locale) {
        return Err(Invalid("Select a locale included in the runtime package"));
    }
    let mut player = story.start();
    player
        .set_locale(&locale)
        .map_err(|_| Invalid("Unknown runtime locale"))?;
    for choice in path {
        player
            .choose(choice)
            .map_err(|_| Invalid("Choice unavailable on this runtime path"))?;
    }
    let scene = player.scene();
    let mut lines = Vec::with_capacity(scene.lines.len());
    for line in &scene.lines {
        let mut row = json!({
            "id":line.id,"kind":line.kind,"speaker":line.speaker,
            "startMs":line.start_ms,"durationMs":line.duration_ms,
            "text":player.text(&line.id),"fallback":player.is_fallback(&line.id)
        });
        if let Some(listener) = &line.listener {
            row["listener"] = json!(listener);
        }
        lines.push(row);
    }
    let choices = scene
        .choices
        .iter()
        .map(|choice| {
            json!({
                "id":choice.id,"target":choice.target,"text":player.text(&choice.id),
                "fallback":player.is_fallback(&choice.id)
            })
        })
        .collect::<Vec<_>>();
    let mut result = json!({
        "sceneId":scene.id,"flags":player.flags(),"values":player.values(),
        "available":player.available(),"status":player.status(),"lines":lines,"choices":choices
    });
    if paged && !locale.is_empty() {
        // A paged catalog carries source labels only. Resolve translated
        // history and requirement labels against this exact runtime run.
        let prior = scene
            .choices
            .iter()
            .flat_map(|c| c.prior.iter())
            .flat_map(|p| &p.tests)
            .filter_map(|test| match test {
                plotema_runtime::PriorTest::Choice { choice, .. } => Some(choice),
                _ => None,
            });
        let labels: BTreeMap<_, _> = path
            .iter()
            .chain(prior)
            .filter_map(|id| player.text(id).map(|t| (id, t)))
            .collect();
        result["choiceLabels"] = json!(labels);
    }
    if let Some(feedback) = feedback {
        let contexts = story
            .resolve_notes(&feedback.sha256, &feedback.notes)
            .map_err(|_| Invalid("Cannot replay the playtest notes"))?;
        result["contexts"] = json!(contexts);
    }
    if !player.taken().is_empty() {
        result["taken"] = json!(player.taken());
    }
    if !story.objectives().is_empty() {
        result["journal"] = json!(player.journal());
    }
    Ok(result)
}
