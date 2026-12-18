//! Parse only fully representable expressions. No calls, property access,
//! interpolation, implicit type changes, or execution of source strings.
use super::rules::{Names, Predicate};
use crate::logic::{Comparison, Effect, LIMIT, Mode, Operation, Test, Variable, VariableKind};
use regex::Regex;
use std::sync::LazyLock;

static TOKEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?s)//[^\r\n]*|/\*.*?\*/|[a-zA-Z_][a-zA-Z_0-9]*(?:\.[a-zA-Z_][a-zA-Z_0-9]*)?|[0-9]+|&&|\|\||==|!=|>=|<=|\+=|-=|\+\+|--|[();<>=!+-]"
).unwrap()
});

struct Parser<'a> {
    words: Vec<&'a str>,
    pos: usize,
    names: &'a Names<'a>,
}
impl<'a> Parser<'a> {
    fn new(input: &'a str, names: &'a Names<'a>) -> Option<Self> {
        if input.len() > 8192 {
            return None;
        }
        let mut end = 0;
        let mut words = vec![];
        for m in TOKEN.find_iter(input) {
            if !input[end..m.start()].trim().is_empty() || words.len() >= 512 {
                return None;
            }
            end = m.end();
            if !m.as_str().starts_with('/') {
                words.push(m.as_str());
            }
        }
        if !input[end..].trim().is_empty() || words.is_empty() {
            return None;
        }
        Some(Self {
            words,
            pos: 0,
            names,
        })
    }
    fn take(&mut self) -> Option<&'a str> {
        let token = *self.words.get(self.pos)?;
        self.pos += 1;
        Some(token)
    }
    fn eat(&mut self, s: &str) -> bool {
        if self.words.get(self.pos) == Some(&s) {
            self.pos += 1;
            true
        } else {
            false
        }
    }
    fn done(&self) -> bool {
        self.pos == self.words.len()
    }
    fn number(&mut self) -> Option<i32> {
        let sign = if self.eat("-") { -1 } else { 1 };
        let n = self.take()?.parse::<i32>().ok()?;
        (n <= LIMIT).then_some(n * sign)
    }
    fn literal(&mut self, var: &Variable) -> Option<i32> {
        match var.kind {
            VariableKind::Number => self.number(),
            VariableKind::Switch => match self.take()? {
                "true" => Some(1),
                "false" => Some(0),
                _ => None,
            },
            VariableKind::Enum => None,
        }
    }
    fn or(&mut self, depth: usize) -> Option<Predicate> {
        let mut result = self.and(depth)?;
        while self.eat("||") || self.eat("OR") {
            result = result.join(self.and(depth)?, Mode::Any)?;
        }
        Some(result)
    }
    fn and(&mut self, depth: usize) -> Option<Predicate> {
        let mut result = self.atom(depth)?;
        while self.eat("&&") || self.eat("AND") {
            result = result.join(self.atom(depth)?, Mode::All)?;
        }
        Some(result)
    }
    fn atom(&mut self, depth: usize) -> Option<Predicate> {
        if depth > 16 {
            return None;
        }
        if self.eat("!") {
            if let Some(name) = self.words.get(self.pos)
                && self
                    .names
                    .get(name)
                    .is_some_and(|v| v.kind != VariableKind::Switch)
            {
                return None;
            }
            let group = self.atom(depth + 1)?;
            return Some(group.invert());
        }
        if self.eat("(") {
            let group = self.or(depth + 1)?;
            return self.eat(")").then_some(group);
        }
        let name = self.take()?;
        let var = self.names.get(name)?;
        let op = if self.eat("==") {
            Comparison::Eq
        } else if self.eat("!=") {
            Comparison::Ne
        } else if var.kind == VariableKind::Switch {
            return Some(Predicate::single(Test {
                variable: var.id.clone(),
                op: Comparison::Eq,
                value: 1,
            }));
        } else {
            match self.take()? {
                ">" => Comparison::Gt,
                ">=" => Comparison::Ge,
                "<" => Comparison::Lt,
                "<=" => Comparison::Le,
                _ => return None,
            }
        };
        Some(Predicate::single(Test {
            variable: var.id.clone(),
            op,
            value: self.literal(var)?,
        }))
    }
    fn instruction(&mut self) -> Option<Effect> {
        let name = self.take()?;
        let var = self.names.get(name)?;
        let (op, value) = match (var.kind, self.take()?) {
            (VariableKind::Switch, "=") if self.eat("!") => {
                if self.take()? != name {
                    return None;
                }
                (Operation::Toggle, 0)
            }
            (VariableKind::Number, "=") if self.eat(name) => {
                let sign = match self.take()? {
                    "+" => 1,
                    "-" => -1,
                    _ => return None,
                };
                (Operation::Add, sign * self.number()?)
            }
            (_, "=") => (Operation::Set, self.literal(var)?),
            (VariableKind::Number, "+=") => (Operation::Add, self.number()?),
            (VariableKind::Number, "-=") => (Operation::Add, -self.number()?),
            (VariableKind::Number, "++") => (Operation::Add, 1),
            (VariableKind::Number, "--") => (Operation::Add, -1),
            _ => return None,
        };
        Some(Effect {
            variable: var.id.clone(),
            op,
            value,
        })
    }
}

pub(super) fn condition(text: &str, names: &Names) -> Option<Predicate> {
    let mut parser = Parser::new(text, names)?;
    let result = parser.or(0)?;
    parser.eat(";");
    parser.done().then_some(result)
}

pub(super) fn instructions(text: &str, names: &Names) -> Option<Vec<Effect>> {
    let mut parser = Parser::new(text, names)?;
    let mut effects: Vec<Effect> = vec![];
    while !parser.done() {
        let effect = parser.instruction()?;
        if effects.len() >= 32 || effects.iter().any(|e| e.variable == effect.variable) {
            return None;
        }
        effects.push(effect);
        if !parser.done() && !parser.eat(";") {
            return None;
        }
    }
    Some(effects)
}
