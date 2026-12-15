//! Stable identities shared by bookmarks and the reference pane. Individual
//! records can move between containers without losing their identity.
use crate::model::{OutlineItem, Project};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Scene,
    Block,
    Choice,
    Character,
    Location,
    Storyline,
    Beat,
    Objective,
    Stage,
    Fact,
    Element,
    Event,
    Variable,
    Entry,
    Asset,
    Relationship,
    Turn,
    Group,
}

fn groups<'a>(items: &'a [OutlineItem], f: &mut impl FnMut(Kind, &'a str, &'a str)) {
    for item in items {
        if let OutlineItem::Group {
            id,
            title,
            children,
            ..
        } = item
        {
            f(Kind::Group, id, title);
            groups(children, f);
        }
    }
}

pub(crate) fn visit<'a>(p: &'a Project, mut f: impl FnMut(Kind, &'a str, &'a str)) {
    for scene in &p.scenes {
        f(Kind::Scene, &scene.id, &scene.title);
        for line in &scene.blocks {
            f(Kind::Block, &line.id, &line.text);
        }
        for choice in &scene.choices {
            f(Kind::Choice, &choice.id, &choice.label);
        }
    }
    if let Some(tree) = &p.outline {
        groups(tree, &mut f);
    }
    for character in &p.characters {
        f(Kind::Character, &character.id, &character.name);
    }
    for location in p.locations.iter().flatten() {
        f(Kind::Location, &location.id, &location.name);
    }
    for storyline in p.storylines.iter().flatten() {
        f(Kind::Storyline, &storyline.id, &storyline.title);
        for beat in &storyline.beats {
            f(Kind::Beat, &beat.id, &beat.title);
        }
    }
    for objective in p.objectives.iter().flatten() {
        f(Kind::Objective, &objective.id, &objective.title);
        for stage in &objective.stages {
            f(Kind::Stage, &stage.id, &stage.title);
        }
    }
    for fact in p.facts.iter().flatten() {
        f(Kind::Fact, &fact.id, &fact.title);
    }
    for element in p.elements.iter().flatten() {
        f(Kind::Element, &element.id, &element.name);
    }
    for event in p.events.iter().flatten() {
        f(Kind::Event, &event.id, &event.title);
    }
    for variable in p.variables.iter().flatten() {
        f(Kind::Variable, &variable.id, &variable.name);
    }
    if let Some(world) = &p.world {
        for entry in &world.entries {
            f(Kind::Entry, &entry.id, &entry.name);
        }
    }
    for asset in p.assets.iter().flatten() {
        f(Kind::Asset, &asset.id, &asset.name);
    }
    for relationship in p.relationships.iter().flatten() {
        f(Kind::Relationship, &relationship.id, &relationship.label);
        for turn in relationship.turns.iter().flatten() {
            f(Kind::Turn, &turn.id, &turn.label);
        }
    }
}
