//! Project and outline maps use the same verified branch previews as the
//! direct map. Only one level and one page of actual routes leave the store.
use super::{PAGE, paged};
use crate::{
    Error::{Corrupt, Invalid, NotFound},
    Result, Store,
    model::{OutlineItem, valid_id},
    parse,
    storage::Commit,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};

const TILES: usize = 32;
const ROUTES: usize = 16;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    #[serde(default)]
    scope: String,
    anchor: Option<String>,
    #[serde(default)]
    offset: usize,
    inspect: Option<Inspect>,
    #[serde(default)]
    background: bool,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Inspect {
    Pair {
        source: usize,
        target: usize,
        offset: usize,
    },
    Outside {
        tile: Option<usize>,
        offset: usize,
    },
}

struct Level<'a> {
    children: Option<&'a [OutlineItem]>,
    first: usize,
    title: &'a str,
    parent: &'a str,
}

// Empty groups can share a scene offset. Resolve them by ID, never by position.
fn find_level<'a>(
    items: &'a [OutlineItem],
    scope: &str,
    parent: &'a str,
    next: &mut usize,
) -> Option<Level<'a>> {
    for item in items {
        match item {
            OutlineItem::Scene { .. } => *next += 1,
            OutlineItem::Group {
                id,
                title,
                children,
                ..
            } => {
                if id == scope {
                    return Some(Level {
                        children: Some(children),
                        first: *next,
                        title,
                        parent,
                    });
                }
                if let Some(found) = find_level(children, scope, id, next) {
                    return Some(found);
                }
            }
        }
    }
    None
}

fn span(item: &OutlineItem) -> usize {
    match item {
        OutlineItem::Scene { .. } => 1,
        OutlineItem::Group { children, .. } => children.iter().map(span).sum(),
    }
}

fn check_page(offset: usize, total: usize, size: usize) -> Result<()> {
    if offset != 0 && (offset >= total || !offset.is_multiple_of(size)) {
        return Err(Invalid("Invalid map page"));
    }
    Ok(())
}

impl Store {
    pub(crate) fn script_map_scope(&self, payload: Value) -> Result<Value> {
        let Request {
            id,
            revision,
            scope,
            anchor,
            mut offset,
            inspect,
            background,
        } = parse(payload)?;
        valid_id(&id)?;
        if !scope.is_empty() {
            valid_id(&scope)?;
        }
        if let Some(scene) = &anchor {
            valid_id(scene)?;
            if offset != 0 || inspect.is_some() {
                return Err(Invalid("Specify a scene or a map page"));
            }
        }
        let head = self
            .load_head(&id, revision, Commit::Save)?
            .ok_or(NotFound)?;
        if !paged::is_paged(&head.blob) {
            return Err(Invalid("Expected a paged script"));
        }
        if background
            && self.prepare_paged_check(id.clone(), revision, &head, paged::PREPARE_BYTES)?
        {
            return Ok(json!({"pending":true}));
        }
        let verified = self.verified_paged(&id, revision, &head)?;
        let directory = self.read_directory(&id, revision, &head.blob)?;
        let project = self.read_header(&id, revision, &directory)?;
        let position = |key: &str| verified.positions.get(key).copied().ok_or(Corrupt);
        let outline = project.outline.as_deref();
        let level = if scope.is_empty() {
            Level {
                children: outline,
                first: 0,
                title: "",
                parent: "",
            }
        } else {
            find_level(outline.unwrap_or_default(), &scope, "", &mut 0).ok_or(NotFound)?
        };
        let total = level.children.map_or_else(|| directory.count(), <[_]>::len);
        let start = project
            .start_scene_id
            .as_deref()
            .map(position)
            .transpose()?
            .unwrap_or(0);
        let mut focus = None;
        if let Some(key) = &anchor {
            let at = verified.positions.get(key).copied().ok_or(NotFound)?;
            let index = if let Some(children) = level.children {
                let mut end = level.first;
                children
                    .iter()
                    .position(|item| {
                        let begin = end;
                        end += span(item);
                        (begin..end).contains(&at)
                    })
                    .ok_or(NotFound)?
            } else {
                at
            };
            offset = index / TILES * TILES;
            focus = Some(index - offset);
        }
        check_page(offset, total, TILES)?;
        let mut pages = HashMap::new();
        let mut scene = |at: usize| -> Result<Value> {
            let page = at / PAGE;
            if let std::collections::hash_map::Entry::Vacant(slot) = pages.entry(page) {
                slot.insert(directory.page(&self.0, &id, page)?);
            }
            let row = pages[&page].get(at % PAGE).ok_or(Corrupt)?;
            if position(&row.id)? != at {
                return Err(Corrupt);
            }
            Ok(
                json!({"id":row.id,"title":row.title,"number":row.number,"position":at,
                "status":row.status,"omitted":row.omitted,"choices":row.choices,"start":at==start}),
            )
        };
        let mut next = level.children.map_or(offset, |items| {
            level.first + items[..offset].iter().map(span).sum::<usize>()
        });
        let mut rows = Vec::new();
        let mut ranges = Vec::new();
        let mut grouped = Vec::new();
        for i in offset..total.min(offset + TILES) {
            let first = next;
            let item = level.children.map(|items| &items[i]);
            next += item.map_or(1, span);
            ranges.push(first..next);
            if let Some(OutlineItem::Group {
                id, title, kind, ..
            }) = item
            {
                rows.push(json!({"id":id,"title":title,"kind":kind,"position":first,
                    "count":next-first,"start":(first..next).contains(&start)}));
                grouped.push(true);
            } else {
                let row = scene(first)?;
                if let Some(OutlineItem::Scene { id }) = item
                    && row["id"] != *id
                {
                    return Err(Corrupt);
                }
                rows.push(row);
                grouped.push(false);
            }
        }
        let owner = |at| {
            let index = ranges.partition_point(|range| range.end <= at);
            ranges.get(index).filter(|r| r.contains(&at)).map(|_| index)
        };
        let mut external = vec![0usize; rows.len()];
        let outside = |index| matches!(inspect, Some(Inspect::Outside { tile, .. }) if tile.is_none_or(|i| i == index));
        let mut incoming = 0;
        let mut outgoing = 0;
        let mut routes = Vec::new();
        let mut links = BTreeMap::new();
        for (source, order, choice) in verified.branches.routes() {
            let from = position(source)?;
            let to = position(&choice.target)?;
            let wanted = match (owner(from), owner(to)) {
                (Some(a), Some(b)) if a != b || !grouped[a] => {
                    let entry =
                        links
                            .entry((a, b))
                            .or_insert((0usize, (from, order), &choice.label));
                    entry.0 += 1;
                    if (from, order) < entry.1 {
                        entry.1 = (from, order);
                        entry.2 = &choice.label;
                    }
                    matches!(inspect,Some(Inspect::Pair{source,target,..}) if source==a && target==b)
                }
                (Some(a), None) => {
                    outgoing += 1;
                    external[a] += 1;
                    outside(a)
                }
                (None, Some(b)) => {
                    incoming += 1;
                    external[b] += 1;
                    outside(b)
                }
                _ => continue,
            };
            if wanted {
                routes.push((from, order, to, choice));
            }
        }
        if let Some(filter) = inspect {
            let skip = match filter {
                Inspect::Pair {
                    source,
                    target,
                    offset,
                } => {
                    if !links.contains_key(&(source, target)) {
                        return Err(NotFound);
                    }
                    offset
                }
                Inspect::Outside { tile, offset } => {
                    if tile.is_some_and(|i| i >= rows.len()) {
                        return Err(NotFound);
                    }
                    offset
                }
            };
            let count = routes.len();
            check_page(skip, count, ROUTES)?;
            routes.sort_unstable_by_key(|r| (r.0, r.1));
            let mut list = Vec::new();
            for (from, _, to, choice) in routes.into_iter().skip(skip).take(ROUTES) {
                list.push(json!({"source":scene(from)?,"target":scene(to)?,
                    "id":choice.id,"label":choice.label}));
            }
            return Ok(
                json!({"revision":revision,"total":count,"offset":skip,"pageSize":ROUTES,"routes":list}),
            );
        }
        let mut ordered: Vec<_> = links.into_iter().collect();
        ordered.sort_unstable_by_key(|(_, (_, first, _))| *first);
        let edges: Vec<_> = ordered.into_iter().map(|((source,target),(count,_,label))|
            json!({"source":source,"target":target,"count":count,"label":if count==1 {label.as_str()} else {""}})
        ).collect();
        Ok(
            json!({"revision":revision,"scope":scope,"title":level.title,"parent":level.parent,
            "total":total,"offset":offset,"pageSize":TILES,"focus":focus,"rows":rows,
            "edges":edges,"external":external,"incoming":incoming,"outgoing":outgoing}),
        )
    }
}
