use super::{Field, Index, Project, Result, Visitor};
use crate::{
    logic::{Variable, Variables},
    merge::approvals::invalidate_words,
    model::{Choice, Kind, Scene},
    production::Field as Column,
};
use std::collections::HashMap;

pub(super) fn visit(p: &mut Project, names: &Index, visit: &mut Visitor<'_>) -> Result<()> {
    let inspect = for_scenes(&p.line_fields, &p.variables, names);
    for scene in &mut p.scenes {
        inspect(scene, visit)?;
    }
    Ok(())
}

pub(in crate::search) fn for_scenes<'a>(
    columns: &'a Option<Vec<Column>>,
    variables: &'a Option<Vec<Variable>>,
    names: &'a Index,
) -> impl Fn(&mut Scene, &mut Visitor<'_>) -> Result<()> + 'a {
    let columns = columns
        .iter()
        .flatten()
        .map(|f| (f.id.as_str(), f))
        .collect();
    let variables = variables
        .iter()
        .flatten()
        .map(|v| (v.id.as_str(), v))
        .collect();
    move |scene, visit| {
        let row = Field {
            scene_id: Some(&scene.id),
            ..Field::new("scenes", "scene", &scene.id, &scene.title)
        };
        row.read(visit, "title", &scene.title)?;
        row.read(visit, "id", &scene.id)?;
        row.read(
            visit,
            "productionNumber",
            scene.production_number.as_deref().unwrap_or_default(),
        )?;
        row.read(
            visit,
            "section",
            scene.section.as_deref().unwrap_or_default(),
        )?;
        row.write(visit, "heading", &mut scene.heading)?;
        row.write(visit, "synopsis", &mut scene.synopsis)?;
        row.write(visit, "notes", &mut scene.notes)?;
        row.read(visit, "status", scene.status.label())?;
        row.links(
            visit,
            &names.characters,
            scene.cast_ids.as_deref().unwrap_or_default(),
        )?;
        row.links(
            visit,
            &names.storylines,
            scene.storyline_ids.as_deref().unwrap_or_default(),
        )?;
        if let Some(id) = &scene.location_id {
            row.link(visit, "link", &names.locations, id)?;
        }
        row.assets(
            visit,
            names,
            None,
            scene.asset_ids.as_deref().unwrap_or_default(),
        )?;
        blocks(scene, names, &columns, visit)?;
        for choice in &mut scene.choices {
            decision(choice, &scene.id, &scene.title, names, &variables, visit)?;
        }
        Ok(())
    }
}

fn blocks(
    scene: &mut Scene,
    names: &Index,
    columns: &HashMap<&str, &Column>,
    visit: &mut Visitor<'_>,
) -> Result<()> {
    let mut cue_changed = false;
    for block in &mut scene.blocks {
        let kind = match block.kind {
            Kind::Action => "action",
            Kind::Dialogue => "dialogue",
            Kind::Parenthetical => "parenthetical",
            Kind::Transition => "transition",
        };
        let row = Field {
            scene_id: Some(&scene.id),
            speaker_id: (!block.speaker.is_empty()).then_some(&block.speaker),
            block_kind: Some(kind),
            detail: names.characters.get(&block.speaker).map(String::as_str),
            ..Field::new("script", "block", &block.id, &scene.title)
        };
        let before = (block.kind == Kind::Parenthetical).then(|| block.text.trim().to_owned());
        let rewritten =
            row.write_field(visit, "text", &mut block.text, Some(&mut block.emphasis))?;
        let metadata = Field {
            area: "production",
            detail: None,
            ..row
        };
        metadata.read(visit, "id", &block.id)?;
        metadata.link(visit, "speaker", &names.characters, &block.speaker)?;
        for audio in block.audio_ids() {
            metadata.link(visit, "attachment", &names.assets, audio)?;
        }
        let mut directed = false;
        if let Some(meta) = &mut block.meta {
            if let Some(listener) = &meta.listener {
                metadata.link(visit, "listener", &names.characters, listener)?;
            }
            if let Some(direction) = &mut meta.direction {
                directed = metadata.write(visit, "direction", direction)?;
            }
            if let Some(status) = meta.status {
                metadata.read(visit, "status", status.label())?;
            }
            if let Some(voice) = meta.voice {
                metadata.read(visit, "voice", voice.label())?;
            }
            metadata.read(
                visit,
                "assignee",
                meta.assignee.as_deref().unwrap_or_default(),
            )?;
            metadata.read(visit, "tags", meta.tags.as_deref().unwrap_or_default())?;
            for (id, value) in meta.values.iter().flatten() {
                let column = columns.get(id.as_str()).ok_or(crate::Error::Corrupt)?;
                let cell = metadata.detail(&column.name);
                cell.read(visit, "customField", &column.name)?;
                cell.read(visit, "customField", &column.format(value)?)?;
            }
            row.translations(
                visit,
                &mut meta.translations,
                rewritten,
                meta.voice_tracks.as_mut(),
            )?;
        }
        // Only a preceding parenthetical is part of the spoken line's context.
        // Changes to a translated string never invalidate the source recording.
        if block.kind == Kind::Dialogue && (cue_changed || rewritten || directed) {
            invalidate_words(block, scene.status);
        }
        cue_changed = before.is_some_and(|s| s != block.text.trim());
    }
    Ok(())
}

fn decision(
    choice: &mut Choice,
    scene_id: &str,
    title: &str,
    names: &Index,
    variables: &Variables<'_>,
    visit: &mut Visitor<'_>,
) -> Result<()> {
    let row = Field {
        scene_id: Some(scene_id),
        ..Field::new("choices", "choice", &choice.id, title)
    };
    let changed = row.write(visit, "label", &mut choice.label)?;
    row.read(visit, "id", &choice.id)?;
    row.link(visit, "target", &names.scenes, &choice.target)?;
    let (condition, effect) = choice.display_rules(variables, None);
    row.read(visit, "condition", &condition)?;
    row.read(visit, "effect", &effect)?;
    if let Some(logic) = &choice.logic {
        for test in &logic.tests {
            row.read(visit, "condition", &test.variable)?;
        }
        for effect in &logic.effects {
            row.read(visit, "effect", &effect.variable)?;
        }
    }
    row.translations(visit, &mut choice.translations, changed, None)
}
