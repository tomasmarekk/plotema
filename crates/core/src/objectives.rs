//! Objectives are ordered journals. A prerequisite can only point back
//! within the same objective, so stage evaluation never requires recursion.
use crate::{
    Error::Invalid,
    Result,
    bible::optional_ref,
    logic::Mode,
    model::{Project, Translation, check_id, check_name, validate_translations},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

pub(crate) const MAX_OBJECTIVES: usize = 1_000;
pub(crate) const MAX_STAGES: usize = 10_000;
pub(crate) const MAX_REQUIRES: usize = 64;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Objective {
    pub id: String,
    pub title: String,
    pub notes: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub character_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub storyline_id: Option<String>,
    pub published: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub translations: Option<BTreeMap<String, Translation>>,
    pub stages: Vec<ObjectiveStage>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ObjectiveStage {
    pub id: String,
    pub title: String,
    pub text: String,
    pub notes: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub translations: Option<BTreeMap<String, Translation>>,
    pub outcome: Outcome,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trigger: Option<Trigger>,
    pub mode: Mode,
    pub requires: Vec<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Active,
    Completed,
    Failed,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Trigger {
    pub kind: TriggerKind,
    pub target: String,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TriggerKind {
    Scene,
    Choice,
}

impl Project {
    pub(super) fn validate_objectives(
        &self,
        cast: &HashSet<&str>,
        scenes: &HashSet<&str>,
    ) -> Result<()> {
        if self.objectives.as_ref().is_none_or(Vec::is_empty) {
            return Ok(());
        }
        let choices: HashSet<_> = self
            .scenes
            .iter()
            .flat_map(|s| &s.choices)
            .map(|c| c.id.as_str())
            .collect();
        self.validate_objective_targets(cast, scenes, |id| choices.contains(id))
    }

    pub(super) fn validate_objective_targets(
        &self,
        cast: &HashSet<&str>,
        scenes: &HashSet<&str>,
        has_choice: impl Fn(&str) -> bool,
    ) -> Result<()> {
        let Some(objectives) = self.objectives.as_ref().filter(|v| !v.is_empty()) else {
            return Ok(());
        };
        if objectives.len() > MAX_OBJECTIVES
            || objectives.iter().map(|o| o.stages.len()).sum::<usize>() > MAX_STAGES
        {
            return Err(Invalid(
                "A project supports at most 1,000 objectives and 10,000 stages",
            ));
        }
        let locations = self
            .locations
            .iter()
            .flatten()
            .map(|l| l.id.as_str())
            .collect();
        let storylines = self
            .storylines
            .iter()
            .flatten()
            .map(|l| l.id.as_str())
            .collect();
        let mut ids = HashSet::new();
        for objective in objectives {
            check_id(&mut ids, &objective.id)?;
            check_name(&objective.title)?;
            optional_ref(
                objective.character_id.as_deref(),
                cast,
                "Unknown objective character",
            )?;
            optional_ref(
                objective.location_id.as_deref(),
                &locations,
                "Unknown objective location",
            )?;
            optional_ref(
                objective.storyline_id.as_deref(),
                &storylines,
                "Unknown objective storyline",
            )?;
            validate_translations(objective.translations.as_ref())?;
            let mut earlier = HashSet::new();
            for stage in &objective.stages {
                check_id(&mut ids, &stage.id)?;
                check_name(&stage.title)?;
                if stage.text.len() > 65_536 {
                    return Err(Invalid("Objective stage text exceeds 64 KiB"));
                }
                validate_translations(stage.translations.as_ref())?;
                if let Some(trigger) = &stage.trigger {
                    let known = match trigger.kind {
                        TriggerKind::Scene => scenes.contains(trigger.target.as_str()),
                        TriggerKind::Choice => has_choice(&trigger.target),
                    };
                    if !known {
                        return Err(Invalid("Unknown objective trigger target"));
                    }
                }
                let mut unique = HashSet::new();
                if stage.requires.len() > MAX_REQUIRES
                    || stage
                        .requires
                        .iter()
                        .any(|id| !earlier.contains(id.as_str()) || !unique.insert(id))
                {
                    return Err(Invalid(
                        "A stage may require up to 64 distinct earlier stages in its objective",
                    ));
                }
                earlier.insert(stage.id.as_str());
            }
        }
        Ok(())
    }
}
