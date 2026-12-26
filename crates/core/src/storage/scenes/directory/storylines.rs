//! Story order belongs to the outline. Reordering beats never changes the
//! script directory or the order of choices in a scene.
use super::{Directory, PAGE, SceneRequest, fold, metadata::MetadataChange};
use crate::{
    Caller,
    Error::{Corrupt, Invalid, NotFound},
    Result, Store,
    bible::{AnchorKind, Beat, BeatAnchor, Payoff, Storyline},
    graph::{regression::Baseline, script_path},
    model::{Project, Status, check_color, check_name},
    parse,
    storage::{decode, scenes::paged},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

#[derive(Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
enum View {
    #[default]
    Beats,
    Script,
    Unplaced,
    Current,
    Scenes,
    Setups,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Query {
    id: String,
    revision: i64,
    scene_id: String,
    storyline_id: Option<String>,
    #[serde(default)]
    view: View,
    #[serde(default)]
    query: String,
    #[serde(default)]
    offset: usize,
    locate: Option<String>,
    beat_id: Option<String>,
    selected: Option<Vec<String>>,
    #[serde(default)]
    background: bool,
}

fn references(project: &Project, story: &str) -> usize {
    project
        .character_arcs
        .iter()
        .flatten()
        .filter(|a| a.storyline_id.as_deref() == Some(story))
        .count()
        + project
            .objectives
            .iter()
            .flatten()
            .filter(|o| o.storyline_id.as_deref() == Some(story))
            .count()
        + project
            .events
            .iter()
            .flatten()
            .filter(|e| e.storyline_ids.iter().any(|id| id == story))
            .count()
}

fn setups(project: &Project) -> HashSet<&str> {
    project
        .storylines
        .iter()
        .flatten()
        .flat_map(|s| &s.beats)
        .filter_map(|b| b.payoff.as_ref())
        .flat_map(|p| p.setups.iter().map(String::as_str))
        .collect()
}

impl Store {
    pub(crate) fn script_pacing(
        &self,
        id: &str,
        revision: i64,
        story: &str,
        baseline: Option<&Baseline>,
    ) -> Result<Value> {
        let (head, _, _) = self.read_script_metadata(id, revision)?;
        let checked = paged::verify(&self.0, id, revision, &head.blob, |_| Ok(()))?;
        crate::pacing::paged(checked.project, story, baseline)
    }

    pub(crate) fn pacing_labels(
        &self,
        id: &str,
        revision: i64,
        story: &str,
        mut positions: Vec<usize>,
    ) -> Result<Value> {
        let (_, directory, project) = self.read_script_metadata(id, revision)?;
        if !project.storylines.iter().flatten().any(|s| s.id == story) {
            return Err(Invalid("Unknown storyline"));
        }
        if positions.len() > PAGE || positions.iter().any(|&i| i >= directory.count()) {
            return Err(Invalid("Invalid pacing page"));
        }
        positions.sort_unstable();
        positions.dedup();
        let mut scenes = Vec::with_capacity(positions.len());
        for group in positions.chunk_by(|a, b| a / PAGE == b / PAGE) {
            let entries = directory.page(&self.0, id, group[0] / PAGE)?;
            for &position in group {
                let entry = entries.get(position % PAGE).ok_or(Corrupt)?;
                scenes.push(
                    json!({"position":position,"id":entry.id,"title":entry.title,
                    "number":entry.number,"omitted":entry.omitted}),
                );
            }
        }
        Ok(json!({"revision":revision,"scenes":scenes}))
    }

    pub(crate) fn pacing_beats(
        &self,
        id: &str,
        revision: i64,
        story: &str,
        baseline: Option<&Baseline>,
        visit: usize,
        offset: usize,
    ) -> Result<Value> {
        let (_, directory, project) = self.read_script_metadata(id, revision)?;
        let story = project
            .storylines
            .iter()
            .flatten()
            .find(|s| s.id == story)
            .ok_or(Invalid("Unknown storyline"))?;
        // A client cannot claim an exit on the last verified arrival. Resolve
        // the visit again against just the recorded menus or outline entries.
        let invalid = Invalid("Unknown pacing visit");
        let (scene, exit) = if let Some(case) = baseline {
            let route = case.route();
            let (rules, _, _) = self.test_rules(id, revision, [route], case.scene_ids())?;
            let trace = script_path::trace(&rules, route, &case.scenes(), None, false)?;
            let &index = trace.visits.get(visit).ok_or(invalid)?;
            let exit = route
                .path
                .get(visit)
                .filter(|_| visit + 1 < trace.visits.len());
            (rules.scenes[index].id.clone(), exit.map(String::as_str))
        } else {
            let mut remaining = visit;
            let mut found = None;
            'pages: for page in 0..directory.count().div_ceil(PAGE) {
                let entries = directory.page(&self.0, id, page)?;
                for row in entries.into_iter().filter(|row| !row.omitted) {
                    if remaining == 0 {
                        found = Some(row.id);
                        break 'pages;
                    }
                    remaining -= 1;
                }
            }
            (found.ok_or(invalid)?, None)
        };
        let mut matches = 0;
        let mut rows = Vec::new();
        for (index, beat) in story.beats.iter().enumerate() {
            if beat.scene_id.as_ref() != Some(&scene)
                || (baseline.is_some()
                    && beat
                        .anchored(AnchorKind::Choice)
                        .is_some_and(|id| Some(id) != exit))
            {
                continue;
            }
            if matches >= offset && rows.len() < PAGE {
                rows.push(
                    json!({"id":beat.id,"title":beat.title,"index":index,"anchor":beat.anchor}),
                );
            }
            matches += 1;
        }
        Ok(
            json!({"revision":revision,"offset":offset,"matches":matches,"pageSize":PAGE,"rows":rows}),
        )
    }

    fn setup_page(
        &self,
        req: &Query,
        stories: &[Storyline],
        directory: &Directory,
        positions: &HashMap<String, usize>,
    ) -> Result<Value> {
        let target = req
            .beat_id
            .as_deref()
            .ok_or(Invalid("Expected a payoff beat"))?;
        let owner = stories
            .iter()
            .find(|story| story.beats.iter().any(|b| b.id == target))
            .ok_or(NotFound)?;
        if req
            .storyline_id
            .as_ref()
            .is_some_and(|id| !stories.iter().any(|s| &s.id == id))
        {
            return Err(NotFound);
        }
        if req.selected.as_ref().is_some_and(|ids| ids.len() > 16) {
            return Err(Invalid("A payoff needs between 1 and 16 setups"));
        }

        // Walk all dependents before filtering. A cycle can cross pages,
        // storylines and even "any" rules with other valid alternatives.
        let mut dependents = HashMap::<&str, Vec<&str>>::new();
        let mut payoff_count = 0;
        for beat in stories.iter().flat_map(|story| &story.beats) {
            if let Some(rule) = &beat.payoff {
                payoff_count += 1;
                for id in &rule.setups {
                    dependents.entry(id).or_default().push(&beat.id);
                }
            }
        }
        let mut blocked = HashSet::new();
        let mut pending = vec![target];
        while let Some(id) = pending.pop() {
            if blocked.insert(id)
                && let Some(next) = dependents.get(id)
            {
                pending.extend(next);
            }
        }

        let term = fold(&req.query);
        let mut matches = 0;
        let mut rows = Vec::new();
        let mut keys = Vec::new();
        let ordered = std::iter::once(owner).chain(stories.iter().filter(|s| s.id != owner.id));
        for story in ordered {
            if req.storyline_id.as_ref().is_some_and(|id| &story.id != id) {
                continue;
            }
            let all = term.is_empty() || fold(&story.title).contains(&term);
            for (index, beat) in story.beats.iter().enumerate() {
                if beat.id == target
                    || req
                        .selected
                        .as_ref()
                        .is_some_and(|ids| !ids.contains(&beat.id))
                    || (!all
                        && ![&beat.id, &beat.title, &beat.description]
                            .iter()
                            .any(|s| fold(s).contains(&term)))
                {
                    continue;
                }
                if matches >= req.offset && rows.len() < PAGE {
                    keys.extend(beat.scene_id.as_deref());
                    rows.push(json!({"id":beat.id,"title":beat.title,"index":index,
                        "storylineId":story.id,"sceneId":beat.scene_id,"anchor":beat.anchor,
                        "cycle":blocked.contains(beat.id.as_str())}));
                }
                matches += 1;
            }
        }
        let scenes: Vec<_> = directory
            .selected(&self.0, &req.id, positions, keys)?
            .into_iter()
            .map(|s| {
                json!({"id":s.id,"title":s.title,"position":positions[&s.id],
                "number":s.number,"omitted":s.omitted})
            })
            .collect();
        Ok(
            json!({"revision":req.revision,"offset":req.offset,"pageSize":PAGE,
            "matches":matches,"payoffCount":payoff_count,"rows":rows,"scenes":scenes}),
        )
    }

    pub(crate) fn script_storylines(&self, payload: Value) -> Result<Value> {
        let req: Query = parse(payload)?;
        let id = &req.id;
        let revision = req.revision;
        let (head, directory, project) = self.read_script_metadata(id, revision)?;
        if req.background
            && self.prepare_paged_check(id.clone(), revision, &head, paged::PREPARE_BYTES)?
        {
            return Ok(json!({"pending":true}));
        }
        let verified = self.verified_paged(id, revision, &head)?;
        let positions = &verified.positions;
        if !positions.contains_key(&req.scene_id) {
            return Err(NotFound);
        }
        let stories = project.storylines.as_deref().unwrap_or_default();
        if req.view == View::Setups {
            return self.setup_page(&req, stories, &directory, positions);
        }
        let mut selection = None;
        let mut catalog = Vec::with_capacity(stories.len());
        for story in stories {
            let direct = verified.story_scenes.get(&story.id);
            let placed = story.beats.iter().filter(|b| b.scene_id.is_some()).count();
            let here = direct.is_some_and(|ids| ids.contains(&req.scene_id))
                || story
                    .beats
                    .iter()
                    .any(|b| b.scene_id.as_ref() == Some(&req.scene_id));
            catalog.push(json!({
                "id":story.id,"title":story.title,"color":story.color,"status":story.status,
                "here":here,"count":story.beats.len(),"placed":placed
            }));
            if req
                .storyline_id
                .as_ref()
                .map_or(here && selection.is_none(), |key| key == &story.id)
            {
                selection = Some(story);
            }
        }
        if req.storyline_id.is_some() && selection.is_none() {
            return Err(NotFound);
        }
        let Some(story) = selection.or_else(|| stories.first()) else {
            return Ok(json!({"id":id,"revision":revision,"catalog":[]}));
        };
        let direct = verified.story_scenes.get(&story.id);
        let mut scenes: HashMap<&str, usize> = HashMap::new();
        for key in direct.into_iter().flatten() {
            scenes.insert(key, 0);
        }
        for key in story.beats.iter().filter_map(|b| b.scene_id.as_deref()) {
            *scenes.entry(key).or_default() += 1;
        }
        let mut sheet = json!({
            "id":id,"revision":revision,"catalog":catalog,"storylineId":story.id,
            "summary":story.summary,"pageSize":PAGE,"sceneCount":scenes.len(),
            "references":references(&project,&story.id)+direct.map_or(0,Vec::len)
        });
        let mut offset = req.offset;
        let mut beats = Vec::new();
        let mut keys = Vec::new();
        let total;
        if req.view == View::Scenes {
            let mut order: Vec<_> = scenes.keys().copied().collect();
            order.sort_unstable_by_key(|key| positions[*key]);
            total = order.len();
            keys.extend(order.into_iter().skip(offset).take(PAGE));
        } else {
            let term = fold(&req.query);
            let mut matches: Vec<_> = story
                .beats
                .iter()
                .enumerate()
                .filter(|(_, b)| {
                    let visible = match req.view {
                        View::Unplaced => b.scene_id.is_none(),
                        View::Current => b.scene_id.as_ref() == Some(&req.scene_id),
                        _ => true,
                    };
                    visible
                        && (term.is_empty()
                            || [&b.title, &b.description, &b.id]
                                .iter()
                                .any(|s| fold(s).contains(&term)))
                })
                .collect();
            if req.view == View::Script {
                matches.sort_by_key(|(_, b)| {
                    b.scene_id.as_ref().map_or(usize::MAX, |key| positions[key])
                });
            }
            total = matches.len();
            if let Some(index) = req
                .locate
                .and_then(|key| matches.iter().position(|(_, b)| b.id == key))
            {
                offset = index / PAGE * PAGE;
            }
            let required = setups(&project);
            for (index, b) in matches.into_iter().skip(offset).take(PAGE) {
                keys.extend(b.scene_id.as_deref());
                beats.push(json!({"beat":b,"index":index,"used":required.contains(b.id.as_str())}));
            }
        }
        let places = directory.selected(&self.0, id, positions, keys)?;
        let rows: Vec<_> = places
            .into_iter()
            .map(|row| {
                json!({
                    "id":row.id,"position":positions[&row.id],"title":row.title,
                    "number":row.number,"omitted":row.omitted,"count":scenes[row.id.as_str()]
                })
            })
            .collect();
        sheet["offset"] = json!(offset);
        sheet["matches"] = json!(total);
        sheet["beats"] = Value::Array(beats);
        sheet["scenes"] = Value::Array(rows);
        Ok(sheet)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Card {
    title: String,
    description: String,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Change {
    Storyline {
        title: String,
        summary: String,
        color: String,
        status: Status,
    },
    Beat {
        beat_id: Option<String>,
        title: String,
        description: String,
        status: Status,
        scene_id: Option<String>,
        anchor: Option<BeatAnchor>,
        index: Option<usize>,
    },
    Outline {
        cards: Vec<Card>,
    },
    MoveBeat {
        beat_id: String,
        index: usize,
    },
    Payoff {
        beat_id: String,
        payoff: Payoff,
    },
    RemovePayoff {
        beat_id: String,
    },
    RemoveBeat {
        beat_id: String,
    },
    RemoveStoryline,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Edit {
    id: String,
    revision: i64,
    storyline_id: Option<String>,
    change: Change,
}

fn fresh() -> String {
    Uuid::new_v4().to_string()
}

fn apply(next: &mut Project, key: &str, new: bool, change: Change) -> Result<Option<String>> {
    if new && !matches!(change, Change::Storyline { .. }) {
        return Err(NotFound);
    }
    if let Change::RemoveBeat { beat_id } = &change
        && setups(next).contains(beat_id.as_str())
    {
        return Err(Invalid("Another beat still uses this setup"));
    }
    let stories = next.storylines.get_or_insert_default();
    let index = stories.iter().position(|s| s.id == key);
    if !new && index.is_none() {
        return Err(NotFound);
    }
    if let Change::Storyline {
        title,
        summary,
        color,
        status,
    } = change
    {
        check_name(&title)?;
        check_color(&color)?;
        if let Some(i) = index {
            let story = &mut stories[i];
            story.title = title;
            story.summary = summary;
            story.color = color;
            story.status = status;
        } else {
            stories.push(Storyline {
                id: key.into(),
                title,
                color,
                summary,
                status,
                beats: vec![],
            });
        }
        return Ok(None);
    }
    let i = index.ok_or(NotFound)?;
    let beats = &mut stories[i].beats;
    match change {
        Change::Beat {
            beat_id,
            title,
            description,
            status,
            scene_id,
            anchor,
            index,
        } => {
            check_name(&title)?;
            let existing = beat_id
                .map(|id| beats.iter().position(|b| b.id == id).ok_or(NotFound))
                .transpose()?;
            let at = index.or(existing).unwrap_or(beats.len());
            let (id, payoff) = if let Some(n) = existing {
                let old = beats.remove(n);
                (old.id, old.payoff)
            } else {
                (fresh(), None)
            };
            if at > beats.len() {
                return Err(Invalid("Beat position outside storyline"));
            }
            beats.insert(
                at,
                Beat {
                    id: id.clone(),
                    title,
                    description,
                    status,
                    scene_id,
                    anchor,
                    payoff,
                },
            );
            Ok(Some(id))
        }
        Change::Outline { cards } => {
            if cards.is_empty() || cards.len() > 10_000 {
                return Err(Invalid("Expected 1 to 10000 beats"));
            }
            let start = beats.len();
            for card in cards {
                check_name(&card.title)?;
                beats.push(Beat {
                    id: fresh(),
                    title: card.title,
                    description: card.description,
                    status: Status::Draft,
                    scene_id: None,
                    anchor: None,
                    payoff: None,
                });
            }
            Ok(Some(beats[start].id.clone()))
        }
        Change::MoveBeat { beat_id, index } => {
            let from = beats.iter().position(|b| b.id == beat_id).ok_or(NotFound)?;
            if index >= beats.len() {
                return Err(Invalid("Beat position outside storyline"));
            }
            let beat = beats.remove(from);
            beats.insert(index, beat);
            Ok(Some(beat_id))
        }
        Change::Payoff { beat_id, payoff } => {
            next.set_payoff(key, &beat_id, Some(payoff))?;
            Ok(Some(beat_id))
        }
        Change::RemovePayoff { beat_id } => {
            next.set_payoff(key, &beat_id, None)?;
            Ok(Some(beat_id))
        }
        Change::RemoveBeat { beat_id } => {
            let index = beats.iter().position(|b| b.id == beat_id).ok_or(NotFound)?;
            beats.remove(index);
            Ok(None)
        }
        Change::RemoveStoryline => {
            if !beats.is_empty() {
                return Err(Invalid("Remove the beats before deleting this storyline"));
            }
            stories.remove(i);
            if stories.is_empty() {
                next.storylines = None;
            }
            Ok(None)
        }
        Change::Storyline { .. } => unreachable!(),
    }
}

// The receipt table already checked the author, exact payload and unchanged
// revision. Recover generated IDs by position, even for repeated beat names.
pub(super) fn replay(project: &Project, payload: Value) -> Result<Value> {
    let Edit {
        storyline_id,
        change,
        ..
    } = parse(payload)?;
    let stories = project.storylines.as_deref().unwrap_or_default();
    let story = match (&change, &storyline_id) {
        (Change::RemoveStoryline, _) => None,
        (_, Some(id)) => Some(stories.iter().find(|s| s.id == *id).ok_or(Corrupt)?),
        (_, None) => Some(stories.last().ok_or(Corrupt)?),
    };
    let beat_id = match change {
        Change::MoveBeat { beat_id, .. }
        | Change::Payoff { beat_id, .. }
        | Change::RemovePayoff { beat_id }
        | Change::Beat {
            beat_id: Some(beat_id),
            ..
        } => Some(beat_id),
        Change::Beat { index, .. } => {
            let beats = &story.ok_or(Corrupt)?.beats;
            let beat = match index {
                Some(at) => beats.get(at),
                None => beats.last(),
            };
            Some(beat.ok_or(Corrupt)?.id.clone())
        }
        Change::Outline { cards } => {
            let beats = &story.ok_or(Corrupt)?.beats;
            let first = beats.len().checked_sub(cards.len()).ok_or(Corrupt)?;
            Some(beats.get(first).ok_or(Corrupt)?.id.clone())
        }
        _ => None,
    };
    Ok(
        json!({"id":project.id,"revision":project.revision,"updatedAt":project.updated_at,
        "storylineId":story.map(|s| &s.id),"beatId":beat_id}),
    )
}

impl Store {
    pub(crate) fn save_script_storyline(
        &self,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let Edit {
            id,
            revision,
            storyline_id,
            change,
        } = parse(payload)?;
        let (head, directory, previous, data) = self.script_metadata(&id, revision)?;
        let new = storyline_id.is_none();
        let key = storyline_id.unwrap_or_else(fresh);
        let remove = matches!(change, Change::RemoveStoryline);
        {
            let verified = self.verified_paged(&id, revision, &head)?;
            if remove
                && (verified.story_scenes.contains_key(&key) || references(&previous, &key) > 0)
            {
                return Err(Invalid("This storyline is still in use"));
            }
            // The previous snapshot is verified. Only the new target of this
            // beat needs to be read, even when other beats have line anchors.
            if let Change::Beat {
                scene_id, anchor, ..
            } = &change
            {
                if let Some(scene_id) = scene_id {
                    let position = *verified.positions.get(scene_id).ok_or(NotFound)?;
                    if let Some(anchor) = anchor {
                        let location = SceneRequest {
                            id: id.clone(),
                            revision,
                            position,
                            scene_id: scene_id.clone(),
                        };
                        let valid = self.at_scene(location, |scene, _| match anchor.kind {
                            AnchorKind::Line => scene.blocks.iter().any(|b| b.id == anchor.id),
                            AnchorKind::Choice => scene.choices.iter().any(|c| c.id == anchor.id),
                        })?;
                        if !valid {
                            return Err(Invalid("Choose a line or choice in the beat's scene"));
                        }
                    }
                } else if anchor.is_some() {
                    return Err(Invalid("A beat anchor needs a scene"));
                }
            }
        }
        let mut next = decode(&id, revision, &data)?;
        let beat_id = apply(&mut next, &key, new, change)?;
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
            json!({"id":id,"revision":saved.revision,"updatedAt":saved.updated_at,
            "storylineId":(!remove).then_some(key),"beatId":beat_id}),
        )
    }
}
