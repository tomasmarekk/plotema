//! Compare saved production requirements, grouped by the scene where the
//! passage actually lives. Only the report projection can reach an export.
mod export;

use super::{
    Element, Project,
    anchors::{self, State},
};
use crate::{Error::Invalid, Result, Store, parse};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: String,
    from_revision: i64,
    to_revision: i64,
    export: Option<export::Selection>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Place<'a> {
    order: usize,
    production_number: Option<&'a str>,
    title: &'a str,
    heading: &'a str,
    omitted: bool,
    location_id: &'a str,
    location: &'a str,
    floor_id: &'a str,
    floor: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Item<'a> {
    name: &'a str,
    category: &'a str,
    owner: &'a str,
    status: &'static str,
    entry_id: &'a str,
    entry: &'a str,
    #[serde(skip)]
    source: &'a Element,
}

#[derive(Serialize)]
struct Snapshot<'a> {
    scenes: BTreeMap<&'a str, Place<'a>>,
    elements: BTreeMap<&'a str, Item<'a>>,
}

impl<'a> Snapshot<'a> {
    fn new(p: &'a Project) -> Self {
        let locations: HashMap<_, _> = p
            .locations
            .iter()
            .flatten()
            .map(|l| (l.id.as_str(), l.name.as_str()))
            .collect();
        let floors: HashMap<_, _> = p
            .floors
            .iter()
            .flatten()
            .map(|f| (f.id.as_str(), f.name.as_str()))
            .collect();
        let entries: HashMap<_, _> = p
            .world
            .iter()
            .flat_map(|w| &w.entries)
            .map(|e| (e.id.as_str(), e.name.as_str()))
            .collect();
        let scenes = p
            .scenes
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let location_id = s.location_id.as_deref().unwrap_or_default();
                let floor_id = s.floor_id.as_deref().unwrap_or_default();
                (
                    s.id.as_str(),
                    Place {
                        order: i + 1,
                        title: &s.title,
                        heading: &s.heading,
                        production_number: s.production_number.as_deref(),
                        omitted: s.omitted,
                        location_id,
                        location: locations.get(location_id).copied().unwrap_or_default(),
                        floor_id,
                        floor: floors.get(floor_id).copied().unwrap_or_default(),
                    },
                )
            })
            .collect();
        let elements = p
            .elements
            .iter()
            .flatten()
            .map(|e| {
                let entry_id = e.entry_id.as_deref().unwrap_or_default();
                (
                    e.id.as_str(),
                    Item {
                        name: &e.name,
                        category: &e.category,
                        owner: &e.owner,
                        status: e.status.label(),
                        entry_id,
                        entry: entries.get(entry_id).copied().unwrap_or_default(),
                        source: e,
                    },
                )
            })
            .collect();
        Self { scenes, elements }
    }

    fn retain(&mut self, rows: &[Change]) {
        let scenes: BTreeSet<_> = rows.iter().map(|r| r.scene_id).collect();
        let elements: BTreeSet<_> = rows.iter().map(|r| r.element_id).collect();
        self.scenes.retain(|id, _| scenes.contains(id));
        self.elements.retain(|id, _| elements.contains(id));
    }
}

type Key<'a> = (&'a str, &'a str);
type Tags<'a> = Vec<anchors::Row<'a>>;

fn requirements<'a>(p: &'a Project, hits: &anchors::Hits) -> BTreeMap<Key<'a>, Tags<'a>> {
    let mut groups = BTreeMap::<_, Tags>::new();
    for row in anchors::resolve(p, |_| true, Some(hits)) {
        // Missing paragraphs with an existing scene still require review.
        // Removed or omitted scenes release the requirement as a whole.
        if let Some(scene) = row.scene_id
            && !row.omitted
        {
            groups
                .entry((scene, row.tag.element_id.as_str()))
                .or_default()
                .push(row);
        }
    }
    for group in groups.values_mut() {
        group.sort_unstable_by_key(|row| &row.tag.id);
    }
    groups
}

#[derive(Serialize)]
struct Occurrence<'a> {
    id: &'a str,
    quantity: u16,
    paragraph: Option<usize>,
    state: State,
}

#[derive(Serialize)]
struct Requirement<'a> {
    peak: u16,
    review: usize,
    tags: Vec<Occurrence<'a>>,
}

fn requirement<'a>(rows: &Tags<'a>) -> Requirement<'a> {
    let tags = rows
        .iter()
        .map(|r| Occurrence {
            id: &r.tag.id,
            quantity: r.tag.quantity,
            paragraph: r.block.map(|i| i + 1),
            state: r.state,
        })
        .collect();
    Requirement {
        peak: rows
            .iter()
            .map(|r| r.tag.quantity)
            .max()
            .unwrap_or_default(),
        review: rows
            .iter()
            .filter(|r| !matches!(r.state, State::Exact | State::Scene))
            .count(),
        tags,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Change<'a> {
    scene_id: &'a str,
    element_id: &'a str,
    kind: &'static str,
    fields: Vec<&'static str>,
    before: Option<Requirement<'a>>,
    after: Option<Requirement<'a>>,
}

fn reasons(a: &Place, b: &Place, x: &Item, y: &Item, old: &Tags, new: &Tags) -> Vec<&'static str> {
    let by_id: HashMap<_, _> = old.iter().map(|row| (&row.tag.id, row)).collect();
    let mut tags = old.len() != new.len();
    let mut quantity = false;
    let mut anchors = false;
    let mut notes = x.source.notes != y.source.notes;
    for row in new {
        let Some(previous) = by_id.get(&row.tag.id) else {
            tags = true;
            continue;
        };
        let (u, v) = (&previous.tag.anchor, &row.tag.anchor);
        quantity |= previous.tag.quantity != row.tag.quantity;
        notes |= previous.tag.notes != row.tag.notes;
        anchors |= previous.state != row.state
            || u.block_id != v.block_id
            || u.start != v.start
            || u.quote != v.quote
            || previous.start != row.start;
    }
    let peak = |rows: &Tags| rows.iter().map(|r| r.tag.quantity).max();
    [
        (a.production_number != b.production_number, "number"),
        (a.title != b.title || a.heading != b.heading, "scene"),
        (
            a.location_id != b.location_id
                || a.location != b.location
                || a.floor_id != b.floor_id
                || a.floor != b.floor,
            "location",
        ),
        (x.name != y.name, "name"),
        (x.category != y.category, "category"),
        (x.owner != y.owner, "owner"),
        (x.status != y.status, "status"),
        (x.entry_id != y.entry_id || x.entry != y.entry, "entry"),
        (quantity || peak(old) != peak(new), "quantity"),
        (tags, "tags"),
        (anchors, "passage"),
        (notes, "notes"),
    ]
    .into_iter()
    .filter_map(|(changed, field)| changed.then_some(field))
    .collect()
}

struct Comparison<'a> {
    before: Snapshot<'a>,
    after: Snapshot<'a>,
    rows: Vec<Change<'a>>,
}

impl<'a> Comparison<'a> {
    fn new(a: &'a Project, b: &'a Project, old: &anchors::Hits, new: &anchors::Hits) -> Self {
        let mut before = Snapshot::new(a);
        let mut after = Snapshot::new(b);
        let left = requirements(a, old);
        let right = requirements(b, new);
        let mut rows = Vec::new();
        let keys: BTreeSet<_> = left.keys().chain(right.keys()).copied().collect();
        for key @ (scene_id, element_id) in keys {
            let old = left.get(&key);
            let new = right.get(&key);
            let (kind, fields) = match (old, new) {
                (Some(old), Some(new)) => {
                    let fields = reasons(
                        &before.scenes[scene_id],
                        &after.scenes[scene_id],
                        &before.elements[element_id],
                        &after.elements[element_id],
                        old,
                        new,
                    );
                    if fields.is_empty() {
                        continue;
                    }
                    ("changed", fields)
                }
                (None, Some(_)) => (
                    "added",
                    match before.scenes.get(scene_id) {
                        Some(s) if s.omitted => vec!["resumed"],
                        None => vec!["newScene"],
                        _ => vec![],
                    },
                ),
                (Some(_), None) => (
                    "removed",
                    match after.scenes.get(scene_id) {
                        Some(s) if s.omitted => vec!["omitted"],
                        None => vec!["deletedScene"],
                        _ => vec![],
                    },
                ),
                (None, None) => unreachable!(),
            };
            rows.push(Change {
                scene_id,
                element_id,
                kind,
                fields,
                before: old.map(requirement),
                after: new.map(requirement),
            });
        }
        // Deterministic positions for a given pair of immutable snapshots,
        // including deleted scenes, whose old numbers may already be reused.
        rows.sort_unstable_by_key(|row| {
            let id = row.scene_id;
            let scene = after.scenes.get(id);
            let order = scene.or_else(|| before.scenes.get(id)).unwrap().order;
            let e = if row.after.is_some() { &after } else { &before };
            let item = &e.elements[row.element_id];
            (
                scene.is_none(),
                order,
                item.category,
                item.name,
                row.element_id,
            )
        });
        before.retain(&rows);
        after.retain(&rows);
        Self {
            before,
            after,
            rows,
        }
    }
}

impl Store {
    pub(crate) fn breakdown_changes(&self, payload: Value) -> Result<Value> {
        let request: Request = parse(payload)?;
        if request.from_revision < 1 || request.to_revision <= request.from_revision {
            return Err(Invalid("Choose two saved revisions in chronological order"));
        }
        let (a, old) = self.breakdown_revision(&request.id, request.from_revision)?;
        let (b, new) = self.breakdown_revision(&request.id, request.to_revision)?;
        let compared = Comparison::new(&a, &b, &old, &new);
        if let Some(export) = request.export {
            return export.run(&compared, &a, &b);
        }
        Ok(json!({"before":compared.before,"after":compared.after,"rows":compared.rows}))
    }
}
