//! A checkpoint belongs to one occurrence of a turning point. Its score is
//! independent of dialogue and never participates in the choice guards.
use super::{
    Baseline, Deserialize, HashMap, HashSet, Invalid, Project, Result, Serialize, capture,
};
use crate::character_arcs::ArcPoint;

pub(super) const MAX_CHECKS: usize = 2048;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TurnTarget {
    arc_id: String,
    point_id: String,
    step: usize,
    use_expected: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TurnCheck {
    pub(crate) arc_id: String,
    pub(crate) character_id: String,
    pub(crate) point_id: String,
    pub(super) step: usize,
    pub(super) arrival: i8,
    pub(super) after: i8,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Levels {
    pub(super) arrival: i8,
    pub(super) after: i8,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_step: Option<usize>,
}

struct ArcState<'a> {
    character: &'a str,
    value: i8,
    source: Option<usize>,
}

// Keep one state per selected arc. At a visit, read all checkpoints before
// applying any exits. The amount of stored state is independent of loops.
#[derive(Default)]
pub(super) struct Watch<'a> {
    states: Vec<ArcState<'a>>,
    points: HashMap<(&'a str, &'a str), (usize, &'a ArcPoint)>,
    exits: HashMap<&'a str, Vec<(usize, i8)>>,
}

impl<'a> Watch<'a> {
    pub(super) fn new<'b>(project: &'a Project, ids: impl Iterator<Item = &'b str>) -> Self {
        let mut watch = Self::default();
        let wanted: HashSet<_> = ids.collect();
        if wanted.is_empty() {
            return watch;
        }
        for arc in project
            .character_arcs
            .iter()
            .flatten()
            .filter(|a| wanted.contains(a.id.as_str()))
        {
            let slot = watch.states.len();
            watch.states.push(ArcState {
                character: &arc.character_id,
                value: arc.initial,
                source: None,
            });
            for point in &arc.points {
                let Some(scene) = point.scene_id.as_deref().filter(|s| !s.is_empty()) else {
                    continue;
                };
                watch.points.insert((&arc.id, &point.id), (slot, point));
                watch
                    .exits
                    .entry(scene)
                    .or_default()
                    .push((slot, point.value));
            }
        }
        watch
    }

    fn resolve(
        &self,
        arc: &str,
        point: &str,
        scene: &str,
    ) -> Option<(&ArcState<'a>, &'a ArcPoint)> {
        let &(slot, p) = self.points.get(&(arc, point))?;
        (p.scene_id.as_deref() == Some(scene)).then(|| (&self.states[slot], p))
    }

    pub(super) fn read(&self, check: &TurnCheck, scene: &str) -> Option<Levels> {
        let (state, point) = self.resolve(&check.arc_id, &check.point_id, scene)?;
        (state.character == check.character_id).then_some(Levels {
            arrival: state.value,
            after: point.value,
            source_step: state.source,
        })
    }

    pub(super) fn leave(&mut self, step: usize, scene: &str) {
        if let Some(exits) = self.exits.get(scene) {
            for &(slot, value) in exits {
                self.states[slot].value = value;
                self.states[slot].source = Some(step);
            }
        }
    }
}

impl Baseline {
    // Preserve the portable shape of earlier tests. New multi-point cases
    // always have a single canonical order regardless of selection order.
    pub(crate) fn checks(&self) -> &[TurnCheck] {
        self.turn.as_ref().map_or(&self.turns, std::slice::from_ref)
    }

    pub(crate) fn checked_scene_ids(&self) -> impl Iterator<Item = &str> {
        self.checks()
            .iter()
            .filter_map(|check| self.frames.get(check.step))
            .map(|frame| frame.scene_id.as_str())
    }

    pub(crate) fn check_turns(
        &mut self,
        project: &Project,
        mut targets: Vec<TurnTarget>,
    ) -> Result<()> {
        if !(1..=MAX_CHECKS).contains(&targets.len()) {
            return Err(Invalid("Select 1–2,048 story test turning points"));
        }
        targets.sort_unstable_by(|a, b| (a.step, &a.arc_id).cmp(&(b.step, &b.arc_id)));
        if targets
            .windows(2)
            .any(|w| w[0].step == w[1].step && w[0].arc_id == w[1].arc_id)
        {
            return Err(Invalid("Repeated arc check at the same visit"));
        }
        let mut watch = Watch::new(project, targets.iter().map(|t| t.arc_id.as_str()));
        let mut next = 0;
        let mut checks = Vec::with_capacity(targets.len());
        for TurnTarget {
            arc_id,
            point_id,
            step,
            use_expected,
        } in targets
        {
            let scene = self
                .frames
                .get(step)
                .ok_or(Invalid("Unknown story test visit"))?;
            while next < step {
                watch.leave(next, &self.frames[next].scene_id);
                next += 1;
            }
            let (state, point) = watch
                .resolve(&arc_id, &point_id, &scene.scene_id)
                .ok_or(Invalid("Missing turning point at this story test visit"))?;
            let arrival = if use_expected {
                point
                    .expected
                    .ok_or(Invalid("The turning point has no expected arrival"))?
            } else {
                state.value
            };
            checks.push(TurnCheck {
                arc_id,
                character_id: state.character.to_owned(),
                point_id,
                step,
                arrival,
                after: point.value,
            });
        }
        self.turn = if checks.len() == 1 {
            checks.pop()
        } else {
            None
        };
        self.turns = checks;
        Ok(())
    }

    pub(crate) fn recapture(&self, project: &Project) -> Result<Self> {
        let mut next = capture(project, self.route.clone())?;
        if !self.checks().is_empty() {
            let targets = self
                .checks()
                .iter()
                .map(|check| TurnTarget {
                    arc_id: check.arc_id.clone(),
                    point_id: check.point_id.clone(),
                    step: check.step,
                    use_expected: false,
                })
                .collect();
            next.check_turns(project, targets)?;
            // A fully playable route may still redirect a visit. Do not let
            // recapture adopt a relocated point or a new owner.
            for (before, after) in self.checks().iter().zip(next.checks()) {
                if before.character_id != after.character_id
                    || self.frames[before.step].scene_id != next.frames[after.step].scene_id
                {
                    return Err(Invalid("The recorded turning point changed owner or scene"));
                }
            }
        }
        Ok(next)
    }
}
