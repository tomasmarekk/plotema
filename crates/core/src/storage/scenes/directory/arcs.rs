//! Character development is metadata. Only fetch directory pages that contain
//! a linked point, including links to omitted scenes and non-speaking roles.
use super::metadata::MetadataChange;
use crate::{
    Caller,
    Error::NotFound,
    Result, Store,
    character_arcs::{ArcPoint, CharacterArc},
    model::Project,
    parse,
    storage::{decode, scenes::paged},
};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Query {
    id: String,
    revision: i64,
    character_id: String,
    #[serde(default)]
    background: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Edit {
    id: String,
    revision: i64,
    character_id: String,
    change: Change,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Change {
    Arc {
        arc_id: Option<String>,
        title: String,
        description: String,
        low: String,
        high: String,
        initial: i8,
        storyline_id: Option<String>,
    },
    Point {
        arc_id: String,
        point_id: Option<String>,
        scene_id: Option<String>,
        title: String,
        motivation: String,
        action: String,
        outcome: String,
        value: i8,
        expected: Option<i8>,
    },
    RemoveArc {
        arc_id: String,
    },
    RemovePoint {
        arc_id: String,
        point_id: String,
    },
}

fn require_character(project: &Project, id: &str) -> Result<()> {
    project
        .characters
        .iter()
        .any(|c| c.id == id)
        .then_some(())
        .ok_or(NotFound)
}

fn apply(project: &mut Project, owner: String, change: Change) -> Result<(String, Option<String>)> {
    let arcs = project.character_arcs.get_or_insert_default();
    let index = |id: &str| {
        arcs.iter()
            .position(|a| a.id == id && a.character_id == owner)
            .ok_or(NotFound)
    };
    match change {
        Change::Arc {
            arc_id,
            title,
            description,
            low,
            high,
            initial,
            storyline_id,
        } => {
            let slot = arc_id.as_deref().map(index).transpose()?;
            let id = arc_id.unwrap_or_else(|| Uuid::new_v4().to_string());
            let points = slot
                .map(|i| std::mem::take(&mut arcs[i].points))
                .unwrap_or_default();
            let arc = CharacterArc {
                id: id.clone(),
                character_id: owner,
                title,
                description,
                low,
                high,
                initial,
                storyline_id,
                points,
            };
            match slot {
                Some(i) => arcs[i] = arc,
                None => arcs.push(arc),
            }
            Ok((id, None))
        }
        Change::Point {
            arc_id,
            point_id,
            scene_id,
            title,
            motivation,
            action,
            outcome,
            value,
            expected,
        } => {
            let i = index(&arc_id)?;
            let points = &mut arcs[i].points;
            let slot = point_id
                .as_ref()
                .map(|id| points.iter().position(|p| &p.id == id).ok_or(NotFound))
                .transpose()?;
            let id = point_id.unwrap_or_else(|| Uuid::new_v4().to_string());
            let point = ArcPoint {
                id: id.clone(),
                scene_id,
                title,
                motivation,
                action,
                outcome,
                value,
                expected,
            };
            match slot {
                Some(i) => points[i] = point,
                None => points.push(point),
            }
            Ok((arc_id, Some(id)))
        }
        Change::RemoveArc { arc_id } => {
            arcs.remove(index(&arc_id)?);
            if arcs.is_empty() {
                project.character_arcs = None;
            }
            Ok((arc_id, None))
        }
        Change::RemovePoint { arc_id, point_id } => {
            let i = index(&arc_id)?;
            let points = &mut arcs[i].points;
            let i = points
                .iter()
                .position(|p| p.id == point_id)
                .ok_or(NotFound)?;
            points.remove(i);
            Ok((arc_id, Some(point_id)))
        }
    }
}

impl Store {
    pub(crate) fn script_character_arcs(&self, payload: Value) -> Result<Value> {
        let Query {
            id,
            revision,
            character_id,
            background,
        } = parse(payload)?;
        let (head, directory, project) = self.read_script_metadata(&id, revision)?;
        require_character(&project, &character_id)?;
        if background
            && self.prepare_paged_check(id.clone(), revision, &head, paged::PREPARE_BYTES)?
        {
            return Ok(json!({"pending":true}));
        }
        let verified = self.verified_paged(&id, revision, &head)?;
        let all = project.character_arcs.as_deref().unwrap_or_default();
        let arcs: Vec<_> = all
            .iter()
            .filter(|a| a.character_id == character_id)
            .collect();
        let places = arcs
            .iter()
            .flat_map(|a| &a.points)
            .filter_map(|p| p.scene_id.as_deref());
        let scenes: Vec<_> = directory
            .selected(&self.0, &id, &verified.positions, places)?
            .into_iter()
            .map(|row| {
                json!({"id":row.id,"title":row.title,"number":row.number,
                "omitted":row.omitted,"position":verified.positions[&row.id]})
            })
            .collect();
        let storylines: Vec<_> = project
            .storylines
            .iter()
            .flatten()
            .map(|s| json!({"id":s.id,"title":s.title,"color":s.color}))
            .collect();
        Ok(
            json!({"id":id,"revision":revision,"characterId":character_id,"arcs":arcs,
            "scenes":scenes,"storylines":storylines,"arcCount":all.len(),
            "pointCount":all.iter().map(|a|a.points.len()).sum::<usize>()}),
        )
    }

    pub(crate) fn save_script_arc(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        let Edit {
            id,
            revision,
            character_id,
            change,
        } = parse(payload)?;
        let (head, directory, previous, data) = self.script_metadata(&id, revision)?;
        require_character(&previous, &character_id)?;
        let mut next = decode(&id, revision, &data)?;
        let (arc_id, point_id) = apply(&mut next, character_id, change)?;
        let saved = self.publish_metadata_change(
            MetadataChange {
                head,
                directory,
                previous,
                data,
                next,
            },
            caller,
            None,
        )?;
        Ok(
            json!({"id":id,"revision":saved.revision,"updatedAt":saved.updated_at,"arcId":arc_id,"pointId":point_id}),
        )
    }
}
