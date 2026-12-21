//! Only the selected production tags and allowlisted headings reach the
//! renderers. In particular, a stale anchor cannot leak the replacement text.
use super::{
    Element, MAX_TAGS, Project,
    anchors::{self, Row, State},
};
use crate::{
    Error::Invalid,
    Result,
    interchange::{
        check_size, csv_cell,
        html::{Document, Text},
    },
    model::Scene,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::fmt::{self, Write};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    pub(super) project: Project,
    pub(super) format: Format,
    pub(super) ids: Vec<String>,
    pub(super) notes: bool,
    pub(super) quotes: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Format {
    Csv,
    Sheets,
}

struct Item<'a> {
    row: Row<'a>,
    scene: Option<&'a Scene>,
    element: &'a Element,
    category: &'a str,
    entry: &'a str,
}

impl<'a> Item<'a> {
    fn scene_id(&self) -> &'a str {
        self.row.scene_id.unwrap_or(&self.row.tag.anchor.scene_id)
    }
}

pub(super) fn run(request: Request) -> Result<Value> {
    request.project.validate()?;
    render(request, None)
}

pub(super) fn render(request: Request, hits: Option<&anchors::Hits>) -> Result<Value> {
    let p = &request.project;
    let ids: HashSet<_> = request.ids.iter().collect();
    if ids.is_empty() || ids.len() != request.ids.len() || ids.len() > MAX_TAGS {
        return Err(Invalid("Select distinct production tags"));
    }
    let elements: HashMap<_, _> = p
        .elements
        .iter()
        .flatten()
        .map(|e| (&e.id, (e, e.category.trim().to_lowercase())))
        .collect();
    let entries: HashMap<_, _> = p
        .world
        .iter()
        .flat_map(|w| &w.entries)
        .map(|e| (&e.id, e.name.as_str()))
        .collect();
    let mut items: Vec<_> = anchors::resolve(p, |tag| ids.contains(&tag.id), hits)
        .into_iter()
        .map(|row| {
            let (element, category) = &elements[&row.tag.element_id];
            let entry = element
                .entry_id
                .as_ref()
                .and_then(|id| entries.get(id))
                .copied()
                .unwrap_or_default();
            Item {
                scene: row.scene.map(|i| &p.scenes[i]),
                row,
                element,
                category,
                entry,
            }
        })
        .collect();
    if items.len() != ids.len() {
        return Err(Invalid("Unknown selected production tag"));
    }
    // A missing scene has no script position. Keep its unresolved tags
    // together after the live scenes, keyed by their historical ID.
    items.sort_by(|a, b| {
        (a.row.scene.unwrap_or(usize::MAX), a.scene_id())
            .cmp(&(b.row.scene.unwrap_or(usize::MAX), b.scene_id()))
            .then_with(|| {
                if matches!(request.format, Format::Sheets) {
                    a.category.cmp(b.category)
                } else {
                    std::cmp::Ordering::Equal
                }
            })
            .then_with(|| a.row.block.cmp(&b.row.block))
            .then_with(|| a.row.start.cmp(&b.row.start))
    });
    let content = match request.format {
        Format::Csv => csv(&request, &items)?,
        Format::Sheets => {
            let mut out = Document(String::new());
            sheets(&mut out, &request, &items).map_err(|_| Invalid("Export exceeds 64 MiB"))?;
            out.0
        }
    };
    let mut result = json!({"count":items.len()});
    result["content"] = Value::String(content);
    Ok(result)
}

fn csv(request: &Request, items: &[Item]) -> Result<String> {
    let mut out = String::from(
        "\u{feff}scene_id,order,production_number,scene_title,omitted,category,element_id,element_name,status,owner,quantity,tag_id,anchor_state,block_id,paragraph,start_utf16,entry_id,entry_name",
    );
    if request.notes {
        out.push_str(",element_notes,tag_notes");
    }
    if request.quotes {
        out.push_str(",original_quote");
    }
    out.push_str("\r\n");
    for item in items {
        let row = &item.row;
        let element = item.element;
        let tag = row.tag;
        let anchor = &tag.anchor;
        let scene_number = row.scene.map(|i| (i + 1).to_string()).unwrap_or_default();
        let paragraph = row.block.map(|i| (i + 1).to_string()).unwrap_or_default();
        let start = row.start.map(|i| i.to_string()).unwrap_or_default();
        let quantity = tag.quantity.to_string();
        csv_cell(&mut out, [item.scene_id()])?;
        for field in [
            scene_number.as_str(),
            item.scene
                .and_then(|s| s.production_number.as_deref())
                .unwrap_or_default(),
            item.scene.map(|s| s.title.as_str()).unwrap_or_default(),
            if row.omitted { "true" } else { "false" },
            &element.category,
            &element.id,
            &element.name,
            element.status.label(),
            &element.owner,
            &quantity,
            &tag.id,
            row.state.label(),
            anchor.block_id.as_deref().unwrap_or_default(),
            &paragraph,
            &start,
            element.entry_id.as_deref().unwrap_or_default(),
            item.entry,
        ]
        .into_iter()
        .chain(
            request
                .notes
                .then_some([element.notes.as_str(), tag.notes.as_str()])
                .into_iter()
                .flatten(),
        )
        .chain(
            request
                .quotes
                .then_some(anchor.quote.as_deref().unwrap_or_default()),
        ) {
            out.push(',');
            csv_cell(&mut out, [field])?;
        }
        out.push_str("\r\n");
        check_size(&out)?;
    }
    Ok(out)
}

const STYLE: &str = r#"
@page{size:auto;margin:15mm}
*{box-sizing:border-box}body{margin:0;color:#172c33;background:#edf2f2;font:11pt/1.45 Arial,sans-serif;overflow-wrap:anywhere}
article{max-width:210mm;margin:8mm auto;padding:15mm;background:white;break-before:page}
article:first-child{break-before:auto}header,h2{break-after:avoid}
header{border-top:3pt solid #14645d;padding:3mm 0}
h1,h2,h3,p,blockquote{margin:0}h1{font:22pt/1.2 Georgia,serif;margin:2mm 0}
h2{font-size:12pt;background:#e4efed;padding:1.6mm;color:#134e4a;border-bottom:1pt solid #44827b;margin-top:3mm}
h3{font-size:12pt}section{padding:3mm 0;border-bottom:.5pt solid #bfcdcd;break-inside:avoid}
.row{display:flex;justify-content:space-between;align-items:baseline;gap:4mm}.row>*{min-width:0}
small,.meta{font-size:9pt;color:#405862}.meta{text-transform:uppercase;letter-spacing:.07em;font-weight:600}
p,blockquote{margin-top:1mm;white-space:pre-wrap}blockquote{padding-left:3mm;border-left:2pt solid #648981;font:italic 11pt/1.4 Georgia,serif}
strong{color:#883b1c}.qty{font-weight:bold;font-variant-numeric:tabular-nums;white-space:nowrap}
@media print{body{background:white}article{max-width:none;padding:0;margin:0}}
"#;

fn sheets(out: &mut Document, request: &Request, items: &[Item]) -> fmt::Result {
    write!(
        out,
        r#"<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{} — Production breakdown</title><style>{STYLE}</style></head><body>"#,
        Text(&request.project.title)
    )?;
    for group in items.chunk_by(|a, b| a.row.scene == b.row.scene && a.scene_id() == b.scene_id()) {
        let item = &group[0];
        write!(
            out,
            r#"<article><header><div class="row meta"><bdi>{}</bdi><span>Production breakdown · Revision {}</span></div>"#,
            Text(&request.project.title),
            request.project.revision
        )?;
        if let (Some(scene), Some(i)) = (item.scene, item.row.scene) {
            write!(out, "<h1>Scene {:02}", i + 1)?;
            if let Some(number) = &scene.production_number {
                write!(out, " · #{}", Text(number))?;
            }
            write!(out, " · <bdi>{}</bdi></h1>", Text(&scene.title))?;
            if scene.omitted {
                out.write_str("<strong>OMITTED · </strong>")?;
            }
        } else {
            out.write_str("<h1>Missing scene</h1>")?;
        }
        write!(
            out,
            "<small>Scene ID <bdi>{}</bdi> · {} selected</small></header>",
            Text(item.scene_id()),
            group.len()
        )?;
        for category in group.chunk_by(|a, b| a.category == b.category) {
            write!(
                out,
                r#"<h2 dir="auto">{}</h2>"#,
                Text(&category[0].element.category)
            )?;
            for item in category {
                let row = &item.row;
                let element = item.element;
                let tag = row.tag;
                write!(
                    out,
                    r#"<section><div class="row"><h3 dir="auto">{}</h3><span class="qty">Qty {}</span></div><b class="meta">{}</b>"#,
                    Text(&element.name),
                    tag.quantity,
                    element.status.label()
                )?;
                if !element.owner.is_empty() {
                    write!(out, " · Owner <bdi>{}</bdi>", Text(&element.owner))?;
                }
                if !item.entry.is_empty() {
                    write!(out, " · World <bdi>{}</bdi>", Text(item.entry))?;
                }
                if let Some(i) = row.block {
                    write!(out, " · Paragraph {}", i + 1)?;
                }
                match row.state {
                    State::Scene => out.write_str(" · Scene-level")?,
                    State::Exact => out.write_str(" · Exact")?,
                    State::Shifted => out.write_str(" · Shifted")?,
                    state => write!(out, " · <strong>Check anchor · {}</strong>", state.label())?,
                }
                if request.quotes
                    && let Some(quote) = &tag.anchor.quote
                {
                    write!(
                        out,
                        r#"<blockquote dir="auto">{}</blockquote>"#,
                        Text(quote)
                    )?;
                }
                if request.notes {
                    for (title, value) in [("Element", &element.notes), ("Tag", &tag.notes)] {
                        if !value.is_empty() {
                            write!(out, "<p><b>{title}</b> · <bdi>{}</bdi></p>", Text(value))?;
                        }
                    }
                }
                write!(
                    out,
                    "<small>Element ID <bdi>{}</bdi> · Tag ID <bdi>{}</bdi></small></section>",
                    Text(&element.id),
                    Text(&tag.id)
                )?;
            }
        }
        out.write_str("</article>")?;
    }
    out.write_str("</body></html>")
}
