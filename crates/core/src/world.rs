//! Project-defined world records. Field values and links use stable IDs so
//! renaming templates, fields, list options or targets keeps references intact.
use crate::{
    Error::Invalid,
    Result,
    interchange::{MAX_EXPORT, check_size, csv_cell},
    model::{Project, Status, check_color, check_id, check_name},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

const MAX_ENTRIES: usize = 10_000;
const MAX_LINKS: usize = 100_000;

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct World {
    pub(super) templates: Vec<WorldTemplate>,
    pub(super) entries: Vec<WorldEntry>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct WorldTemplate {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) color: String,
    pub(super) fields: Vec<WorldField>,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum FieldKind {
    Text,
    Paragraph,
    Number,
    Switch,
    List,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct WorldField {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) kind: FieldKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) options: Option<Vec<ListOption>>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ListOption {
    pub(super) id: String,
    pub(super) name: String,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub(super) enum FieldValue {
    Text(String),
    Number(i32),
    Switch(bool),
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct WorldEntry {
    pub(super) id: String,
    pub(super) template_id: String,
    pub(super) name: String,
    pub(super) description: String,
    pub(super) aliases: String,
    pub(super) tags: String,
    pub(super) status: Status,
    pub(super) values: BTreeMap<String, FieldValue>,
    pub(super) links: Vec<WorldLink>,
    pub(super) asset_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) cover: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Target {
    Scene,
    Entry,
    Character,
    Location,
    Storyline,
    Variable,
}

impl Target {
    fn label(self) -> &'static str {
        match self {
            Self::Scene => "Scene",
            Self::Entry => "Entry",
            Self::Character => "Character",
            Self::Location => "Location",
            Self::Storyline => "Storyline",
            Self::Variable => "Variable",
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct WorldLink {
    pub(super) kind: Target,
    pub(super) target: String,
    pub(super) label: String,
}

#[derive(Default)]
struct Names<'a> {
    ids: HashSet<&'a str>,
    names: HashSet<String>,
}

impl<'a> Names<'a> {
    fn add(&mut self, id: &'a str, name: &str) -> Result<()> {
        check_id(&mut self.ids, id)?;
        unique_name(&mut self.names, name)
    }
}

fn unique_name(names: &mut HashSet<String>, name: &str) -> Result<()> {
    check_name(name)?;
    if !names.insert(name.trim().to_lowercase()) {
        return Err(Invalid("Duplicate world name"));
    }
    Ok(())
}

fn check_line(text: &str, limit: usize) -> Result<()> {
    if text.len() > limit || text.contains(char::is_control) {
        return Err(Invalid(
            "World aliases, tags and labels must be short single lines",
        ));
    }
    Ok(())
}

impl WorldField {
    fn validate(&self) -> Result<()> {
        match (self.kind, self.options.as_deref()) {
            (FieldKind::List, Some(options)) if (2..=64).contains(&options.len()) => {
                let mut names = Names::default();
                for option in options {
                    names.add(&option.id, &option.name)?;
                }
            }
            (FieldKind::List, _) => return Err(Invalid("Expected 2 to 64 world list options")),
            (_, Some(_)) => return Err(Invalid("Only lists accept world field options")),
            (_, None) => {}
        }
        Ok(())
    }

    pub(super) fn option_name(&self, id: &str) -> Option<&str> {
        self.options
            .as_ref()?
            .iter()
            .find(|option| option.id == id)
            .map(|option| option.name.as_str())
    }

    fn accepts(&self, value: &FieldValue) -> bool {
        match (self.kind, value) {
            (FieldKind::Text | FieldKind::Paragraph, FieldValue::Text(_))
            | (FieldKind::Switch, FieldValue::Switch(_)) => true,
            (FieldKind::Number, FieldValue::Number(n)) => {
                (-1_000_000_000..=1_000_000_000).contains(n)
            }
            (FieldKind::List, FieldValue::Text(option)) => self.option_name(option).is_some(),
            _ => false,
        }
    }
}

type Targets<'a> = HashMap<(Target, &'a str), &'a str>;

impl World {
    // Index every target before following links. Forward references and cycles
    // between different entries are valid and require no recursive traversal.
    pub(super) fn targets<'a>(&'a self, project: &'a Project) -> Targets<'a> {
        let mut targets = HashMap::new();
        for scene in &project.scenes {
            targets.insert((Target::Scene, scene.id.as_str()), scene.title.as_str());
        }
        for entry in &self.entries {
            targets.insert((Target::Entry, entry.id.as_str()), entry.name.as_str());
        }
        for character in &project.characters {
            targets.insert(
                (Target::Character, character.id.as_str()),
                character.name.as_str(),
            );
        }
        for location in project.locations.as_deref().unwrap_or_default() {
            targets.insert(
                (Target::Location, location.id.as_str()),
                location.name.as_str(),
            );
        }
        for story in project.storylines.as_deref().unwrap_or_default() {
            targets.insert((Target::Storyline, story.id.as_str()), story.title.as_str());
        }
        for variable in project.variables.as_deref().unwrap_or_default() {
            targets.insert(
                (Target::Variable, variable.id.as_str()),
                variable.name.as_str(),
            );
        }
        targets
    }

    pub(super) fn validate(&self, project: &Project) -> Result<()> {
        self.validate_links(project, None)
    }

    pub(crate) fn validate_links(
        &self,
        project: &Project,
        scenes: Option<&HashMap<String, usize>>,
    ) -> Result<()> {
        if self.templates.len() > 256 || self.entries.len() > MAX_ENTRIES {
            return Err(Invalid("Too many world templates or entries"));
        }
        if self
            .entries
            .iter()
            .map(|entry| entry.links.len())
            .sum::<usize>()
            > MAX_LINKS
        {
            return Err(Invalid("Too many world links"));
        }
        let mut templates = Names::default();
        let mut fields = HashMap::new();
        for template in &self.templates {
            templates.add(&template.id, &template.name)?;
            check_color(&template.color)?;
            if template.fields.len() > 64 {
                return Err(Invalid("Too many world fields"));
            }
            let mut field_names = Names::default();
            for field in &template.fields {
                field_names.add(&field.id, &field.name)?;
                field.validate()?;
                fields.insert((template.id.as_str(), field.id.as_str()), field);
            }
        }
        let targets = self.targets(project);
        let assets: HashMap<_, _> = project
            .assets
            .as_deref()
            .unwrap_or_default()
            .iter()
            .map(|asset| (asset.id.as_str(), asset))
            .collect();
        let mut ids = HashSet::new();
        let mut names = HashMap::new();
        for entry in &self.entries {
            check_id(&mut ids, &entry.id)?;
            let template = entry.template_id.as_str();
            if !templates.ids.contains(template) {
                return Err(Invalid("Unknown world template"));
            }
            unique_name(names.entry(template).or_default(), &entry.name)?;
            check_line(&entry.aliases, 1024)?;
            check_line(&entry.tags, 4096)?;
            for (id, value) in &entry.values {
                let field = fields
                    .get(&(template, id.as_str()))
                    .ok_or(Invalid("Unknown world field"))?;
                if !field.accepts(value) {
                    return Err(Invalid("Invalid world field value"));
                }
            }
            let mut seen = HashSet::new();
            for link in &entry.links {
                check_line(&link.label, 1024)?;
                let key = (link.kind, link.target.as_str());
                if link.kind == Target::Entry && link.target == entry.id {
                    return Err(Invalid("A world entry cannot link to itself"));
                }
                let present = if let (Target::Scene, Some(positions)) = (link.kind, scenes) {
                    positions.contains_key(link.target.as_str())
                } else {
                    targets.contains_key(&key)
                };
                if !present || !seen.insert(key) {
                    return Err(Invalid("Unknown or duplicate world link"));
                }
            }
            let mut attached = HashSet::new();
            for id in &entry.asset_ids {
                if !assets.contains_key(id.as_str()) || !attached.insert(id.as_str()) {
                    return Err(Invalid("Unknown or duplicate world asset"));
                }
            }
            if let Some(id) = entry.cover.as_deref()
                && (!attached.contains(id) || !assets[id].mime.starts_with("image/"))
            {
                return Err(Invalid("World cover must be an attached image"));
            }
        }
        Ok(())
    }

    fn select(&self, ids: Option<&[String]>) -> Result<Vec<&WorldEntry>> {
        let Some(ids) = ids else {
            return Ok(self.entries.iter().collect());
        };
        if ids.len() > self.entries.len() {
            return Err(Invalid("Too many selected world entries"));
        }
        let mut entries: HashMap<_, _> = self.entries.iter().map(|e| (e.id.as_str(), e)).collect();
        ids.iter()
            .map(|id| {
                entries
                    .remove(id.as_str())
                    .ok_or(Invalid("Unknown or duplicate selected world entry"))
            })
            .collect()
    }
}

const HEADER: &str = "entry_id,template_id,template,name,status,aliases,tags,description,links,asset_ids,assets,cover_id,cover";

fn cell(out: &mut String, parts: impl IntoIterator<Item = impl AsRef<str>>) -> Result<()> {
    out.push(',');
    csv_cell(out, parts)
}

fn heading(name: &str) -> String {
    name.replace('\\', "\\\\").replace('/', "\\/")
}

pub(super) fn csv(project: &Project, ids: Option<&[String]>) -> Result<String> {
    csv_with_titles(project, ids, &HashMap::new())
}

pub(crate) fn csv_with_titles(
    project: &Project,
    ids: Option<&[String]>,
    scenes: &HashMap<String, String>,
) -> Result<String> {
    let mut out = format!("\u{feff}{HEADER}");
    let Some(world) = &project.world else {
        if ids.is_some_and(|ids| !ids.is_empty()) {
            return Err(Invalid("Unknown selected world entry"));
        }
        out.push_str("\r\n");
        return Ok(out);
    };
    let rows = world.select(ids)?;
    let selected: HashSet<_> = rows.iter().map(|row| row.template_id.as_str()).collect();
    let mut layout = HashMap::new();
    let mut columns = 0;
    for template in &world.templates {
        if selected.contains(template.id.as_str()) {
            layout.insert(template.id.as_str(), (template, columns));
            columns += template.fields.len();
        }
    }
    // An empty quoted cell still costs three bytes. Reject impossible sheets
    // before allocating rows, then stream a single run of blanks per side.
    if (columns + HEADER.split(',').count()) * 3 * rows.len() > MAX_EXPORT {
        return Err(Invalid("World CSV is too wide for the selected rows"));
    }
    for template in &world.templates {
        if selected.contains(template.id.as_str()) {
            for field in &template.fields {
                cell(
                    &mut out,
                    [format!(
                        "{} / {}",
                        heading(&template.name),
                        heading(&field.name)
                    )],
                )?;
            }
        }
    }
    out.push_str("\r\n");
    let blank = ",\"\"".repeat(columns);
    let mut targets = world.targets(project);
    for (id, title) in scenes {
        targets.insert((Target::Scene, id.as_str()), title.as_str());
    }
    let assets: HashMap<_, _> = project
        .assets
        .as_deref()
        .unwrap_or_default()
        .iter()
        .map(|asset| (asset.id.as_str(), asset.name.as_str()))
        .collect();
    for entry in rows {
        let (template, offset) = layout[entry.template_id.as_str()];
        csv_cell(&mut out, [&entry.id])?;
        for value in [
            template.id.as_str(),
            &template.name,
            &entry.name,
            entry.status.label(),
            &entry.aliases,
            &entry.tags,
            &entry.description,
        ] {
            cell(&mut out, [value])?;
        }
        cell(
            &mut out,
            entry.links.iter().map(|link| {
                let name = targets[&(link.kind, link.target.as_str())];
                let separator = if link.label.is_empty() { "" } else { " — " };
                format!(
                    "{} · {name} [{}]{separator}{}",
                    link.kind.label(),
                    link.target,
                    link.label
                )
            }),
        )?;
        cell(&mut out, &entry.asset_ids)?;
        cell(
            &mut out,
            entry.asset_ids.iter().map(|id| assets[id.as_str()]),
        )?;
        let cover = entry.cover.as_deref().unwrap_or_default();
        cell(&mut out, [cover])?;
        cell(&mut out, [assets.get(cover).copied().unwrap_or_default()])?;
        out.push_str(&blank[..offset * 3]);
        for field in &template.fields {
            match entry.values.get(&field.id) {
                None => cell(&mut out, [""])?,
                Some(FieldValue::Number(value)) => cell(&mut out, [value.to_string()])?,
                Some(FieldValue::Switch(value)) => cell(&mut out, [value.to_string()])?,
                Some(FieldValue::Text(value)) => {
                    cell(&mut out, [field.option_name(value).unwrap_or(value)])?
                }
            }
        }
        out.push_str(&blank[(offset + template.fields.len()) * 3..]);
        out.push_str("\r\n");
        check_size(&out)?;
    }
    Ok(out)
}
