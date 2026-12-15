//! The journal is derived exclusively from visited scenes and accepted choices.
//! No objective can alter a flag, gate, variable or the order of presentation.
use crate::{Error::Invalid, Mode, Result, blank, check_id, check_name, package::Unique};
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

pub const MAX_JOURNAL_TITLES: usize = 8 * 1024 * 1024;

#[derive(Debug, Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Active,
    Completed,
    Failed,
}

impl Outcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Completed => "completed",
            Self::Failed => "failed",
        }
    }
}

#[derive(Debug, Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TriggerKind {
    Scene,
    Choice,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Trigger {
    pub kind: TriggerKind,
    pub target: String,
}

type Translations = BTreeMap<String, String>;

fn translations<'de, D: Deserializer<'de>>(d: D) -> Result<Translations, D::Error> {
    let mut translated = Translations::new();
    for (tag, text) in Unique::<String>::deserialize(d)?.0 {
        if blank(&text)
            || text.len() > 65536
            || translated.insert(tag.to_ascii_lowercase(), text).is_some()
        {
            return Err(serde::de::Error::custom(
                "Invalid or duplicate journal translation",
            ));
        }
    }
    Ok(translated)
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Objective {
    pub id: String,
    pub title: String,
    #[serde(
        default,
        deserialize_with = "translations",
        skip_serializing_if = "BTreeMap::is_empty"
    )]
    pub translations: Translations,
    #[serde(deserialize_with = "crate::package::bounded::<_,_,10000>")]
    pub stages: Vec<Stage>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Stage {
    pub id: String,
    pub text: String,
    #[serde(
        default,
        deserialize_with = "translations",
        skip_serializing_if = "BTreeMap::is_empty"
    )]
    pub translations: Translations,
    pub outcome: Outcome,
    // Only the editor may preview an unplaced stage.
    pub trigger: Option<Trigger>,
    pub mode: Mode,
    #[serde(deserialize_with = "crate::package::bounded::<_,_,64>")]
    pub requires: Vec<String>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntry<'a> {
    pub objective_id: &'a str,
    pub stage_id: &'a str,
    pub outcome: Outcome,
    pub title: &'a str,
    pub text: &'a str,
    pub step: usize,
}

#[derive(Debug)]
struct Rule {
    objective: usize,
    stage: usize,
    trigger: Option<usize>,
    dependents: Vec<usize>,
    needed: u8,
}

#[derive(Debug, Default)]
pub struct Journal {
    objectives: Vec<Objective>,
    rules: Vec<Rule>,
    scenes: HashMap<String, usize>,
    choices: HashMap<String, usize>,
}

impl Journal {
    /// Build a trigger index. The editor may include unfinished stages,
    /// but shipped packages require nonempty text and a valid trigger.
    pub fn draft(objectives: Vec<Objective>) -> Result<Self> {
        if objectives.len() > 1000
            || objectives.iter().map(|o| o.stages.len()).sum::<usize>() > 10000
        {
            return Err(Invalid("Too many objectives or stages"));
        }
        let mut ids = HashSet::new();
        let mut rules = Vec::<Rule>::new();
        let mut scenes = HashMap::new();
        let mut choices = HashMap::new();
        for (objective, o) in objectives.iter().enumerate() {
            check_id(&o.id)?;
            if !ids.insert(&o.id) {
                return Err(Invalid("Duplicate journal ID"));
            }
            let mut earlier = HashMap::<&str, usize>::new();
            for (stage, s) in o.stages.iter().enumerate() {
                check_id(&s.id)?;
                if !ids.insert(&s.id) {
                    return Err(Invalid("Duplicate journal ID"));
                }
                let index = rules.len();
                let mut seen = HashSet::new();
                if s.requires.len() > 64 {
                    return Err(Invalid("Too many prerequisites"));
                }
                for required in &s.requires {
                    let &source = earlier
                        .get(required.as_str())
                        .ok_or(Invalid("Expected an earlier stage in this objective"))?;
                    if !seen.insert(required) {
                        return Err(Invalid("Duplicate prerequisite"));
                    }
                    rules[source].dependents.push(index);
                }
                let trigger = s.trigger.as_ref().map(|event| {
                    let table = match event.kind {
                        TriggerKind::Choice => &mut choices,
                        TriggerKind::Scene => &mut scenes,
                    };
                    *table.entry(event.target.clone()).or_insert(index)
                });
                let count = s.requires.len() as u8;
                let needed = match s.mode {
                    Mode::All => count,
                    Mode::Any => count.min(1),
                };
                rules.push(Rule {
                    objective,
                    stage,
                    trigger,
                    needed,
                    dependents: Vec::new(),
                });
                earlier.insert(&s.id, index);
            }
        }
        Ok(Self {
            objectives,
            rules,
            scenes,
            choices,
        })
    }

    pub(super) fn load(
        objectives: Vec<Objective>,
        locales: &HashMap<String, String>,
        scenes: &HashMap<String, usize>,
        choices: &HashMap<String, (usize, usize)>,
    ) -> Result<Self> {
        for o in &objectives {
            check_name(&o.title)?;
            if o.stages.is_empty() || o.translations.keys().any(|tag| !locales.contains_key(tag)) {
                return Err(Invalid("Expected objective stages and known locales"));
            }
            for s in &o.stages {
                if blank(&s.text)
                    || s.text.len() > 65536
                    || s.translations.keys().any(|tag| !locales.contains_key(tag))
                {
                    return Err(Invalid("Invalid stage text or locale"));
                }
                let Some(t) = &s.trigger else {
                    return Err(Invalid("Missing objective trigger"));
                };
                let known = match t.kind {
                    TriggerKind::Choice => choices.contains_key(&t.target),
                    TriggerKind::Scene => scenes.contains_key(&t.target),
                };
                if !known {
                    return Err(Invalid("Unknown objective trigger"));
                }
            }
        }
        let journal = Self::draft(objectives)?;
        if std::iter::once("")
            .chain(locales.keys().map(String::as_str))
            .any(|locale| !titles_fit(&journal.objectives, locale))
        {
            return Err(Invalid("Journal title budget exceeded"));
        }
        Ok(journal)
    }

    pub fn objectives(&self) -> &[Objective] {
        &self.objectives
    }

    pub fn start(&self, scene: &str) -> Timeline<'_> {
        let mut state = Timeline {
            journal: self,
            waiting: self.rules.iter().map(|r| r.needed).collect(),
            ready: self
                .rules
                .iter()
                .enumerate()
                .filter(|(_, r)| r.needed == 0)
                .filter_map(|(i, r)| Some((r.trigger?, i)))
                .collect(),
            closed: vec![false; self.objectives.len()],
            fired: vec![false; self.rules.len()],
            history: Vec::new(),
            step: 0,
        };
        state.fire(self.scenes.get(scene));
        state
    }
}

/// A title appears once per journal event. Bound repeated text even in a
/// compact package with one long localized title and thousands of stages.
pub fn titles_fit(objectives: &[Objective], locale: &str) -> bool {
    objectives
        .iter()
        .map(|o| {
            o.translations.get(locale).unwrap_or(&o.title).len() as u64 * o.stages.len() as u64
        })
        .sum::<u64>()
        <= MAX_JOURNAL_TITLES as u64
}

#[derive(Clone, Debug)]
pub struct Timeline<'a> {
    journal: &'a Journal,
    waiting: Vec<u8>,
    ready: BTreeSet<(usize, usize)>,
    closed: Vec<bool>,
    fired: Vec<bool>,
    history: Vec<(usize, usize)>,
    step: usize,
}

impl<'a> Timeline<'a> {
    // Only ready stages are scheduled. Even a route looping 100,000 times
    // through one scene pays for each prerequisite edge at most once.
    fn fire(&mut self, trigger: Option<&usize>) {
        let Some(&key) = trigger else { return };
        while let Some(&pair @ (_, index)) = self.ready.range((key, 0)..=(key, usize::MAX)).next() {
            self.ready.remove(&pair);
            let rule = &self.journal.rules[index];
            if self.closed[rule.objective] {
                continue;
            }
            self.fired[index] = true;
            self.history.push((self.step, index));
            if self.journal.objectives[rule.objective].stages[rule.stage].outcome != Outcome::Active
            {
                self.closed[rule.objective] = true;
                continue;
            }
            for &next in &rule.dependents {
                let remaining = &mut self.waiting[next];
                if *remaining == 0 {
                    continue;
                }
                *remaining -= 1;
                if *remaining == 0
                    && let Some(trigger) = self.journal.rules[next].trigger
                {
                    self.ready.insert((trigger, next));
                }
            }
        }
    }
    /// The choice event precedes its destination. Both share the arrival step.
    pub fn advance(&mut self, choice: &str, scene: &str) {
        self.step += 1;
        self.fire(self.journal.choices.get(choice));
        self.fire(self.journal.scenes.get(scene));
    }

    /// Flattened in objective and stage declaration order. Useful when
    /// distinguishing otherwise identical states during route search.
    pub fn fired(&self) -> &[bool] {
        &self.fired
    }
    pub fn entries(&self, locale: &str) -> impl ExactSizeIterator<Item = JournalEntry<'a>> + '_ {
        let locale = locale.to_ascii_lowercase();
        let plan = self.journal;
        self.history.iter().map(move |&(step, index)| {
            let rule = &plan.rules[index];
            let objective = &plan.objectives[rule.objective];
            let stage = &objective.stages[rule.stage];
            JournalEntry {
                objective_id: &objective.id,
                stage_id: &stage.id,
                outcome: stage.outcome,
                title: objective
                    .translations
                    .get(&locale)
                    .unwrap_or(&objective.title),
                text: stage.translations.get(&locale).unwrap_or(&stage.text),
                step,
            }
        })
    }
}
