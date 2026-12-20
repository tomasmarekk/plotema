use super::{Field, Index, Result, Visitor};
use crate::{
    Error::Invalid,
    world::{FieldKind, FieldValue, Target, World},
};
use std::collections::HashMap;

pub(super) fn visit(world: &mut World, names: &Index, visit: &mut Visitor<'_>) -> Result<()> {
    let templates = world
        .templates
        .iter()
        .map(|t| (t.id.as_str(), t))
        .collect::<HashMap<_, _>>();
    for entry in &mut world.entries {
        let template = templates
            .get(entry.template_id.as_str())
            .ok_or(crate::Error::Corrupt)?;
        let row = Field::new("world", "entry", &entry.id, &entry.name).detail(&template.name);
        row.read(visit, "name", &entry.name)?;
        row.read(visit, "id", &entry.id)?;
        row.write(visit, "description", &mut entry.description)?;
        row.read(visit, "aliases", &entry.aliases)?;
        row.read(visit, "tags", &entry.tags)?;
        row.read(visit, "status", entry.status.label())?;
        row.read(visit, "template", &template.name)?;
        row.read(visit, "template", &template.id)?;
        // Iterate in the designer's order. List values are option IDs in
        // storage, so resolve the display strings before matching them.
        for schema in &template.fields {
            let Some(value) = entry.values.get(&schema.id) else {
                continue;
            };
            let cell = row.detail(&schema.name);
            cell.read(visit, "customField", &schema.name)?;
            match value {
                FieldValue::Text(id) if matches!(schema.kind, FieldKind::List) => {
                    let display = schema
                        .option_name(id)
                        .ok_or(Invalid("Unknown world option"))?;
                    cell.read(visit, "customField", display)?;
                }
                FieldValue::Text(text) => cell.read(visit, "customField", text)?,
                FieldValue::Number(n) => cell.read(visit, "customField", &n.to_string())?,
                FieldValue::Switch(b) => {
                    cell.read(visit, "customField", if *b { "true" } else { "false" })?
                }
            }
        }
        for link in &entry.links {
            let table = match link.kind {
                Target::Scene => &names.scenes,
                Target::Entry => &names.entries,
                Target::Character => &names.characters,
                Target::Location => &names.locations,
                Target::Storyline => &names.storylines,
                Target::Variable => &names.variables,
            };
            row.read(visit, "label", &link.label)?;
            row.link(visit, "link", table, &link.target)?;
        }
        row.assets(visit, names, None, &entry.asset_ids)?;
    }
    Ok(())
}
