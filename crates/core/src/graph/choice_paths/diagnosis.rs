//! Explain a proven lock at the point of arrival. Each bit is a mandatory
//! clause. An "any" group contributes one bit, since removing some of its
//! alternatives can only make it harder to pass. History and variable checks
//! have independent modes. Once-only availability is never relaxed: a choice
//! that has never been available cannot already have been used.
use super::Checks;
use crate::{Error::Invalid, Result, logic::Mode, model::Choice};
use serde_json::{Value, json};

// A flag, up to 32 prior decisions and up to 32 variable conditions.
type Mask = u128;
const LIMIT: usize = 12;

enum Clause {
    Flag,
    Prior(usize),
    AnyPrior,
    Test(usize),
    AnyTest,
}

impl Clause {
    fn key(&self) -> String {
        match self {
            Self::Flag => "flag".into(),
            Self::Prior(i) => format!("p{i}"),
            Self::Test(i) => format!("t{i}"),
            Self::AnyPrior => "prior".into(),
            Self::AnyTest => "variables".into(),
        }
    }

    fn passes(&self, checks: &Checks) -> bool {
        match self {
            Self::Flag => checks.flag,
            Self::Prior(i) => checks.prior[*i],
            Self::AnyPrior => checks.prior.iter().any(|b| *b),
            Self::Test(i) => checks.tests[*i],
            Self::AnyTest => checks.tests.iter().any(|b| *b),
        }
    }
}

pub(super) struct Analysis {
    clauses: Vec<Clause>,
    keep: Mask,
    // One entry for each distinct combination in BFS order. Include
    // combinations beyond the sample of examples published in the table.
    failures: Vec<(usize, Mask)>,
}

impl Analysis {
    pub fn new(choice: &Choice, protected: &[String]) -> Result<Self> {
        let mut clauses = Vec::new();
        if !choice.condition.trim().is_empty() {
            clauses.push(Clause::Flag);
        }
        if let Some(p) = &choice.prior {
            if p.mode == Mode::Any && p.tests.len() > 1 {
                clauses.push(Clause::AnyPrior);
            } else {
                clauses.extend((0..p.tests.len()).map(Clause::Prior));
            }
        }
        if let Some(l) = &choice.logic {
            if l.mode == Mode::Any && l.tests.len() > 1 {
                clauses.push(Clause::AnyTest);
            } else {
                clauses.extend((0..l.tests.len()).map(Clause::Test));
            }
        }
        let mut keep = 0;
        for (i, clause) in clauses.iter().enumerate() {
            if !protected.is_empty() && protected.contains(&clause.key()) {
                keep |= 1u128 << i;
            }
        }
        if keep.count_ones() as usize != protected.len() {
            return Err(Invalid("Select distinct requirements on this choice"));
        }
        Ok(Self {
            clauses,
            keep,
            failures: Vec::new(),
        })
    }

    pub fn observe(&mut self, index: usize, checks: &Checks) {
        let mut mask = 0;
        for (i, clause) in self.clauses.iter().enumerate() {
            if !clause.passes(checks) {
                mask |= 1 << i;
            }
        }
        self.failures.push((index, mask));
    }

    fn keys(&self, mask: Mask) -> Vec<String> {
        self.clauses
            .iter()
            .enumerate()
            .filter(|(i, _)| mask & (1 << i) != 0)
            .map(|(_, c)| c.key())
            .collect()
    }

    fn blockers(&self) -> (Mask, Mask) {
        let all = (1 << self.clauses.len()) - 1;
        let never = self.failures.iter().fold(all, |v, (_, mask)| v & mask);
        let mut conflict = all & !never;
        // If any arrival already meets the rest, there is no further conflict.
        if self.failures.iter().any(|(_, m)| conflict & m == 0) {
            return (never, 0);
        }
        // Drop each requirement whose removal leaves a contradiction.
        // Satisfiability is monotone under removal, so each remaining member
        // is necessary to this conflict. Other conflicts can exist.
        for i in (0..self.clauses.len()).rev() {
            let smaller = conflict & !(1 << i);
            if smaller != conflict && self.failures.iter().all(|(_, mask)| smaller & mask != 0) {
                conflict = smaller;
            }
        }
        (never, conflict)
    }

    pub fn explain(&self, mut witness: impl FnMut(usize) -> Value) -> Value {
        let (never, conflict) = self.blockers();
        // Releasing exactly the clauses that fail at a visit makes the
        // choice playable there. The path to that visit cannot itself use
        // this choice, so it remains valid. Try fewer changes first, then
        // shorter paths, then script order. Discard duplicate and dominated
        // proposals without enumerating arbitrary subsets of the rules.
        let mut candidates: Vec<_> = self
            .failures
            .iter()
            .copied()
            .filter(|(_, mask)| *mask != 0 && mask & self.keep == 0)
            .collect();
        candidates.sort_unstable_by_key(|(i, mask)| (mask.count_ones(), *i));
        let mut accepted = Vec::<Mask>::new();
        let mut options = Vec::new();
        let mut more = false;
        for (index, remove) in candidates {
            if accepted.iter().any(|&a| a & !remove == 0) {
                continue;
            }
            if accepted.len() == LIMIT {
                more = true;
                break;
            }
            accepted.push(remove);
            let opened = self
                .failures
                .iter()
                .filter(|(_, mask)| mask & !remove == 0)
                .count();
            options
                .push(json!({"remove":self.keys(remove),"witness":witness(index),"opened":opened}));
        }
        json!({"never":self.keys(never),"conflict":self.keys(conflict),
            "clauses":self.keys(Mask::MAX),"options":options,"more":more})
    }
}
