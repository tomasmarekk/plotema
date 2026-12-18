//! Finite variable domains and data-only choice rules.
use crate::{
    Error::Invalid,
    Result,
    model::{Choice, Project, check_id, check_name},
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

pub(super) const LIMIT: i32 = 1_000_000;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum VariableKind {
    Number,
    Switch,
    Enum,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Variable {
    pub id: String,
    pub(super) name: String,
    pub(super) description: String,
    pub(super) kind: VariableKind,
    pub initial: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) min: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) max: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) options: Option<Vec<String>>,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    All,
    Any,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Prior {
    pub mode: Mode,
    pub tests: Vec<PriorTest>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PriorTest {
    pub choice: String,
    pub taken: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChoiceLogic {
    pub mode: Mode,
    pub tests: Vec<Test>,
    pub effects: Vec<Effect>,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Comparison {
    Eq,
    Ne,
    Gt,
    Ge,
    Lt,
    Le,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Test {
    pub variable: String,
    pub(super) op: Comparison,
    pub(super) value: i32,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Operation {
    Set,
    Add,
    Toggle,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Effect {
    pub variable: String,
    pub(super) op: Operation,
    pub(super) value: i32,
}

pub type Variables<'a> = HashMap<&'a str, &'a Variable>;

impl Variable {
    fn validate(&self) -> Result<()> {
        check_name(&self.name)?;
        match (self.kind, self.min, self.max, self.options.as_deref()) {
            (VariableKind::Number, Some(min), Some(max), None)
                if min >= -LIMIT && min < max && max <= LIMIT => {}
            (VariableKind::Switch, None, None, None) => {}
            (VariableKind::Enum, None, None, Some(options))
                if (2..=64).contains(&options.len()) =>
            {
                let mut names = HashSet::new();
                for option in options {
                    check_name(option)?;
                    if !names.insert(option.trim().to_lowercase()) {
                        return Err(Invalid("Duplicate variable option"));
                    }
                }
            }
            _ => return Err(Invalid("Invalid variable domain")),
        }
        if !self.contains(self.initial) {
            return Err(Invalid("Invalid initial variable value"));
        }
        Ok(())
    }

    pub fn contains(&self, value: i32) -> bool {
        match self.kind {
            VariableKind::Number => {
                self.min.is_some_and(|min| min <= value) && self.max.is_some_and(|max| value <= max)
            }
            VariableKind::Switch => matches!(value, 0 | 1),
            VariableKind::Enum => self
                .options
                .as_ref()
                .is_some_and(|options| (value as usize) < options.len()),
        }
    }

    fn display(&self, value: i32) -> String {
        match self.kind {
            VariableKind::Number => value.to_string(),
            VariableKind::Switch => if value == 0 { "off" } else { "on" }.into(),
            VariableKind::Enum => self.options.as_ref().unwrap()[value as usize].clone(),
        }
    }
}

impl Project {
    pub(super) fn validate_prior_choices(&self) -> Result<()> {
        let choices = self.scenes.iter().flat_map(|scene| &scene.choices);
        if !choices.clone().any(|c| c.prior.is_some()) {
            return Ok(());
        }
        // A prior test can refer to a later scene or a return through a loop.
        // Only choice IDs qualify, even though blocks share their namespace.
        let ids: HashSet<_> = choices.clone().map(|c| c.id.as_str()).collect();
        for choice in choices {
            choice.validate_prior(|key| ids.contains(key))?;
        }
        Ok(())
    }

    pub fn variables(&self) -> Variables<'_> {
        self.variables
            .as_deref()
            .unwrap_or_default()
            .iter()
            .map(|variable| (variable.id.as_str(), variable))
            .collect()
    }

    pub fn validate_variables(&self) -> Result<Variables<'_>> {
        let variables = self.variables.as_deref().unwrap_or_default();
        if variables.len() > 1000 {
            return Err(Invalid("Too many variables"));
        }
        let mut ids = HashSet::new();
        let mut names = HashSet::new();
        for variable in variables {
            check_id(&mut ids, &variable.id)?;
            variable.validate()?;
            if !names.insert(variable.name.trim().to_lowercase()) {
                return Err(Invalid("Duplicate variable name"));
            }
        }
        Ok(self.variables())
    }
}

impl ChoiceLogic {
    pub fn validate(&self, variables: &Variables) -> Result<()> {
        if self.tests.len() > 32 || self.effects.len() > 32 {
            return Err(Invalid("Too many choice tests or effects"));
        }
        for test in &self.tests {
            let variable = variables
                .get(test.variable.as_str())
                .ok_or(Invalid("Unknown test variable"))?;
            if !variable.contains(test.value)
                || (variable.kind != VariableKind::Number
                    && !matches!(test.op, Comparison::Eq | Comparison::Ne))
            {
                return Err(Invalid("Invalid choice test"));
            }
        }
        let mut destinations = HashSet::new();
        for effect in &self.effects {
            let variable = variables
                .get(effect.variable.as_str())
                .ok_or(Invalid("Unknown effect variable"))?;
            if !destinations.insert(&effect.variable) {
                return Err(Invalid("A choice can write each variable only once"));
            }
            let valid = match effect.op {
                Operation::Set => variable.contains(effect.value),
                Operation::Add => {
                    variable.kind == VariableKind::Number
                        && (-LIMIT..=LIMIT).contains(&effect.value)
                }
                Operation::Toggle => variable.kind == VariableKind::Switch && effect.value == 0,
            };
            if !valid {
                return Err(Invalid("Invalid choice effect"));
            }
        }
        Ok(())
    }
}

impl Test {
    pub fn matches(&self, actual: i32) -> bool {
        match self.op {
            Comparison::Eq => actual == self.value,
            Comparison::Ne => actual != self.value,
            Comparison::Gt => actual > self.value,
            Comparison::Ge => actual >= self.value,
            Comparison::Lt => actual < self.value,
            Comparison::Le => actual <= self.value,
        }
    }

    fn display(&self, variable: &Variable) -> String {
        let op = match self.op {
            Comparison::Eq => "=",
            Comparison::Ne => "!=",
            Comparison::Gt => ">",
            Comparison::Ge => ">=",
            Comparison::Lt => "<",
            Comparison::Le => "<=",
        };
        format!("{} {op} {}", variable.name, variable.display(self.value))
    }
}

impl Effect {
    // Validation guarantees that additions fit in i32 and have both bounds.
    pub fn apply(&self, variable: &Variable, before: i32) -> i32 {
        match self.op {
            Operation::Set => self.value,
            Operation::Add => {
                (before + self.value).clamp(variable.min.unwrap(), variable.max.unwrap())
            }
            Operation::Toggle => 1 - before,
        }
    }

    fn display(&self, variable: &Variable) -> String {
        match self.op {
            Operation::Set => format!("{} = {}", variable.name, variable.display(self.value)),
            Operation::Add if self.value < 0 => format!("{} -= {}", variable.name, -self.value),
            Operation::Add => format!("{} += {}", variable.name, self.value),
            Operation::Toggle => format!("toggle {}", variable.name),
        }
    }
}

impl Choice {
    pub(crate) fn validate_prior(&self, known: impl Fn(&str) -> bool) -> Result<()> {
        let Some(prior) = &self.prior else {
            return Ok(());
        };
        if !(1..=32).contains(&prior.tests.len()) {
            return Err(Invalid("Expected 1 to 32 prior choice tests"));
        }
        let mut seen = HashSet::new();
        for test in &prior.tests {
            if self.id == test.choice || !known(&test.choice) || !seen.insert(&test.choice) {
                return Err(Invalid("Prior tests must name distinct other choices"));
            }
        }
        Ok(())
    }

    // CSV and screenplay notes share the same readable projection. These
    // strings are never interpreted as program text on import.
    pub fn display_rules(
        &self,
        variables: &Variables,
        labels: Option<&HashMap<&str, String>>,
    ) -> (String, String) {
        let mut condition = self.condition.clone();
        let mut effect = self.effect.clone();
        if let Some(logic) = &self.logic {
            if !logic.tests.is_empty() {
                let separator = match logic.mode {
                    Mode::All => " AND ",
                    Mode::Any => " OR ",
                };
                let tests = logic
                    .tests
                    .iter()
                    .map(|test| test.display(variables[test.variable.as_str()]))
                    .collect::<Vec<_>>()
                    .join(separator);
                condition = if condition.is_empty() {
                    tests
                } else {
                    format!("{condition} AND ({tests})")
                };
            }
            for operation in &logic.effects {
                if !effect.is_empty() {
                    effect.push_str(", ");
                }
                effect.push_str(&operation.display(variables[operation.variable.as_str()]));
            }
        }
        if self.once || self.prior.is_some() {
            let mut guards = Vec::new();
            if !condition.is_empty() {
                guards.push(format!("({condition})"));
            }
            if self.once {
                guards.push("first use only".to_owned());
            }
            if let Some(prior) = &self.prior {
                let tests = prior
                    .tests
                    .iter()
                    .map(|test| {
                        let verb = if test.taken {
                            "chose"
                        } else {
                            "did not choose"
                        };
                        let id = test.choice.as_str();
                        match labels.and_then(|m| m.get(id)) {
                            Some(label) => format!("{verb} “{label}” [{id}]"),
                            None => format!("{verb} [{id}]"),
                        }
                    })
                    .collect::<Vec<_>>();
                let separator = if prior.mode == Mode::Any {
                    " OR "
                } else {
                    " AND "
                };
                guards.push(format!("({})", tests.join(separator)));
            }
            condition = guards.join(" AND ");
        }
        (condition, effect)
    }
}
