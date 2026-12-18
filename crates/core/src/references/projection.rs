use super::{
    Kind, SceneSource,
    context::{Context, MAX_LINKS},
};
use crate::{
    Error::NotFound,
    Result,
    model::{OutlineItem, Project, Scene},
    world::Target,
};
use serde_json::{Value, json};
use std::collections::HashSet;

pub(crate) fn read(
    p: &Project,
    kind: Kind,
    id: &str,
    source: &impl SceneSource,
) -> Result<(Value, Value)> {
    let mut context = Context::default();
    match record(p, kind, id, &mut context, source) {
        Ok(value) => {
            if matches!(
                kind,
                Kind::Character | Kind::Location | Kind::Storyline | Kind::Variable | Kind::Entry
            ) && let Some(world) = &p.world
            {
                for entry in &world.entries {
                    if entry
                        .links
                        .iter()
                        .any(|link| link.target == id && world_kind(link.kind) == kind)
                    {
                        context.link(Kind::Entry, &entry.id);
                    }
                }
                for track in p.world_tracks.iter().flatten() {
                    if track
                        .states
                        .iter()
                        .filter_map(|s| s.link.as_ref())
                        .any(|link| link.target == id && world_kind(link.kind) == kind)
                    {
                        context.link(Kind::Entry, &track.entry_id);
                    }
                }
            }
            if matches!(
                kind,
                Kind::Scene | Kind::Character | Kind::Location | Kind::Entry
            ) {
                for mark in p.map_marks.iter().flatten() {
                    if mark
                        .link
                        .as_ref()
                        .is_some_and(|link| link.target == id && world_kind(link.kind) == kind)
                    {
                        context.link(Kind::Location, &mark.location_id);
                    }
                }
            }
            if kind == Kind::Scene
                && let Some(n) = source.ordinal(id)
            {
                context.ordinal = Some(n);
            }
            // A line's ordinal is local to the scene. The draft journal
            // also needs its owning scene's position in this exact revision.
            if let Some(scene) = context.scene
                && let Some(n) = source.ordinal(&scene.id)
            {
                context.scene_position = Some(n - 1);
            }
            Ok((value, context.finish(p, source)?))
        }
        Err(NotFound) => Ok((Value::Null, json!(Context::default()))),
        Err(error) => Err(error),
    }
}

fn world_kind(kind: Target) -> Kind {
    match kind {
        Target::Scene => Kind::Scene,
        Target::Entry => Kind::Entry,
        Target::Character => Kind::Character,
        Target::Location => Kind::Location,
        Target::Storyline => Kind::Storyline,
        Target::Variable => Kind::Variable,
    }
}

fn record<'a>(
    p: &'a Project,
    kind: Kind,
    id: &str,
    c: &mut Context<'a>,
    source: &impl SceneSource,
) -> Result<Value> {
    match kind {
        Kind::Scene | Kind::Block | Kind::Choice => script(p, kind, id, c).ok_or(NotFound),
        Kind::Group => {
            let tree = p.outline.as_deref().ok_or(NotFound)?;
            let OutlineItem::Group {
                id,
                kind,
                title,
                summary,
                children,
            } = outline(tree, Kind::Group, id, None, c).ok_or(NotFound)?
            else {
                return Err(NotFound);
            };
            // Never send a group's descendants or the summaries of its siblings.
            let mut rows = Vec::new();
            for item in children.iter().take(MAX_LINKS) {
                let (kind, id) = match item {
                    OutlineItem::Scene { id } => (Kind::Scene, id),
                    OutlineItem::Group { id, .. } => (Kind::Group, id),
                };
                c.link(kind, id);
                rows.push(json!({"type":kind,"id":id}));
            }
            c.truncated |= children.len() > MAX_LINKS;
            Ok(
                json!({"type":"group","id":id,"kind":kind,"title":title,"summary":summary,"children":rows}),
            )
        }
        Kind::Character => {
            let person = p
                .characters
                .iter()
                .find(|row| row.id == id)
                .ok_or(NotFound)?;
            if let Some(profile) = &person.profile {
                c.optional(Kind::Asset, &profile.portrait);
                c.links(
                    Kind::Asset,
                    profile.asset_ids.as_deref().unwrap_or_default(),
                );
            }
            for link in p.relationships.iter().flatten() {
                if link.from == id || link.to == id {
                    c.link(Kind::Relationship, &link.id);
                    c.link(
                        Kind::Character,
                        if link.from == id {
                            &link.to
                        } else {
                            &link.from
                        },
                    );
                }
            }
            source.visit(|scene| {
                if scene.cast_ids.iter().flatten().any(|key| key == id)
                    || scene
                        .shots
                        .iter()
                        .flat_map(|s| &s.cast_ids)
                        .any(|key| key == id)
                    || scene.blocks.iter().any(|b| {
                        b.speaker == id
                            || b.meta.as_ref().and_then(|meta| meta.listener.as_deref()) == Some(id)
                    })
                {
                    c.named(Kind::Scene, &scene.id, &scene.title);
                }
                c.full()
            })?;
            for event in p.events.iter().flatten() {
                if event.character_ids.iter().any(|key| key == id) {
                    c.link(Kind::Event, &event.id);
                }
            }
            for objective in p.objectives.iter().flatten() {
                if objective.character_id.as_deref() == Some(id) {
                    c.link(Kind::Objective, &objective.id);
                }
            }
            for fact in p.facts.iter().flatten() {
                if fact.initial.iter().any(|holder| holder == id)
                    || fact
                        .events
                        .iter()
                        .any(|e| e.character_id == id || e.recipient_id.as_deref() == Some(id))
                {
                    c.link(Kind::Fact, &fact.id);
                }
            }
            Ok(json!(person))
        }
        Kind::Location => {
            let place = p
                .locations
                .as_ref()
                .ok_or(NotFound)?
                .iter()
                .find(|row| row.id == id)
                .ok_or(NotFound)?;
            c.optional(Kind::Asset, &place.map_id);
            c.links(Kind::Asset, place.asset_ids.as_deref().unwrap_or_default());
            for floor in p.floors.iter().flatten().filter(|f| f.location_id == id) {
                c.floors.push(floor);
                c.optional(Kind::Asset, &floor.asset_id);
            }
            for mark in p.map_marks.iter().flatten().filter(|m| m.location_id == id) {
                if let Some(link) = &mark.link {
                    c.link(world_kind(link.kind), &link.target);
                }
            }
            source.visit(|scene| {
                if scene.location_id.as_deref() == Some(id) {
                    c.named(Kind::Scene, &scene.id, &scene.title);
                }
                c.full()
            })?;
            for event in p.events.iter().flatten() {
                if event.location_id.as_deref() == Some(id) {
                    c.link(Kind::Event, &event.id);
                }
            }
            Ok(json!(place))
        }
        Kind::Storyline => {
            let story = p
                .storylines
                .as_ref()
                .ok_or(NotFound)?
                .iter()
                .find(|row| row.id == id)
                .ok_or(NotFound)?;
            for beat in &story.beats {
                c.link(Kind::Beat, &beat.id);
                c.optional(Kind::Scene, &beat.scene_id);
            }
            source.visit(|scene| {
                if scene.storyline_ids.iter().flatten().any(|key| key == id) {
                    c.named(Kind::Scene, &scene.id, &scene.title);
                }
                c.full()
            })?;
            Ok(json!(story))
        }
        Kind::Beat => {
            for story in p.storylines.iter().flatten() {
                if let Some((i, beat)) = story.beats.iter().enumerate().find(|(_, b)| b.id == id) {
                    c.parent(Kind::Storyline, &story.id, &story.title);
                    c.ordinal = Some(i + 1);
                    c.optional(Kind::Scene, &beat.scene_id);
                    return Ok(json!(beat));
                }
            }
            Err(NotFound)
        }
        Kind::Objective => {
            let objective = p
                .objectives
                .as_ref()
                .ok_or(NotFound)?
                .iter()
                .find(|row| row.id == id)
                .ok_or(NotFound)?;
            c.optional(Kind::Character, &objective.character_id);
            c.optional(Kind::Storyline, &objective.storyline_id);
            c.optional(Kind::Location, &objective.location_id);
            for stage in &objective.stages {
                c.link(Kind::Stage, &stage.id);
                c.stage(stage);
            }
            Ok(json!(objective))
        }
        Kind::Stage => {
            for objective in p.objectives.iter().flatten() {
                if let Some((i, stage)) = objective
                    .stages
                    .iter()
                    .enumerate()
                    .find(|(_, s)| s.id == id)
                {
                    c.parent(Kind::Objective, &objective.id, &objective.title);
                    c.ordinal = Some(i + 1);
                    c.stage(stage);
                    return Ok(json!(stage));
                }
            }
            Err(NotFound)
        }
        Kind::Fact => {
            let fact = p
                .facts
                .as_ref()
                .ok_or(NotFound)?
                .iter()
                .find(|f| f.id == id)
                .ok_or(NotFound)?;
            c.links(Kind::Character, &fact.initial);
            for event in &fact.events {
                c.link(Kind::Character, &event.character_id);
                c.optional(Kind::Character, &event.recipient_id);
            }
            for event in &fact.events {
                c.optional(Kind::Block, &event.block_id);
            }
            Ok(json!(fact))
        }
        Kind::Element => {
            let item = p
                .elements
                .as_ref()
                .ok_or(NotFound)?
                .iter()
                .find(|e| e.id == id)
                .ok_or(NotFound)?;
            c.optional(Kind::Entry, &item.entry_id);
            let mut scenes = HashSet::new();
            let mut blocks = HashSet::new();
            let mut tags = Vec::new();
            let mut remaining = 512 * 1024;
            for tag in p.breakdown.iter().flatten().filter(|t| t.element_id == id) {
                if tags.len() == MAX_LINKS {
                    c.truncated = true;
                    break;
                }
                let bytes = serde_json::to_vec(tag)
                    .map_err(|_| crate::Error::Corrupt)?
                    .len()
                    + 1;
                if bytes > remaining {
                    c.truncated = true;
                    break;
                }
                remaining -= bytes;
                tags.push(tag);
                if let Some(key) = &tag.anchor.block_id {
                    blocks.insert(key);
                } else {
                    scenes.insert(&tag.anchor.scene_id);
                }
            }
            c.tags = Some(tags);
            // Resolve paragraph links in this revision, even after a scene
            // split. A missing paragraph is never a scene-level need.
            source.visit(|scene| {
                if scenes.contains(&scene.id) {
                    c.named(Kind::Scene, &scene.id, &scene.title);
                }
                for block in &scene.blocks {
                    if blocks.contains(&block.id) {
                        c.named(Kind::Scene, &scene.id, &scene.title);
                        c.named(Kind::Block, &block.id, &block.text);
                    }
                }
                c.full()
            })?;
            Ok(json!(item))
        }
        Kind::Event => {
            let event = p
                .events
                .as_ref()
                .ok_or(NotFound)?
                .iter()
                .find(|row| row.id == id)
                .ok_or(NotFound)?;
            c.calendar_origin = p.calendar_origin.as_deref();
            c.optional(Kind::Scene, &event.scene_id);
            c.optional(Kind::Location, &event.location_id);
            c.links(Kind::Character, &event.character_ids);
            c.links(Kind::Storyline, &event.storyline_ids);
            for prerequisite in &event.after {
                c.link(Kind::Event, &prerequisite.event_id);
            }
            Ok(json!(event))
        }
        Kind::Variable => {
            let variable = p
                .variables
                .as_ref()
                .ok_or(NotFound)?
                .iter()
                .find(|row| row.id == id)
                .ok_or(NotFound)?;
            source.visit(|scene| {
                for choice in &scene.choices {
                    if choice.logic.as_ref().is_some_and(|logic| {
                        logic.tests.iter().any(|test| test.variable == id)
                            || logic.effects.iter().any(|effect| effect.variable == id)
                    }) {
                        c.named(Kind::Scene, &scene.id, &scene.title);
                        c.named(Kind::Choice, &choice.id, &choice.label);
                    }
                }
                c.full()
            })?;
            Ok(json!(variable))
        }
        Kind::Entry => {
            let world = p.world.as_ref().ok_or(NotFound)?;
            let entry = world
                .entries
                .iter()
                .find(|row| row.id == id)
                .ok_or(NotFound)?;
            c.template = world.templates.iter().find(|t| t.id == entry.template_id);
            c.optional(Kind::Asset, &entry.cover);
            c.links(Kind::Asset, &entry.asset_ids);
            for link in &entry.links {
                c.link(world_kind(link.kind), &link.target);
            }
            for track in p.world_tracks.iter().flatten().filter(|t| t.entry_id == id) {
                for state in &track.states {
                    if let Some(link) = &state.link {
                        c.link(world_kind(link.kind), &link.target);
                    }
                    c.optional(Kind::Asset, &state.asset_id);
                }
                for event in &track.events {
                    c.optional(Kind::Block, &event.block_id);
                }
            }
            for element in p.elements.iter().flatten() {
                if element.entry_id.as_deref() == Some(id) {
                    c.link(Kind::Element, &element.id);
                }
            }
            Ok(json!(entry))
        }
        Kind::Asset => {
            let file = p
                .assets
                .as_ref()
                .ok_or(NotFound)?
                .iter()
                .find(|row| row.id == id)
                .ok_or(NotFound)?;
            source.visit(|scene| {
                if scene.asset_ids.iter().flatten().any(|key| key == id)
                    || scene
                        .shots
                        .iter()
                        .flat_map(|s| &s.panels)
                        .any(|p| p.image_id.as_deref() == Some(id))
                    || scene
                        .blocks
                        .iter()
                        .filter_map(|b| b.timing.as_ref())
                        .any(|t| t.audio_id.as_deref() == Some(id))
                {
                    c.named(Kind::Scene, &scene.id, &scene.title);
                }
                c.full()
            })?;
            for person in &p.characters {
                if person.profile.as_ref().is_some_and(|profile| {
                    profile.portrait.as_deref() == Some(id)
                        || profile.asset_ids.iter().flatten().any(|key| key == id)
                }) {
                    c.link(Kind::Character, &person.id);
                }
            }
            let floor_owners: HashSet<_> = p
                .floors
                .iter()
                .flatten()
                .filter(|f| f.asset_id.as_deref() == Some(id))
                .map(|f| f.location_id.as_str())
                .collect();
            for place in p.locations.iter().flatten() {
                if place.map_id.as_deref() == Some(id)
                    || place.asset_ids.iter().flatten().any(|key| key == id)
                    || floor_owners.contains(place.id.as_str())
                {
                    c.link(Kind::Location, &place.id);
                }
            }
            if let Some(world) = &p.world {
                for entry in &world.entries {
                    if entry.cover.as_deref() == Some(id)
                        || entry.asset_ids.iter().any(|key| key == id)
                    {
                        c.link(Kind::Entry, &entry.id);
                    }
                }
            }
            for track in p.world_tracks.iter().flatten() {
                if track
                    .states
                    .iter()
                    .any(|s| s.asset_id.as_deref() == Some(id))
                {
                    c.link(Kind::Entry, &track.entry_id);
                }
            }
            Ok(json!(file))
        }
        Kind::Relationship => {
            let pair = p
                .relationships
                .as_ref()
                .ok_or(NotFound)?
                .iter()
                .find(|row| row.id == id)
                .ok_or(NotFound)?;
            c.link(Kind::Character, &pair.from);
            c.link(Kind::Character, &pair.to);
            for turn in pair.turns.iter().flatten() {
                c.link(Kind::Turn, &turn.id);
                c.optional(Kind::Scene, &turn.scene_id);
            }
            Ok(json!(pair))
        }
        Kind::Turn => {
            for pair in p.relationships.iter().flatten() {
                if let Some((i, turn)) = pair
                    .turns
                    .iter()
                    .flatten()
                    .enumerate()
                    .find(|(_, t)| t.id == id)
                {
                    c.parent(Kind::Relationship, &pair.id, &pair.label);
                    c.ordinal = Some(i + 1);
                    c.link(Kind::Character, &pair.from);
                    c.link(Kind::Character, &pair.to);
                    c.optional(Kind::Scene, &turn.scene_id);
                    return Ok(json!(turn));
                }
            }
            Err(NotFound)
        }
    }
}

fn script<'a>(p: &'a Project, kind: Kind, id: &str, c: &mut Context<'a>) -> Option<Value> {
    for (index, scene) in p.scenes.iter().enumerate() {
        // Add the direct target's links first. In a long scene the selected
        // dialogue's speaker, listener and audio should remain available.
        let (ordinal, record) = match kind {
            Kind::Scene if scene.id == id => {
                if let Some(tree) = &p.outline {
                    outline(tree, kind, id, None, c);
                }
                (index + 1, json!(scene))
            }
            Kind::Block => {
                let Some((i, block)) = scene.blocks.iter().enumerate().find(|(_, b)| b.id == id)
                else {
                    continue;
                };
                c.block(block);
                (i + 1, json!(block))
            }
            Kind::Choice => {
                let Some((i, choice)) = scene.choices.iter().enumerate().find(|(_, b)| b.id == id)
                else {
                    continue;
                };
                c.choice(choice);
                (i + 1, json!(choice))
            }
            _ => continue,
        };
        if kind != Kind::Scene {
            c.scene = Some(scene);
            c.scene_position = Some(index);
            c.parent(Kind::Scene, &scene.id, &scene.title);
        }
        c.ordinal = Some(ordinal);
        c.line_fields = p.line_fields.as_deref();
        if kind != Kind::Choice
            && (p.facts.is_some() || p.breakdown.is_some() || p.world_tracks.is_some())
        {
            let ids: HashSet<_> = if kind == Kind::Block {
                [id].into()
            } else {
                scene.blocks.iter().map(|b| b.id.as_str()).collect()
            };
            for fact in p.facts.iter().flatten() {
                if fact
                    .events
                    .iter()
                    .any(|event| event.block_id.as_deref().is_some_and(|b| ids.contains(b)))
                {
                    c.link(Kind::Fact, &fact.id);
                }
            }
            for tag in p.breakdown.iter().flatten() {
                let linked = match &tag.anchor.block_id {
                    Some(key) => ids.contains(key.as_str()),
                    None => kind == Kind::Scene && tag.anchor.scene_id == id,
                };
                if linked {
                    c.link(Kind::Element, &tag.element_id);
                }
            }
            for track in p.world_tracks.iter().flatten() {
                if track
                    .events
                    .iter()
                    .any(|event| event.block_id.as_deref().is_some_and(|b| ids.contains(b)))
                {
                    c.link(Kind::Entry, &track.entry_id);
                }
            }
        }
        scene_links(c, scene);
        if !scene.shots.is_empty() {
            // Orphaned links remain on the cut for repair, but cannot open
            // a reference or resolve an image from a different revision.
            let cast: HashSet<_> = p.characters.iter().map(|person| &person.id).collect();
            let images: HashSet<_> = p.assets.iter().flatten().map(|asset| &asset.id).collect();
            for shot in &scene.shots {
                for id in &shot.cast_ids {
                    if cast.contains(id) {
                        c.link(Kind::Character, id);
                    }
                }
                for id in shot
                    .panels
                    .iter()
                    .filter_map(|panel| panel.image_id.as_ref())
                {
                    if images.contains(id) {
                        c.link(Kind::Asset, id);
                    }
                }
            }
        }
        return Some(record);
    }
    None
}

fn scene_links<'a>(c: &mut Context<'a>, scene: &'a Scene) {
    c.optional(Kind::Location, &scene.location_id);
    c.links(
        Kind::Storyline,
        scene.storyline_ids.as_deref().unwrap_or_default(),
    );
    for line in &scene.blocks {
        c.block(line);
    }
    for choice in &scene.choices {
        c.choice(choice);
    }
    c.links(
        Kind::Character,
        scene.cast_ids.as_deref().unwrap_or_default(),
    );
    c.links(Kind::Asset, scene.asset_ids.as_deref().unwrap_or_default());
}

fn outline<'a>(
    rows: &'a [OutlineItem],
    kind: Kind,
    id: &str,
    parent: Option<(&'a str, &'a str)>,
    c: &mut Context<'a>,
) -> Option<&'a OutlineItem> {
    for (i, row) in rows.iter().enumerate() {
        let matches = match row {
            OutlineItem::Scene { id: key } => kind == Kind::Scene && key == id,
            OutlineItem::Group {
                id: key,
                title,
                children,
                ..
            } => {
                if kind == Kind::Group && key == id {
                    true
                } else if let Some(found) = outline(children, kind, id, Some((key, title)), c) {
                    return Some(found);
                } else {
                    false
                }
            }
        };
        if matches {
            if let Some((key, title)) = parent {
                c.parent(Kind::Group, key, title);
            }
            c.ordinal = Some(i + 1);
            return Some(row);
        }
    }
    None
}
