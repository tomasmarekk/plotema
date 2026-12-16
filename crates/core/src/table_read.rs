//! Sequential rehearsal cues. Store each scene once, even on a looping path.
//! Only script text belongs in the performance, never notes or direction metadata.
use crate::{
    Error::Invalid,
    Result,
    model::{Kind, MAX_SCENES, Project, Scene},
    timing,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Request {
    project: Project,
    scene_ids: Vec<String>,
    locale: Option<String>,
    headings: bool,
    action: bool,
    directions: bool,
    transitions: bool,
}

#[derive(Serialize)]
struct Part<'a> {
    // Null designates the heading. The index refers to the original script,
    // including paragraphs that the narrator skips.
    block: Option<usize>,
    text: &'a str,
    ms: i64,
    missing: bool,
}

#[derive(Serialize)]
struct Page<'a> {
    cues: Vec<Part<'a>>,
    ms: i64,
    missing: usize,
}

fn page<'a>(scene: &'a Scene, options: &Request, locale: Option<&str>) -> Page<'a> {
    let mut cues = Vec::new();
    if options.headings {
        let text = if timing::blank(&scene.heading) {
            &scene.title
        } else {
            &scene.heading
        };
        cues.push(Part {
            block: None,
            text,
            ms: timing::estimate(text),
            missing: false,
        });
    }
    for (i, cue) in timing::timeline(scene, locale).cues.into_iter().enumerate() {
        let included = match scene.blocks[i].kind {
            Kind::Action => options.action,
            Kind::Dialogue => true,
            Kind::Parenthetical => options.directions,
            Kind::Transition => options.transitions,
        };
        if included && !timing::blank(cue.text) {
            cues.push(Part {
                block: Some(i),
                text: cue.text,
                ms: cue.end_ms - cue.start_ms,
                missing: cue.missing,
            });
        }
    }
    Page {
        ms: cues.iter().map(|cue| cue.ms).sum(),
        missing: cues.iter().filter(|cue| cue.missing).count(),
        cues,
    }
}

pub(super) fn prepare(request: Request) -> Result<Value> {
    request.project.validate()?;
    let locale = timing::locale(request.locale.as_deref())?;
    if !(1..=MAX_SCENES).contains(&request.scene_ids.len()) {
        return Err(Invalid("Select between 1 and 10,000 scene visits"));
    }
    let scenes: HashMap<_, _> = request
        .project
        .scenes
        .iter()
        .map(|s| (s.id.as_str(), s))
        .collect();
    let mut seen = HashMap::new();
    let mut pages = Vec::new();
    let mut visits = Vec::new();
    let (mut total, mut duration, mut missing) = (0u64, 0i64, 0u64);
    for (index, id) in request.scene_ids.iter().enumerate() {
        let scene = scenes
            .get(id.as_str())
            .ok_or(Invalid("Unknown scene in reading order"))?;
        if scene.omitted {
            continue;
        }
        let n = *seen.entry(id).or_insert_with(|| {
            pages.push(page(scene, &request, locale));
            pages.len() - 1
        });
        let page = &pages[n];
        if page.cues.is_empty() {
            continue;
        }
        visits.push(json!({"index":index, "page":n, "first":total}));
        total += page.cues.len() as u64;
        duration += page.ms;
        missing += page.missing as u64;
    }
    Ok(json!({
        "pages": pages, "visits": visits, "total": total,
        "durationMs": duration, "missing": missing
    }))
}
