//! Bounded projections for browsing the cast. Keep full biographies and
//! production notes out of list, relationship and media lookup responses.
use super::{PAGE, SceneRequest, speakers};
use crate::{
    Error::{Invalid, NotFound},
    Result, Store,
    assets::Asset,
    model::{Character, Project, Scene},
    parse,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Roster {
    id: String,
    revision: i64,
    view: Option<View>,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum View {
    Cues {
        scene: Place,
        #[serde(default)]
        include: Vec<String>,
    },
    Speakers {
        #[serde(default)]
        query: String,
        #[serde(default)]
        offset: usize,
        #[serde(default)]
        priority: Vec<String>,
    },
    Profile {
        character_id: Option<String>,
    },
    Links {
        character_id: String,
        offset: usize,
    },
    Create,
    Name {
        name: String,
        character_id: Option<String>,
    },
    Page {
        #[serde(default)]
        query: String,
        #[serde(default)]
        offset: usize,
        #[serde(default)]
        filter: Filter,
        scene: Option<Place>,
    },
    Files {
        #[serde(default)]
        query: String,
        #[serde(default)]
        offset: usize,
        #[serde(default)]
        exclude: Vec<String>,
        #[serde(default)]
        images_only: bool,
    },
    File {
        hash: String,
    },
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Filter {
    #[default]
    All,
    Scene,
    NoActor,
    NoPortrait,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Place {
    scene_id: String,
    position: usize,
}

fn fold(text: &str) -> String {
    text.trim()
        .nfkd()
        .filter(|&c| !is_combining_mark(c))
        .collect::<String>()
        .to_lowercase()
}

pub(super) struct Search(Vec<String>);

impl Search {
    pub(super) fn new(query: &str, offset: usize) -> Result<Self> {
        if query.chars().count() > 160 || !offset.is_multiple_of(PAGE) {
            return Err(Invalid("Invalid cast page or filter"));
        }
        Ok(Self(
            fold(query).split_whitespace().map(str::to_owned).collect(),
        ))
    }

    pub(super) fn matches_title(&self, id: &str, title: &str) -> bool {
        if self.0.is_empty() {
            return true;
        }
        let text = fold(&format!("{id} {title}"));
        self.0.iter().all(|term| text.contains(term))
    }

    pub(super) fn matches(&self, person: &Character) -> bool {
        if self.0.is_empty() {
            return true;
        }
        let profile = person.profile.as_ref();
        let terms = [
            Some(person.name.as_str()),
            Some(person.id.as_str()),
            profile.and_then(|p| p.aliases.as_deref()),
            profile.and_then(|p| p.role.as_deref()),
            profile.and_then(|p| p.actor.as_deref()),
            profile.and_then(|p| p.occupation.as_deref()),
        ];
        let text = fold(&terms.into_iter().flatten().collect::<Vec<_>>().join(" "));
        self.0.iter().all(|term| text.contains(term))
    }
}

fn duplicate(project: &Project, name: &str, exclude: Option<&str>) -> bool {
    let name = fold(name);
    !name.is_empty()
        && project
            .characters
            .iter()
            .any(|c| Some(c.id.as_str()) != exclude && fold(&c.name) == name)
}

pub(super) fn portrait(person: &Character) -> Option<&str> {
    person
        .profile
        .as_ref()?
        .portrait
        .as_deref()
        .filter(|s| !s.is_empty())
}

pub(super) fn brief(asset: &Asset) -> Value {
    json!({"id":asset.id,"name":asset.name,"mime":asset.mime,"bytes":asset.bytes,
        "hash":asset.hash,"description":""})
}

pub(super) fn sheet(project: &Project, index: Option<usize>) -> Value {
    let person = index.map(|i| &project.characters[i]);
    let links: HashSet<_> = person
        .and_then(|c| c.profile.as_ref())
        .and_then(|p| p.asset_ids.as_deref())
        .into_iter()
        .flatten()
        .map(String::as_str)
        .chain(person.and_then(portrait))
        .collect();
    let files: Vec<_> = project
        .assets
        .iter()
        .flatten()
        .filter(|a| links.contains(a.id.as_str()))
        .map(brief)
        .collect();
    json!({"id":project.id,"revision":project.revision,"updatedAt":project.updated_at,"title":project.title,
        "total":project.characters.len(),"fileCount":project.assets.as_ref().map_or(0,Vec::len),
        "character":person,"assets":files,"pageSize":PAGE,"offset":index.unwrap_or_default()/PAGE*PAGE,
        "duplicate":person.is_some_and(|c|duplicate(project,&c.name,Some(&c.id)))})
}

fn character_links(project: &Project, id: &str, offset: usize) -> Result<Value> {
    const STEP: usize = 6;
    if !project.characters.iter().any(|person| person.id == id) {
        return Err(NotFound);
    }
    if !offset.is_multiple_of(STEP) {
        return Err(Invalid("Invalid character link offset"));
    }
    let mut total = 0;
    let mut rows = Vec::new();
    let mut count = 0;
    if let Some(world) = &project.world {
        count = world.entries.len();
        for entry in &world.entries {
            let Some(link) = entry
                .links
                .iter()
                .find(|edge| edge.kind == crate::world::Target::Character && edge.target == id)
            else {
                continue;
            };
            if total >= offset && rows.len() < STEP {
                let template = world
                    .templates
                    .iter()
                    .find(|t| t.id == entry.template_id)
                    .map(|t| t.name.as_str())
                    .unwrap_or_default();
                rows.push(
                    json!({"id":entry.id,"name":entry.name,"template":template,"label":link.label}),
                );
            }
            total += 1;
        }
    }
    if offset != 0 && offset >= total {
        return Err(Invalid("Invalid character link offset"));
    }
    let mut goals = project
        .objectives
        .iter()
        .flatten()
        .filter(|objective| objective.character_id.as_deref() == Some(id));
    let objective = goals
        .next()
        .map(|first| json!({"id":first.id,"count":1+goals.count()}));
    Ok(json!({
        "rows":rows,"offset":offset,"total":total,"pageSize":STEP,"entries":count,
        "chronology":crate::chronology::paged::character_link(project,id),
        "objective":objective
    }))
}

fn present(scene: &Scene) -> HashSet<String> {
    let mut people: HashSet<_> = scene.cast_ids.iter().flatten().cloned().collect();
    for block in &scene.blocks {
        if !block.speaker.is_empty() {
            people.insert(block.speaker.clone());
        }
        if let Some(listener) = block.meta.as_ref().and_then(|m| m.listener.as_ref()) {
            people.insert(listener.clone());
        }
    }
    people
}

fn actor(c: &Character) -> bool {
    c.profile
        .as_ref()
        .and_then(|p| p.actor.as_ref())
        .is_some_and(|name| !name.trim().is_empty())
}

pub(super) fn subtitle(c: &Character) -> String {
    c.profile
        .as_ref()
        .and_then(|p| {
            [&p.role, &p.occupation, &p.aliases, &p.actor]
                .into_iter()
                .flatten()
                .map(|s| s.trim())
                .find(|s| !s.is_empty())
        })
        .unwrap_or_default()
        .chars()
        .take(96)
        .collect()
}

fn page<T>(revision: i64, matches: Vec<&T>, start: usize, row: impl Fn(&T) -> Value) -> Value {
    // A save can remove the last matching row from a filtered page.
    let offset = start.min(matches.len().saturating_sub(1) / PAGE * PAGE);
    let rows: Vec<_> = matches
        .iter()
        .skip(offset)
        .take(PAGE)
        .map(|item| row(item))
        .collect();
    json!({"revision":revision,"pageSize":PAGE,"offset":offset,"matches":matches.len(),"rows":rows})
}

impl Store {
    pub(crate) fn script_characters(&self, payload: Value) -> Result<Value> {
        let Roster { id, revision, view } = parse(payload)?;
        // Script readers can filter dialogue in either storage format.
        // Character profiles and production files remain paged-editor views.
        if let Some(View::Speakers {
            query,
            offset,
            priority,
        }) = &view
        {
            crate::model::valid_id(&id)?;
            let (head, blob) = self.revision_bytes(&id, None, true)?;
            if head != revision {
                return Err(crate::Error::Conflict);
            }
            let directory = self.read_directory(&id, revision, &blob)?;
            return self.with_directory_header(&id, revision, &directory, |project| {
                speakers::page(project, query, *offset, priority)
            });
        }
        let (_, _, project) = self.read_script_metadata(&id, revision)?;
        let files = project.assets.as_deref().unwrap_or_default();
        match view {
            None => Ok(
                json!({"id":id,"title":project.title,"revision":revision,"updatedAt":project.updated_at,
                "characters":project.characters,"assets":files}),
            ),
            Some(View::Cues { scene, include }) => {
                let mut ids = self.at_scene(
                    SceneRequest {
                        id,
                        revision,
                        scene_id: scene.scene_id,
                        position: scene.position,
                    },
                    |s, _| present(s),
                )?;
                for key in include {
                    crate::model::valid_id(&key)?;
                    ids.insert(key);
                }
                // speakerAfter needs at most two fallback IDs in project order.
                let rows: Vec<_> = project
                    .characters
                    .iter()
                    .enumerate()
                    .filter(|(i, c)| *i < 2 || ids.contains(&c.id))
                    .map(|(_, c)| json!({"id":c.id, "name":c.name, "color":c.color}))
                    .collect();
                Ok(Value::Array(rows))
            }
            Some(View::Speakers { .. }) => unreachable!(),
            Some(View::Create) => Ok(sheet(&project, None)),
            Some(View::Links {
                character_id,
                offset,
            }) => character_links(&project, &character_id, offset),
            Some(View::Profile { character_id }) => {
                let index = match character_id {
                    Some(key) => Some(
                        project
                            .characters
                            .iter()
                            .position(|c| c.id == key)
                            .ok_or(NotFound)?,
                    ),
                    None => (!project.characters.is_empty()).then_some(0),
                };
                Ok(sheet(&project, index))
            }
            Some(View::Name { name, character_id }) => {
                if name.len() > 1024 {
                    return Err(Invalid("Character name exceeds 1024 bytes"));
                }
                Ok(
                    json!({"revision":revision,"duplicate":duplicate(&project,&name,character_id.as_deref())}),
                )
            }
            Some(View::Page {
                query,
                offset,
                filter,
                scene,
            }) => {
                let search = Search::new(&query, offset)?;
                let here = match (&filter, scene) {
                    (Filter::Scene, Some(place)) => self.at_scene(
                        SceneRequest {
                            id,
                            revision,
                            scene_id: place.scene_id,
                            position: place.position,
                        },
                        |s, _| present(s),
                    )?,
                    (Filter::Scene, None) | (_, Some(_)) => {
                        return Err(Invalid("Expected a scene only for the scene filter"));
                    }
                    _ => HashSet::new(),
                };
                let people = project
                    .characters
                    .iter()
                    .filter(|c| match filter {
                        Filter::All => true,
                        Filter::Scene => here.contains(&c.id),
                        Filter::NoActor => !actor(c),
                        Filter::NoPortrait => portrait(c).is_none(),
                    })
                    .filter(|c| search.matches(c))
                    .collect();
                Ok(page(revision, people, offset, |c| {
                    json!({"id":c.id,"name":c.name,"color":c.color,
                    "detail":subtitle(c),"hasActor":actor(c),"hasPortrait":portrait(c).is_some()})
                }))
            }
            Some(View::Files {
                query,
                offset,
                exclude,
                images_only,
            }) => {
                let search = Search::new(&query, offset)?;
                let omit: HashSet<_> = exclude.into_iter().collect();
                let found = files
                    .iter()
                    .filter(|a| {
                        !omit.contains(&a.id) && (!images_only || a.mime.starts_with("image/"))
                    })
                    .filter(|a| {
                        search.0.is_empty() || {
                            let text = fold(
                                &[&*a.name, &a.description, &a.mime, &a.id, &a.hash].join(" "),
                            );
                            search.0.iter().all(|term| text.contains(term))
                        }
                    })
                    .collect();
                Ok(page(revision, found, offset, brief))
            }
            Some(View::File { hash }) => {
                if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err(Invalid("Invalid asset hash"));
                }
                Ok(
                    json!({"revision":revision,"asset":files.iter().find(|a|a.hash==hash).map(brief)}),
                )
            }
        }
    }
}
