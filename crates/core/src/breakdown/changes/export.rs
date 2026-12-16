use super::{Change, Comparison, Project, Requirement, Snapshot};
use crate::{
    Error::Invalid,
    Result,
    interchange::{
        csv_row,
        html::{Document, Text},
    },
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::fmt::{self, Write};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Selection {
    format: Format,
    rows: Vec<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Format {
    Csv,
    Sheets,
}

impl Selection {
    pub(super) fn run(self, report: &Comparison, a: &Project, b: &Project) -> Result<Value> {
        // Only canonical indices into the exact comparison can be exported.
        if self.rows.is_empty()
            || self.rows.windows(2).any(|w| w[0] >= w[1])
            || self.rows.last().is_some_and(|i| *i >= report.rows.len())
        {
            return Err(Invalid("Select distinct changes in report order"));
        }
        let rows: Vec<_> = self.rows.into_iter().map(|i| &report.rows[i]).collect();
        let content = match self.format {
            Format::Csv => csv(report, &rows, a, b)?,
            Format::Sheets => {
                let mut out = Document(String::new());
                print(&mut out, report, &rows, a, b)
                    .map_err(|_| Invalid("Export exceeds 64 MiB"))?;
                out.0
            }
        };
        let mut result = json!({"count":rows.len()});
        result["content"] = Value::String(content);
        Ok(result)
    }
}

const COLUMNS: [&str; 18] = [
    "order",
    "production_number",
    "title",
    "heading",
    "location_id",
    "location",
    "floor_id",
    "floor",
    "category",
    "element",
    "owner",
    "status",
    "entry_id",
    "entry",
    "peak",
    "tags",
    "review",
    "requirements",
];

fn columns(snapshot: &Snapshot, row: &Change, req: Option<&Requirement>) -> Vec<String> {
    let Some(req) = req else {
        return vec![String::new(); COLUMNS.len()];
    };
    let scene = &snapshot.scenes[row.scene_id];
    let item = &snapshot.elements[row.element_id];
    vec![
        scene.order.to_string(),
        scene.production_number.unwrap_or_default().into(),
        scene.title.into(),
        scene.heading.into(),
        scene.location_id.into(),
        scene.location.into(),
        scene.floor_id.into(),
        scene.floor.into(),
        item.category.into(),
        item.name.into(),
        item.owner.into(),
        item.status.into(),
        item.entry_id.into(),
        item.entry.into(),
        req.peak.to_string(),
        req.tags.len().to_string(),
        req.review.to_string(),
        req.tags
            .iter()
            .map(|tag| {
                let paragraph = tag.paragraph.map(|p| p.to_string()).unwrap_or_default();
                format!(
                    "{}:{}:{}:{}",
                    tag.id,
                    paragraph,
                    tag.quantity,
                    tag.state.label()
                )
            })
            .collect::<Vec<_>>()
            .join("|"),
    ]
}

fn csv(report: &Comparison, rows: &[&Change], a: &Project, b: &Project) -> Result<String> {
    let mut out =
        String::from("\u{feff}from_revision,to_revision,scene_id,element_id,change,fields");
    for prefix in ["before", "after"] {
        for column in COLUMNS {
            out.push_str(&format!(",{prefix}_{column}"));
        }
    }
    out.push_str("\r\n");
    for row in rows {
        let mut fields = vec![
            a.revision.to_string(),
            b.revision.to_string(),
            row.scene_id.into(),
            row.element_id.into(),
            row.kind.into(),
            row.fields.join("|"),
        ];
        fields.extend(columns(&report.before, row, row.before.as_ref()));
        fields.extend(columns(&report.after, row, row.after.as_ref()));
        csv_row(
            &mut out,
            &fields.iter().map(String::as_str).collect::<Vec<_>>(),
        )?;
    }
    Ok(out)
}

const STYLES: &str = r#"
@page {margin:14mm}
body{max-width:940px;margin:24px auto;padding:0 12px;color:#142231;font:11pt/1.45 system-ui,sans-serif;overflow-wrap:anywhere}
h1,h2,h3,p{margin:0}h1{font-size:16pt}h2{font-size:12pt}h3{font-size:11pt}
header{border-bottom:2pt solid #263647;padding-bottom:12px;margin-bottom:12px}
section{break-inside:avoid;border-bottom:1px solid #cad3dd;padding:12px 0}
article{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin-top:8px}
div{min-width:0;border-left:2pt solid #b7c8d6;padding-left:10px}
small,.label{color:#496174;font-size:9pt;font-weight:600}
strong{color:#8a3b1a}bdi{white-space:pre-wrap}
@media(max-width:500px){article{display:block}div+div{margin-top:10px}}
"#;

fn side(
    out: &mut Document,
    snapshot: &Snapshot,
    row: &Change,
    req: Option<&Requirement>,
    revision: i64,
) -> fmt::Result {
    write!(out, "<div><p class=label>Revision {revision}</p>")?;
    let Some(req) = req else {
        return write!(out, "<p>No requirement</p></div>");
    };
    let scene = &snapshot.scenes[row.scene_id];
    let item = &snapshot.elements[row.element_id];
    let number = scene
        .production_number
        .map(|n| format!("#{n}"))
        .unwrap_or_else(|| format!("{:02}", scene.order));
    write!(
        out,
        "<h3><bdi>{} · {}</bdi></h3><p><bdi>{}</bdi></p>",
        Text(&number),
        Text(scene.title),
        Text(scene.heading)
    )?;
    for place in [scene.location, scene.floor]
        .into_iter()
        .filter(|s| !s.is_empty())
    {
        write!(out, "<p><bdi>{}</bdi></p>", Text(place))?;
    }
    write!(
        out,
        "<p><bdi>{} · {}</bdi></p><p>Owner · <bdi>{}</bdi> · {}</p>",
        Text(item.category),
        Text(item.name),
        Text(if item.owner.is_empty() {
            "—"
        } else {
            item.owner
        }),
        item.status
    )?;
    if !item.entry.is_empty() {
        write!(out, "<p>World · <bdi>{}</bdi></p>", Text(item.entry))?;
    }
    write!(
        out,
        "<p><b>Peak quantity · {}</b> &nbsp; Tags · {}</p>",
        req.peak,
        req.tags.len()
    )?;
    if req.tags.len() > 1 || req.review > 0 {
        write!(out, "<p>")?;
        for (i, tag) in req.tags.iter().enumerate() {
            if i > 0 {
                write!(out, " · ")?;
            }
            if let Some(p) = tag.paragraph {
                write!(out, "¶{p} ")?;
            }
            write!(out, "{} × {}", tag.state.label(), tag.quantity)?;
        }
        write!(out, "</p>")?;
    }
    if req.review > 0 {
        write!(out, "<strong>Tags to check · {}</strong>", req.review)?;
    }
    write!(out, "</div>")
}

fn print(
    out: &mut Document,
    report: &Comparison,
    rows: &[&Change],
    a: &Project,
    b: &Project,
) -> fmt::Result {
    write!(
        out,
        r#"<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{} — Breakdown changes</title><style>{STYLES}</style></head><body>
<header><p class=label>BREAKDOWN CHANGES · #{} → #{} · {} selected</p><h1><bdi>{}</bdi></h1>
<p>Each row covers one element in one scene. Peak quantity is the highest requirement in that scene.</p></header>"#,
        Text(&b.title),
        a.revision,
        b.revision,
        rows.len(),
        Text(&b.title)
    )?;
    for row in rows {
        let item = if row.after.is_some() {
            &report.after
        } else {
            &report.before
        };
        let title = match row.kind {
            "added" => "Added",
            "removed" => "Removed",
            _ => "Changed",
        };
        write!(
            out,
            "<section><h2>{title} · <bdi>{}</bdi></h2>",
            Text(item.elements[row.element_id].name)
        )?;
        let fields: Vec<_> = row
            .fields
            .iter()
            .map(|f| match *f {
                "newScene" => "new scene",
                "deletedScene" => "deleted scene",
                "resumed" => "scene reinstated",
                "omitted" => "scene omitted",
                "entry" => "world link",
                "number" => "scene number",
                "notes" => "notes updated",
                s => s,
            })
            .collect();
        write!(out, "<small>{}</small><article>", Text(&fields.join(" · ")))?;
        side(out, &report.before, row, row.before.as_ref(), a.revision)?;
        side(out, &report.after, row, row.after.as_ref(), b.revision)?;
        write!(out, "</article></section>")?;
    }
    write!(out, "</body></html>")
}
