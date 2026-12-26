//! Continuity is editorial. A payoff never enables or prevents a choice.
//! First evaluate the guarded graph, then replay each rule over that graph.
//! This avoids multiplying unrelated setup histories together.
use super::{
    MAX_STATES,
    guarded::{Paths, Reading, Step},
};
use crate::{
    Error::Invalid,
    Result,
    bible::{AnchorKind, Beat, Payoff},
    logic::Mode,
    model::Project,
    screenplay,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    project: Project,
    mode: Reading,
    beat_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Preview {
    storyline_id: String,
    beat_id: String,
    payoff: Payoff,
    mode: Reading,
}

struct Rule<'a> {
    payoff: &'a Payoff,
    scene: usize,
    before: u16,
    setups: HashMap<usize, u16>,
    choices: HashMap<&'a str, u16>,
    trigger: Option<&'a str>,
    all: u16,
}

impl Rule<'_> {
    fn ready(&self, seen: u16) -> bool {
        match self.payoff.mode {
            Mode::All => seen == self.all,
            Mode::Any => seen != 0,
        }
    }

    fn missing(&self, seen: u16) -> Vec<&str> {
        self.payoff
            .setups
            .iter()
            .enumerate()
            .filter(|(i, _)| seen & (1 << i) == 0)
            .map(|(_, id)| id.as_str())
            .collect()
    }
}

impl<'a> Paths<'a> {
    fn check(&mut self, project: &'a Project, rule: &Rule<'_>, report: &mut Report) {
        let mut steps = vec![Step::first(0u16)];
        // A selected payoff must remain distinguishable from a different
        // choice reaching the same scene with exactly the same state.
        let mut visited = HashSet::from([(0usize, 0u16, false)]);
        let mut cursor = 0;
        let mut early = false;
        let mut skipped = false;
        let mut incomplete = false;
        'search: while cursor < steps.len() {
            let Some(left) = self.remaining.checked_sub(1) else {
                break;
            };
            self.remaining = left;
            let source = steps[cursor].node;
            let scene = self.nodes[source].scene;
            let mut mask = steps[cursor].mask;
            let id = &project.scenes[scene].id;
            let chosen = rule.trigger == Some(steps[cursor].choice);
            if chosen || (rule.trigger.is_none() && scene == rule.scene) {
                mask |= rule.before;
                if rule.ready(mask) {
                    if report.success.is_none() {
                        report.success = self.witness(&mut steps, cursor);
                        if report.success.is_none() {
                            break;
                        }
                    }
                    // One payoff fulfils this rule permanently on this route.
                    cursor += 1;
                    continue;
                }
                if !early {
                    let Some(witness) = self.witness(&mut steps, cursor) else {
                        break;
                    };
                    report.issues.push(json!({"code":"early","sceneId":id,"missing":rule.missing(mask),"witness":witness}));
                    early = true;
                }
            }
            if chosen {
                mask |= rule
                    .choices
                    .get(steps[cursor].choice)
                    .copied()
                    .unwrap_or_default();
            }
            mask |= rule.setups.get(&scene).copied().unwrap_or_default();
            if rule.ready(mask) {
                // In any-mode all satisfied masks have equal futures.
                mask = rule.all;
                if rule.payoff.required && !skipped && project.scenes[scene].choices.is_empty() {
                    let Some(witness) = self.witness(&mut steps, cursor) else {
                        break;
                    };
                    report
                        .issues
                        .push(json!({"code":"skipped","sceneId":id,"witness":witness}));
                    skipped = true;
                }
            }
            let node = &self.nodes[source];
            incomplete |= !node.expanded;
            for &(target, choice) in &node.edges {
                let Some(left) = self.remaining.checked_sub(1) else {
                    break 'search;
                };
                self.remaining = left;
                // Delay setups on the payoff choice until after checking
                // the payoff. The witness includes the actual selected edge.
                let trigger = rule.trigger == Some(choice);
                let next = if trigger {
                    mask
                } else {
                    mask | rule.choices.get(choice).copied().unwrap_or_default()
                };
                if visited.insert((target, next, trigger)) {
                    if steps.len() >= MAX_STATES {
                        break 'search;
                    }
                    steps.push(Step::next(target, next, cursor, choice));
                }
            }
            cursor += 1;
        }
        report.complete = !incomplete && cursor == steps.len();
        if report.complete && report.success.is_none() {
            report
                .issues
                .push(json!({"code":if early {"neverReady"}else{"unreachable"},
                "sceneId":project.scenes[rule.scene].id}));
        }
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Report<'a> {
    storyline_id: &'a str,
    beat_id: &'a str,
    complete: bool,
    issues: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    success: Option<usize>,
}

fn outline(project: &Project, rule: &Rule<'_>, last: &str, report: &mut Report) {
    let mut seen = rule.before;
    for (&scene, &setups) in &rule.setups {
        if scene < rule.scene {
            seen |= setups;
        }
    }
    if rule.ready(seen) {
        report.success = Some(0);
    } else {
        let scene = &project.scenes[rule.scene].id;
        report
            .issues
            .push(json!({"code":"early","sceneId":scene,"missing":rule.missing(seen)}));
        if rule.payoff.required {
            report.issues.push(json!({"code":"skipped","sceneId":last}));
        }
        report
            .issues
            .push(json!({"code":"neverReady","sceneId":scene}));
    }
}

// Treat the two sides of parallel dialogue as simultaneous. Within a
// single side, the paragraphs still have a definite reading order.
#[derive(Clone, Copy)]
struct Position {
    index: usize,
    parallel: Option<(usize, bool)>,
}
fn line_positions(project: &Project) -> HashMap<&str, Position> {
    let ids: HashSet<_> = project
        .storylines
        .iter()
        .flatten()
        .flat_map(|s| &s.beats)
        .filter_map(|b| b.anchored(AnchorKind::Line))
        .collect();
    let mut positions = HashMap::new();
    if ids.is_empty() {
        return positions;
    }
    for scene in &project.scenes {
        let start = positions.len();
        for (index, b) in scene.blocks.iter().enumerate() {
            if ids.contains(b.id.as_str()) {
                positions.insert(
                    b.id.as_str(),
                    Position {
                        index,
                        parallel: None,
                    },
                );
            }
        }
        if positions.len() - start < 2 || !scene.blocks.iter().any(|b| b.dual_with.is_some()) {
            continue;
        }
        for pair in screenplay::runs(scene).windows(2).filter(|p| p[1].right) {
            for side in pair {
                for b in &scene.blocks[side.range.clone()] {
                    if let Some(position) = positions.get_mut(b.id.as_str()) {
                        position.parallel = Some((pair[0].range.start, side.right));
                    }
                }
            }
        }
    }
    positions
}

fn earlier(
    positions: &HashMap<&str, Position>,
    setup: &Beat,
    payoff: &Beat,
    ordered: bool,
) -> bool {
    match (
        setup.anchored(AnchorKind::Choice),
        payoff.anchored(AnchorKind::Choice),
    ) {
        (Some(a), Some(b)) => return a == b && ordered,
        (Some(_), None) => return false,
        (None, Some(_)) => return true,
        _ => {}
    }
    if let (Some(a), Some(b)) = (
        setup.anchored(AnchorKind::Line),
        payoff.anchored(AnchorKind::Line),
    ) && a != b
    {
        let (a, b) = (positions[a], positions[b]);
        let parallel = matches!((a.parallel,b.parallel),(Some((left,false)),Some((right,true))) if left==right);
        return a.index < b.index && !parallel;
    }
    ordered
}

pub(crate) fn check(request: Request) -> Result<Value> {
    let Request {
        project,
        mode,
        beat_id,
    } = request;
    project.validate()?;
    report(&project, mode, beat_id.as_deref())
}

// The paged reader has verified the source script, including all anchors.
// Evaluate the private rule draft without publishing a revision.
pub(crate) fn preview(draft: Preview, mut project: Project) -> Result<Value> {
    let Preview {
        storyline_id,
        beat_id,
        payoff,
        mode,
    } = draft;
    let setups = payoff.setups.clone();
    project.set_payoff(&storyline_id, &beat_id, Some(payoff))?;
    let mut result = report(&project, mode, Some(&beat_id))?;
    let mut titles = json!({});
    for story in project.storylines.iter().flatten() {
        for beat in &story.beats {
            if beat.id == beat_id || setups.contains(&beat.id) {
                titles[&beat.id] = if story.id == storyline_id {
                    json!(beat.title)
                } else {
                    json!(format!("{} · {}", beat.title, story.title))
                };
            }
        }
    }
    let mut scene_titles = json!({});
    for issue in result["results"][0]["issues"]
        .as_array()
        .into_iter()
        .flatten()
    {
        if issue["code"] == "skipped"
            && let Some(scene) = project.scenes.iter().find(|s| issue["sceneId"] == s.id)
        {
            scene_titles[&scene.id] = json!(scene.title);
        }
    }
    result["titles"] = titles;
    result["sceneTitles"] = scene_titles;
    Ok(result)
}

fn report(project: &Project, mode: Reading, beat_id: Option<&str>) -> Result<Value> {
    let scenes: HashMap<_, _> = project
        .scenes
        .iter()
        .enumerate()
        .filter(|(_, scene)| matches!(mode, Reading::Paths) || !scene.omitted)
        .map(|(i, scene)| (scene.id.as_str(), i))
        .collect();
    let last = project
        .scenes
        .iter()
        .rev()
        .find(|s| !s.omitted)
        .map_or("", |s| s.id.as_str());
    let place = |beat: &Beat| {
        beat.scene_id
            .as_deref()
            .and_then(|id| scenes.get(id).copied())
    };
    let positions = line_positions(project);
    let mut paths = Paths::new();
    let mut results = Vec::new();
    let stories = project.storylines.iter().flatten();
    let places: HashMap<_, _> = stories
        .clone()
        .flat_map(|story| {
            story
                .beats
                .iter()
                .enumerate()
                .map(move |(i, b)| (b.id.as_str(), (&story.id, i, place(b), b)))
        })
        .collect();
    for story in stories {
        for (index, beat) in story.beats.iter().enumerate() {
            let Some(payoff) = &beat.payoff else { continue };
            if beat_id.is_some_and(|id| id != beat.id) {
                continue;
            }
            let mut report = Report {
                storyline_id: &story.id,
                beat_id: &beat.id,
                complete: true,
                issues: Vec::new(),
                success: None,
            };
            let target = place(beat);
            let mut missing = Vec::new();
            let mut before = 0;
            let mut setups = HashMap::new();
            let mut choices = HashMap::new();
            let trigger = beat.anchored(AnchorKind::Choice);
            for (i, id) in payoff.setups.iter().enumerate() {
                let (owner, order, scene, setup) = places[id.as_str()];
                if let Some(scene) = scene {
                    if let Some(id) = setup.anchored(AnchorKind::Choice) {
                        *choices.entry(id).or_insert(0u16) |= 1 << i;
                    } else {
                        *setups.entry(scene).or_insert(0_u16) |= 1 << i;
                    }
                    if Some(scene) == target
                        && earlier(&positions, setup, beat, owner == &story.id && order < index)
                    {
                        before |= 1 << i;
                    }
                } else {
                    missing.push(id);
                }
            }
            if target.is_none() {
                missing.push(&beat.id);
            }
            if let Some(scene) = target
                && missing.is_empty()
            {
                let rule = Rule {
                    scene,
                    payoff,
                    before,
                    setups,
                    choices,
                    trigger,
                    all: u16::MAX >> (16 - payoff.setups.len()),
                };
                match mode {
                    Reading::Outline if trigger.is_some() || !rule.choices.is_empty() => {
                        report
                            .issues
                            .push(json!({"code":"needsPath","sceneId":project.scenes[scene].id}));
                    }
                    Reading::Outline => outline(project, &rule, last, &mut report),
                    Reading::Paths => {
                        paths.prepare(project);
                        paths.check(project, &rule, &mut report);
                    }
                }
            } else {
                report.issues.push(json!({"code":"unplaced","sceneId":beat.scene_id.as_deref().unwrap_or_default(),"missing":missing}));
            }
            results.push(report);
        }
    }
    if beat_id.is_some() && results.is_empty() {
        return Err(Invalid("Unknown payoff beat"));
    }
    Ok(json!({"complete":results.iter().all(|r|r.complete),"results":results,"routes":paths.slots}))
}
