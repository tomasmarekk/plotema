//! Project selected scenes into printable shots without retaining access to
//! script paragraphs, dialogue, private production data or media bytes.
use super::{Panel, Shot};
use crate::{
    Error::Invalid,
    Result,
    assets::Asset,
    interchange::{
        check_size, csv_cell,
        html::{Document, Text},
    },
    model::{Project, Scene},
    timing::timestamp,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::fmt::{self, Write};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Request {
    project: Project,
    scene_ids: Vec<String>,
    scene_number: Option<usize>,
    format: Format,
    notes: bool,
    by_setup: bool,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Format {
    Csv,
    Sheets,
}

struct Frame<'a> {
    panel: &'a Panel,
    order: usize,
    start: i64,
    image_name: Option<&'a str>,
    paragraph: Option<usize>,
}

impl Frame<'_> {
    fn end(&self) -> i64 {
        self.start + self.panel.duration_ms
    }

    fn image(&self) -> &str {
        self.panel.image_id.as_deref().unwrap_or_default()
    }

    fn line(&self) -> &str {
        self.panel.line_id.as_deref().unwrap_or_default()
    }
}

struct Cut<'a> {
    shot: &'a Shot,
    order: usize,
    group: usize,
    cast: Vec<&'a str>,
    missing: Vec<&'a str>,
    panels: Vec<Frame<'a>>,
}

struct Board<'a> {
    number: usize,
    scene: &'a Scene,
    cuts: Vec<Cut<'a>>,
    duration: i64,
    minutes: u64,
    count: usize,
}

type Names<'a> = HashMap<&'a str, &'a str>;

fn board<'a>(
    scene: &'a Scene,
    number: usize,
    cast: &Names<'a>,
    images: &Names<'a>,
    by_setup: bool,
) -> Board<'a> {
    let paragraphs: HashMap<_, _> = scene
        .blocks
        .iter()
        .enumerate()
        .map(|(i, b)| (b.id.as_str(), i + 1))
        .collect();
    let mut groups = HashMap::new();
    let mut cuts = Vec::new();
    let (mut count, mut duration, mut minutes) = (0, 0, 0);
    for (i, shot) in scene.shots.iter().enumerate() {
        minutes += u64::from(shot.minutes);
        let mut names = Vec::new();
        let mut missing = Vec::new();
        for id in &shot.cast_ids {
            if let Some(&name) = cast.get(id.as_str()) {
                names.push(name);
            } else {
                missing.push(id.as_str());
            }
        }
        let mut panels = Vec::new();
        for panel in &shot.panels {
            count += 1;
            panels.push(Frame {
                panel,
                order: count,
                start: duration,
                image_name: panel
                    .image_id
                    .as_deref()
                    .and_then(|id| images.get(id))
                    .copied(),
                paragraph: panel
                    .line_id
                    .as_deref()
                    .and_then(|id| paragraphs.get(id))
                    .copied(),
            });
            duration += panel.duration_ms;
        }
        let group = if by_setup && !shot.setup.trim().is_empty() {
            let next = groups.len();
            *groups.entry(shot.setup.trim()).or_insert(next)
        } else {
            usize::MAX
        };
        cuts.push(Cut {
            shot,
            order: i + 1,
            group,
            cast: names,
            missing,
            panels,
        });
    }
    // Sort only after computing the original cut. Equal setups keep their
    // shot order, unassigned setups come last. Each scene starts at zero.
    if by_setup {
        cuts.sort_by_key(|cut| cut.group);
    }
    Board {
        number,
        scene,
        cuts,
        duration,
        minutes,
        count,
    }
}

pub(crate) fn run(request: Request) -> Result<Value> {
    let Request {
        project,
        scene_ids,
        scene_number,
        format,
        notes,
        by_setup,
    } = request;
    project.validate()?;
    let mut selected = HashSet::new();
    if scene_number.is_some_and(|n| {
        project.scenes.len() != 1 || !(1..=crate::model::PAGED_SCENES).contains(&n)
    }) || scene_ids.is_empty()
        || scene_ids.len() > project.scenes.len()
        || !scene_ids.iter().all(|id| selected.insert(id))
    {
        return Err(Invalid("Select distinct storyboard scenes"));
    }
    let mut report = Writer::new(&project, &[], format, notes, by_setup, true)?;
    for (i, scene) in project.scenes.iter().enumerate() {
        if selected.remove(&scene.id) && !scene.shots.is_empty() {
            report.append(scene, scene_number.unwrap_or(i + 1))?;
        }
    }
    if !selected.is_empty() {
        return Err(Invalid("Unknown storyboard scene"));
    }
    if report.count == 0 {
        return Err(Invalid("No storyboard panels in the selected scenes"));
    }
    let count = report.count;
    let mut response = json!({"count":count});
    response["content"] = Value::String(report.finish(true)?);
    Ok(response)
}

// Both storage layouts use the same writer. A page may end between scenes,
// never between panels in a setup or between fields in a CSV record.
pub(crate) struct Writer<'a> {
    project: &'a Project,
    format: Format,
    notes: bool,
    by_setup: bool,
    cast: Names<'a>,
    images: Names<'a>,
    out: Document,
    pub(crate) count: usize,
}

const TOO_LARGE: crate::Error = Invalid("Export exceeds 64 MiB");

impl<'a> Writer<'a> {
    pub(crate) fn new(
        project: &'a Project,
        added: &'a [Asset],
        format: Format,
        notes: bool,
        by_setup: bool,
        first: bool,
    ) -> Result<Self> {
        let cast = project
            .characters
            .iter()
            .map(|c| (c.id.as_str(), c.name.as_str()))
            .collect();
        let images = project
            .assets
            .iter()
            .flatten()
            .chain(added)
            .map(|a| (a.id.as_str(), a.name.as_str()))
            .collect();
        let mut out = Document(String::new());
        if first {
            match format {
                Format::Csv => out.0 = csv_header(notes),
                Format::Sheets => sheet_header(&mut out, &project.title).map_err(|_| TOO_LARGE)?,
            }
        }
        Ok(Self {
            project,
            format,
            notes,
            by_setup,
            cast,
            images,
            out,
            count: 0,
        })
    }

    pub(crate) fn append(&mut self, scene: &Scene, number: usize) -> Result<()> {
        let cut = board(scene, number, &self.cast, &self.images, self.by_setup);
        self.count += cut.count;
        match self.format {
            Format::Csv => csv(&mut self.out.0, &[cut], self.notes),
            Format::Sheets => sheets(
                &mut self.out,
                &self.project.title,
                self.project.revision,
                &[cut],
                self.notes,
                self.by_setup,
            )
            .map_err(|_| TOO_LARGE),
        }
    }

    pub(crate) fn bytes(&self) -> usize {
        self.out.0.len()
    }

    pub(crate) fn finish(mut self, last: bool) -> Result<String> {
        if last && matches!(self.format, Format::Sheets) {
            self.out
                .write_str("</body></html>")
                .map_err(|_| TOO_LARGE)?;
        }
        Ok(self.out.0)
    }
}

fn csv_header(notes: bool) -> String {
    let mut out = String::from(
        "\u{feff}scene_id,scene_number,production_number,scene_title,omitted,shot_id,shot_number,shot_title,setup,framing,movement,lens,shot_minutes,cast_ids,cast,panel_id,panel_number,cut_order,in_ms,out_ms,duration_ms,in_timecode,out_timecode,action,image_id,image_name,line_id,paragraph,warnings",
    );
    if notes {
        out.push_str(",shot_notes");
    }
    out.push_str("\r\n");
    out
}

fn csv(out: &mut String, boards: &[Board], notes: bool) -> Result<()> {
    for board in boards {
        let scene = board.scene;
        for cut in &board.cuts {
            let shot = cut.shot;
            for (p, frame) in cut.panels.iter().enumerate() {
                let panel = frame.panel;
                // Crew time belongs to the whole shot. Count it once even
                // for a continuous shot illustrated by multiple panels.
                let minutes = if p == 0 {
                    shot.minutes.to_string()
                } else {
                    String::new()
                };
                csv_cell(out, [&scene.id])?;
                for field in [
                    board.number.to_string().as_str(),
                    scene.production_number.as_deref().unwrap_or_default(),
                    &scene.title,
                    &scene.omitted.to_string(),
                    &shot.id,
                    &cut.order.to_string(),
                    &shot.title,
                    &shot.setup,
                    &shot.framing,
                    &shot.movement,
                    &shot.lens,
                    &minutes,
                ] {
                    out.push(',');
                    csv_cell(out, [field])?;
                }
                out.push(',');
                csv_cell(out, &shot.cast_ids)?;
                out.push(',');
                csv_cell(out, &cut.cast)?;
                for field in [
                    panel.id.as_str(),
                    &(p + 1).to_string(),
                    &frame.order.to_string(),
                    &frame.start.to_string(),
                    &frame.end().to_string(),
                    &panel.duration_ms.to_string(),
                    &timestamp(frame.start, '.'),
                    &timestamp(frame.end(), '.'),
                    &panel.action,
                    frame.image(),
                    frame.image_name.unwrap_or_default(),
                    frame.line(),
                    &frame.paragraph.map(|i| i.to_string()).unwrap_or_default(),
                ] {
                    out.push(',');
                    csv_cell(out, [field])?;
                }
                out.push(',');
                let mut warnings: Vec<_> = cut
                    .missing
                    .iter()
                    .map(|id| format!("Missing cast member: {id}"))
                    .collect();
                if !frame.image().is_empty() && frame.image_name.is_none() {
                    warnings.push(format!("Missing image: {}", frame.image()));
                }
                if !frame.line().is_empty() && frame.paragraph.is_none() {
                    warnings.push(format!("Missing line: {}", frame.line()));
                }
                csv_cell(out, warnings)?;
                if notes {
                    out.push(',');
                    csv_cell(out, [if p == 0 { shot.notes.as_str() } else { "" }])?;
                }
                out.push_str("\r\n");
                check_size(out)?;
            }
        }
    }
    Ok(())
}

const STYLE: &str = r#"
@page{size:auto;margin:14mm}
*{box-sizing:border-box}body{margin:0;background:#e8edee;color:#192f34;font:11pt/1.45 Arial,sans-serif;overflow-wrap:anywhere}
article{max-width:210mm;margin:9mm auto;padding:15mm;background:white;break-before:page}
article:first-child{break-before:auto}header,h2,h3,.shot{break-after:avoid}
header{border-top:3pt solid #166362;padding:3mm 0}
h1,h2,h3,p,figure{margin:0}h1{font:23pt/1.25 Georgia,serif;margin:1.6mm 0}
h2{font-size:12pt;background:#e6eeed;padding:1.4mm 2mm;color:#124c49;margin-top:3mm;border-left:3pt solid #237873}
h3{font-size:13pt}section{border-top:1pt solid #92a7a9;margin-top:3mm}
.shot{padding:3mm 0 2mm}.meta,.time,small{font-size:9pt;color:#405862}.meta{font-weight:bold;letter-spacing:.07em;text-transform:uppercase}
.row{display:flex;align-items:baseline;justify-content:space-between;gap:3mm;flex-wrap:wrap}
p{margin-top:1mm;white-space:pre-wrap}strong{color:#943f22}
figure{display:flex;align-items:flex-start;gap:4mm;break-inside:avoid;padding:2mm 0}
.frame{width:42%;aspect-ratio:16/9;display:grid;place-items:center;flex:none;border:.6pt solid #aebebe;overflow:hidden;color:#52686a}
img{width:100%;height:100%;object-fit:contain;min-height:0}figcaption{flex:1;min-width:0}
.time{font:9.5pt/1.4 monospace;margin:1mm 0;font-variant-numeric:tabular-nums}
@media print{body{background:white}article{padding:0;margin:0;max-width:none}}
"#;

fn sheet_header(out: &mut Document, title: &str) -> fmt::Result {
    write!(
        out,
        r#"<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{} — Storyboard</title><style>{STYLE}</style></head><body>"#,
        Text(title)
    )
}

fn sheets(
    out: &mut Document,
    title: &str,
    revision: i64,
    boards: &[Board],
    notes: bool,
    by_setup: bool,
) -> fmt::Result {
    for board in boards {
        let scene = board.scene;
        write!(
            out,
            r#"<article><header><div class="row meta"><bdi>{}</bdi><span>Storyboard · Revision {revision}</span></div><h1>Scene {:02}"#,
            Text(title),
            board.number
        )?;
        if let Some(number) = &scene.production_number {
            write!(out, " · #{}", Text(number))?;
        }
        write!(out, " · <bdi>{}</bdi></h1>", Text(&scene.title))?;
        if scene.omitted {
            out.write_str("<strong>OMITTED · </strong>")?;
        }
        write!(
            out,
            "<small>Shots {} · Panels {} · Picture {} · Crew {} min · Scene ID <bdi>{}</bdi></small></header>",
            board.cuts.len(),
            board.count,
            timestamp(board.duration, '.'),
            board.minutes,
            Text(&scene.id)
        )?;
        let mut group = None;
        for cut in &board.cuts {
            let shot = cut.shot;
            if by_setup && group != Some(cut.group) {
                if shot.setup.trim().is_empty() {
                    out.write_str("<h2>Unassigned setup</h2>")?;
                } else {
                    write!(out, "<h2>Setup · <bdi>{}</bdi></h2>", Text(&shot.setup))?;
                }
                group = Some(cut.group);
            }
            write!(
                out,
                r#"<section><div class="shot"><div class="row"><h3>Shot {:02} <bdi>{}</bdi></h3><span class="meta">{} min</span></div>"#,
                cut.order,
                Text(&shot.title),
                shot.minutes
            )?;
            for (label, value) in [
                ("Framing", &shot.framing),
                ("Move", &shot.movement),
                ("Lens", &shot.lens),
                ("Setup", &shot.setup),
            ] {
                if !value.is_empty() && !(by_setup && label == "Setup") {
                    write!(
                        out,
                        "<small>{label} <bdi>{}</bdi> &nbsp; </small>",
                        Text(value)
                    )?;
                }
            }
            if !cut.cast.is_empty() {
                out.write_str("<p>Cast · ")?;
                for (i, name) in cut.cast.iter().enumerate() {
                    if i > 0 {
                        out.write_str(", ")?;
                    }
                    write!(out, "<bdi>{}</bdi>", Text(name))?;
                }
                out.write_str("</p>")?;
            }
            for missing in &cut.missing {
                write!(
                    out,
                    "<p><strong>Missing cast member · {}</strong></p>",
                    Text(missing)
                )?;
            }
            if notes && !shot.notes.is_empty() {
                write!(
                    out,
                    "<p><b>Notes</b> · <bdi>{}</bdi></p>",
                    Text(&shot.notes)
                )?;
            }
            out.write_str("</div>")?;
            for (i, frame) in cut.panels.iter().enumerate() {
                out.write_str(r#"<figure><div class="frame">"#)?;
                if let Some(name) = frame.image_name {
                    write!(
                        out,
                        r#"<img data-image-id="{}" alt="{}">"#,
                        Text(frame.image()),
                        Text(name)
                    )?;
                } else if frame.image().is_empty() {
                    out.write_str("No image")?;
                } else {
                    write!(
                        out,
                        "<strong>Missing image · {}</strong>",
                        Text(frame.image())
                    )?;
                }
                write!(
                    out,
                    r#"</div><figcaption><div class="meta">Shot {:02} · Panel {:02} · Cut {}</div><div class="time">{} – {} · {} ms</div>"#,
                    cut.order,
                    i + 1,
                    frame.order,
                    timestamp(frame.start, '.'),
                    timestamp(frame.end(), '.'),
                    frame.panel.duration_ms
                )?;
                if let Some(name) = frame.image_name {
                    write!(out, "<small><bdi>{}</bdi></small> ", Text(name))?;
                }
                if let Some(line) = frame.paragraph {
                    write!(out, "<small>Paragraph {line}</small>")?;
                } else if !frame.line().is_empty() {
                    write!(
                        out,
                        "<strong>Missing line · {}</strong>",
                        Text(frame.line())
                    )?;
                }
                write!(
                    out,
                    r#"<p dir="auto">{}</p></figcaption></figure>"#,
                    Text(&frame.panel.action)
                )?;
            }
            out.write_str("</section>")?;
        }
        out.write_str("</article>")?;
    }
    Ok(())
}
