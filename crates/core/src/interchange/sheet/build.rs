use super::{Grid, LIMIT, Row, Source};
use crate::{
    Error::Invalid,
    Result,
    interchange::{blank_script, id},
    model::{
        Block, Choice, Kind, LineMeta, Status, Translation, check_locale, check_name, valid_id,
    },
    production::{self, Field, Schema},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

const MAP: &str = "Invalid worksheet mapping";

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Request {
    source: Source,
    title: String,
    header: usize,
    columns: Vec<Column>,
    edits: Vec<Edit>,
    fill_down: bool,
    linear: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    n: usize,
    index: usize,
    value: String,
}

#[derive(Clone, Copy, Hash, Eq, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Role {
    SceneId,
    Scene,
    Heading,
    Location,
    LineId,
    Type,
    Speaker,
    Listener,
    Text,
    Direction,
    Assignee,
    Tags,
    Target,
    Field,
    Translation,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Column {
    index: usize,
    role: Role,
    name: Option<String>,
}

struct Mapping {
    columns: HashMap<Role, usize>,
    fields: Vec<(usize, Field)>,
    languages: Vec<(usize, String)>,
}

impl Mapping {
    fn new(grid: &Grid, req: &Request) -> Result<Self> {
        let mut columns = HashMap::new();
        let mut fields = Vec::new();
        let mut languages = Vec::new();
        let mut used = HashSet::new();
        let mut seen = HashSet::new();
        for col in &req.columns {
            let i = col.index;
            if i >= grid.width || !used.insert(i) || grid.hidden_columns.contains(&i) {
                return Err(Invalid(MAP));
            }
            let name = col.name.as_deref().unwrap_or_default().trim();
            match col.role {
                Role::Field => fields.push((
                    i,
                    Field {
                        id: id(),
                        name: name.into(),
                        kind: production::Kind::Text,
                        options: None,
                    },
                )),
                Role::Translation => {
                    check_locale(name)?;
                    if !seen.insert(name.to_ascii_lowercase()) {
                        return Err(Invalid(MAP));
                    }
                    languages.push((i, name.to_owned()));
                }
                role => {
                    if !name.is_empty() || columns.insert(role, i).is_some() {
                        return Err(Invalid(MAP));
                    }
                }
            }
        }
        let grouped = columns.contains_key(&Role::Scene) || columns.contains_key(&Role::SceneId);
        if !columns.contains_key(&Role::Text)
            || (columns.contains_key(&Role::Target) && (!grouped || req.linear))
            || ((req.fill_down || req.linear) && !grouped)
        {
            return Err(Invalid(MAP));
        }
        Ok(Self {
            columns,
            fields,
            languages,
        })
    }
    fn cells<'a>(&'a self, row: &'a Row) -> Cells<'a> {
        Cells { map: self, row }
    }
}
struct Cells<'a> {
    map: &'a Mapping,
    row: &'a Row,
}
impl Cells<'_> {
    fn has(&self, role: Role) -> bool {
        self.map.columns.contains_key(&role)
    }
    fn at(&self, index: usize) -> &str {
        self.row
            .cells
            .get(index)
            .and_then(|v| v.as_deref())
            .unwrap_or_default()
    }
    fn raw(&self, role: Role) -> &str {
        self.map
            .columns
            .get(&role)
            .map(|&i| self.at(i))
            .unwrap_or_default()
    }
    fn get(&self, role: Role) -> &str {
        self.raw(role).trim()
    }
    fn issue(&self, role: Role, code: &str) -> Value {
        json!({"row":self.row.n,"index":self.map.columns.get(&role),"code":code})
    }
    fn text(&self, role: Role) -> Option<String> {
        let value = self.raw(role);
        (!value.trim().is_empty()).then(|| value.to_owned())
    }
    fn translations(&self) -> Option<BTreeMap<String, Translation>> {
        let mut out = BTreeMap::new();
        for (i, key) in &self.map.languages {
            let text = self.at(*i);
            if !text.trim().is_empty() {
                out.insert(
                    key.clone(),
                    Translation {
                        text: text.into(),
                        status: Status::Draft,
                    },
                );
            }
        }
        (!out.is_empty()).then_some(out)
    }
    fn meta(&self, listener: String) -> Option<LineMeta> {
        let mut values = BTreeMap::new();
        for (i, field) in &self.map.fields {
            let value = self.at(*i);
            if !value.is_empty() {
                values.insert(field.id.clone(), json!(value));
            }
        }
        let meta = LineMeta {
            listener: (!listener.is_empty()).then_some(listener),
            direction: self.text(Role::Direction),
            tags: self.text(Role::Tags),
            assignee: self.text(Role::Assignee),
            translations: self.translations(),
            values: (!values.is_empty()).then_some(values),
            ..Default::default()
        };
        (meta.listener.is_some()
            || meta.direction.is_some()
            || meta.tags.is_some()
            || meta.assignee.is_some()
            || meta.translations.is_some()
            || meta.values.is_some())
        .then_some(meta)
    }
}

// Keep only the first issues for display, but count the entire selection.
// A single problem anywhere prevents creation of a partial project.
#[derive(Default)]
struct Issues {
    count: usize,
    list: Vec<Value>,
}
impl Issues {
    fn push(&mut self, issue: Value) {
        self.count += 1;
        if self.list.len() < 100 {
            self.list.push(issue)
        }
    }
}

fn apply_edits(grid: &mut Grid, req: &Request) -> Result<()> {
    if req.header != 0
        && grid
            .rows
            .binary_search_by_key(&req.header, |r| r.n)
            .is_err()
    {
        return Err(Invalid(MAP));
    }
    if req.edits.len() > 2000 {
        return Err(Invalid(LIMIT));
    }
    let mut keys = HashSet::new();
    let mut bytes = 0;
    for edit in &req.edits {
        bytes += edit.value.len();
        if bytes > 1024 * 1024
            || edit.value.contains('\0')
            || edit.n <= req.header
            || edit.index >= grid.width
            || grid.hidden_columns.contains(&edit.index)
            || !keys.insert((edit.n, edit.index))
        {
            return Err(Invalid(MAP));
        }
        let pos = grid
            .rows
            .binary_search_by_key(&edit.n, |r| r.n)
            .map_err(|_| Invalid(MAP))?;
        let row = &mut grid.rows[pos];
        if row.cells.len() <= edit.index {
            row.cells
                .resize_with(edit.index + 1, || Some(String::new()))
        }
        row.cells[edit.index] = Some(edit.value.clone());
    }
    Ok(())
}

pub(crate) fn prepare(req: Request) -> Result<Value> {
    use Role::*;
    check_name(req.title.trim())?;
    let mut grid = req.source.load()?;
    apply_edits(&mut grid, &req)?;
    let mapping = Mapping::new(&grid, &req)?;
    let fields = mapping
        .fields
        .iter()
        .map(|(_, f)| production::Field {
            id: f.id.clone(),
            name: f.name.clone(),
            kind: f.kind,
            options: None,
        })
        .collect::<Vec<_>>();
    Schema::new(&fields)?;
    let mut script = blank_script(req.title.trim().into(), false);
    let mut errors = Issues::default();
    let mut scenes = HashMap::<String, usize>::new();
    let mut locations = HashMap::<String, String>::new();
    let mut ids = HashMap::<String, usize>::new();
    let mut last = None;
    let mut targets = Vec::new();
    let mut rows = 0;
    let mut skipped = 0;
    let mut regrouped = false;
    let mut assigned_titles = HashSet::new();
    let key = if mapping.columns.contains_key(&SceneId) {
        SceneId
    } else {
        Scene
    };
    for row in grid.rows.iter().filter(|r| r.n > req.header) {
        let v = mapping.cells(row);
        let mut empty = true;
        let mut blocked = false;
        for col in &req.columns {
            if matches!(row.cells.get(col.index), Some(None)) {
                errors.push(json!({"row":row.n,"index":col.index,"code":"formula"}));
                blocked = true;
            }
            if !v.at(col.index).trim().is_empty() {
                empty = false
            }
        }
        if blocked {
            continue;
        }
        if empty {
            skipped += 1;
            continue;
        }
        rows += 1;
        let scene_key = v.get(key);
        let index = if v.has(key) && scene_key.is_empty() {
            if let Some(i) = last.filter(|_| req.fill_down) {
                i
            } else {
                errors.push(v.issue(key, "missingScene"));
                continue;
            }
        } else if let Some(&i) = scenes.get(scene_key) {
            if last != Some(i) {
                regrouped = true
            }
            i
        } else {
            if key == SceneId && valid_id(scene_key).is_err() {
                errors.push(v.issue(key, "badId"));
                continue;
            }
            if !scene_key.is_empty() && check_name(scene_key).is_err() {
                errors.push(v.issue(key, "badName"));
                continue;
            }
            let i = scenes.len();
            let scene_id = if key == SceneId {
                scene_key.into()
            } else {
                id()
            };
            script.push_scene("", scene_id, req.linear)?;
            if !scene_key.is_empty() {
                script.project.scenes[i].title = scene_key.to_owned()
            }
            scenes.insert(scene_key.into(), i);
            i
        };
        last = Some(index);
        let scene = &mut script.project.scenes[index];
        for role in [Scene, Heading, Location, Speaker, Listener] {
            let name = v.get(role);
            if !name.is_empty() && check_name(name).is_err() {
                errors.push(v.issue(role, "badName"))
            }
        }
        let title = v.get(Scene);
        if !title.is_empty() {
            if assigned_titles.insert(index) {
                scene.title = title.into()
            } else if scene.title != title {
                errors.push(v.issue(Scene, "conflict"))
            }
        }
        let heading = v.get(Heading);
        if !heading.is_empty() {
            if scene.heading.is_empty() {
                scene.heading = heading.into()
            } else if scene.heading != heading {
                errors.push(v.issue(Heading, "conflict"))
            }
        }
        let location = v.get(Location);
        if !location.is_empty() {
            let location_id = locations.entry(location.to_owned()).or_insert_with(|| {
                let link = id();
                script
                    .project
                    .locations
                    .get_or_insert_default()
                    .push(crate::bible::Location {
                        id: link.clone(),
                        name: location.to_owned(),
                        description: String::new(),
                        map_id: None,
                        asset_ids: None,
                    });
                link
            });
            if scene.location_id.as_ref().is_some_and(|s| s != location_id) {
                errors.push(v.issue(Location, "conflict"))
            } else {
                scene.location_id = Some(location_id.clone())
            }
        }

        let line_id = if v.has(LineId) {
            let label = v.get(LineId);
            if valid_id(label).is_err() {
                errors.push(v.issue(LineId, "badId"));
                continue;
            }
            if let Some(first) = ids.get(label) {
                let mut issue = v.issue(LineId, "duplicate");
                issue["other"] = json!(first);
                errors.push(issue);
                continue;
            }
            ids.insert(label.to_owned(), row.n);
            label.into()
        } else {
            id()
        };
        let target = v.get(Target);
        let speaker = v.get(Speaker);
        let listener = v.get(Listener);
        let text = v.raw(Text);
        let kind = match v.get(Type).to_ascii_lowercase().as_str() {
            "" if !target.is_empty() => None,
            "" if speaker.is_empty() => Some(Kind::Action),
            "" | "dialogue" | "dialog" | "speech" => Some(Kind::Dialogue),
            "action" | "narration" => Some(Kind::Action),
            "transition" => Some(Kind::Transition),
            "parenthetical" => Some(Kind::Parenthetical),
            "choice" | "option" => None,
            _ => {
                errors.push(v.issue(Type, "badType"));
                continue;
            }
        };
        for (i, _) in &mapping.languages {
            if v.at(*i).len() > 65_536 {
                errors.push(json!({"row":row.n,"index":i,"code":"long"}))
            }
        }
        let Some(kind) = kind else {
            if target.is_empty() {
                errors.push(v.issue(if v.has(Target) { Target } else { Type }, "badTarget"));
                continue;
            }
            for role in [Speaker, Listener, Direction, Assignee, Tags] {
                if !v.get(role).is_empty() {
                    errors.push(v.issue(role, "choiceMeta"))
                }
            }
            for (i, _) in &mapping.fields {
                if !v.at(*i).is_empty() {
                    errors.push(json!({"row":row.n,"index":i,"code":"choiceMeta"}))
                }
            }
            targets.push((index, scene.choices.len(), target.to_owned(), row.n));
            scene.choices.push(Choice {
                id: line_id,
                label: text.to_owned(),
                target: String::new(),
                condition: String::new(),
                effect: String::new(),
                once: false,
                prior: None,
                logic: None,
                translations: v.translations(),
            });
            continue;
        };
        if !target.is_empty() {
            errors.push(v.issue(Target, "extraTarget"))
        }
        if text.trim().is_empty() {
            errors.push(v.issue(Text, "emptyText"))
        }
        if matches!(kind, Kind::Action | Kind::Transition) && !speaker.is_empty() {
            errors.push(v.issue(Speaker, "extraSpeaker"))
        }
        if kind == Kind::Dialogue && speaker.is_empty() && v.has(Speaker) {
            errors.push(v.issue(Speaker, "noSpeaker"))
        }
        for (role, max) in [(Direction, 16_384), (Tags, 4096), (Assignee, 512)] {
            if v.raw(role).len() > max {
                errors.push(v.issue(role, "long"))
            }
        }
        for (i, f) in &mapping.fields {
            if !f.accepts(&json!(v.at(*i))) {
                errors.push(json!({"row":row.n,"index":i,"code":"long"}))
            }
        }
        if errors.count != 0 {
            continue;
        }
        let speaker = script.speaker_id(speaker)?;
        let listener = script.speaker_id(listener)?;
        script.project.scenes[index].blocks.push(Block {
            id: line_id,
            kind,
            speaker,
            text: text.into(),
            meta: v.meta(listener),
            emphasis: vec![],
            timing: None,
            cue_extension: None,
            dual_with: None,
            page_break_before: false,
        });
    }
    for (from, slot, to, n) in targets {
        if let Some(&next) = scenes.get(&to) {
            let target = script.project.scenes[next].id.clone();
            script.project.scenes[from].choices[slot].target = target;
        } else {
            errors.push(json!({"row":n,"index":mapping.columns.get(&Target),"code":"badTarget"}))
        }
    }
    if rows == 0 && errors.count == 0 {
        return Err(Invalid("No script rows"));
    }
    if !fields.is_empty() {
        script.project.line_fields = Some(fields)
    }
    let project = if errors.count == 0 {
        script.project.validate()?;
        Some(script.project)
    } else {
        None
    };
    Ok(
        json!({"project":project,"issues":errors.list,"issueCount":errors.count,"skipped":skipped,"regrouped":regrouped,"rows":rows}),
    )
}
