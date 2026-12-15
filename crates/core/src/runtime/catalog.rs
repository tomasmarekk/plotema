use super::{BTreeMap, HashMap, Invalid, Options, Result, Serialize, timing};
use crate::model::{Status, Translation, check_locale};

const MAX_ISSUES: usize = 500;

#[derive(Default, Serialize)]
pub(super) struct Report {
    pub scenes: usize,
    pub lines: usize,
    pub dialogue: usize,
    pub choices: usize,
    pub characters: usize,
    pub audio: usize,
    pub bytes: usize,
    pub sha256: String,
    pub excluded: usize,
    pub blocked: bool,
    issues: Vec<Issue>,
    truncated: bool,
    coverage: Vec<Coverage>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Issue {
    code: &'static str,
    scene_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    line_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    locale: Option<String>,
}

#[derive(Default, Serialize)]
struct Coverage {
    locale: String,
    total: usize,
    translated: usize,
    #[serde(rename = "final")]
    approved: usize,
    fallback: usize,
}

impl Report {
    pub fn issue(
        &mut self,
        code: &'static str,
        scene: &str,
        id: Option<&str>,
        locale: Option<&str>,
    ) {
        if self.issues.len() == MAX_ISSUES {
            self.truncated = true;
        } else {
            self.issues.push(Issue {
                code,
                scene_id: scene.into(),
                line_id: id.map(String::from),
                locale: locale.map(String::from),
            });
        }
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
        if options.locales.len() > 16 {
            return Err(Invalid("Select up to 16 runtime languages"));
        }
        let mut translations = BTreeMap::new();
        let mut report = Report::default();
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

    pub fn insert(
        &mut self,
        scene: &str,
        id: &'a str,
        source: &'a str,
        targets: Option<&'a BTreeMap<String, Translation>>,
    ) {
        self.strings.insert(id, source);
        if self.options.locales.is_empty() || timing::blank(source) {
            return;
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
                    self.translations
                        .get_mut(&coverage.locale)
                        .unwrap()
                        .insert(id, &target.text);
                    continue;
                }
            }
            coverage.fallback += 1;
            self.report.blocked |= !self.options.allow_fallback;
            let code = if target.is_some() {
                "unapproved"
            } else {
                "missing"
            };
            if self.report.truncated {
                continue;
            }
            self.report
                .issue(code, scene, Some(id), Some(&tag.to_ascii_lowercase()));
        }
    }
}
