//! Scene planning uses the same source clock as playback. Reports project a
//! saved revision into a small allowlist of fields before they reach a renderer.
mod print;

use crate::{
    Error::Invalid,
    Result,
    card_order::{Order, arranged},
    interchange::{check_size, csv_cell},
    model::{Kind, OutlineItem, Project, Scene},
    timing::timeline,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use unicode_segmentation::UnicodeSegmentation;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Options {
    order: Option<Order>,
    scene_ids: Option<Vec<String>>,
    format: Format,
    cast: bool,
    beats: bool,
    headings: bool,
    omitted: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Format {
    Cards,
    Treatment,
    Csv,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Stats<'a> {
    id: &'a str,
    duration_ms: i64,
    estimated: bool,
    words: usize,
    lines: usize,
}

pub(crate) fn measure(scene: &Scene) -> Stats<'_> {
    let clock = timeline(scene, None);
    Stats {
        id: &scene.id,
        duration_ms: clock.duration_ms,
        estimated: clock.cues.iter().any(|cue| cue.estimated),
        words: scene
            .blocks
            .iter()
            .map(|b| b.text.unicode_words().count())
            .sum(),
        lines: scene
            .blocks
            .iter()
            .filter(|b| b.kind == Kind::Dialogue)
            .count(),
    }
}

pub(super) fn stats(project: &Project) -> Result<Value> {
    serde_json::to_value(project.scenes.iter().map(measure).collect::<Vec<_>>())
        .map_err(|_| Invalid("Cannot encode scene statistics"))
}

struct Card<'a> {
    order: usize,
    number: &'a str,
    group: &'a str,
    title: &'a str,
    status: &'a str,
    omitted: bool,
    heading: Option<&'a str>,
    synopsis: &'a str,
    cast: Vec<&'a str>,
    beats: Vec<(&'a str, &'a str)>,
    stats: Stats<'a>,
}

// The stored outline is authoritative if a legacy section label is stale.
fn groups<'a>(items: &'a [OutlineItem], parent: &'a str, out: &mut Vec<&'a str>) {
    for item in items {
        match item {
            OutlineItem::Scene { .. } => out.push(parent),
            OutlineItem::Group {
                title, children, ..
            } => groups(children, title, out),
        }
    }
}

fn cards<'a>(project: &'a Project, options: &Options) -> Result<Vec<Card<'a>>> {
    let mut selected = HashSet::new();
    if let Some(ids) = &options.scene_ids
        && (ids.is_empty()
            || ids.len() > project.scenes.len()
            || !ids.iter().all(|id| selected.insert(id)))
    {
        return Err(Invalid("Select distinct scenes"));
    }
    let mut parents = Vec::new();
    if let Some(tree) = &project.outline {
        groups(tree, "", &mut parents);
    }
    let mut names = HashMap::new();
    if options.cast {
        names.extend(
            project
                .characters
                .iter()
                .map(|c| (c.id.as_str(), c.name.as_str())),
        );
    }
    let mut beats = HashMap::new();
    if options.beats {
        for story in project.storylines.iter().flatten() {
            for beat in &story.beats {
                if let Some(id) = &beat.scene_id {
                    beats
                        .entry(id.as_str())
                        .or_insert_with(Vec::new)
                        .push((story.title.as_str(), beat.title.as_str()));
                }
            }
        }
    }
    let mut result = Vec::new();
    for (index, scene) in project.scenes.iter().enumerate() {
        if options.scene_ids.is_some() && !selected.remove(&scene.id) {
            continue;
        }
        if scene.omitted && !options.omitted {
            continue;
        }
        let mut cast = Vec::new();
        if options.cast {
            let mut seen = HashSet::new();
            let speakers = scene.blocks.iter().flat_map(|b| {
                std::iter::once(&b.speaker).chain(b.meta.as_ref().and_then(|m| m.listener.as_ref()))
            });
            for id in scene.cast_ids.iter().flatten().chain(speakers) {
                if seen.insert(id)
                    && let Some(&name) = names.get(id.as_str())
                {
                    cast.push(name);
                }
            }
        }
        result.push(Card {
            order: index + 1,
            number: scene.production_number.as_deref().unwrap_or_default(),
            group: parents
                .get(index)
                .copied()
                .or(scene.section.as_deref())
                .unwrap_or_default(),
            title: &scene.title,
            status: scene.status.label(),
            omitted: scene.omitted,
            heading: options.headings.then_some(&scene.heading),
            synopsis: &scene.synopsis,
            cast,
            beats: beats.remove(scene.id.as_str()).unwrap_or_default(),
            stats: measure(scene),
        });
    }
    if !selected.is_empty() {
        return Err(Invalid("Unknown selected scene"));
    }
    if result.is_empty() {
        return Err(Invalid("No scenes match the report selection"));
    }
    Ok(result)
}

pub(super) fn report(project: Project, mut options: Options, paged: bool) -> Result<Value> {
    let project = match options.order.take() {
        Some(order) => arranged(project, order, paged)?,
        None => project,
    };
    let rows = cards(&project, &options)?;
    let content = match options.format {
        Format::Csv => csv(&rows, &options)?,
        format => print::html(
            &project.title,
            project.revision,
            &rows,
            matches!(format, Format::Cards),
        )?,
    };
    let mut result = json!({"count":rows.len()});
    result["content"] = Value::String(content);
    Ok(result)
}

fn csv(rows: &[Card<'_>], options: &Options) -> Result<String> {
    let mut out = String::from("\u{feff}order,production_number,group,title,status,omitted");
    if options.headings {
        out.push_str(",heading");
    }
    out.push_str(",synopsis");
    if options.cast {
        out.push_str(",cast");
    }
    if options.beats {
        out.push_str(",beats");
    }
    out.push_str(",words,lines,duration_ms,estimated\r\n");
    for row in rows {
        out.push_str(&row.order.to_string());
        for field in [
            row.number,
            row.group,
            row.title,
            row.status,
            &row.omitted.to_string(),
        ] {
            out.push(',');
            csv_cell(&mut out, [field])?;
        }
        for field in row.heading.into_iter().chain([row.synopsis]) {
            out.push(',');
            csv_cell(&mut out, [field])?;
        }
        if options.cast {
            out.push(',');
            csv_cell(&mut out, &row.cast)?;
        }
        if options.beats {
            out.push(',');
            csv_cell(
                &mut out,
                row.beats
                    .iter()
                    .map(|(story, beat)| format!("{story} / {beat}")),
            )?;
        }
        let stats = &row.stats;
        out.push_str(&format!(
            ",{},{},{},{}\r\n",
            stats.words, stats.lines, stats.duration_ms, stats.estimated
        ));
        check_size(&out)?;
    }
    Ok(out)
}
