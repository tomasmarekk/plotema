//! Read an articy JSON export as an unsaved project. Optional rules
//! are compiled to typed data. Source scripts are never executed.
mod expressions;
mod routes;
mod rules;
use super::{blank_script, import_source, sheet};
use crate::{
    Error::Invalid,
    Result,
    bible::Storyline,
    model::{Character, Choice, Kind, LineMeta, MAX_BYTES, MAX_LINES, MAX_SCENES, Status},
};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json, value::RawValue};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

const BAD: &str = "Invalid articy export";
const LIMIT: &str = "Articy import exceeds limits";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Source {
    text: String,
    #[serde(default)]
    workbooks: Vec<String>,
    #[serde(default)]
    rules: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Export {
    project: Header,
    #[serde(default)]
    settings: Value,
    #[serde(default)]
    global_variables: Value,
    #[serde(default)]
    object_definitions: Vec<Definition>,
    packages: Vec<Package>,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Header {
    name: String,
    guid: String,
}
#[derive(Deserialize)]
struct Definition {
    #[serde(rename = "Type")]
    name: String,
    #[serde(rename = "Class", default)]
    class: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Package {
    name: String,
    models: Vec<Model>,
}
#[derive(Deserialize)]
struct Model {
    #[serde(rename = "Type")]
    kind: String,
    #[serde(rename = "Properties")]
    properties: Box<RawValue>,
    #[serde(rename = "Template")]
    template: Option<Box<RawValue>>,
}

#[derive(Default, Copy, Clone, PartialEq, Eq, Hash)]
struct Id(u64);
impl<'de> Deserialize<'de> for Id {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        let s = String::deserialize(deserializer)?;
        s.strip_prefix("0x")
            .filter(|v| (1..=16).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_hexdigit()))
            .and_then(|v| u64::from_str_radix(v, 16).ok())
            .map(Id)
            .ok_or_else(|| serde::de::Error::custom(BAD))
    }
}
impl Id {
    fn key(self, scope: &str) -> String {
        format!("ad-{scope}-{:016x}", self.0)
    }
    fn hex(self) -> String {
        format!("0x{:x}", self.0)
    }
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
struct Fields {
    id: Id,
    parent: Id,
    technical_name: String,
    display_name: String,
    text: String,
    menu_text: String,
    stage_directions: String,
    speaker: Id,
    expression: String,
    input_pins: Vec<Pin>,
    output_pins: Vec<Pin>,
    #[serde(flatten)]
    jump: Link,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Pin {
    id: Id,
    #[serde(default)]
    owner: Id,
    #[serde(default)]
    text: String,
    #[serde(default)]
    connections: Vec<Link>,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "PascalCase")]
struct Link {
    target: Id,
    target_pin: Id,
    label: String,
}

struct Object {
    kind: String,
    package: usize,
    custom: bool,
    fields: Fields,
}
impl Object {
    fn container(&self) -> bool {
        matches!(self.kind.as_str(), "Dialogue" | "FlowFragment")
    }
    fn scripted(&self) -> bool {
        matches!(self.kind.as_str(), "Instruction" | "Condition")
            || !self.fields.expression.is_empty()
    }
    fn title(&self) -> String {
        let f = &self.fields;
        let names = [&f.display_name, &f.technical_name];
        names
            .into_iter()
            .find(|v| !v.trim().is_empty() && **v != f.expression)
            .cloned()
            .unwrap_or_else(|| format!("{} {}", self.kind, f.id.hex()))
    }
}
fn known(name: &str) -> bool {
    matches!(
        name,
        "Entity"
            | "DialogueFragment"
            | "Dialogue"
            | "FlowFragment"
            | "Hub"
            | "Jump"
            | "Condition"
            | "Instruction"
    )
}

struct Budget(usize);
impl Budget {
    fn charge(&mut self, n: usize) -> Result<()> {
        self.0 = self.0.checked_sub(n).ok_or(Invalid(LIMIT))?;
        Ok(())
    }
}

pub(crate) fn read(input: Source) -> Result<Value> {
    if input.workbooks.len() > 16
        || input.workbooks.iter().map(String::len).sum::<usize>() > 6 * 1024 * 1024
    {
        return Err(Invalid(LIMIT));
    }
    let export: Export =
        serde_json::from_str(import_source(&input.text)?).map_err(|_| Invalid(BAD))?;
    let scope = Uuid::parse_str(&export.project.guid)
        .map_err(|_| Invalid(BAD))?
        .simple()
        .to_string();
    let localized = match export.settings.get("set_Localization") {
        Some(Value::String(s)) if s.eq_ignore_ascii_case("true") => true,
        Some(Value::String(s)) if s.eq_ignore_ascii_case("false") => false,
        Some(Value::Bool(v)) => *v,
        None => false,
        _ => return Err(Invalid(BAD)),
    };
    if !localized && !input.workbooks.is_empty() {
        return Err(Invalid(BAD));
    }
    let strings = sheet::articy_strings(input.workbooks)?;
    let mut missing = std::collections::BTreeSet::new();
    let mut budget = Budget(MAX_BYTES);
    let mut definitions = HashMap::new();
    for d in export.object_definitions {
        if definitions.insert(d.name, d.class).is_some() {
            return Err(Invalid(BAD));
        }
    }
    let mut packages = vec![];
    let mut excluded = 0;
    let mut objects = vec![];
    let mut ids = HashSet::new();
    for (package, group) in export.packages.into_iter().enumerate() {
        packages.push(group.name);
        for model in group.models {
            let class = if known(&model.kind) {
                &model.kind
            } else {
                definitions.get(&model.kind).unwrap_or(&model.kind)
            };
            if !known(class) {
                excluded += 1;
                continue;
            }
            let mut f: Fields =
                serde_json::from_str(model.properties.get()).map_err(|_| Invalid(BAD))?;
            if f.id.0 == 0 || !ids.insert(f.id) || f.technical_name.len() > 1024 {
                return Err(Invalid(BAD));
            }
            for pin in f.input_pins.iter_mut().chain(&mut f.output_pins) {
                if pin.text.trim().is_empty() {
                    pin.text.clear();
                }
                if pin.id.0 == 0 || !ids.insert(pin.id) || (pin.owner.0 != 0 && pin.owner != f.id) {
                    return Err(Invalid(BAD));
                }
            }
            if f.expression.trim().is_empty() {
                f.expression.clear();
            }
            if localized {
                for field in [
                    &mut f.display_name,
                    &mut f.text,
                    &mut f.menu_text,
                    &mut f.stage_directions,
                ] {
                    if field.is_empty() {
                        continue;
                    }
                    if let Some(value) = strings.get(field) {
                        budget.charge(value.len())?;
                        field.clone_from(value);
                    } else {
                        missing.insert(std::mem::take(field));
                    }
                }
            }
            if objects.len() >= MAX_LINES {
                return Err(Invalid(LIMIT));
            }
            objects.push(Object {
                kind: class.clone(),
                package,
                custom: model.template.is_some(),
                fields: f,
            });
        }
    }
    if !objects.iter().any(|o| o.kind != "Entity") {
        return Err(Invalid("No articy flow objects"));
    }
    if !missing.is_empty() {
        return Ok(
            json!({"title":export.project.name,"missingCount":missing.len(),"missing":missing.into_iter().take(10).collect::<Vec<_>>() }),
        );
    }
    let mut script = blank_script(export.project.name, false);
    let mut speakers = HashSet::new();
    let mut containers = HashSet::new();
    let mut custom = 0;
    for o in &objects {
        if o.custom {
            custom += 1;
        }
        let f = &o.fields;
        if o.kind == "Entity" {
            speakers.insert(f.id);
            script.project.characters.push(Character {
                id: f.id.key(&scope),
                name: o.title(),
                description: f.text.clone(),
                color: "#6798cd".into(),
                profile: None,
            });
        } else if o.container() {
            containers.insert(f.id);
            script
                .project
                .storylines
                .get_or_insert_default()
                .push(Storyline {
                    id: format!("story-{}", f.id.key(&scope)),
                    title: o.title(),
                    summary: f.text.clone(),
                    status: Status::Draft,
                    color: "#8a85cd".into(),
                    beats: vec![],
                });
        }
    }
    let can_translate = matches!(
        export.settings.get("set_UseScriptSupport"),
        Some(Value::Bool(true))
    ) || export
        .settings
        .get("set_UseScriptSupport")
        .and_then(Value::as_str)
        .is_some_and(|v| v.eq_ignore_ascii_case("true"));
    let can_translate = can_translate
        && export
            .global_variables
            .as_array()
            .is_some_and(|arr| !arr.is_empty());
    let mut rules = if input.rules {
        if !can_translate {
            return Err(Invalid(BAD));
        }
        rules::Rules::build(export.global_variables, &objects, &scope)?
    } else {
        rules::Rules::default()
    };
    let graph = routes::Graph::new(&objects)?;
    let mut terminals = vec![];
    let mut nodes = Vec::new();
    let mut blocked = 0;
    let mut incoming = HashSet::new();
    let mut starts = vec![];
    let mut output = Budget(MAX_BYTES);
    for page in &graph.pages {
        let object = page.object;
        let f = &object.fields;
        output.charge(f.display_name.len() + f.technical_name.len() + 128)?;
        let scene_id = page.id.key(&scope);
        script.push_scene("", scene_id.clone(), false)?;
        let mut issues = vec![];
        let scene = script.scene()?;
        scene.title = page.title();
        let group = if object.container() { f.id } else { f.parent };
        if containers.contains(&group) {
            scene.storyline_ids = Some(vec![format!("story-{}", group.key(&scope))]);
        }
        if page.id == f.id
            && !object.scripted()
            && (!f.text.is_empty() || object.kind == "DialogueFragment")
        {
            let speaker = if speakers.contains(&f.speaker) {
                f.speaker.key(&scope)
            } else {
                if f.speaker.0 != 0 {
                    issues.push(Issue {
                        destination: None,
                        kind: "speaker",
                        detail: f.speaker.hex(),
                    });
                }
                String::new()
            };
            let kind = if object.kind == "DialogueFragment" {
                Kind::Dialogue
            } else {
                Kind::Action
            };
            script.block(kind, &speaker, &f.text)?;
            let block = script.scene()?.blocks.last_mut().ok_or(Invalid(BAD))?;
            block.id = format!("line-{scene_id}");
            if !f.stage_directions.trim().is_empty() {
                block.meta = Some(LineMeta {
                    direction: Some(f.stage_directions.clone()),
                    ..Default::default()
                });
            }
        }
        let (choices, withheld, terminal) =
            graph.routes(page, &scope, &mut issues, &mut output, &rules)?;
        if terminal {
            terminals.push((format!("end-{scene_id}"), object));
        }
        blocked += withheld;
        incoming.extend(choices.iter().map(|c| c.target.clone()));
        if page.id == f.id
            && (!object.scripted() || rules.parsed(f.id))
            && f.input_pins.first().is_none_or(|pin| pin.text.is_empty())
        {
            starts.push((scene_id, !choices.is_empty()));
        }
        script.scene()?.choices = choices;
        nodes.push(Node {
            kind: &object.kind,
            source: f.id.hex(),
            menu: if page.id == f.id { &f.menu_text } else { "" },
            technical: &f.technical_name,
            package: object.package,
            issues,
        });
    }
    for (id, object) in terminals {
        script.push_scene("", id, false)?;
        script.scene()?.title = format!("End · {}", object.fields.id.hex());
        nodes.push(Node {
            kind: "End",
            source: object.fields.id.hex(),
            menu: "",
            technical: "",
            package: object.package,
            issues: vec![],
        });
    }
    let project = &mut script.project;
    if !rules.variables.is_empty() {
        project.variables = Some(std::mem::take(&mut rules.variables));
    }
    project.start_scene_id = starts
        .iter()
        .min_by_key(|(id, links)| (incoming.contains(id), !*links))
        .map(|(id, _)| id.clone())
        .or_else(|| project.scenes.first().map(|s| s.id.clone()));
    project.validate()?;
    Ok(
        json!({"project":project,"nodes":nodes,"packages":packages,"excluded":excluded,"custom":custom,"blocked":blocked,"localized":localized,"canTranslate":can_translate,"omitted":rules.omitted}),
    )
}

#[derive(Serialize)]
struct Issue {
    #[serde(skip_serializing_if = "Option::is_none")]
    destination: Option<String>,
    kind: &'static str,
    detail: String,
}
#[derive(Serialize)]
struct Node<'a> {
    kind: &'a str,
    source: String,
    menu: &'a str,
    technical: &'a str,
    package: usize,
    issues: Vec<Issue>,
}
