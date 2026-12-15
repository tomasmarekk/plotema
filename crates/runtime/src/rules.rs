//! Data-only conditions and transitions. Variables are addressed by stable ID.
use crate::{Error::Invalid, Result, check_name};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

const LIMIT: i32 = 1_000_000;

#[derive(Debug, Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum VariableKind {
    Number,
    Switch,
    Enum,
}

/// Switches use 0/1. Enumerations use a zero-based option index.
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Variable {
    pub id: String,
    pub name: String,
    #[serde(deserialize_with = "crate::package::tag")]
    pub kind: VariableKind,
    pub initial: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max: Option<i32>,
    #[serde(
        default,
        deserialize_with = "options",
        skip_serializing_if = "Option::is_none"
    )]
    pub options: Option<Vec<String>>,
}

fn options<'de, D: serde::Deserializer<'de>>(data: D) -> Result<Option<Vec<String>>, D::Error> {
    #[derive(Deserialize)]
    #[serde(transparent)]
    struct Options(#[serde(deserialize_with = "crate::package::bounded::<_, _, 64>")] Vec<String>);
    Option::<Options>::deserialize(data).map(|row| row.map(|options| options.0))
}

impl Variable {
    pub(super) fn validate(&self) -> Result<()> {
        check_name(&self.name)?;
        match (self.kind, self.min, self.max, self.options.as_deref()) {
            (VariableKind::Number, Some(min), Some(max), None)
                if -LIMIT <= min && min < max && max <= LIMIT => {}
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
            return Err(Invalid("Initial value outside variable domain"));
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
                .is_some_and(|v| (value as usize) < v.len()),
        }
    }
}

#[derive(Debug, Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    All,
    Any,
}

/// One predicate on the accepted choices of this run. A constant is emitted
/// when a referenced topic is outside the package's selected scene graph.
#[derive(Debug, Deserialize, Serialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum PriorTest {
    Choice { choice: String, taken: bool },
    Constant { constant: bool },
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Prior {
    pub mode: Mode,
    #[serde(deserialize_with = "crate::package::bounded::<_, _, 32>")]
    pub tests: Vec<PriorTest>,
}

impl Prior {
    pub(super) fn validate(
        &self,
        owner: &str,
        choices: &HashMap<String, (usize, usize)>,
        tracked: &mut HashSet<String>,
    ) -> Result<()> {
        if self.tests.is_empty() {
            return Err(Invalid("Expected a nonempty prior choice group"));
        }
        let mut seen = HashSet::new();
        for test in &self.tests {
            if let PriorTest::Choice { choice, .. } = test {
                if choice == owner || !choices.contains_key(choice) || !seen.insert(choice) {
                    return Err(Invalid("Prior tests must name distinct other choices"));
                }
                tracked.insert(choice.clone());
            }
        }
        Ok(())
    }

    pub(super) fn passes(&self, taken_ids: &std::collections::BTreeSet<&str>) -> bool {
        let mut tests = self.tests.iter().map(|test| match test {
            PriorTest::Choice { choice, taken } => taken_ids.contains(choice.as_str()) == *taken,
            PriorTest::Constant { constant } => *constant,
        });
        match self.mode {
            Mode::All => tests.all(|v| v),
            Mode::Any => tests.any(|v| v),
        }
    }
}

#[derive(Debug, Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Comparison {
    Eq,
    Ne,
    Gt,
    Ge,
    Lt,
    Le,
}

#[derive(Debug, Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Operation {
    Set,
    Add,
    Toggle,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Test {
    pub variable: String,
    #[serde(deserialize_with = "crate::package::tag")]
    pub op: Comparison,
    pub value: i32,
}

impl Test {
    pub(super) fn passes(&self, values: &BTreeMap<String, i32>) -> bool {
        let current = values[&self.variable];
        match self.op {
            Comparison::Eq => current == self.value,
            Comparison::Ne => current != self.value,
            Comparison::Gt => current > self.value,
            Comparison::Ge => current >= self.value,
            Comparison::Lt => current < self.value,
            Comparison::Le => current <= self.value,
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Effect {
    pub variable: String,
    #[serde(deserialize_with = "crate::package::tag")]
    pub op: Operation,
    pub value: i32,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Logic {
    #[serde(deserialize_with = "crate::package::tag")]
    pub mode: Mode,
    #[serde(deserialize_with = "crate::package::objects::<_, _, 32>")]
    pub tests: Vec<Test>,
    #[serde(deserialize_with = "crate::package::objects::<_, _, 32>")]
    pub effects: Vec<Effect>,
}

impl Logic {
    pub(super) fn validate(&self, variables: &HashMap<String, Variable>) -> Result<()> {
        if self.tests.len() > 32 || self.effects.len() > 32 {
            return Err(Invalid("A choice supports up to 32 tests and 32 effects"));
        }
        for test in &self.tests {
            let var = variables
                .get(&test.variable)
                .ok_or(Invalid("Unknown test variable"))?;
            if !var.contains(test.value)
                || (var.kind != VariableKind::Number
                    && !matches!(test.op, Comparison::Eq | Comparison::Ne))
            {
                return Err(Invalid("Invalid choice test"));
            }
        }
        let mut writes = HashSet::new();
        for effect in &self.effects {
            let var = variables
                .get(&effect.variable)
                .ok_or(Invalid("Unknown effect variable"))?;
            if !writes.insert(&effect.variable) {
                return Err(Invalid("A choice can write each variable only once"));
            }
            let valid = match effect.op {
                Operation::Set => var.contains(effect.value),
                Operation::Add => {
                    var.kind == VariableKind::Number && (-LIMIT..=LIMIT).contains(&effect.value)
                }
                Operation::Toggle => var.kind == VariableKind::Switch && effect.value == 0,
            };
            if !valid {
                return Err(Invalid("Invalid choice effect"));
            }
        }
        Ok(())
    }

    pub(super) fn allowed(&self, values: &BTreeMap<String, i32>) -> bool {
        let mut tests = self.tests.iter().map(|test| test.passes(values));
        match self.mode {
            Mode::Any if !self.tests.is_empty() => tests.any(|ok| ok),
            _ => tests.all(|ok| ok),
        }
    }

    pub(super) fn apply(
        &self,
        variables: &HashMap<String, Variable>,
        values: &mut BTreeMap<String, i32>,
    ) {
        for effect in &self.effects {
            // Validation guarantees one write per variable and bounded sums.
            let value = values.get_mut(&effect.variable).unwrap();
            *value = match effect.op {
                Operation::Set => effect.value,
                Operation::Add => {
                    let var = &variables[&effect.variable];
                    (*value + effect.value).clamp(var.min.unwrap(), var.max.unwrap())
                }
                Operation::Toggle => 1 - *value,
            };
        }
    }
}

pub(super) fn flag(source: &str) -> Option<(&str, bool)> {
    if source.is_empty() {
        None
    } else {
        Some((
            source.strip_prefix('!').unwrap_or(source),
            !source.starts_with('!'),
        ))
    }
}

pub(super) fn check_flag(source: &mut String, names: &mut HashSet<String>) -> Result<()> {
    if source.len() != source.trim().len() {
        *source = source.trim().to_owned();
    }
    if let Some((name, _)) = flag(source) {
        if source.len() > 1024
            || name.is_empty()
            || !name
                .chars()
                .all(|c| c.is_alphanumeric() || "._-".contains(c))
        {
            return Err(Invalid("Expected a flag or negated flag up to 1024 bytes"));
        }
        names.insert(name.to_owned());
    }
    Ok(())
}
