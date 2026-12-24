//! Small, portable blueprints for a new script. Scene references are positions
//! in the depth-first outline. Nothing refers back to a source workspace.
pub(super) mod library;

use crate::{
    Budget,
    Error::{Corrupt, Invalid},
    Result,
    bible::Storyline,
    card_order::legacy_outline,
    model::{
        Block, Choice, GroupKind, Kind, MAX_BYTES, MAX_GROUP_DEPTH, MAX_GROUPS, MAX_SCENES,
        OutlineItem, Project, Scene, Status, check_name, check_outline,
    },
    production,
    world::{self, World},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

const FORMAT: &str = "plotema-template-1";
const LIMIT: usize = 2 * 1024 * 1024;
const MAX_LINKS: usize = 20_000;
const MAX_STORIES: usize = 2_000;
const MAX_MEMBERSHIPS: usize = 50_000;
const INVALID: &str = "Invalid project template";
const TOO_LARGE: &str = "Project template exceeds 2 MiB";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Template {
    format: String,
    pub(crate) name: String,
    pub(crate) description: String,
    outline: Vec<Node>,
    start: usize,
    links: Vec<Link>,
    storylines: Vec<Story>,
    line_fields: Vec<Field<production::Kind>>,
    world_templates: Vec<Schema>,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "type", deny_unknown_fields, rename_all = "lowercase")]
enum Node {
    Group {
        title: String,
        kind: GroupKind,
        children: Vec<Node>,
    },
    Scene {
        title: String,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Link {
    from: usize,
    to: usize,
    label: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Story {
    title: String,
    color: String,
    scenes: Vec<usize>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Field<K> {
    name: String,
    kind: K,
    #[serde(skip_serializing_if = "Option::is_none")]
    options: Option<Vec<String>>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Schema {
    name: String,
    color: String,
    fields: Vec<Field<world::FieldKind>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Options {
    name: String,
    description: String,
    outline: bool,
    names: bool,
    links: bool,
    labels: bool,
    storylines: bool,
    line_fields: bool,
    world_templates: bool,
    scene_label: String,
    group_label: String,
    choice_label: String,
}

fn check_depth(nodes: &Value, depth: usize) -> Result<()> {
    for node in nodes.as_array().ok_or(Invalid(INVALID))? {
        if let Some(children) = node.get("children") {
            if depth >= MAX_GROUP_DEPTH {
                return Err(Invalid("Template exceeds 12 nested groups"));
            }
            check_depth(children, depth + 1)?;
        }
    }
    Ok(())
}

// Check nesting before decoding the recursive enum. Comparing the wire shape
// excludes positional structs, explicit nulls and object-shaped unit enums.
fn read(value: Value, original: Option<&str>) -> Result<Template> {
    serde_json::to_writer(Budget(LIMIT), &value).map_err(|_| Invalid(TOO_LARGE))?;
    if value["format"] != FORMAT {
        return Err(Invalid("Unsupported project template format"));
    }
    check_depth(&value["outline"], 0)?;
    let template: Template = match original {
        // Decode the original stream here to catch duplicate object keys.
        Some(text) => serde_json::from_str(text),
        None => serde_json::from_value(value.clone()),
    }
    .map_err(|_| Invalid(INVALID))?;
    if serde_json::to_value(&template).map_err(|_| Invalid(INVALID))? != value {
        return Err(Invalid(INVALID));
    }
    Ok(template)
}

pub(crate) fn decode(value: Value) -> Result<Template> {
    read(value, None)
}

pub(crate) fn import(text: &str) -> Result<Template> {
    if text.len() > LIMIT {
        return Err(Invalid(TOO_LARGE));
    }
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let template = read(
        serde_json::from_str(text).map_err(|_| Invalid(INVALID))?,
        Some(text),
    )?;
    validate(&template)?;
    Ok(template)
}

fn name(label: &str, max: usize) -> Result<()> {
    if label.len() > max || label != label.trim() || label.contains(['\u{2028}', '\u{2029}']) {
        return Err(Invalid("Invalid template name or label"));
    }
    check_name(label)
}

fn valid_text(text: &str, max_bytes: usize) -> bool {
    text.len() <= max_bytes
        && !text.contains(|c: char| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
}

fn metadata(title: &str, description: &str) -> Result<()> {
    name(title, 120)?;
    if !valid_text(description, 4096) {
        return Err(Invalid("Invalid template description"));
    }
    Ok(())
}

fn id() -> String {
    Uuid::new_v4().to_string()
}

fn materialize(
    nodes: &[Node],
    scenes: &mut Vec<Scene>,
    groups: &mut usize,
    section: Option<&str>,
) -> Result<Vec<OutlineItem>> {
    let mut outline = Vec::new();
    for node in nodes {
        match node {
            Node::Group {
                title,
                kind,
                children,
            } => {
                *groups += 1;
                if *groups > MAX_GROUPS {
                    return Err(Invalid("Too many template groups"));
                }
                check_name(title)?;
                outline.push(OutlineItem::Group {
                    id: id(),
                    kind: *kind,
                    title: title.clone(),
                    summary: String::new(),
                    children: materialize(children, scenes, groups, Some(title))?,
                });
            }
            Node::Scene { title } => {
                if scenes.len() == MAX_SCENES {
                    return Err(Invalid("Too many template scenes"));
                }
                check_name(title)?;
                let scene_id = id();
                outline.push(OutlineItem::Scene {
                    id: scene_id.clone(),
                });
                scenes.push(Scene {
                    id: scene_id,
                    title: title.clone(),
                    section: section.map(str::to_owned),
                    production_number: None,
                    omitted: false,
                    page_break_before: false,
                    heading: String::new(),
                    synopsis: String::new(),
                    notes: String::new(),
                    status: Status::Draft,
                    blocks: vec![Block {
                        id: id(),
                        kind: Kind::Action,
                        speaker: String::new(),
                        text: String::new(),
                        emphasis: vec![],
                        page_break_before: false,
                        cue_extension: None,
                        dual_with: None,
                        timing: None,
                        meta: None,
                    }],
                    choices: vec![],
                    shots: vec![],
                    storyline_ids: None,
                    cast_ids: None,
                    location_id: None,
                    floor_id: None,
                    asset_ids: None,
                    pin: None,
                });
            }
        }
    }
    Ok(outline)
}

fn check_fields<K>(fields: &[Field<K>], max: usize, options_left: &mut usize) -> Result<()> {
    if fields.len() > max {
        return Err(Invalid("Too many template fields"));
    }
    for field in fields {
        if let Some(options) = &field.options {
            if !(2..=64).contains(&options.len()) {
                return Err(Invalid("Lists require 2 to 64 options"));
            }
            // Every option acquires a UUID. A compact list of short labels
            // can otherwise expand well past the maximum project size.
            *options_left = options_left
                .checked_sub(options.len())
                .ok_or(Invalid("Template creates too many options for a project"))?;
        }
    }
    Ok(())
}

fn put_schemas(template: &Template, project: &mut Project) -> Result<()> {
    if template.world_templates.len() > 256 {
        return Err(Invalid("Too many world templates"));
    }
    let mut options_left = MAX_BYTES / 36;
    check_fields(
        &template.line_fields,
        production::MAX_FIELDS,
        &mut options_left,
    )?;
    for schema in &template.world_templates {
        check_fields(&schema.fields, 64, &mut options_left)?;
    }
    if !template.line_fields.is_empty() {
        project.line_fields = Some(
            template
                .line_fields
                .iter()
                .map(|f| production::Field {
                    id: id(),
                    name: f.name.clone(),
                    kind: f.kind,
                    options: f.options.as_ref().map(|list| {
                        list.iter()
                            .map(|name| production::OptionItem {
                                id: id(),
                                name: name.clone(),
                            })
                            .collect()
                    }),
                })
                .collect(),
        );
    }
    if !template.world_templates.is_empty() {
        project.world = Some(World {
            templates: template
                .world_templates
                .iter()
                .map(|t| world::WorldTemplate {
                    id: id(),
                    name: t.name.clone(),
                    color: t.color.clone(),
                    fields: t
                        .fields
                        .iter()
                        .map(|f| world::WorldField {
                            id: id(),
                            name: f.name.clone(),
                            kind: f.kind,
                            options: f.options.as_ref().map(|list| {
                                list.iter()
                                    .map(|name| world::ListOption {
                                        id: id(),
                                        name: name.clone(),
                                    })
                                    .collect()
                            }),
                        })
                        .collect(),
                })
                .collect(),
            entries: vec![],
        });
    }
    Ok(())
}

fn instantiate(template: &Template, title: String) -> Result<Project> {
    check_name(&title)?;
    metadata(&template.name, &template.description)?;
    if template.links.len() > MAX_LINKS || template.storylines.len() > MAX_STORIES {
        return Err(Invalid("Too many template choices or storylines"));
    }
    serde_json::to_writer(Budget(LIMIT), template).map_err(|_| Invalid(TOO_LARGE))?;
    // The same minimal project as the editor's blank document. Keep optional
    // extensions absent unless the author explicitly supplied their structure.
    let mut project: Project = crate::parse(json!({
        "id":id(), "title":title, "revision":0, "updatedAt":0, "characters":[], "scenes":[]
    }))?;
    let scenes = &mut project.scenes;
    let mut groups = 0;
    let outline = materialize(&template.outline, scenes, &mut groups, None)?;
    let first = scenes
        .get(template.start)
        .ok_or(Invalid("Invalid start scene"))?;
    if scenes.len() > 1 || groups > 0 {
        project.start_scene_id = Some(first.id.clone());
    }
    if groups > 0 {
        project.outline = Some(outline);
    }
    for link in &template.links {
        if !valid_text(&link.label, 65_536) {
            return Err(Invalid("Invalid template choice label"));
        }
        let target = scenes
            .get(link.to)
            .ok_or(Invalid("Invalid choice destination"))?
            .id
            .clone();
        let scene = scenes
            .get_mut(link.from)
            .ok_or(Invalid("Invalid choice source"))?;
        scene.choices.push(Choice {
            id: id(),
            label: link.label.clone(),
            target,
            condition: String::new(),
            effect: String::new(),
            once: false,
            prior: None,
            logic: None,
            translations: None,
        });
    }
    let mut remaining = MAX_MEMBERSHIPS;
    for story in &template.storylines {
        remaining = remaining
            .checked_sub(story.scenes.len())
            .ok_or(Invalid("Too many template memberships"))?;
        let story_id = id();
        let mut assigned = HashSet::new();
        for &index in &story.scenes {
            if !assigned.insert(index) {
                return Err(Invalid("Repeated scene in a storyline"));
            }
            let scene = scenes
                .get_mut(index)
                .ok_or(Invalid("Unknown storyline scene"))?;
            scene
                .storyline_ids
                .get_or_insert_default()
                .push(story_id.clone());
        }
        project.storylines.get_or_insert_default().push(Storyline {
            id: story_id,
            title: story.title.clone(),
            color: story.color.clone(),
            summary: String::new(),
            status: Status::Draft,
            beats: vec![],
        });
    }
    put_schemas(template, &mut project)?;
    serde_json::to_writer(Budget(MAX_BYTES), &project)
        .map_err(|_| Invalid("Template creates a project larger than 8 MiB"))?;
    project.validate()?;
    Ok(project)
}

pub(crate) fn validate(template: &Template) -> Result<()> {
    instantiate(template, "X".into()).map(drop)
}

pub(crate) fn build(template: Template, title: String) -> Result<Project> {
    instantiate(&template, title)
}

// Resolve scene titles by depth-first position. Saved outlines are validated to
// match script order, including empty groups and repeated legacy sections.
fn nodes(
    items: &[OutlineItem],
    project: &Project,
    opts: &Options,
    scene: &mut usize,
    group: &mut usize,
) -> Vec<Node> {
    items
        .iter()
        .map(|item| match item {
            OutlineItem::Scene { .. } => {
                let index = *scene;
                *scene += 1;
                Node::Scene {
                    title: if opts.names {
                        project.scenes[index].title.clone()
                    } else {
                        format!("{} {}", opts.scene_label, *scene)
                    },
                }
            }
            OutlineItem::Group {
                title,
                kind,
                children,
                ..
            } => {
                *group += 1;
                Node::Group {
                    title: if opts.names {
                        title.clone()
                    } else {
                        format!("{} {}", opts.group_label, *group)
                    },
                    kind: *kind,
                    children: nodes(children, project, opts, scene, group),
                }
            }
        })
        .collect()
}

fn stories(project: &Project, outline: bool) -> Result<Vec<Story>> {
    let source = project.storylines.as_deref().unwrap_or_default();
    if source.len() > MAX_STORIES {
        return Err(Invalid("Too many template storylines"));
    }
    let mut result: Vec<_> = source
        .iter()
        .map(|s| Story {
            title: s.title.clone(),
            color: s.color.clone(),
            scenes: vec![],
        })
        .collect();
    if outline {
        let index: HashMap<_, _> = source.iter().enumerate().map(|(i, s)| (&s.id, i)).collect();
        let mut remaining = MAX_MEMBERSHIPS;
        for (i, scene) in project.scenes.iter().enumerate() {
            for id in scene.storyline_ids.iter().flatten() {
                remaining = remaining
                    .checked_sub(1)
                    .ok_or(Invalid("Too many template memberships"))?;
                result[*index.get(id).ok_or(Corrupt)?].scenes.push(i);
            }
        }
    }
    Ok(result)
}

pub(crate) fn extract(project: &Project, opts: Options) -> Result<Template> {
    metadata(&opts.name, &opts.description)?;
    for prefix in [&opts.scene_label, &opts.group_label, &opts.choice_label] {
        name(prefix, 96)?;
    }
    let mut links = vec![];
    let (outline, start) = if opts.outline {
        let index: HashMap<_, _> = project
            .scenes
            .iter()
            .enumerate()
            .map(|(i, s)| (&s.id, i))
            .collect();
        if index.is_empty() || index.len() != project.scenes.len() {
            return Err(Corrupt);
        }
        if opts.links {
            for (from, scene) in project.scenes.iter().enumerate() {
                for (i, choice) in scene.choices.iter().enumerate() {
                    if links.len() >= MAX_LINKS {
                        return Err(Invalid("Too many template choices"));
                    }
                    links.push(Link {
                        from,
                        to: *index.get(&choice.target).ok_or(Corrupt)?,
                        label: if opts.labels {
                            choice.label.clone()
                        } else {
                            format!("{} {}", opts.choice_label, i + 1)
                        },
                    });
                }
            }
        }
        let legacy;
        let items = match &project.outline {
            Some(items) => {
                let mut scenes = project.scenes.iter().map(|s| s.id.as_str());
                check_outline(items, 0, &mut HashSet::new(), &mut scenes).map_err(|_| Corrupt)?;
                if scenes.next().is_some() {
                    return Err(Corrupt);
                }
                items
            }
            None => {
                legacy = legacy_outline(&project.scenes);
                &legacy
            }
        };
        let start = match &project.start_scene_id {
            Some(id) => *index.get(id).ok_or(Corrupt)?,
            None => 0,
        };
        (nodes(items, project, &opts, &mut 0, &mut 0), start)
    } else {
        (
            vec![Node::Scene {
                title: format!("{} 1", opts.scene_label),
            }],
            0,
        )
    };
    let mut template = Template {
        format: FORMAT.into(),
        name: opts.name,
        description: opts.description,
        outline,
        start,
        links,
        storylines: vec![],
        line_fields: vec![],
        world_templates: vec![],
    };
    if opts.storylines {
        template.storylines = stories(project, opts.outline)?;
    }
    if opts.line_fields {
        for f in project.line_fields.iter().flatten() {
            template.line_fields.push(Field {
                name: f.name.clone(),
                kind: f.kind,
                options: f
                    .options
                    .as_ref()
                    .map(|list| list.iter().map(|o| o.name.clone()).collect()),
            });
        }
    }
    if opts.world_templates
        && let Some(world) = &project.world
    {
        for t in &world.templates {
            template.world_templates.push(Schema {
                name: t.name.clone(),
                color: t.color.clone(),
                fields: t
                    .fields
                    .iter()
                    .map(|f| Field {
                        name: f.name.clone(),
                        kind: f.kind,
                        options: f
                            .options
                            .as_ref()
                            .map(|list| list.iter().map(|o| o.name.clone()).collect()),
                    })
                    .collect(),
            });
        }
    }
    validate(&template)?;
    Ok(template)
}
