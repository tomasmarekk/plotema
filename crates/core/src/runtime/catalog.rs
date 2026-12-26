use super::{AudioPolicy, BTreeMap, HashMap, Invalid, Options, Result, Serialize, timing};
use crate::model::{Block, Status, Translation, Voice, check_locale};

const MAX_ISSUES: usize = 500;

#[derive(Default, Serialize)]
pub(super) struct Report {
    pub scenes: usize,
    pub lines: usize,
    pub dialogue: usize,
    pub choices: usize,
    pub characters: usize,
    pub audio: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    voice: Option<VoiceCoverage>,
    #[serde(skip_serializing_if = "is_zero")]
    pub objectives: usize,
    #[serde(skip_serializing_if = "is_zero")]
    pub stages: usize,
    pub bytes: usize,
    pub sha256: String,
    pub excluded: usize,
    pub blocked: bool,
    issues: Vec<Issue>,
    #[serde(skip)]
    notes: usize,
    truncated: bool,
    coverage: Vec<Coverage>,
}
fn is_zero(x: &usize) -> bool {
    *x == 0
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Issue {
    #[serde(skip)]
    blocking: bool,
    code: &'static str,
    scene_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    line_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    objective_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stage_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    locale: Option<String>,
}

// Count spoken lines, not unique audio files. Multiple lines can share a clip.
#[derive(Default, Serialize)]
struct VoiceCoverage {
    total: usize,
    ready: usize,
    missing: usize,
    pickup: usize,
    pending: usize,
}

#[derive(Default, Serialize)]
struct Coverage {
    locale: String,
    total: usize,
    translated: usize,
    #[serde(rename = "final")]
    approved: usize,
    fallback: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    dubbed: Option<usize>,
}

impl Report {
    pub(super) fn affected_lines(&self) -> impl Iterator<Item = &str> {
        self.issues
            .iter()
            .filter_map(|issue| issue.line_id.as_deref())
    }

    pub fn issue(&mut self, code: &'static str, scene: &str, id: Option<&str>, blocking: bool) {
        self.add_issue(code, scene, id, None, None, blocking);
    }

    pub fn objective_issue(
        &mut self,
        code: &'static str,
        scene: &str,
        objective: &str,
        stage: Option<&str>,
    ) {
        self.add_issue(code, scene, None, Some((objective, stage)), None, true);
    }

    fn add_issue(
        &mut self,
        code: &'static str,
        scene: &str,
        id: Option<&str>,
        objective: Option<(&str, Option<&str>)>,
        locale: Option<&str>,
        blocking: bool,
    ) {
        self.blocked |= blocking;
        if self.issues.len() == MAX_ISSUES {
            self.truncated = true;
            // A long list of warnings must never hide the only reason a build is blocked.
            if !blocking || self.notes == 0 {
                return;
            }
            let last = self.issues.iter().rposition(|i| !i.blocking).unwrap();
            self.issues.remove(last);
            self.notes -= 1;
        }
        self.notes += usize::from(!blocking);
        self.issues.push(Issue {
            blocking,
            code,
            scene_id: scene.into(),
            line_id: id.map(String::from),
            objective_id: objective.map(|(id, _)| id.into()),
            stage_id: objective.and_then(|(_, stage)| stage.map(String::from)),
            locale: locale.map(String::from),
        });
    }
}

pub(super) struct Catalog<'a> {
    pub report: Report,
    pub strings: BTreeMap<&'a str, &'a str>,
    pub translations: BTreeMap<String, BTreeMap<&'a str, &'a str>>,
    options: &'a Options,
}

impl<'a> Catalog<'a> {
    pub fn new(options: &'a Options) -> Result<Self> {
        if !options.audio && options.audio_policy != AudioPolicy::Linked {
            return Err(Invalid("A dialogue audio policy requires audio references"));
        }
        if options.locales.len() > 16 {
            return Err(Invalid("Select up to 16 runtime languages"));
        }
        let mut translations = BTreeMap::new();
        let mut report = Report {
            voice: options.audio.then(VoiceCoverage::default),
            ..Report::default()
        };
        for tag in &options.locales {
            check_locale(tag)?;
            let locale = tag.to_ascii_lowercase();
            if translations
                .insert(locale.clone(), BTreeMap::new())
                .is_some()
            {
                return Err(Invalid("Duplicate runtime language"));
            }
            report.coverage.push(Coverage {
                locale,
                dubbed: options.audio.then_some(0),
                ..Coverage::default()
            });
        }
        Ok(Self {
            report,
            strings: BTreeMap::new(),
            translations,
            options,
        })
    }

    pub fn include_voice(&mut self, scene: &str, block: &Block) -> bool {
        let policy = self.options.audio_policy;
        let Some(coverage) = self.report.voice.as_mut() else {
            return false;
        };
        if timing::blank(&block.text) {
            return policy == AudioPolicy::Linked;
        }
        coverage.total += 1;
        // Dubs are handed off separately. The source audio policy alone
        // controls the package, its fingerprint and blocking diagnostics.
        for row in &mut self.report.coverage {
            if let Some(count) = &mut row.dubbed
                && crate::packet::recorded_dub(block, &row.locale).is_some()
            {
                *count += 1;
            }
        }
        let linked = block.timing.as_ref().is_some_and(|t| t.audio_id.is_some());
        let state = block.meta.as_ref().and_then(|m| m.voice);
        let issue = match (state, linked) {
            (Some(Voice::Recorded), true) => {
                coverage.ready += 1;
                return true;
            }
            (Some(Voice::Pickup), _) => {
                coverage.pickup += 1;
                "voicePickup"
            }
            (_, false) => {
                coverage.missing += 1;
                "voiceMissing"
            }
            (_, true) => {
                coverage.pending += 1;
                "voicePending"
            }
        };
        let strict = policy == AudioPolicy::Complete;
        if strict || linked || matches!(state, Some(Voice::Recorded | Voice::Pickup)) {
            self.report.issue(issue, scene, Some(&block.id), strict);
        }
        policy == AudioPolicy::Linked
    }

    pub fn insert(
        &mut self,
        scene: &str,
        id: &'a str,
        source: &'a str,
        targets: Option<&'a BTreeMap<String, Translation>>,
    ) {
        self.strings.insert(id, source);
        self.resolve(scene, Some(id), None, None, source, targets);
    }

    pub fn resolve(
        &mut self,
        scene: &str,
        id: Option<&'a str>,
        objective: Option<&str>,
        stage: Option<&str>,
        source: &str,
        targets: Option<&'a BTreeMap<String, Translation>>,
    ) -> BTreeMap<String, String> {
        let mut localized = BTreeMap::new();
        if self.options.locales.is_empty() || timing::blank(source) {
            return localized;
        }
        let available = targets
            .into_iter()
            .flatten()
            .filter(|(_, t)| !timing::blank(&t.text))
            .map(|(tag, t)| (tag.to_ascii_lowercase(), t))
            .collect::<HashMap<_, _>>();
        for (index, tag) in self.options.locales.iter().enumerate() {
            // Report rows follow the requested language order. The package
            // maps are sorted independently for reproducible builds.
            let coverage = &mut self.report.coverage[index];
            let target = available.get(&coverage.locale);
            coverage.total += 1;
            if let Some(target) = target {
                coverage.translated += 1;
                let approved = matches!(target.status, Status::Final);
                coverage.approved += usize::from(approved);
                if approved || !self.options.require_final {
                    if let Some(id) = id {
                        self.translations
                            .get_mut(&coverage.locale)
                            .unwrap()
                            .insert(id, &target.text);
                    } else {
                        localized.insert(coverage.locale.clone(), target.text.clone());
                    }
                    continue;
                }
            }
            coverage.fallback += 1;
            let code = if target.is_some() {
                "unapproved"
            } else {
                "missing"
            };
            if self.report.truncated && (self.options.allow_fallback || self.report.notes == 0) {
                continue;
            }
            self.report.add_issue(
                code,
                scene,
                id,
                objective.map(|id| (id, stage)),
                Some(&tag.to_ascii_lowercase()),
                !self.options.allow_fallback,
            );
        }
        localized
    }
}
