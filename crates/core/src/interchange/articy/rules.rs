//! Compile a bounded subset of expresso into the same typed choice rules
//! writers can inspect, edit and export to the game runtime.
use super::{BAD, Id, Invalid, Object, Result, expressions};
use crate::logic::{
    ChoiceLogic, Comparison, Effect, LIMIT, Mode, Operation, Test, Variable, VariableKind,
};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Namespace {
    namespace: String,
    variables: Vec<Declaration>,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Declaration {
    variable: String,
    #[serde(rename = "Type")]
    kind: String,
    value: Value,
    #[serde(default)]
    description: String,
}

pub(super) type Names<'a> = HashMap<&'a str, &'a Variable>;
#[derive(Default)]
pub(super) struct Rules {
    pub variables: Vec<Variable>,
    pub omitted: Vec<String>,
    conditions: HashMap<Id, Predicate>,
    effects: HashMap<Id, Vec<Effect>>,
}

fn initial(decl: &Declaration) -> Option<(VariableKind, i32)> {
    let text = match &decl.value {
        Value::String(v) => v.clone(),
        Value::Bool(_) | Value::Number(_) => decl.value.to_string(),
        _ => return None,
    };
    match decl.kind.as_str() {
        "Boolean" if text.eq_ignore_ascii_case("true") => Some((VariableKind::Switch, 1)),
        "Boolean" if text.eq_ignore_ascii_case("false") => Some((VariableKind::Switch, 0)),
        "Integer" => {
            let n = text.parse().ok()?;
            (-LIMIT..=LIMIT)
                .contains(&n)
                .then_some((VariableKind::Number, n))
        }
        _ => None,
    }
}

impl Rules {
    pub fn build(globals: Value, objects: &[Object], scope: &str) -> Result<Self> {
        let spaces: Vec<Namespace> = serde_json::from_value(globals).map_err(|_| Invalid(BAD))?;
        let mut result = Self::default();
        let mut seen = HashSet::new();
        let mut budget = super::Budget(crate::model::MAX_BYTES);
        for group in spaces {
            for decl in group.variables {
                budget.charge(group.namespace.len() + decl.variable.len() + 1)?;
                let name = format!("{}.{}", group.namespace, decl.variable);
                if !seen.insert(name.to_ascii_lowercase()) {
                    return Err(Invalid("Duplicate articy variable"));
                }
                let valid = |s: &str| {
                    !s.is_empty()
                        && !s.as_bytes()[0].is_ascii_digit()
                        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                };
                let Some((kind, initial)) = initial(&decl).filter(|_| {
                    valid(&group.namespace) && valid(&decl.variable) && name.len() <= 1024
                }) else {
                    result.omitted.push(name);
                    continue;
                };
                if result.variables.len() >= 1000 {
                    return Err(Invalid("Too many variables"));
                }
                let digest = crate::review_copy::hex(&Sha256::digest(name.as_bytes()));
                let numeric = kind == VariableKind::Number;
                result.variables.push(Variable {
                    id: format!("ad-{scope}-var-{}", &digest[..32]),
                    name,
                    description: decl.description,
                    kind,
                    initial,
                    min: numeric.then_some(-LIMIT),
                    max: numeric.then_some(LIMIT),
                    options: None,
                });
            }
        }
        let names: Names = result
            .variables
            .iter()
            .map(|v| (v.name.as_str(), v))
            .collect();
        for object in objects {
            let f = &object.fields;
            if object.kind == "Condition"
                && f.output_pins.len() == 2
                && let Some(predicate) = expressions::condition(&f.expression, &names)
            {
                result.conditions.insert(f.id, predicate);
            }
            if object.kind == "Instruction"
                && f.output_pins.len() <= 1
                && let Some(effects) = expressions::instructions(&f.expression, &names)
            {
                result.effects.insert(f.id, effects);
            }
            for pin in &f.input_pins {
                if !pin.text.is_empty()
                    && let Some(predicate) = expressions::condition(&pin.text, &names)
                {
                    result.conditions.insert(pin.id, predicate);
                }
            }
            for pin in &f.output_pins {
                if !pin.text.is_empty()
                    && let Some(effects) = expressions::instructions(&pin.text, &names)
                {
                    result.effects.insert(pin.id, effects);
                }
            }
        }
        Ok(result)
    }

    pub fn parsed(&self, id: Id) -> bool {
        self.conditions.contains_key(&id) || self.effects.contains_key(&id)
    }

    // Output instructions happen after the source condition and before
    // checking the destination input. Conditions on a split container input
    // were already evaluated on entry. An exit is an output, never a guard.
    pub fn route(
        &self,
        source: Id,
        origin: Id,
        guard: Option<Id>,
        inverse: bool,
    ) -> Option<ChoiceLogic> {
        let mut source_check = self
            .conditions
            .get(&source)
            .cloned()
            .unwrap_or_else(|| Predicate::constant(true));
        if inverse {
            source_check = source_check.invert();
        }
        let mut effects = self.effects.get(&source).cloned().unwrap_or_default();
        if origin != source
            && let Some(additional) = self.effects.get(&origin)
        {
            if effects.len() + additional.len() > 32
                || additional
                    .iter()
                    .any(|e| effects.iter().any(|f| e.variable == f.variable))
            {
                return None;
            }
            effects.extend_from_slice(additional);
        }
        if let Some(input) = guard.and_then(|id| self.conditions.get(&id)) {
            source_check = source_check.join(input.before(&effects)?, Mode::All)?;
        }
        if source_check.is_constant(false) {
            return None;
        }
        Some(ChoiceLogic {
            mode: source_check.mode,
            tests: source_check.tests,
            effects,
        })
    }
}

// Empty conjunction and disjunction represent true and false during lowering.
// Only one flat conjunction or disjunction fits a Plotema choice.
#[derive(Clone)]
pub(super) struct Predicate {
    mode: Mode,
    tests: Vec<Test>,
}
impl Predicate {
    pub fn single(test: Test) -> Self {
        Self {
            mode: Mode::All,
            tests: vec![test],
        }
    }
    fn constant(value: bool) -> Self {
        Self {
            mode: if value { Mode::All } else { Mode::Any },
            tests: vec![],
        }
    }
    fn is_constant(&self, value: bool) -> bool {
        self.tests.is_empty() && (self.mode == Mode::All) == value
    }
    pub fn join(mut self, other: Self, mode: Mode) -> Option<Self> {
        let all = mode == Mode::All;
        if self.is_constant(all) || other.is_constant(!all) {
            return Some(other);
        }
        if self.is_constant(!all) || other.is_constant(all) {
            return Some(self);
        }
        if (self.tests.len() > 1 && self.mode != mode)
            || (other.tests.len() > 1 && other.mode != mode)
            || self.tests.len() + other.tests.len() > 32
        {
            return None;
        }
        self.mode = mode;
        self.tests.extend(other.tests);
        Some(self)
    }
    pub fn invert(mut self) -> Self {
        use Comparison::*;
        self.mode = if self.mode == Mode::All {
            Mode::Any
        } else {
            Mode::All
        };
        for t in &mut self.tests {
            t.op = match t.op {
                Eq => Ne,
                Ne => Eq,
                Ge => Lt,
                Gt => Le,
                Lt => Ge,
                Le => Gt,
            };
        }
        self
    }
    fn before(&self, effects: &[Effect]) -> Option<Self> {
        let mut result = Self::constant(self.mode == Mode::All);
        for test in &self.tests {
            let clause = match effects.iter().find(|e| e.variable == test.variable) {
                None => Self::single(test.clone()),
                Some(e) => match e.op {
                    Operation::Set => Self::constant(test.matches(e.value)),
                    Operation::Toggle => Self::single(Test {
                        value: 1 - test.value,
                        ..test.clone()
                    }),
                    Operation::Add => Self::before_add(test, e.value),
                },
            };
            result = result.join(clause, self.mode)?;
        }
        Some(result)
    }
    // Compute test(clamp(x + delta)) from x. At a saturated endpoint equality
    // covers a whole interval, not just the endpoint minus the delta.
    fn before_add(test: &Test, delta: i32) -> Self {
        use Comparison::*;
        let mut shifted = test.clone();
        if shifted.value == LIMIT {
            shifted.op = match shifted.op {
                Eq => Ge,
                Ne => Lt,
                Gt => return Self::constant(false),
                Le => return Self::constant(true),
                op => op,
            };
        } else if shifted.value == -LIMIT {
            shifted.op = match shifted.op {
                Eq => Le,
                Ne => Gt,
                Lt => return Self::constant(false),
                Ge => return Self::constant(true),
                op => op,
            };
        }
        shifted.value -= delta;
        if !(-LIMIT..=LIMIT).contains(&shifted.value) {
            return Self::constant(shifted.matches(0));
        }
        Self::single(shifted)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn moving_a_comparison_before_an_add_matches_clamped_execution() {
        use Comparison::*;
        for op in [Eq, Ne, Lt, Le, Gt, Ge] {
            for value in [-LIMIT, -LIMIT + 1, -1, 0, 1, LIMIT - 1, LIMIT] {
                let test = Test {
                    variable: "counter".into(),
                    op,
                    value,
                };
                for delta in [-LIMIT, -1, 0, 1, LIMIT] {
                    let before = Predicate::before_add(&test, delta);
                    for x in [-LIMIT, -LIMIT + 1, -1, 0, 1, LIMIT - 1, LIMIT] {
                        let expected = test.matches((x + delta).clamp(-LIMIT, LIMIT));
                        assert_eq!(
                            before
                                .tests
                                .first()
                                .map_or_else(|| before.is_constant(true), |test| test.matches(x)),
                            expected
                        );
                    }
                }
            }
        }
    }
}
