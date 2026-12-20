//! Copy selected world records from a saved project. A link can point to
//! another selected record (including a forward reference) or to a specific
//! local record. Identical source and destination IDs never imply a mapping.
use crate::{
    Caller,
    Error::Invalid,
    Result, Store,
    bible::Location,
    model::{Project, Status, check_name},
    parse,
    project_copy::{Media, key},
    world::{FieldKind, FieldValue, Target, World, WorldEntry, WorldField, WorldLink},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Source {
    id: String,
    revision: i64,
    at_revision: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Plan {
    id: String,
    revision: i64,
    source_id: String,
    source_revision: i64,
    #[serde(default)]
    paged: bool,
    templates: Vec<Template>,
    entries: Vec<Entry>,
    locations: Vec<Place>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Template {
    id: String,
    target_id: String,
    name: String,
    fields: Vec<Field>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Field {
    id: String,
    target_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Entry {
    id: String,
    target_id: String,
    name: String,
    properties: Vec<String>,
    fields: Vec<String>,
    asset_ids: Vec<String>,
    links: Vec<Link>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Link {
    index: usize,
    target_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Place {
    id: String,
    target_id: String,
    name: String,
    description: bool,
    map: bool,
    asset_ids: Vec<String>,
}

// Reject arrays masquerading as positional structs at every request level.
fn rows(value: &Value, limit: usize) -> Result<&[Value]> {
    let rows = value
        .as_array()
        .ok_or(Invalid("Expected a list of selections"))?;
    if rows.len() > limit || rows.iter().any(|row| !row.is_object()) {
        return Err(Invalid("Invalid or oversized world selection"));
    }
    Ok(rows)
}

fn plan(payload: Value) -> Result<Plan> {
    for template in rows(&payload["templates"], 256)? {
        rows(&template["fields"], 64)?;
    }
    let mut remaining = 5_000;
    for entry in rows(&payload["entries"], 500)? {
        remaining -= rows(&entry["links"], remaining)?.len();
        if entry["properties"].as_array().is_none_or(|a| a.len() > 4)
            || entry["fields"].as_array().is_none_or(|a| a.len() > 64)
        {
            return Err(Invalid("Invalid world fields"));
        }
    }
    rows(&payload["locations"], 500)?;
    parse(payload)
}

fn summary(store: &Store, project: &Project, head: i64) -> Result<Value> {
    let empty = World::default();
    let world = project.world.as_ref().unwrap_or(&empty);
    let locations = project.locations.as_deref().unwrap_or_default();
    let mut media = HashSet::new();
    let mut available = world.targets(project);
    // Historical paged revisions have no live directory. Resolve linked
    // scene names against the selected revision, never today's headings.
    let titles;
    if project.scenes.is_empty() {
        let wanted = world
            .entries
            .iter()
            .flat_map(|e| &e.links)
            .filter(|link| link.kind == Target::Scene)
            .map(|link| link.target.as_str())
            .collect::<HashSet<_>>();
        if !wanted.is_empty() {
            titles = store.library_scene_titles(&project.id, project.revision, head, &wanted)?;
            for (id, name) in &titles {
                available.insert((Target::Scene, id.as_str()), name.as_str());
            }
        }
    }
    let mut seen = HashSet::new();
    let mut targets = Vec::new();
    for entry in &world.entries {
        media.extend(&entry.asset_ids);
        for link in &entry.links {
            let id = (link.kind, link.target.as_str());
            if !matches!(link.kind, Target::Entry | Target::Location) && seen.insert(id) {
                let name = available.get(&id).ok_or(crate::Error::Corrupt)?;
                targets.push(json!({"kind":link.kind,"target":link.target,"name":name}));
            }
        }
    }
    for location in locations {
        media.extend(&location.map_id);
        media.extend(location.asset_ids.iter().flatten());
    }
    let assets: Vec<_> = project
        .assets
        .iter()
        .flatten()
        .filter(|a| media.contains(&a.id))
        .collect();
    Ok(
        json!({"id":project.id,"revision":project.revision,"title":project.title,
        "world":world,"locations":locations,"assets":assets,"targets":targets}),
    )
}

fn fresh() -> String {
    Uuid::new_v4().to_string()
}

fn new_name(names: &mut HashSet<String>, name: &str) -> Result<String> {
    let name = name.trim();
    check_name(name)?;
    if !names.insert(key(name)) {
        return Err(Invalid("Choose a distinct name for each new record"));
    }
    Ok(name.to_owned())
}

fn existing<'a>(used: &mut HashSet<&'a str>, id: &'a str, name: &str) -> Result<()> {
    if !name.is_empty() || !used.insert(id) {
        return Err(Invalid(
            "Select distinct local records without renaming them",
        ));
    }
    Ok(())
}

struct Binding {
    target: String,
    options: Option<HashMap<String, String>>,
}

impl Binding {
    // Existing lists are matched by the unique display label, never by an
    // accidental ID collision or ordinal. Only selected values need a match.
    fn existing(from: &WorldField, to: &WorldField) -> Result<Self> {
        let text = |kind| matches!(kind, FieldKind::Text | FieldKind::Paragraph);
        if from.kind != to.kind && !(text(from.kind) && text(to.kind)) {
            return Err(Invalid("Incompatible world fields"));
        }
        let options = if let Some(source) = &from.options {
            let mut labels = HashMap::new();
            for option in to.options.iter().flatten() {
                labels
                    .entry(key(&option.name))
                    .and_modify(|id| *id = None)
                    .or_insert(Some(&option.id));
            }
            let mut seen = HashSet::new();
            let mut valid = HashMap::new();
            for option in source {
                let name = key(&option.name);
                if !seen.insert(name.clone()) {
                    valid.remove(&name);
                } else if let Some(Some(id)) = labels.get(&name) {
                    valid.insert(name, (option.id.clone(), (*id).clone()));
                }
            }
            Some(valid.into_values().collect())
        } else {
            None
        };
        Ok(Self {
            target: to.id.clone(),
            options,
        })
    }

    fn value(&self, source: &FieldValue) -> Result<FieldValue> {
        if let FieldValue::Text(value) = source {
            if value.trim().is_empty() {
                return Err(Invalid("Empty world field"));
            }
            if let Some(options) = &self.options {
                return options
                    .get(value)
                    .cloned()
                    .map(FieldValue::Text)
                    .ok_or(Invalid("World list value needs a unique matching option"));
            }
        }
        Ok(source.clone())
    }
}

struct Schema {
    target: String,
    fields: HashMap<String, Binding>,
}

fn templates(
    source: &World,
    local: &mut World,
    items: &[Template],
) -> Result<HashMap<String, Schema>> {
    let mut available: HashMap<_, _> = source
        .templates
        .iter()
        .map(|t| (t.id.as_str(), t))
        .collect();
    let current: HashMap<_, _> = local
        .templates
        .iter()
        .enumerate()
        .map(|(i, t)| (t.id.clone(), i))
        .collect();
    let mut names: HashSet<_> = local.templates.iter().map(|t| key(&t.name)).collect();
    let mut used = HashSet::new();
    let mut mappings = HashMap::new();
    for item in items {
        let from = available
            .remove(item.id.as_str())
            .ok_or(Invalid("Unknown or duplicate template"))?;
        let mut fields = HashMap::new();
        let target = if item.target_id.is_empty() {
            if !item.fields.is_empty() {
                return Err(Invalid("New templates copy their full schema"));
            }
            let mut template = from.clone();
            template.id = fresh();
            template.name = new_name(&mut names, &item.name)?;
            for field in &mut template.fields {
                let options = field.options.as_mut().map(|options| {
                    options
                        .iter_mut()
                        .map(|option| {
                            let old = std::mem::replace(&mut option.id, fresh());
                            (old, option.id.clone())
                        })
                        .collect()
                });
                let old = std::mem::replace(&mut field.id, fresh());
                fields.insert(
                    old,
                    Binding {
                        target: field.id.clone(),
                        options,
                    },
                );
            }
            let id = template.id.clone();
            local.templates.push(template);
            id
        } else {
            existing(&mut used, &item.target_id, &item.name)?;
            let index = current
                .get(&item.target_id)
                .ok_or(Invalid("Unknown local template"))?;
            let to = &local.templates[*index];
            let mut targets = HashSet::new();
            for field in &item.fields {
                let a = from
                    .fields
                    .iter()
                    .find(|f| f.id == field.id)
                    .ok_or(Invalid("Unknown template field"))?;
                let b = to
                    .fields
                    .iter()
                    .find(|f| f.id == field.target_id)
                    .ok_or(Invalid("Unknown local field"))?;
                if !targets.insert(&b.id) || fields.contains_key(&a.id) {
                    return Err(Invalid("Select distinct template fields"));
                }
                fields.insert(a.id.clone(), Binding::existing(a, b)?);
            }
            to.id.clone()
        };
        mappings.insert(from.id.clone(), Schema { target, fields });
    }
    Ok(mappings)
}

// Allocate all selected endpoints before following any links. The maps are
// keyed by kind as well as ID because locations and entries can share IDs.
type Mapping<'a> = HashMap<(Target, &'a str), String>;

fn endpoints(plan: &Plan) -> Result<Mapping<'_>> {
    let mut ids = HashMap::new();
    let mut used = HashSet::new();
    let entries = plan
        .entries
        .iter()
        .map(|e| (Target::Entry, e.id.as_str(), &e.target_id));
    let locations = plan
        .locations
        .iter()
        .map(|l| (Target::Location, l.id.as_str(), &l.target_id));
    for (kind, id, target) in entries.chain(locations) {
        let destination = if target.is_empty() {
            fresh()
        } else {
            if !used.insert((kind, target)) {
                return Err(Invalid("Select distinct local records"));
            }
            target.clone()
        };
        if ids.insert((kind, id), destination).is_some() {
            return Err(Invalid("Repeated world record"));
        }
    }
    Ok(ids)
}

fn locations(
    source: &[Location],
    local: &mut Vec<Location>,
    items: &[Place],
    ids: &Mapping<'_>,
    media: &mut Media<'_>,
) -> Result<()> {
    let available: HashMap<_, _> = source.iter().map(|l| (&l.id, l)).collect();
    let current: HashMap<_, _> = local
        .iter()
        .enumerate()
        .map(|(i, l)| (l.id.clone(), i))
        .collect();
    let mut names: HashSet<_> = local.iter().map(|l| key(&l.name)).collect();
    for item in items {
        let from = available.get(&item.id).ok_or(Invalid("Unknown location"))?;
        let to = if item.target_id.is_empty() {
            local.push(Location {
                id: ids[&(Target::Location, item.id.as_str())].clone(),
                name: new_name(&mut names, &item.name)?,
                description: String::new(),
                map_id: None,
                asset_ids: None,
            });
            local.last_mut().expect("new location")
        } else {
            if !item.name.is_empty() {
                return Err(Invalid("Cannot rename an existing location"));
            }
            let i = current
                .get(&item.target_id)
                .ok_or(Invalid("Unknown local location"))?;
            &mut local[*i]
        };
        if item.description {
            copy_text(&from.description, &mut to.description)?;
        }
        if item.map {
            let map = from
                .map_id
                .as_deref()
                .filter(|s| !s.is_empty())
                .ok_or(Invalid("Missing location map"))?;
            media.image(map, &mut to.map_id)?;
        }
        if !item.asset_ids.is_empty() {
            media.attach(
                from.asset_ids.as_deref().unwrap_or_default(),
                &item.asset_ids,
                to.asset_ids.get_or_insert_default(),
            )?;
        }
    }
    Ok(())
}

fn copy_text(from: &str, to: &mut String) -> Result<bool> {
    if from.trim().is_empty() {
        return Err(Invalid("Cannot copy an empty property"));
    }
    if from == to {
        return Ok(false);
    }
    from.clone_into(to);
    Ok(true)
}

fn details(
    from: &WorldEntry,
    to: &mut WorldEntry,
    item: &Entry,
    schema: &Schema,
    media: &mut Media<'_>,
) -> Result<bool> {
    let mut changed = false;
    let mut properties = HashSet::new();
    let count = to.asset_ids.len();
    media.attach(&from.asset_ids, &item.asset_ids, &mut to.asset_ids)?;
    for property in &item.properties {
        if !properties.insert(property) {
            return Err(Invalid("Repeated world property"));
        }
        changed |= match property.as_str() {
            "description" => copy_text(&from.description, &mut to.description)?,
            "aliases" => copy_text(&from.aliases, &mut to.aliases)?,
            "tags" => copy_text(&from.tags, &mut to.tags)?,
            "cover" => {
                let id = from.cover.as_deref().ok_or(Invalid("Missing cover"))?;
                let previous = to.cover.clone();
                media.cover(id, &mut to.cover, &mut to.asset_ids)?;
                previous != to.cover
            }
            _ => return Err(Invalid("Unknown world property")),
        }
    }
    let mut selected = HashSet::new();
    for id in &item.fields {
        if !selected.insert(id) {
            return Err(Invalid("Repeated world field"));
        }
        let binding = schema
            .fields
            .get(id)
            .ok_or(Invalid("Missing world field mapping"))?;
        let value = binding.value(
            from.values
                .get(id)
                .ok_or(Invalid("Missing world field value"))?,
        )?;
        if to.values.get(&binding.target) != Some(&value) {
            to.values.insert(binding.target.clone(), value);
            changed = true;
        }
    }
    Ok(changed || count != to.asset_ids.len())
}

fn links(from: &WorldEntry, to: &mut WorldEntry, items: &[Link], ids: &Mapping<'_>) -> Result<()> {
    let mut selected = HashSet::new();
    for item in items {
        if !selected.insert(item.index) {
            return Err(Invalid("Repeated world link"));
        }
        let link = from
            .links
            .get(item.index)
            .ok_or(Invalid("Unknown world link"))?;
        let target = match (
            ids.get(&(link.kind, &link.target)),
            item.target_id.is_empty(),
        ) {
            (Some(id), true) => id.clone(),
            (None, false) => item.target_id.clone(),
            _ => {
                return Err(Invalid(
                    "Choose a local target only for links outside the transfer",
                ));
            }
        };
        // The complete project validator checks target existence and kind,
        // self-links and duplicates against the combined link collection.
        to.links.push(WorldLink {
            kind: link.kind,
            target,
            label: link.label.clone(),
        });
    }
    Ok(())
}

fn entries(
    source: &World,
    local: &mut World,
    items: &[Entry],
    schemas: &HashMap<String, Schema>,
    ids: &Mapping<'_>,
    media: &mut Media<'_>,
) -> Result<()> {
    let available: HashMap<_, _> = source.entries.iter().map(|e| (&e.id, e)).collect();
    let mut names = HashMap::<_, HashSet<String>>::new();
    let mut current = HashMap::new();
    for (i, e) in local.entries.iter().enumerate() {
        current.insert(e.id.clone(), i);
        names
            .entry(e.template_id.clone())
            .or_default()
            .insert(key(&e.name));
    }
    for item in items {
        let from = available
            .get(&item.id)
            .ok_or(Invalid("Unknown world entry"))?;
        let schema = schemas
            .get(&from.template_id)
            .ok_or(Invalid("Missing template mapping"))?;
        let to = if item.target_id.is_empty() {
            let names = names.entry(schema.target.clone()).or_default();
            local.entries.push(WorldEntry {
                id: ids[&(Target::Entry, item.id.as_str())].clone(),
                template_id: schema.target.clone(),
                name: new_name(names, &item.name)?,
                description: String::new(),
                aliases: String::new(),
                tags: String::new(),
                status: Status::Draft,
                values: Default::default(),
                links: Vec::new(),
                asset_ids: Vec::new(),
                cover: None,
            });
            local.entries.last_mut().expect("new entry")
        } else {
            let i = current
                .get(&item.target_id)
                .ok_or(Invalid("Unknown local entry"))?;
            let entry = &mut local.entries[*i];
            if !item.name.is_empty() || entry.template_id != schema.target {
                return Err(Invalid(
                    "Existing entries must keep their name and use the matched template",
                ));
            }
            entry
        };
        let changed = details(from, to, item, schema, media)?;
        links(from, to, &item.links, ids)?;
        if (changed || !item.links.is_empty()) && matches!(to.status, Status::Final) {
            to.status = Status::Review;
        }
    }
    Ok(())
}

fn transfer(store: &Store, project: &mut Project, source: &Project, plan: &Plan) -> Result<Value> {
    let ids = endpoints(plan)?;
    let mut media = Media::new(store, source, project.assets.as_deref().unwrap_or_default());
    if !plan.locations.is_empty() {
        locations(
            source.locations.as_deref().unwrap_or_default(),
            project.locations.get_or_insert_default(),
            &plan.locations,
            &ids,
            &mut media,
        )?;
    }
    let mut template_ids = Vec::new();
    if !plan.templates.is_empty() || !plan.entries.is_empty() {
        let from = source
            .world
            .as_ref()
            .ok_or(Invalid("Source has no world entries or templates"))?;
        let to = project.world.get_or_insert_default();
        let schemas = templates(from, to, &plan.templates)?;
        for item in &plan.templates {
            template_ids.push(schemas[&item.id].target.clone());
        }
        entries(from, to, &plan.entries, &schemas, &ids, &mut media)?;
    }
    let added = media.finish()?;
    if !added.is_empty() {
        project.assets.get_or_insert_default().extend(added);
    }
    let entry_ids: Vec<_> = plan
        .entries
        .iter()
        .map(|e| &ids[&(Target::Entry, e.id.as_str())])
        .collect();
    let location_ids: Vec<_> = plan
        .locations
        .iter()
        .map(|l| &ids[&(Target::Location, l.id.as_str())])
        .collect();
    Ok(json!({"templateIds":template_ids,"entryIds":entry_ids,"locationIds":location_ids}))
}

impl Store {
    pub(super) fn world_copy(
        &self,
        action: &str,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        if !payload.is_object() {
            return Err(Invalid("Expected a world transfer request"));
        }
        if action == "worldCopySource" {
            if payload.get("atRevision").is_some_and(Value::is_null) {
                return Err(Invalid("Expected a revision number"));
            }
            let request: Source = parse(payload)?;
            let head = self.copy_head(&request.id, request.revision)?;
            if let Some(at) = request.at_revision {
                if !(1..=head.revision).contains(&at) {
                    return Err(Invalid("Invalid source revision"));
                }
                if at != head.revision {
                    drop(head);
                    return summary(
                        self,
                        &self.library_snapshot(&request.id, Some(at))?,
                        request.revision,
                    );
                }
            }
            return summary(self, &head, request.revision);
        }
        let plan = plan(payload)?;
        let (mut project, source) = self.copy_projects(
            &plan.id,
            plan.revision,
            &plan.source_id,
            plan.source_revision,
            plan.paged,
        )?;
        let before = project.encoded()?;
        let mut response = transfer(self, &mut project, &source, &plan)?;
        response["project"] = self.finish_copy(project, before, action, caller)?;
        Ok(response)
    }
}
