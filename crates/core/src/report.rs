//! A dialogue report is a strict projection of a grid selection. The separate
//! translation exchange CSV keeps its fixed schema and round-trip semantics.
use crate::{
    Error::Invalid,
    Result,
    interchange::{check_size, csv_cell},
    model::{Block, Kind, LineMeta, MAX_LINES, Project, Scene, Voice, check_id, check_locale},
    production::{Field, MAX_FIELDS},
};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

const STANDARD: [&str; 11] = [
    "id",
    "scene",
    "speaker",
    "listener",
    "text",
    "translation",
    "status",
    "voice",
    "assignee",
    "tags",
    "direction",
];
pub(super) const MAX_COLUMNS: usize = STANDARD.len() + MAX_FIELDS;

// Views can outlive a field. Reports resolve every field against the exact
// project supplied for export, so a deleted field cannot silently disappear.
pub(super) fn check_column(column: &str) -> Result<()> {
    if let Some(id) = column.strip_prefix("field/") {
        return check_id(&mut HashSet::new(), id);
    }
    if !STANDARD.contains(&column) {
        return Err(Invalid("Unknown dialogue column"));
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    project: Project,
    line_ids: Vec<String>,
    columns: Vec<String>,
    locale: Option<String>,
}

pub(super) fn csv(request: Request) -> Result<String> {
    let Request {
        project,
        line_ids,
        columns,
        locale,
    } = request;
    if !(1..=MAX_COLUMNS).contains(&columns.len()) || !(1..=MAX_LINES).contains(&line_ids.len()) {
        return Err(Invalid("Select dialogue rows and columns for the report"));
    }
    let locale = locale.as_deref().filter(|s| !s.is_empty());
    if let Some(tag) = locale {
        check_locale(tag)?;
    }
    project.validate()?;
    let report = Projection::new(&project, &columns, locale)?;
    let mut out = report.header.clone();
    let names = crate::interchange::cast(&project);
    let mut rows = HashMap::new();
    for scene in &project.scenes {
        for line in &scene.blocks {
            if line.kind == Kind::Dialogue {
                rows.insert(line.id.as_str(), (scene, line));
            }
        }
    }
    for id in line_ids {
        // Removing the row checks identity, kind and uniqueness in one lookup.
        let (scene, line) = rows
            .remove(id.as_str())
            .ok_or(Invalid("Unknown or duplicate dialogue row"))?;
        report.write(&mut out, scene, line, &names)?;
    }
    Ok(out)
}

// Full and paged exports use the same schema, labels, quoting and field conversions.
pub(crate) struct Projection<'a> {
    pub(crate) header: String,
    projection: Vec<(&'a str, Option<&'a Field>)>,
    locale: Option<&'a str>,
}
impl<'a> Projection<'a> {
    pub(crate) fn new(
        project: &'a Project,
        columns: &'a [String],
        locale: Option<&'a str>,
    ) -> Result<Self> {
        if !(1..=MAX_COLUMNS).contains(&columns.len()) {
            return Err(Invalid("Select report columns"));
        }
        let schema = project.line_fields.as_deref().unwrap_or_default();
        let mut headers = HashSet::new();
        let mut projection = Vec::with_capacity(columns.len());
        let mut out = String::from("\u{feff}");
        for column in columns {
            check_column(column)?;
            if column == "translation" && locale.is_none() {
                return Err(Invalid("Select a language for the translation column"));
            }
            let field = column
                .strip_prefix("field/")
                .map(|id| {
                    schema
                        .iter()
                        .find(|f| f.id == id)
                        .ok_or(Invalid("Unknown production field"))
                })
                .transpose()?;
            let header = field.map_or(column.as_str(), |f| f.name.as_str());
            if !headers.insert(header.trim().to_lowercase()) {
                return Err(Invalid("Duplicate report column or header"));
            }
            if !projection.is_empty() {
                out.push(',');
            }
            csv_cell(&mut out, [header])?;
            projection.push((column.as_str(), field));
        }
        out.push_str("\r\n");

        Ok(Self {
            header: out,
            projection,
            locale,
        })
    }
    pub(crate) fn write(
        &self,
        out: &mut String,
        scene: &Scene,
        line: &Block,
        names: &crate::interchange::Names<'_>,
    ) -> Result<()> {
        let locale = self.locale;
        let name = |id: &str| names.get(id).copied().unwrap_or_default();
        let empty = LineMeta::default();
        let meta = line.meta.as_ref().unwrap_or(&empty);
        let target = locale.and_then(|tag| {
            meta.translations
                .as_ref()?
                .iter()
                .find(|(k, _)| tag.eq_ignore_ascii_case(k))
                .map(|(_, value)| value)
                .filter(|value| !value.text.trim().is_empty())
        });
        for (index, &(column, field)) in self.projection.iter().enumerate() {
            if index != 0 {
                out.push(',');
            }
            let formatted;
            let value = match column {
                "id" => line.id.as_str(),
                "scene" => &scene.title,
                "speaker" => name(&line.speaker),
                "listener" => name(meta.listener.as_deref().unwrap_or_default()),
                "text" => &line.text,
                "translation" => target.map_or("", |v| v.text.as_str()),
                "status" if locale.is_some() => target.map_or("missing", |v| v.status.label()),
                "status" => meta.status.unwrap_or(scene.status).label(),
                "voice" => meta.voice.unwrap_or(Voice::Pending).label(),
                "assignee" => meta.assignee.as_deref().unwrap_or_default(),
                "tags" => meta.tags.as_deref().unwrap_or_default(),
                "direction" => meta.direction.as_deref().unwrap_or_default(),
                _ => {
                    let field = field.ok_or(Invalid("Unknown production field"))?;
                    formatted = meta
                        .values
                        .as_ref()
                        .and_then(|v| v.get(&field.id))
                        .map(|v| field.format(v))
                        .transpose()?
                        .unwrap_or_default();
                    &formatted
                }
            };
            csv_cell(out, [value])?;
        }
        out.push_str("\r\n");
        check_size(out)
    }
}
