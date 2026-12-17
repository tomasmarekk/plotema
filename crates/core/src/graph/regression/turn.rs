//! A checkpoint belongs to one occurrence of a turning point. Its score is
//! independent of dialogue and never participates in the choice guards.
use super::{Baseline, Deserialize, HashMap, Invalid, Project, Result, Serialize, capture};
use crate::character_arcs::{ArcPoint, CharacterArc};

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
    pub(super) arc_id: String,
    pub(super) character_id: String,
    pub(super) point_id: String,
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

fn resolve<'a>(
    project: &'a Project,
    arc_id: &str,
    point_id: &str,
    scene: &str,
) -> Option<(&'a CharacterArc, &'a ArcPoint)> {
    let arc = project
        .character_arcs
        .as_ref()?
        .iter()
        .find(|a| a.id == arc_id)?;
    let point = arc
        .points
        .iter()
        .find(|p| p.id == point_id && p.scene_id.as_deref() == Some(scene))?;
    Some((arc, point))
}

pub(super) struct Watch<'a> {
    turns: HashMap<&'a str, i8>,
    scene: &'a str,
    levels: Levels,
}

impl<'a> Watch<'a> {
    fn new(arc: &'a CharacterArc, point: &'a ArcPoint) -> Self {
        Self {
            turns: arc
                .points
                .iter()
                .filter_map(|p| Some((p.scene_id.as_deref()?, p.value)))
                .collect(),
            scene: point.scene_id.as_deref().unwrap_or_default(),
            levels: Levels {
                arrival: arc.initial,
                after: point.value,
                source_step: None,
            },
        }
    }

    pub(super) fn for_test(project: &'a Project, baseline: &Baseline) -> Option<Self> {
        let check = baseline.turn.as_ref()?;
        let (arc, point) = resolve(
            project,
            &check.arc_id,
            &check.point_id,
            &baseline.frames[check.step].scene_id,
        )?;
        (arc.character_id == check.character_id).then(|| Self::new(arc, point))
    }

    pub(super) fn visit(&mut self, step: usize, scene: &str) {
        if let Some(value) = self.turns.get(scene) {
            self.levels.arrival = *value;
            self.levels.source_step = Some(step);
        }
    }

    pub(super) fn finish(self, scene: &str) -> Option<Levels> {
        (scene == self.scene).then_some(self.levels)
    }
}

impl Baseline {
    pub(crate) fn turn(&self) -> Option<&TurnCheck> {
        self.turn.as_ref()
    }

    // Only accept an identity and a choice of which authored value to use.
    // Derive both numeric assertions from the same revision as the route.
    pub(crate) fn check_turn(&mut self, project: &Project, target: TurnTarget) -> Result<()> {
        let TurnTarget {
            arc_id,
            point_id,
            step,
            use_expected,
        } = target;
        let scene = self
            .frames
            .get(step)
            .ok_or(Invalid("Unknown story test visit"))?;
        let (arc, point) = resolve(project, &arc_id, &point_id, &scene.scene_id)
            .ok_or(Invalid("Missing turning point at this story test visit"))?;
        let arrival = if use_expected {
            point
                .expected
                .ok_or(Invalid("The turning point has no expected arrival"))?
        } else {
            let mut watch = Watch::new(arc, point);
            for (i, frame) in self.frames[..step].iter().enumerate() {
                watch.visit(i, &frame.scene_id);
            }
            watch.levels.arrival
        };
        self.turn = Some(TurnCheck {
            arc_id,
            character_id: arc.character_id.clone(),
            point_id,
            step,
            arrival,
            after: point.value,
        });
        Ok(())
    }

    pub(crate) fn recapture(&self, project: &Project) -> Result<Self> {
        let mut next = capture(project, self.route.clone())?;
        if let Some(check) = &self.turn {
            // Accepting new levels cannot move the check to another person,
            // another point, or a different scene at the same step.
            if Watch::for_test(project, self).is_none() {
                return Err(Invalid(
                    "The recorded turning point is no longer in this scene",
                ));
            }
            next.check_turn(
                project,
                TurnTarget {
                    arc_id: check.arc_id.clone(),
                    point_id: check.point_id.clone(),
                    step: check.step,
                    use_expected: false,
                },
            )?;
        }
        Ok(next)
    }
}
