//! Compile a saved revision without accepting authoring data from the client.
//! Keep one package with the authenticated head for report, play and export.
use super::{
    Catalog, Invalid, MAX_LINES, Options, Project, Report, Result, Scene, Story, compile, project,
    reachable, replay,
};
use crate::{
    Store,
    model::{Kind, MAX_SCENES, Status, Translation},
    parse,
    timing::blank,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SavedBuild {
    id: String,
    revision: i64,
    options: Options,
    emit: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SavedPlay {
    id: String,
    revision: i64,
    options: Options,
    path: Vec<String>,
    locale: String,
    feedback: Option<plotema_runtime::playtest::Feedback>,
}

pub(crate) struct Prepared {
    pub(crate) options: Options,
    pub(super) report: Report,
    excerpts: Value,
    pub(super) output: Option<(String, Story)>,
}

impl Options {
    // Determine scope on the validated graph before loading translations.
    // The full timing pass still needs directions even when omitted from output.
    fn delivery_scope(&self, source: &Project) -> Result<Vec<bool>> {
        Catalog::new(self)?;
        let scenes = source.scenes.iter().collect::<Vec<_>>();
        let connected = reachable(self.entry(source), &scenes)?;
        let mut scene_count = 0;
        let mut lines = 0;
        let mut scope = Vec::with_capacity(scenes.len());
        for scene in scenes {
            let include = !self.reachable_only || connected.contains(scene.id.as_str());
            scope.push(include);
            if include {
                scene_count += 1;
                lines += scene.choices.len()
                    + scene
                        .blocks
                        .iter()
                        .filter(|b| self.directions || b.kind == Kind::Dialogue)
                        .count();
            }
        }
        if scene_count > MAX_SCENES || lines > MAX_LINES {
            return Err(Invalid(
                "A story can contain up to 10,000 scenes and 100,000 lines and choices. Select a smaller reachable branch.",
            ));
        }
        Ok(scope)
    }

    fn select_translations(&self, scene: &mut Scene, remaining: &mut usize) -> Result<()> {
        let mut charge = |bytes: usize| -> Result<()> {
            *remaining = remaining
                .checked_sub(bytes)
                .ok_or(Invalid(super::TOO_LARGE))?;
            Ok(())
        };
        let mut select =
            |text: &str, entries: Option<&mut BTreeMap<String, Translation>>| -> Result<()> {
                charge(text.len())?;
                if let Some(entries) = entries {
                    let empty = blank(text);
                    entries.retain(|tag, translation| {
                        !empty
                            && self
                                .locales
                                .iter()
                                .any(|locale| locale.eq_ignore_ascii_case(tag))
                            && !blank(&translation.text)
                    });
                    for translation in entries.values_mut() {
                        if self.require_final && !matches!(translation.status, Status::Final) {
                            // Only the presence of a nonblank draft matters to the coverage report.
                            // Do not retain unpublished translations across the manuscript.
                            translation.text = translation
                                .text
                                .chars()
                                .find(|c| !c.is_control() && !c.is_whitespace())
                                .into_iter()
                                .collect();
                        } else {
                            charge(translation.text.len())?;
                        }
                    }
                }
                Ok(())
            };
        for block in &mut scene.blocks {
            let entries = block.meta.as_mut().and_then(|m| m.translations.as_mut());
            if self.directions || block.kind == Kind::Dialogue {
                select(&block.text, entries)?;
            } else if let Some(map) = entries {
                map.clear();
            }
        }
        for choice in &mut scene.choices {
            select(&choice.label, choice.translations.as_mut())?;
        }
        Ok(())
    }
}

impl Prepared {
    /// Resolve scope from the verified graph, then restore only original
    /// records that can contribute to the runtime package.
    pub(crate) fn paged(
        mut input: Project,
        options: &Options,
        mut original_at: impl FnMut(usize) -> Result<Scene>,
    ) -> Result<Self> {
        let scope = options.delivery_scope(&input)?;
        let mut remaining = plotema_runtime::MAX_BYTES;
        for (position, (scene, included)) in input.scenes.iter_mut().zip(scope).enumerate() {
            if !included {
                scene.blocks.clear();
                continue;
            }
            let mut original = original_at(position)?;
            if original.id != scene.id {
                return Err(crate::Error::Corrupt);
            }
            options.select_translations(&mut original, &mut remaining)?;
            *scene = original;
        }
        Self::new(&input, options)
    }

    pub(crate) fn new(source: &Project, options: &Options) -> Result<Self> {
        let (mut report, package) = project(source, options)?;
        let output = if report.blocked {
            None
        } else {
            let (content, story) = compile(&package)?;
            report.bytes = content.len();
            report.sha256 = story.fingerprint().to_owned();
            Some((content, story))
        };
        let wanted = report.affected_lines().collect::<HashSet<_>>();
        let mut excerpts = Vec::new();
        if !wanted.is_empty() {
            for scene in &source.scenes {
                for b in scene
                    .blocks
                    .iter()
                    .filter(|b| wanted.contains(b.id.as_str()))
                {
                    excerpts.push(json!({"id":b.id,"speaker":b.speaker,"text":b.text.chars().take(420).collect::<String>(),"sceneId":scene.id}));
                }
            }
        }
        Ok(Self {
            options: options.clone(),
            report,
            excerpts: Value::Array(excerpts),
            output,
        })
    }
}

impl Store {
    pub(crate) fn script_runtime_build(&self, payload: Value) -> Result<Value> {
        let q: SavedBuild = parse(payload)?;
        let prepared = self.saved_runtime(&q.id, q.revision, &q.options, false)?;
        let mut result = json!({"report":prepared.report,"excerpts":prepared.excerpts});
        if q.emit
            && let Some((content, _)) = &prepared.output
        {
            result["content"] = Value::String(content.clone());
        }
        Ok(result)
    }

    pub(crate) fn script_runtime_play(&self, payload: Value) -> Result<Value> {
        let q: SavedPlay = parse(payload)?;
        if q.path.len() > MAX_LINES {
            return Err(Invalid("Runtime playback exceeds the step limit"));
        }
        let prepared = self.saved_runtime(&q.id, q.revision, &q.options, false)?;
        let (_, story) = prepared
            .output
            .as_ref()
            .ok_or(Invalid("Resolve blocking runtime issues before playback"))?;
        replay(story, &q.path, &q.locale, q.feedback, true)
    }
}
