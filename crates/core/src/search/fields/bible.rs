use super::{Field, Index, Project, Result, Visitor};
use crate::bible::Profile;

fn profile(
    row: Field<'_>,
    data: &mut Profile,
    names: &Index,
    visit: &mut Visitor<'_>,
) -> Result<()> {
    for (field, source) in [
        ("role", &mut data.role),
        ("age", &mut data.age),
        ("gender", &mut data.gender),
        ("occupation", &mut data.occupation),
        ("goals", &mut data.goals),
        ("conflict", &mut data.conflict),
        ("arc", &mut data.arc),
        ("backstory", &mut data.backstory),
        ("personality", &mut data.personality),
        ("voice", &mut data.voice),
        ("actor", &mut data.actor),
        ("pronunciation", &mut data.pronunciation),
        ("notes", &mut data.notes),
    ] {
        if let Some(text) = source {
            row.write(visit, field, text)?;
        }
    }
    if let Some(aliases) = &data.aliases {
        row.read(visit, "aliases", aliases)?;
    }
    for field in data.fields.iter().flatten() {
        let custom = row.detail(&field.name);
        custom.read(visit, "customField", &field.name)?;
        custom.read(visit, "customField", &field.value)?;
    }
    row.assets(
        visit,
        names,
        data.portrait.as_deref(),
        data.asset_ids.as_deref().unwrap_or_default(),
    )
}

pub(super) fn visit(p: &mut Project, names: &Index, visit: &mut Visitor<'_>) -> Result<()> {
    for character in &mut p.characters {
        let row = Field::new("characters", "character", &character.id, &character.name);
        row.read(visit, "name", &character.name)?;
        row.read(visit, "id", &character.id)?;
        row.write(visit, "description", &mut character.description)?;
        if let Some(data) = &mut character.profile {
            profile(row, data, names, visit)?;
        }
    }
    for location in p.locations.iter_mut().flatten() {
        let row = Field::new("locations", "location", &location.id, &location.name);
        row.read(visit, "name", &location.name)?;
        row.read(visit, "id", &location.id)?;
        row.write(visit, "description", &mut location.description)?;
        row.assets(
            visit,
            names,
            location.map_id.as_deref(),
            location.asset_ids.as_deref().unwrap_or_default(),
        )?;
    }
    for floor in p.floors.iter().flatten() {
        let id = &floor.location_id;
        let row = Field::new("locations", "location", id, &names.locations[id]).detail(&floor.name);
        Field {
            parent_id: Some(&floor.id),
            ..row
        }
        .read(visit, "floorName", &floor.name)?;
        row.assets(visit, names, floor.asset_id.as_deref(), &[])?;
    }
    for mark in p.map_marks.iter_mut().flatten() {
        let id = &mark.location_id;
        let row = Field {
            parent_id: Some(&mark.id),
            ..Field::new("locations", "location", id, &names.locations[id]).detail(&mark.label)
        };
        row.read(visit, "markLabel", &mark.label)?;
        row.write(visit, "markNotes", &mut mark.notes)?;
    }
    for asset in p.assets.iter_mut().flatten() {
        let row = Field::new("assets", "asset", &asset.id, &asset.name);
        row.read(visit, "name", &asset.name)?;
        row.read(visit, "id", &asset.id)?;
        row.write(visit, "description", &mut asset.description)?;
        row.read(visit, "mime", &asset.mime)?;
    }
    for link in p.relationships.iter_mut().flatten() {
        let title = format!(
            "{} → {}",
            names
                .characters
                .get(&link.from)
                .ok_or(crate::Error::Corrupt)?,
            names
                .characters
                .get(&link.to)
                .ok_or(crate::Error::Corrupt)?
        );
        let row = Field::new("relationships", "relationship", &link.id, &title);
        row.read(visit, "id", &link.id)?;
        row.write(visit, "label", &mut link.label)?;
        row.write(visit, "description", &mut link.description)?;
        row.link(visit, "link", &names.characters, &link.from)?;
        row.link(visit, "link", &names.characters, &link.to)?;
        for turn in link.turns.iter_mut().flatten() {
            let change = Field {
                kind: "turn",
                id: &turn.id,
                parent_id: Some(&link.id),
                ..row
            };
            change.read(visit, "id", &turn.id)?;
            change.write(visit, "label", &mut turn.label)?;
            change.write(visit, "description", &mut turn.description)?;
            if let Some(id) = &turn.scene_id {
                change.link(visit, "link", &names.scenes, id)?;
            }
        }
    }
    for variable in p.variables.iter_mut().flatten() {
        let row = Field::new("variables", "variable", &variable.id, &variable.name);
        row.read(visit, "name", &variable.name)?;
        row.read(visit, "id", &variable.id)?;
        row.write(visit, "description", &mut variable.description)?;
        for option in variable.options.iter().flatten() {
            row.read(visit, "option", option)?;
        }
    }
    Ok(())
}
