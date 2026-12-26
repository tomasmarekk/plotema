//! Translation exchange against one saved manuscript. The client never supplies
//! manuscript content or dictates the classification of an incoming unit.
use super::{Key, Kind, scene_units, units, xliff};
use crate::{
    Caller,
    Error::{Conflict, Invalid},
    Result, Store,
    interchange::{cast, translations},
    model::{Project, Scene, Status, Translation, check_locale},
    parse,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reference {
    id: String,
    revision: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Scope {
    Project,
    Objectives,
    Range([usize; 2]),
    Selection(Vec<Key>),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Export {
    id: String,
    revision: i64,
    locale: String,
    source: String,
    context: bool,
    include_private: bool,
    scope: Scope,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Csv {
    id: String,
    revision: i64,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Incoming {
    id: String,
    revision: i64,
    locale: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Apply {
    id: String,
    revision: i64,
    locale: String,
    text: String,
    selected: Vec<Key>,
    overrides: Vec<Key>,
}

fn distinct(keys: Vec<Key>) -> Result<HashSet<Key>> {
    let count = keys.len();
    let result: HashSet<_> = keys.into_iter().collect();
    if result.len() != count {
        return Err(Invalid("Duplicate translation unit"));
    }
    Ok(result)
}

// A block and an objective can share an ID. A journal entry can share
// another with a choice. Always keep the kind when resolving a selection.
struct Drafts {
    locale: String,
    edits: HashMap<Kind, HashMap<String, String>>,
}

impl Drafts {
    fn new(q: Apply, rows: impl Iterator<Item = (Key, &'static str, String)>) -> Result<Self> {
        let mut selected = distinct(q.selected)?;
        let mut overrides = distinct(q.overrides)?;
        if selected.is_empty() || !overrides.is_subset(&selected) {
            return Err(Invalid(
                "Select matching translation units and explicit replacements",
            ));
        }
        let mut changes = Self {
            locale: q.locale,
            edits: HashMap::new(),
        };
        for (key, status, after) in rows {
            if !selected.remove(&key) {
                continue;
            }
            if !matches!(
                (status, overrides.remove(&key)),
                ("ready", false) | ("conflict", true)
            ) {
                return Err(Invalid(
                    "Select only new translations or explicitly reviewed conflicts",
                ));
            }
            changes
                .edits
                .entry(key.kind)
                .or_default()
                .insert(key.id, after);
        }
        if !selected.is_empty() {
            return Err(Invalid("Translation selection is missing from this file"));
        }
        Ok(changes)
    }

    fn has(&self, kind: Kind, id: &str) -> bool {
        self.edits
            .get(&kind)
            .is_some_and(|targets| targets.contains_key(id))
    }

    fn touches(&self, scene: &Scene) -> bool {
        scene.blocks.iter().any(|b| self.has(Kind::Block, &b.id))
            || scene.choices.iter().any(|c| self.has(Kind::Choice, &c.id))
    }

    fn apply(&mut self, kind: Kind, id: &str, values: &mut Option<BTreeMap<String, Translation>>) {
        let Some(text) = self
            .edits
            .get_mut(&kind)
            .and_then(|targets| targets.remove(id))
        else {
            return;
        };
        let values = values.get_or_insert_default();
        let tag = values
            .keys()
            .find(|k| k.eq_ignore_ascii_case(&self.locale))
            .unwrap_or(&self.locale)
            .clone();
        values.insert(
            tag,
            Translation {
                text,
                status: Status::Draft,
            },
        );
    }

    fn header(&mut self, project: &mut Project) {
        for objective in project.objectives.iter_mut().flatten() {
            self.apply(Kind::Objective, &objective.id, &mut objective.translations);
            for stage in &mut objective.stages {
                self.apply(Kind::Stage, &stage.id, &mut stage.translations);
            }
        }
    }

    fn scene(&mut self, scene: &mut Scene) {
        for b in &mut scene.blocks {
            if self.has(Kind::Block, &b.id) {
                self.apply(
                    Kind::Block,
                    &b.id,
                    &mut b.meta.get_or_insert_default().translations,
                );
                b.meta.get_or_insert_default().review_track(&self.locale);
            }
        }
        for c in &mut scene.choices {
            self.apply(Kind::Choice, &c.id, &mut c.translations);
        }
    }
}

impl Store {
    pub(crate) fn script_xliff_scope(&self, payload: Value) -> Result<Value> {
        let q: Reference = parse(payload)?;
        let script = self.script_wording_source(&q.id, q.revision)?;
        let goals = units(&script.header);
        let restricted = goals
            .iter()
            .filter(|u| u.objective.is_some_and(|o| !o.published))
            .count();
        let mut counts = Vec::new();
        script.visit(|scene, _| {
            counts.push(scene_units(&scene).len());
            Ok(())
        })?;
        Ok(
            json!({"revision":q.revision,"counts":counts,"objectives":goals.len(),"restricted":restricted}),
        )
    }

    pub(crate) fn script_xliff_export(&self, payload: Value) -> Result<Value> {
        let q: Export = parse(payload)?;
        check_locale(&q.locale)?;
        let script = self.script_wording_source(&q.id, q.revision)?;
        let titles = q.context.then(|| script.scene_titles()).transpose()?;
        let names = titles.as_ref().map(|list| {
            list.iter()
                .map(|(id, title)| (id.as_str(), title.as_str()))
                .collect()
        });
        let mut writer = xliff::Writer::new(
            &script.header,
            &q.locale,
            &q.source,
            q.include_private,
            names,
        )?;
        let mut selection = None;
        let mut goals = true;
        let mut write_scene = |scene: Scene| {
            for unit in scene_units(&scene) {
                writer.push(unit)?;
            }
            Ok(())
        };
        match q.scope {
            Scope::Project => script.visit(|scene, _| write_scene(scene))?,
            Scope::Objectives => {}
            Scope::Range([first, last]) => {
                script.visit_range(first, last, write_scene)?;
                goals = false;
            }
            Scope::Selection(keys) => {
                if keys.is_empty() {
                    return Err(Invalid("Select translation units"));
                }
                let mut wanted = distinct(keys)?;
                let lines = wanted
                    .iter()
                    .filter(|k| matches!(k.kind, Kind::Block | Kind::Choice))
                    .map(|k| k.id.clone())
                    .collect::<Vec<_>>();
                if !lines.is_empty() {
                    self.visit_line_scenes(&q.id, q.revision, lines.iter(), |_, scene, _| {
                        for unit in scene_units(&scene) {
                            if wanted.remove(&unit.key()) {
                                writer.push(unit)?;
                            }
                        }
                        Ok(())
                    })?;
                }
                selection = Some(wanted);
            }
        }
        if goals {
            for unit in units(&script.header) {
                if selection.as_mut().is_none_or(|s| s.remove(&unit.key())) {
                    writer.push(unit)?;
                }
            }
        }
        if selection.is_some_and(|s| !s.is_empty()) {
            return Err(Invalid("Unknown or empty translation unit"));
        }
        writer.finish().map(Value::String)
    }

    fn review_script_xliff(
        &self,
        id: &str,
        revision: i64,
        locale: &str,
        text: &str,
    ) -> Result<xliff::Review> {
        check_locale(locale)?;
        let script = self.script_wording_source(id, revision)?;
        let mut review = xliff::read(&script.header, text, locale)?;
        review.compare(units(&script.header))?;
        let lines = review
            .rows
            .iter()
            .filter(|r| matches!(r.key.kind, Kind::Block | Kind::Choice))
            .map(|r| r.key.id.clone())
            .collect::<Vec<_>>();
        if !lines.is_empty() {
            self.visit_line_scenes(id, revision, lines.iter(), |_, scene, _| {
                review.compare(scene_units(&scene))
            })?;
        }
        Ok(review)
    }

    pub(crate) fn script_xliff_preview(&self, payload: Value) -> Result<Value> {
        let q: Incoming = parse(payload)?;
        self.review_script_xliff(&q.id, q.revision, &q.locale, &q.text)?
            .value()
    }

    pub(crate) fn apply_script_xliff(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        let q: Apply = parse(payload)?;
        let id = q.id.clone();
        let revision = q.revision;
        let review = self.review_script_xliff(&id, revision, &q.locale, &q.text)?;
        let drafts = Drafts::new(
            q,
            review.rows.into_iter().map(|r| (r.key, r.status, r.after)),
        )?;
        self.commit_translations(&id, revision, drafts, caller)
    }

    fn review_script_csv(
        &self,
        id: &str,
        revision: i64,
        text: &str,
    ) -> Result<translations::Review> {
        let script = self.script_wording_source(id, revision)?;
        let names = cast(&script.header);
        let mut review = translations::read(text)?;
        let lines = review.lines();
        if !lines.is_empty() {
            self.visit_line_scenes(id, revision, lines.iter(), |_, scene, _| {
                review.compare(&scene, &names, true)
            })?;
        }
        Ok(review)
    }

    pub(crate) fn script_translation_csv_preview(&self, payload: Value) -> Result<Value> {
        let q: Csv = parse(payload)?;
        self.review_script_csv(&q.id, q.revision, &q.text)?.value()
    }

    pub(crate) fn apply_script_translation_csv(
        &self,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let q: Apply = parse(payload)?;
        let id = q.id.clone();
        let revision = q.revision;
        let review = self.review_script_csv(&id, revision, &q.text)?;
        if q.locale != review.locale {
            return Err(Invalid("Use the target language from the reviewed CSV"));
        }
        let drafts = Drafts::new(
            q,
            review.rows.into_iter().map(|r| {
                (
                    Key {
                        kind: Kind::Block,
                        id: r.id,
                    },
                    r.status,
                    r.after,
                )
            }),
        )?;
        self.commit_translations(&id, revision, drafts, caller)
    }

    fn commit_translations(
        &self,
        id: &str,
        revision: i64,
        mut drafts: Drafts,
        caller: Caller<'_>,
    ) -> Result<Value> {
        self.revise_script_records(id, revision, None, caller, true, |_, header, scenes| {
            drafts.header(header);
            scenes.visit(
                &mut drafts,
                |d, s| d.touches(s),
                |d, s| {
                    d.scene(s);
                    Ok(true)
                },
            )?;
            if drafts.edits.values().any(|m| !m.is_empty()) {
                return Err(Conflict);
            }
            Ok(Value::Null)
        })
    }
}
