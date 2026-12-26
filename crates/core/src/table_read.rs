//! Sequential rehearsal cues. Store each scene once, even on a looping path.
//! Only script text belongs in the performance, never notes or direction metadata.
use crate::{
    Error::Invalid,
    Result,
    model::{Kind, MAX_SCENES, Project, Scene, Voice},
    packet, timing,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Options {
    locale: Option<String>,
    headings: bool,
    action: bool,
    directions: bool,
    transitions: bool,
}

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
    #[serde(rename = "dubAudioId", skip_serializing_if = "Option::is_none")]
    dub_audio_id: Option<&'a str>,
}

#[derive(Serialize)]
struct Page<'a> {
    cues: Vec<Part<'a>>,
    ms: i64,
    missing: usize,
}

fn page<'a>(scene: &'a Scene, options: &Options, locale: Option<&str>) -> Page<'a> {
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
            dub_audio_id: None,
        });
    }
    for (i, cue) in timing::timeline(scene, locale).cues.into_iter().enumerate() {
        let block = &scene.blocks[i];
        let included = match block.kind {
            Kind::Action => options.action,
            Kind::Dialogue => true,
            Kind::Parenthetical => options.directions,
            Kind::Transition => options.transitions,
        };
        if included && !timing::blank(cue.text) {
            // Drafts can be rehearsed as text. Use a dub only for the final
            // wording, never a fallback line or a take awaiting a pickup.
            let dub_audio_id = locale
                .filter(|tag| {
                    !cue.missing
                        && block.recording_voice(tag) == Some(Voice::Recorded)
                        && packet::words(block, tag).ok() == Some(cue.text)
                })
                .and_then(|tag| block.recording_audio(tag));
            cues.push(Part {
                block: Some(i),
                text: cue.text,
                ms: cue.end_ms - cue.start_ms,
                missing: cue.missing,
                dub_audio_id,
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
    let options = Options {
        locale: request.locale,
        headings: request.headings,
        action: request.action,
        directions: request.directions,
        transitions: request.transitions,
    };
    let locale = timing::locale(options.locale.as_deref())?;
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
            pages.push(page(scene, &options, locale));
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

// Index cues without sending the manuscript. A second request with an
// exact scene ID resolves only the active scene's spoken text and takes.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Saved {
    pub id: String,
    pub revision: i64,
    pub offset: usize,
    pub end: usize,
    pub scene_id: Option<String>,
    #[serde(default, deserialize_with = "crate::screenplay::Visit::list")]
    pub visits: Option<Vec<crate::screenplay::Visit>>,
    pub options: Options,
}

fn media(project: &Project, ids: &HashSet<String>) -> Vec<Value> {
    project
        .assets
        .iter()
        .flatten()
        .filter(|a| ids.contains(&a.id))
        .map(|a| {
            json!({"id":a.id,"mime":a.mime,"hash":a.hash,"bytes":a.bytes,
               "name":"","description":""})
        })
        .collect()
}

fn perform(scene: &Scene, selected: &Page<'_>, source: bool, project: &Project) -> Value {
    let mut files = HashSet::new();
    let cues: Vec<_> = selected
        .cues
        .iter()
        .map(|cue| {
            let mut row = json!(cue);
            if let Some(i) = cue.block {
                let b = &scene.blocks[i];
                let mut line = json!({"id":b.id,"kind":b.kind,"speaker":b.speaker});
                if cue.text == b.text && !b.emphasis.is_empty() {
                    line["emphasis"] = json!(b.emphasis);
                }
                if let Some(audio) = cue.dub_audio_id {
                    files.insert(audio.to_owned());
                } else if source
                    && let Some(timing) = b.timing.as_ref()
                    && let Some(audio) = timing.audio_id.as_ref()
                {
                    files.insert(audio.clone());
                    line["timing"] =
                        json!({"audioId":audio,"offsetMs":timing.offset_ms.unwrap_or(0)});
                }
                row["line"] = line;
            }
            row
        })
        .collect();
    json!({"id":project.id,"revision":project.revision,"sceneId":scene.id,
           "cues":cues,"assets":media(project,&files)})
}

pub(crate) fn saved(
    project: &Project,
    req: &Saved,
    mut read: impl FnMut(usize) -> Result<Scene>,
) -> Result<Value> {
    use crate::Error::{Conflict, Corrupt};
    let locale = timing::locale(req.options.locale.as_deref())?;
    if let Some(id) = &req.scene_id {
        let scene = read(req.offset)?;
        if scene.id != *id || scene.omitted {
            return Err(Conflict);
        }
        let selected = page(&scene, &req.options, locale);
        return Ok(perform(&scene, &selected, locale.is_none(), project));
    }
    let mut languages = BTreeMap::new();
    let mut cast = HashSet::new();
    let mut rows = Vec::new();
    let mut bytes = 0;
    let mut next = req.offset;
    while next < req.end && next - req.offset < 128 && bytes < 1024 * 1024 {
        let scene = read(next)?;
        next += 1;
        if scene.omitted {
            continue;
        }
        for block in &scene.blocks {
            if block.kind == Kind::Dialogue
                && let Some(translations) =
                    block.meta.as_ref().and_then(|m| m.translations.as_ref())
            {
                for name in translations.keys() {
                    languages
                        .entry(name.to_lowercase())
                        .or_insert_with(|| name.clone());
                }
            }
        }
        let selected = page(&scene, &req.options, locale);
        if selected.cues.is_empty() {
            continue;
        }
        let cues: Vec<_> = selected
            .cues
            .iter()
            .map(|cue| {
                let mut mark = json!({"block":cue.block});
                if let Some(i) = cue.block {
                    let b = &scene.blocks[i];
                    if b.kind == Kind::Dialogue && !b.speaker.is_empty() {
                        cast.insert(b.speaker.clone());
                        mark["role"] = json!(b.speaker);
                    }
                    if b.timing.as_ref().is_some_and(|t| t.audio_id.is_some()) {
                        mark["recorded"] = json!(true);
                    }
                    if cue.dub_audio_id.is_some() {
                        mark["dubbed"] = json!(true);
                    }
                }
                mark
            })
            .collect();
        let row = json!({"sceneId":scene.id,"position":next-1,"cues":cues,
                       "ms":selected.ms,"missing":selected.missing});
        bytes += serde_json::to_vec(&row).map_err(|_| Corrupt)?.len();
        rows.push(row);
    }
    let mut portraits = HashSet::new();
    let characters: Vec<_> = project
        .characters
        .iter()
        .filter(|c| cast.contains(&c.id))
        .map(|c| {
            let mut person = json!({"id":c.id,"name":c.name,"color":c.color,"description":""});
            if let Some(id) = c.profile.as_ref().and_then(|p| p.portrait.as_ref()) {
                portraits.insert(id.clone());
                person["profile"] = json!({"portrait":id});
            }
            person
        })
        .collect();
    Ok(json!({
        "id":project.id,"revision":project.revision,"offset":req.offset,"next":next,
        "rows":rows,"languages":languages.into_values().collect::<Vec<_>>(),
        "characters":characters,"assets":media(project,&portraits)
    }))
}
