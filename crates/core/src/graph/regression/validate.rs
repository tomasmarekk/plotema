//! Validate imported traces independently of today's project. The references
//! may be obsolete: that is an ordinary test failure, not a malformed suite.
use super::{
    Baseline, CASE_BYTES, CASE_OBSERVATIONS, CASE_STEPS, FLAG_BYTES, HashSet, Invalid,
    MAX_ID_BYTES, Menu, Result, Route,
};
use std::collections::HashMap;

fn id(s: &str) -> bool {
    (1..=MAX_ID_BYTES).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}

fn flag(s: &str) -> bool {
    (1..=FLAG_BYTES).contains(&s.len())
        && s.chars().all(|c| c.is_alphanumeric() || "._-".contains(c))
}

fn value(v: i32) -> bool {
    (-1_000_000..=1_000_000).contains(&v)
}

impl Route {
    pub(crate) fn validate(&self) -> Result<()> {
        if self.path.len() > CASE_STEPS {
            return Err(Invalid("A story test can take at most 10,000 choices"));
        }
        if (!self.start.is_empty() && !id(&self.start)) || self.path.iter().any(|s| !id(s)) {
            return Err(Invalid("Invalid scene or choice ID in story test"));
        }
        let mut names = HashSet::new();
        if self.initial.len() > 512
            || self
                .initial
                .iter()
                .any(|s| s.len() > FLAG_BYTES || !flag(s.trim()) || !names.insert(s.trim()))
        {
            return Err(Invalid(
                "Expected up to 512 unique positive initial flags of up to 256 bytes",
            ));
        }
        if self.initial_values.len() > 1_000
            || self
                .initial_values
                .iter()
                .any(|(key, &v)| !id(key) || !value(v))
        {
            return Err(Invalid("Invalid initial variable values in story test"));
        }
        Ok(())
    }
}

impl Menu<String> {
    fn validate(&self) -> Result<()> {
        for ids in [&self.available, &self.blocked] {
            if !ids.is_sorted_by(|a, b| a < b) || !ids.iter().all(|s| id(s)) {
                return Err(Invalid("Invalid story test choice IDs"));
            }
        }
        if self
            .available
            .iter()
            .any(|s| self.blocked.binary_search(s).is_ok())
        {
            return Err(Invalid("A choice cannot be both available and blocked"));
        }
        Ok(())
    }
}

impl Baseline {
    pub(super) fn fits(&self) -> Result<bool> {
        Ok(serde_json::to_vec(self)
            .map_err(|_| Invalid("Cannot encode story test"))?
            .len()
            <= CASE_BYTES)
    }

    pub(crate) fn validate(&self) -> Result<()> {
        self.route.validate()?;
        if !self.turns.is_empty()
            && (self.turn.is_some()
                || !(2..=super::turn::MAX_CHECKS).contains(&self.turns.len())
                || !self
                    .turns
                    .is_sorted_by(|a, b| (a.step, &a.arc_id) < (b.step, &b.arc_id)))
        {
            return Err(Invalid("Inconsistent story test turning point list"));
        }
        let mut people = HashMap::new();
        let mut points = HashMap::new();
        let mut placements = HashMap::new();
        for turn in self.checks() {
            let frame = self
                .frames
                .get(turn.step)
                .ok_or(Invalid("Invalid turning point visit"))?;
            if turn.step > self.route.path.len()
                || !id(&turn.character_id)
                || !id(&turn.arc_id)
                || !id(&turn.point_id)
                || !(-5..=5).contains(&turn.arrival)
                || !(-5..=5).contains(&turn.after)
                || people
                    .insert(&turn.arc_id, &turn.character_id)
                    .is_some_and(|old| old != &turn.character_id)
                || points
                    .insert(
                        (&turn.arc_id, &turn.point_id),
                        (&frame.scene_id, turn.after),
                    )
                    .is_some_and(|old| old != (&frame.scene_id, turn.after))
                || placements
                    .insert((&turn.arc_id, &frame.scene_id), &turn.point_id)
                    .is_some_and(|old| old != &turn.point_id)
            {
                return Err(Invalid("Invalid story test turning point"));
            }
        }
        if let Some(trace) = &self.journal {
            let mut closed = HashSet::new();
            let mut stages = HashSet::new();
            let mut objectives = HashSet::new();
            let mut last = 0;
            for entry in trace {
                if entry.step < last
                    || entry.step > self.route.path.len()
                    || !id(&entry.objective_id)
                    || !id(&entry.stage_id)
                    || !stages.insert(&entry.stage_id)
                    || closed.contains(&entry.objective_id)
                {
                    return Err(Invalid("Invalid story test journal event"));
                }
                objectives.insert(&entry.objective_id);
                if entry.outcome != super::StageOutcome::Active {
                    closed.insert(&entry.objective_id);
                }
                last = entry.step;
            }
            if objectives.len() > crate::objectives::MAX_OBJECTIVES
                || stages.len() > crate::objectives::MAX_STAGES
                || !stages.is_disjoint(&objectives)
            {
                return Err(Invalid("Invalid story test journal identifiers"));
            }
        }
        if self.frames.len() != self.route.path.len() + 1
            || self.menus.len() > self.frames.len()
            || self.frames.iter().any(|f| f.menu >= self.menus.len())
        {
            return Err(Invalid("Inconsistent story test frame count or menu"));
        }
        if self.observations() > CASE_OBSERVATIONS {
            return Err(Invalid("A story test may observe up to 100,000 choices"));
        }
        if !self.fits()? {
            return Err(Invalid("A story test baseline cannot exceed 1 MiB"));
        }
        let initial = &self.frames[0];
        if (!self.route.start.is_empty() && initial.scene_id != self.route.start)
            || initial.flag.is_some()
            || initial.values.len() > 1_000
            || initial.values.iter().any(|(key, &n)| !id(key) || !value(n))
            || self
                .route
                .initial_values
                .iter()
                .any(|(k, v)| initial.values.get(k) != Some(v))
        {
            return Err(Invalid("Inconsistent initial story test state"));
        }
        let mut unique = HashSet::new();
        for menu in &self.menus {
            menu.validate()?;
            if !unique.insert(menu) {
                return Err(Invalid("Duplicate story test menu"));
            }
        }
        let mut seen = HashSet::new();
        let mut flags = self
            .route
            .initial
            .iter()
            .map(|s| s.trim())
            .collect::<HashSet<_>>();
        let mut values = initial.values.clone();
        let mut owners = HashMap::new();
        let mut counts = HashMap::new();
        let mut targets = HashMap::new();
        for (at, frame) in self.frames.iter().enumerate() {
            if !id(&frame.scene_id) {
                return Err(Invalid("Invalid scene ID in story test"));
            }
            seen.insert(frame.menu);
            let menu = &self.menus[frame.menu];
            // A scene can change which choices are available on a later
            // visit, but neither their source nor their target can move.
            if counts
                .insert(&frame.scene_id, menu.len())
                .is_some_and(|count| count != menu.len())
            {
                return Err(Invalid(
                    "Inconsistent choice count for one story test scene",
                ));
            }
            for key in menu.available.iter().chain(&menu.blocked) {
                if owners
                    .insert(key, &frame.scene_id)
                    .is_some_and(|old| old != &frame.scene_id)
                {
                    return Err(Invalid("Choice has two source scenes in a story test"));
                }
            }
            if let Some(next) = self.route.path.get(at) {
                let target = &self.frames[at + 1].scene_id;
                if menu.outcome(next) != "available"
                    || targets
                        .insert(next, target)
                        .is_some_and(|old| old != target)
                {
                    return Err(Invalid(
                        "Unavailable choice or inconsistent target in a story test",
                    ));
                }
            }
            if at == 0 {
                continue;
            }
            if frame.values.len() > 32 {
                return Err(Invalid("Too many variable changes in a story test step"));
            }
            for (key, &v) in &frame.values {
                let old = values
                    .get_mut(key)
                    .ok_or(Invalid("Unknown variable in story test trace"))?;
                if !value(v) || *old == v {
                    return Err(Invalid("Invalid variable transition in story test"));
                }
                *old = v;
            }
            if let Some(change) = frame.flag.as_deref() {
                let name = change.strip_prefix('!').unwrap_or(change);
                if !flag(name)
                    || !(if name == change {
                        flags.insert(name)
                    } else {
                        flags.remove(name)
                    })
                {
                    return Err(Invalid("Invalid flag transition in story test"));
                }
            }
        }
        if seen.len() != self.menus.len() || counts.values().sum::<usize>() != owners.len() {
            return Err(Invalid("Inconsistent story test menus"));
        }
        Ok(())
    }
}
