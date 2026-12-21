//! An ordered, revision-bound production view. The transient sort keys go
//! away after the scan. Cache only the last matching line identities and
//! coordinates on the authenticated directory for page, paste and CSV reads.
pub(in crate::storage) mod checkpoint;

use super::{Directory, Manifest, PAGE};
use crate::{
    Error::{Corrupt, Invalid},
    Result, Store,
    interchange::{self, Names},
    model::{Block, Kind, LineMeta, PAGED_LINES, Project, Scene, Voice},
    production::{Field, Kind as FieldKind},
    views::{self, Rule, Settings},
};
use icu_collator::{
    Collator, CollatorPreferences,
    options::{CollatorOptions, Strength},
    preferences::CollationNumericOrdering,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    cmp::Ordering,
    collections::{HashMap, HashSet},
    sync::Arc,
};

const BAD: &str = "Invalid production view";
#[derive(Deserialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Request {
    settings: Value,
    collation: String,
    on_label: String,
    off_label: String,
}
pub(super) struct Hit {
    pub position: usize,
    pub block: usize,
    pub scene: Arc<str>,
    pub id: Box<str>,
    pub omitted: bool,
}
pub(super) struct Index {
    request: Request,
    omitted: bool,
    rows: Arc<[Hit]>,
}

pub(super) fn catalog(
    store: &Store,
    dir: &Directory,
    project: &Project,
    offset: usize,
) -> Result<Value> {
    const BATCH: usize = PAGE * 16;
    if !offset.is_multiple_of(BATCH) || (offset > 0 && offset >= dir.count()) {
        return Err(Invalid(BAD));
    }
    let mut scenes = Vec::new();
    for page in offset / PAGE..(offset + BATCH).min(dir.count()).div_ceil(PAGE) {
        for entry in dir.page(&store.0, &project.id, page)? {
            scenes.push(json!({"id":entry.id,"title":entry.title}));
        }
    }
    let mut result =
        json!({"revision":project.revision,"offset":offset,"total":dir.count(),"scenes":scenes});
    if offset == 0 {
        result["characters"] = Value::Array(
            project
                .characters
                .iter()
                .map(|p| json!({"id":p.id,"name":p.name}))
                .collect(),
        );
        result["lineFields"] = json!(project.line_fields.as_deref().unwrap_or_default());
    }
    Ok(result)
}

struct Schema<'a> {
    fields: HashMap<&'a str, &'a Field>,
    names: Names<'a>,
    request: &'a Request,
    settings: &'a Settings,
    query: String,
}
impl Schema<'_> {
    fn check(&self, scenes: &HashSet<&str>) -> Result<()> {
        let s = self.settings;
        let known = |column: &str| {
            (column != "translation" || !s.locale.is_empty())
                && column
                    .strip_prefix("field/")
                    .is_none_or(|key| self.fields.contains_key(key))
        };
        if (!s.speaker.is_empty() && !self.names.contains_key(s.speaker.as_str()))
            || (s.locale.is_empty() && s.status == "missing")
            || s.columns.iter().any(|c| !known(&c.id))
            || s.sorts.iter().any(|c| !known(&c.column))
        {
            return Err(Invalid(BAD));
        }
        for rule in s.groups.iter().flat_map(|g| &g.rules) {
            let col = rule.column.as_str();
            let op = rule.op.as_str();
            let value = rule.value.as_str();
            if !known(col) {
                return Err(Invalid(BAD));
            }
            if matches!(op, "empty" | "filled") {
                continue;
            }
            let choice = matches!(op, "is" | "not");
            let valid = match col {
                "speaker" | "listener" => choice && self.names.contains_key(value),
                "scene" => choice && scenes.contains(value),
                "voice" => choice && matches!(value, "pending" | "pickup" | "recorded"),
                "status" => {
                    choice
                        && (matches!(value, "draft" | "review" | "final")
                            || (value == "missing" && !s.locale.is_empty()))
                }
                _ => match col.strip_prefix("field/").and_then(|k| self.fields.get(k)) {
                    Some(f) if f.kind == FieldKind::List => {
                        choice && f.options.iter().flatten().any(|o| o.id == value)
                    }
                    Some(f) if f.kind == FieldKind::Switch => {
                        choice && matches!(value, "true" | "false")
                    }
                    Some(f) if f.kind == FieldKind::Number => {
                        (choice || matches!(op, "gt" | "gte" | "lt" | "lte"))
                            && !value.starts_with('+')
                            && value
                                .parse::<i64>()
                                .is_ok_and(|n| n.unsigned_abs() <= 1_000_000_000)
                    }
                    _ => choice || matches!(op, "contains" | "lacks" | "starts"),
                },
            };
            if !valid || value.trim().is_empty() {
                return Err(Invalid(BAD));
            }
        }
        Ok(())
    }
}

struct Row<'a> {
    scene: &'a Scene,
    block: &'a Block,
    meta: &'a LineMeta,
    target: &'a str,
    status: &'a str,
    voice: &'a str,
    speaker: &'a str,
    listener: &'a str,
    schema: &'a Schema<'a>,
}

#[derive(Clone, Copy)]
enum Cell<'a> {
    Text(&'a str),
    Choice(&'a str),
    Number(i64),
}

impl<'a> Row<'a> {
    fn cell(&self, col: &str) -> Cell<'a> {
        use Cell::*;
        let m = self.meta;
        match col {
            "id" => Text(&self.block.id),
            "scene" => Choice(&self.scene.id),
            "speaker" => Choice(&self.block.speaker),
            "listener" => Choice(m.listener.as_deref().unwrap_or_default()),
            "text" => Text(&self.block.text),
            "translation" => Text(self.target),
            "status" => Choice(self.status),
            "voice" => Choice(self.voice),
            "direction" => Text(m.direction.as_deref().unwrap_or_default()),
            "tags" => Text(m.tags.as_deref().unwrap_or_default()),
            "assignee" => Text(m.assignee.as_deref().unwrap_or_default()),
            _ => {
                let Some(key) = col.strip_prefix("field/") else {
                    return Text("");
                };
                match m.values.as_ref().and_then(|v| v.get(key)) {
                    Some(Value::Number(n)) => Number(n.as_i64().unwrap_or_default()),
                    Some(Value::Bool(v)) => Choice(if *v { "true" } else { "false" }),
                    Some(Value::String(v)) if self.schema.fields[key].kind == FieldKind::List => {
                        Choice(v)
                    }
                    Some(Value::String(v)) => Text(v),
                    _ => Text(""),
                }
            }
        }
    }
    fn matches(&self, rule: &Rule) -> bool {
        let value = self.cell(&rule.column);
        let empty = matches!(value, Cell::Text(v)|Cell::Choice(v) if v.trim().is_empty());
        match rule.op.as_str() {
            "empty" => return empty,
            "filled" => return !empty,
            _ if empty => return false,
            _ => (),
        }
        let eq = match value {
            Cell::Number(n) => {
                let Ok(rhs) = rule.value.parse::<i64>() else {
                    return false;
                };
                match rule.op.as_str() {
                    "gt" => return n > rhs,
                    "gte" => return n >= rhs,
                    "lt" => return n < rhs,
                    "lte" => return n <= rhs,
                    _ => n == rhs,
                }
            }
            Cell::Choice(v) => v == rule.value,
            Cell::Text(v) => {
                let text = v.to_lowercase();
                let needle = rule.value.to_lowercase();
                match rule.op.as_str() {
                    "contains" => return text.contains(&needle),
                    "lacks" => return !text.contains(&needle),
                    "starts" => return text.starts_with(&needle),
                    _ => text == needle,
                }
            }
        };
        eq != (rule.op == "not")
    }
    fn accepts(&self) -> bool {
        let s = self.schema.settings;
        if (!s.speaker.is_empty() && s.speaker != self.block.speaker)
            || (!s.status.is_empty() && s.status != self.status)
            || (!s.voice.is_empty() && s.voice != self.voice)
            || (!s.groups.is_empty()
                && !s
                    .groups
                    .iter()
                    .any(|g| g.rules.iter().all(|r| self.matches(r))))
        {
            return false;
        }
        let q = &self.schema.query;
        if q.is_empty() {
            return true;
        }
        let found = |text: &str| text.to_lowercase().contains(q);
        let m = self.meta;
        [
            self.block.id.as_str(),
            &self.scene.title,
            self.scene.production_number.as_deref().unwrap_or_default(),
            self.scene.section.as_deref().unwrap_or_default(),
            self.speaker,
            self.listener,
            &self.block.text,
            m.tags.as_deref().unwrap_or_default(),
            m.assignee.as_deref().unwrap_or_default(),
            m.direction.as_deref().unwrap_or_default(),
            self.target,
        ]
        .into_iter()
        .any(found)
            || m.values.iter().flatten().any(|(key, value)| {
                let Some(f) = self.schema.fields.get(key.as_str()) else {
                    return false;
                };
                match value {
                    Value::Bool(v) => found(if *v {
                        &self.schema.request.on_label
                    } else {
                        &self.schema.request.off_label
                    }),
                    _ => f.format(value).is_ok_and(|label| found(&label)),
                }
            })
    }

    fn key(&self, position: usize, column: &str) -> SortKey {
        match column {
            "scene" => SortKey::Number(position as i64),
            "speaker" => SortKey::text(self.speaker),
            "listener" => SortKey::text(self.listener),
            "status" => SortKey::Number(match self.status {
                "draft" => 1,
                "review" => 2,
                "final" => 3,
                _ => 0,
            }),
            "voice" => SortKey::Number(match self.voice {
                "pickup" => 1,
                "recorded" => 2,
                _ => 0,
            }),
            _ => match self.cell(column) {
                Cell::Number(n) => SortKey::Number(n),
                Cell::Choice(v) => {
                    if let Some(f) = column
                        .strip_prefix("field/")
                        .and_then(|k| self.schema.fields.get(k))
                        && f.kind == FieldKind::List
                    {
                        return SortKey::text(
                            f.options
                                .iter()
                                .flatten()
                                .find(|o| o.id == v)
                                .map_or("", |o| o.name.as_str()),
                        );
                    }
                    SortKey::text(v)
                }
                Cell::Text(v) => SortKey::text(v),
            },
        }
    }
}
enum SortKey {
    Empty,
    Number(i64),
    Text(Box<str>),
}
impl SortKey {
    fn text(s: &str) -> Self {
        if s.is_empty() {
            Self::Empty
        } else {
            Self::Text(s.into())
        }
    }
}

impl Request {
    pub(super) fn ordered(
        self,
        store: &Store,
        dir: &Arc<Directory>,
        project: &Project,
        omitted: bool,
        query: &str,
        locale: Option<&str>,
    ) -> Result<Arc<[Hit]>> {
        let s = views::checked_settings(&self.settings, project.revision)?;
        if s.locale != locale.unwrap_or_default()
            || s.query.trim() != query.trim()
            || self.collation.len() > 128
            || self.on_label.len() > 256
            || self.off_label.len() > 256
        {
            return Err(Invalid(BAD));
        }
        if let Some(idx) = store
            .1
            .directory
            .borrow()
            .as_ref()
            .filter(|c| Arc::ptr_eq(&c.directory, dir))
            .and_then(|c| c.production_view.as_ref())
            && idx.request == self
            && idx.omitted == omitted
        {
            return Ok(idx.rows.clone());
        }
        let Directory::Shared { manifest, .. } = dir.as_ref() else {
            return Err(Corrupt);
        };
        let schema = Schema {
            fields: project
                .line_fields
                .iter()
                .flatten()
                .map(|f| (f.id.as_str(), f))
                .collect(),
            names: interchange::cast(project),
            request: &self,
            settings: &s,
            query: s.query.trim().to_lowercase(),
        };
        store.with_scene_positions(dir, &project.id, |positions| {
            schema.check(&positions.keys().map(|k| k.as_ref()).collect())
        })?;
        let rows = schema.scan(store, project, manifest, omitted)?;
        if let Some(entry) = store
            .1
            .directory
            .borrow_mut()
            .as_mut()
            .filter(|c| Arc::ptr_eq(&c.directory, dir))
        {
            entry.production_view = Some(Index {
                request: self,
                omitted,
                rows: rows.clone(),
            });
        }
        Ok(rows)
    }
}

impl Schema<'_> {
    fn scan(
        &self,
        store: &Store,
        project: &Project,
        manifest: &Manifest,
        omitted: bool,
    ) -> Result<Arc<[Hit]>> {
        let id = &project.id;
        let s = self.settings;
        let mut prefs = CollatorPreferences::from(
            self.request
                .collation
                .parse::<icu_locale_core::Locale>()
                .map_err(|_| Invalid(BAD))?,
        );
        prefs.numeric_ordering = Some(CollationNumericOrdering::True);
        let mut options = CollatorOptions::default();
        options.strength = Some(Strength::Primary);
        let cmp = Collator::try_new(prefs, options).map_err(|_| Invalid(BAD))?;
        let mut earlier = s
            .since
            .map(|revision| {
                let (_, blob) = store.revision_bytes(id, Some(revision), true)?;
                checkpoint::Checkpoint::load(store, id, revision, &blob)
            })
            .transpose()?;
        let mut ordered = Vec::new();
        let mut position = 0;
        let mut total = 0;
        let empty = LineMeta::default();
        manifest.visit(&store.0, id, &mut HashMap::new(), |_, bytes| {
            let scene: Scene = serde_json::from_slice(bytes).map_err(|_| Corrupt)?;
            total += scene.blocks.len();
            if total > PAGED_LINES {
                return Err(Corrupt);
            }
            if !scene.omitted || omitted {
                let unchanged = earlier
                    .as_mut()
                    .map(|prior| prior.consume(&scene))
                    .transpose()?
                    .unwrap_or_default();
                let scene_id: Arc<str> = scene.id.as_str().into();
                for (i, b) in scene.blocks.iter().enumerate() {
                    if b.kind != Kind::Dialogue || unchanged.contains(&i) {
                        continue;
                    }
                    let m = b.meta.as_ref().unwrap_or(&empty);
                    let target = (!s.locale.is_empty())
                        .then(|| interchange::translation(m, &s.locale))
                        .flatten();
                    let status = if s.locale.is_empty() {
                        m.status.unwrap_or(scene.status).label()
                    } else {
                        target.map_or("missing", |v| v.status.label())
                    };
                    let row = Row {
                        scene: &scene,
                        block: b,
                        meta: m,
                        target: target.map_or("", |t| t.text.as_str()),
                        status,
                        voice: m.voice.unwrap_or(Voice::Pending).label(),
                        speaker: self
                            .names
                            .get(b.speaker.as_str())
                            .copied()
                            .unwrap_or_default(),
                        listener: self
                            .names
                            .get(m.listener.as_deref().unwrap_or_default())
                            .copied()
                            .unwrap_or_default(),
                        schema: self,
                    };
                    if !row.accepts() {
                        continue;
                    }
                    let keys = s
                        .sorts
                        .iter()
                        .map(|k| row.key(position, &k.column))
                        .collect::<Box<[_]>>();
                    ordered.push((
                        Hit {
                            position,
                            block: i,
                            scene: scene_id.clone(),
                            id: b.id.as_str().into(),
                            omitted: scene.omitted,
                        },
                        keys,
                    ));
                }
            }
            position += 1;
            Ok(false)
        })?;
        if !s.sorts.is_empty() {
            // Empty values always follow populated cells, even for descending
            // keys. The manuscript breaks ties exactly as in the Full table.
            ordered.sort_unstable_by(|(a, left), (b, right)| {
                for ((l, r), order) in left.iter().zip(right).zip(&s.sorts) {
                    let result = match (l, r) {
                        (SortKey::Empty, SortKey::Empty) => continue,
                        (SortKey::Empty, _) => return Ordering::Greater,
                        (_, SortKey::Empty) => return Ordering::Less,
                        (SortKey::Number(x), SortKey::Number(y)) => x.cmp(y),
                        (SortKey::Text(x), SortKey::Text(y)) => cmp.compare(x, y),
                        _ => Ordering::Equal,
                    };
                    if !result.is_eq() {
                        return if order.direction == "ascending" {
                            result
                        } else {
                            result.reverse()
                        };
                    }
                }
                (a.position, a.block).cmp(&(b.position, b.block))
            });
        }
        Ok(ordered.into_iter().map(|(hit, _)| hit).collect())
    }
}
