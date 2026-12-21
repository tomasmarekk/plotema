//! Count the text actually present at a saved revision. Each scene is measured
//! once, independent of how many paths or storylines refer to it.
use crate::{
    Error::Invalid,
    Result, Store,
    card_order::legacy_outline,
    model::{Kind, OutlineItem, Project, Scene, Status, valid_id},
    parse,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use unicode_segmentation::UnicodeSegmentation;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Target {
    scope: String,
    metric: String,
    min: u32,
    max: u32,
    deadline: String,
    days: u8,
    baseline: i64,
}

// A deadline is a civil date in the writer's calendar. Never interpret it as
// a timestamp or move it a day when a workspace is hosted in another zone.
pub(super) fn date(s: &str) -> bool {
    if s.len() != 10
        || !s.is_ascii()
        || &s[4..5] != "-"
        || &s[7..8] != "-"
        || !s
            .bytes()
            .enumerate()
            .all(|(i, b)| matches!(i, 4 | 7) || b.is_ascii_digit())
    {
        return false;
    }
    let y: u16 = s[..4].parse().unwrap_or_default();
    let m: u8 = s[5..7].parse().unwrap_or_default();
    let d: u8 = s[8..].parse().unwrap_or_default();
    let leap = y.is_multiple_of(4) && (!y.is_multiple_of(100) || y.is_multiple_of(400));
    let end = match m {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => 0,
    };
    y >= 1000 && d > 0 && d <= end
}

pub(super) fn validate(value: &Value, head: i64) -> Result<()> {
    let bad = || Invalid("Invalid writing target");
    let t = Target::deserialize(value).map_err(|_| bad())?;
    if t.scope != "project" {
        let Some(("scene" | "group" | "story" | "section", key)) = t.scope.split_once(':') else {
            return Err(bad());
        };
        valid_id(key)?;
    }
    if !matches!(
        t.metric.as_str(),
        "words" | "characters" | "spoken" | "lines" | "choices"
    ) || t.min.max(t.max) == 0
        || t.min.max(t.max) > 100_000_000
        || (t.max != 0 && t.min > t.max)
        || !(1..=head).contains(&t.baseline)
        || !(1..=127).contains(&t.days)
        || (!t.deadline.is_empty() && !date(&t.deadline))
        || json!(t) != *value
    {
        return Err(bad());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
}

#[derive(Serialize)]
pub(super) struct Size<'a> {
    id: &'a str,
    title: &'a str,
    status: Status,
    omitted: bool,
    pub(super) words: usize,
    characters: usize,
    pub(super) lines: usize,
    spoken: usize,
    choices: usize,
}

pub(super) fn measure(scene: &Scene) -> Size<'_> {
    let mut result = Size {
        id: &scene.id,
        title: &scene.title,
        status: scene.status,
        omitted: scene.omitted,
        words: 0,
        characters: 0,
        lines: 0,
        spoken: 0,
        choices: scene
            .choices
            .iter()
            .map(|c| c.label.unicode_words().count())
            .sum(),
    };
    for block in &scene.blocks {
        let words = block.text.unicode_words().count();
        result.words += words;
        result.characters += block.text.graphemes(true).count();
        if block.kind == Kind::Dialogue && !block.text.trim().is_empty() {
            result.lines += 1;
            result.spoken += words;
        }
    }
    result
}

#[derive(Serialize)]
struct Group {
    key: String,
    title: String,
    start: usize,
    end: usize,
    depth: usize,
}
fn sections(project: &Project) -> Vec<Group> {
    fn walk(
        nodes: &[OutlineItem],
        legacy: Option<&[Scene]>,
        result: &mut Vec<Group>,
        cursor: &mut usize,
        depth: usize,
    ) {
        for node in nodes {
            match node {
                OutlineItem::Scene { .. } => *cursor += 1,
                OutlineItem::Group {
                    id,
                    title,
                    children,
                    ..
                } => {
                    let pos = result.len();
                    // A legacy section's generated ID is a position. Track its
                    // first scene instead so another chapter cannot inherit it.
                    let key = if let Some(scenes) = legacy {
                        format!("section:{}", scenes[*cursor].id)
                    } else {
                        format!("group:{id}")
                    };
                    result.push(Group {
                        key,
                        title: title.clone(),
                        start: *cursor,
                        end: *cursor,
                        depth,
                    });
                    walk(children, legacy, result, cursor, depth + 1);
                    result[pos].end = *cursor;
                }
            }
        }
    }
    let mut groups = Vec::new();
    if let Some(tree) = &project.outline {
        walk(tree, None, &mut groups, &mut 0, 0);
    } else {
        walk(
            &legacy_outline(&project.scenes),
            Some(&project.scenes),
            &mut groups,
            &mut 0,
            0,
        );
    }
    groups
}

#[derive(Serialize)]
struct Track<'a> {
    key: String,
    title: &'a str,
    indices: Vec<usize>,
}
fn tracks(project: &Project) -> Vec<Track<'_>> {
    let positions: HashMap<_, _> = project
        .scenes
        .iter()
        .enumerate()
        .map(|(i, s)| (s.id.as_str(), i))
        .collect();
    let mut assigned = HashMap::<&str, Vec<usize>>::new();
    for (index, scene) in project.scenes.iter().enumerate() {
        for story in scene.storyline_ids.iter().flatten() {
            assigned.entry(story).or_default().push(index);
        }
    }
    project
        .storylines
        .iter()
        .flatten()
        .map(|s| {
            let mut indices = assigned.remove(s.id.as_str()).unwrap_or_default();
            indices.extend(
                s.beats
                    .iter()
                    .filter_map(|b| positions.get(b.scene_id.as_deref()?).copied()),
            );
            indices.sort_unstable();
            indices.dedup();
            Track {
                key: format!("story:{}", s.id),
                title: &s.title,
                indices,
            }
        })
        .collect()
}

// Use the very same group boundaries, legacy identities and deduplicated
// storyline memberships as the full editor's writing statistics.
pub(crate) fn schedule_scopes(
    project: &Project,
    mut add: impl FnMut(&str, &str, &str, usize, Vec<usize>) -> Result<()>,
) -> Result<()> {
    let active = |i: &usize| !project.scenes[*i].omitted;
    for group in sections(project) {
        let members = (group.start..group.end).filter(active).collect();
        add(&group.key, &group.title, "group", group.depth, members)?;
    }
    for track in tracks(project) {
        let members = track.indices.into_iter().filter(active).collect();
        add(&track.key, track.title, "story", 0, members)?;
    }
    Ok(())
}

impl Store {
    pub(super) fn writing_stats(&self, payload: Value) -> Result<Value> {
        if !payload.is_object() {
            return Err(Invalid("Expected a project and saved revision"));
        }
        let Request { id, revision } = parse(payload)?;
        if revision < 1 {
            return Err(Invalid("Invalid writing revision"));
        }
        let project = self.snapshot(&id, Some(revision), true)?;
        // Keep omission flags to distinguish a cut from a removed scene when
        // comparing revisions. This projection never needs paragraph text.
        Ok(json!({
            "revision":revision,
            "scenes":project.scenes.iter().map(measure).collect::<Vec<_>>(),
            "groups":sections(&project),
            "stories":tracks(&project)
        }))
    }
}
