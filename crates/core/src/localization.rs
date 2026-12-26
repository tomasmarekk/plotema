//! Translation units use stable, typed identities. This index borrows only
//! the active draft. Import previews and checks never create a revision.
mod approval;
mod assistance;
mod glossary;
mod paged;
mod placeholders;
mod quality;
mod xliff;

use crate::{
    Error::Invalid,
    Result,
    model::{Block, Kind as BlockKind, Project, Scene, Translation, check_locale},
    objectives::{Objective, ObjectiveStage},
    parse, timing,
};
pub(crate) use glossary::{GlossaryCheck, SourceTerm, Term};
pub(crate) use quality::{Approved, PlaceholderCheck, TranslationLimits};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fmt::Write;

pub(crate) fn placeholders_match(source: &str, target: &str) -> bool {
    let mut same = true;
    // Bound the check by its already size-limited pair of strings.
    let mut budget = source.len() + target.len();
    placeholders::compare(source, target, &mut budget, |_, _, _| same = false) == Some(false)
        && same
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    #[default]
    Block,
    Choice,
    Objective,
    Stage,
}

#[derive(Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Key {
    kind: Kind,
    id: String,
}

#[derive(Default)]
struct Unit<'a> {
    kind: Kind,
    id: &'a str,
    source: &'a str,
    targets: Option<&'a BTreeMap<String, Translation>>,
    scene: Option<&'a Scene>,
    block: Option<&'a Block>,
    objective: Option<&'a Objective>,
    stage: Option<&'a ObjectiveStage>,
    speaker: &'a str,
    listener: &'a str,
    direction: &'a str,
    cue: &'a str,
    destination: &'a str,
}

// Keep the field order stable for outstanding XLIFF jobs.
pub(crate) fn block_context<'a>(
    kind: Option<BlockKind>,
    source: &'a str,
    speaker: &'a str,
    listener: &'a str,
    direction: &'a str,
    cue: &'a str,
    extension: &'a str,
) -> [&'a str; 9] {
    let name = match kind {
        Some(BlockKind::Action) => "action",
        Some(BlockKind::Dialogue) => "dialogue",
        Some(BlockKind::Parenthetical) => "parenthetical",
        Some(BlockKind::Transition) => "transition",
        None => "block",
    };
    [
        name, source, speaker, listener, direction, cue, "", "", extension,
    ]
}

pub(crate) fn choice_context<'a>(label: &'a str, destination: &'a str) -> [&'a str; 9] {
    ["choice", label, "", "", "", "", destination, "", ""]
}

impl<'a> Unit<'a> {
    fn key(&self) -> Key {
        Key {
            kind: self.kind,
            id: self.id.to_owned(),
        }
    }

    fn target(&self, locale: &str) -> Option<&'a Translation> {
        self.targets?
            .iter()
            .find_map(|(tag, target)| tag.eq_ignore_ascii_case(locale).then_some(target))
    }

    // Repeated lines in different scenes can share a delivery context.
    // Identifiers remain part of the interchange digest below.
    fn context(&self) -> [&'a str; 9] {
        match self.kind {
            Kind::Block => block_context(
                self.block.map(|b| b.kind),
                self.source,
                self.speaker,
                self.listener,
                self.direction,
                self.cue,
                self.block
                    .and_then(|b| b.cue_extension.as_deref())
                    .unwrap_or_default(),
            ),
            Kind::Choice => choice_context(self.source, self.destination),
            Kind::Objective => ["objective", self.source, "", "", "", "", "", "", ""],
            Kind::Stage => [
                "stage",
                self.source,
                "",
                "",
                "",
                "",
                "",
                self.stage.and(self.objective).map_or("", |o| o.id.as_str()),
                "",
            ],
        }
    }

    // Length-prefix each value. Changing target text or editorial status
    // must not change the source digest of an outstanding translation job.
    fn context_hash(&self) -> String {
        let mut digest = Sha256::new();
        for value in [
            "plotema-xliff-1",
            self.id,
            self.scene.map_or("", |s| s.id.as_str()),
        ]
        .into_iter()
        // Preserve outstanding jobs issued before inline extensions were added.
        .chain(self.context().into_iter().take(
            if self.block.is_some_and(|b| b.cue_extension.is_some()) {
                9
            } else {
                8
            },
        )) {
            digest.update((value.len() as u64).to_be_bytes());
            digest.update(value.as_bytes());
        }
        let mut output = String::with_capacity(64);
        for byte in digest.finalize() {
            write!(&mut output, "{byte:02x}").expect("writing to a string cannot fail");
        }
        output
    }
}

fn scene_units(scene: &Scene) -> Vec<Unit<'_>> {
    let mut list = Vec::new();
    for (index, block) in scene.blocks.iter().enumerate() {
        let meta = block.meta.as_ref();
        list.push(Unit {
            kind: Kind::Block,
            id: &block.id,
            source: &block.text,
            targets: meta.and_then(|m| m.translations.as_ref()),
            scene: Some(scene),
            block: Some(block),
            speaker: &block.speaker,
            listener: meta.and_then(|m| m.listener.as_deref()).unwrap_or_default(),
            direction: meta
                .and_then(|m| m.direction.as_deref())
                .unwrap_or_default(),
            cue: scene.blocks[..index]
                .last()
                .filter(|b| b.kind == BlockKind::Parenthetical && block.kind == BlockKind::Dialogue)
                .map_or("", |b| b.text.trim()),
            ..Unit::default()
        });
    }
    for choice in &scene.choices {
        list.push(Unit {
            kind: Kind::Choice,
            id: &choice.id,
            source: &choice.label,
            targets: choice.translations.as_ref(),
            scene: Some(scene),
            destination: &choice.target,
            ..Unit::default()
        });
    }
    list.retain(|unit| !timing::blank(unit.source));
    list
}

fn units(project: &Project) -> Vec<Unit<'_>> {
    let mut list: Vec<_> = project.scenes.iter().flat_map(scene_units).collect();
    for objective in project.objectives.iter().flatten() {
        if !timing::blank(&objective.title) {
            list.push(Unit {
                kind: Kind::Objective,
                id: &objective.id,
                source: &objective.title,
                targets: objective.translations.as_ref(),
                objective: Some(objective),
                ..Unit::default()
            });
        }
        for stage in &objective.stages {
            if timing::blank(&stage.text) {
                continue;
            }
            list.push(Unit {
                kind: Kind::Stage,
                id: &stage.id,
                source: &stage.text,
                targets: stage.translations.as_ref(),
                objective: Some(objective),
                stage: Some(stage),
                ..Unit::default()
            });
        }
    }
    list
}

fn selected<'a>(project: &'a Project, keys: Option<&[Key]>) -> Result<Vec<Unit<'a>>> {
    let mut list = units(project);
    select(&mut list, keys)?;
    Ok(list)
}

fn select(list: &mut Vec<Unit<'_>>, keys: Option<&[Key]>) -> Result<()> {
    if let Some(keys) = keys {
        let mut wanted: HashSet<_> = keys.iter().map(|k| (k.kind, k.id.as_str())).collect();
        if wanted.len() != keys.len() || keys.is_empty() {
            return Err(Invalid("Select distinct translation units"));
        }
        list.retain(|unit| wanted.remove(&(unit.kind, unit.id)));
        if !wanted.is_empty() {
            return Err(Invalid("Unknown or empty translation unit"));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Export {
    project: Project,
    locale: String,
    units: Option<Vec<Key>>,
    context: bool,
    source: String,
    include_private: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Preview {
    project: Project,
    locale: String,
    text: String,
}

pub(super) fn run(action: &str, payload: Value) -> Result<Value> {
    match action {
        "xliffExport" => {
            let request: Export = parse(payload)?;
            request.project.validate()?;
            check_locale(&request.locale)?;
            xliff::export(
                &request.project,
                &request.locale,
                request.units.as_deref(),
                request.context,
                &request.source,
                request.include_private,
            )
            .map(Value::String)
        }
        "xliffPreview" => {
            let request: Preview = parse(payload)?;
            request.project.validate()?;
            check_locale(&request.locale)?;
            xliff::preview(&request.project, &request.text, &request.locale)
        }
        _ => quality::check(parse(payload)?),
    }
}
