use super::{Field, Index, Names, Project, Result, Visitor};
use crate::{
    model::OutlineItem,
    objectives::{Objective, TriggerKind},
};

fn groups(items: &mut [OutlineItem], visit: &mut Visitor<'_>) -> Result<()> {
    for item in items {
        // Scene leaves are already covered in script order.
        if let OutlineItem::Group {
            id,
            title,
            summary,
            children,
            ..
        } = item
        {
            let row = Field::new("structure", "group", id, title);
            row.read(visit, "title", title)?;
            row.read(visit, "id", id)?;
            row.write(visit, "summary", summary)?;
            groups(children, visit)?;
        }
    }
    Ok(())
}

fn objective(goal: &mut Objective, names: &Index, visit: &mut Visitor<'_>) -> Result<()> {
    let title = goal.title.clone();
    let row = Field::new("objectives", "objective", &goal.id, &title);
    let changed = row.write(visit, "title", &mut goal.title)?;
    row.read(visit, "id", &goal.id)?;
    row.write(visit, "notes", &mut goal.notes)?;
    row.translations(visit, &mut goal.translations, changed, None)?;
    for (target, table) in [
        (&goal.character_id, &names.characters),
        (&goal.location_id, &names.locations),
        (&goal.storyline_id, &names.storylines),
    ] {
        if let Some(id) = target {
            row.link(visit, "link", table, id)?;
        }
    }
    let mut previous = Names::new();
    for stage in &mut goal.stages {
        let item = Field {
            kind: "stage",
            id: &stage.id,
            parent_id: Some(&goal.id),
            title: &stage.title,
            detail: Some(&title),
            ..row
        };
        item.read(visit, "title", &stage.title)?;
        item.read(visit, "id", &stage.id)?;
        let changed = item.write(visit, "text", &mut stage.text)?;
        item.write(visit, "notes", &mut stage.notes)?;
        item.translations(visit, &mut stage.translations, changed, None)?;
        if let Some(trigger) = &stage.trigger {
            let table = match trigger.kind {
                TriggerKind::Choice => &names.choices,
                TriggerKind::Scene => &names.scenes,
            };
            item.link(visit, "trigger", table, &trigger.target)?;
        }
        for id in &stage.requires {
            item.link(visit, "requires", &previous, id)?;
        }
        previous.insert(stage.id.clone(), stage.title.clone());
    }
    Ok(())
}

pub(super) fn visit(p: &mut Project, names: &Index, visit: &mut Visitor<'_>) -> Result<()> {
    for arc in p.storylines.iter_mut().flatten() {
        let row = Field::new("storylines", "storyline", &arc.id, &arc.title);
        row.read(visit, "title", &arc.title)?;
        row.read(visit, "id", &arc.id)?;
        row.write(visit, "summary", &mut arc.summary)?;
        row.read(visit, "status", arc.status.label())?;
        for beat in &mut arc.beats {
            let step = Field {
                kind: "beat",
                id: &beat.id,
                parent_id: Some(&arc.id),
                title: &beat.title,
                detail: Some(&arc.title),
                ..row
            };
            step.read(visit, "title", &beat.title)?;
            step.read(visit, "id", &beat.id)?;
            step.write(visit, "description", &mut beat.description)?;
            step.read(visit, "status", beat.status.label())?;
            if let Some(id) = &beat.scene_id {
                step.link(visit, "link", &names.scenes, id)?;
            }
        }
    }
    for item in p.objectives.iter_mut().flatten() {
        objective(item, names, visit)?;
    }
    for fact in p.facts.iter_mut().flatten() {
        let title = fact.title.clone();
        let row = Field::new("knowledge", "fact", &fact.id, &title);
        row.write(visit, "title", &mut fact.title)?;
        row.read(visit, "id", &fact.id)?;
        row.write(visit, "notes", &mut fact.notes)?;
    }
    for element in p.elements.iter_mut().flatten() {
        let name = element.name.clone();
        let row = Field::new("breakdown", "element", &element.id, &name);
        row.write(visit, "name", &mut element.name)?;
        row.read(visit, "id", &element.id)?;
        row.write(visit, "notes", &mut element.notes)?;
        row.write(visit, "owner", &mut element.owner)?;
    }
    for event in p.events.iter_mut().flatten() {
        let row = Field::new("chronology", "event", &event.id, &event.title);
        row.read(visit, "title", &event.title)?;
        row.read(visit, "id", &event.id)?;
        row.write(visit, "description", &mut event.description)?;
        row.read(visit, "branch", &event.branch)?;
        row.read(visit, "status", event.status.label())?;
        if let Some(id) = &event.scene_id {
            row.link(visit, "link", &names.scenes, id)?;
        }
        if let Some(id) = &event.location_id {
            row.link(visit, "link", &names.locations, id)?;
        }
        row.links(visit, &names.characters, &event.character_ids)?;
        row.links(visit, &names.storylines, &event.storyline_ids)?;
        for dependency in &event.after {
            row.link(visit, "requires", &names.events, &dependency.event_id)?;
        }
    }
    if let Some(items) = &mut p.outline {
        groups(items, visit)?;
    }
    Ok(())
}
