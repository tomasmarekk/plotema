//! Project-owned terminology. Match literal phrases in parallel, including
//! overlaps such as "North Point" and "Point", at most once per unit and term.
use crate::{
    Error::Invalid,
    Result,
    model::{Project, check_id, check_locale},
};
use aho_corasick::{AhoCorasick, AhoCorasickKind};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, sync::LazyLock};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Term {
    pub id: String,
    pub(crate) locale: String,
    source: String,
    target: String,
    alternatives: Vec<String>,
    notes: String,
    case_sensitive: bool,
}

fn form(value: &str) -> Result<&str> {
    if value.trim().is_empty()
        || value.len() > 256
        || value.contains(char::is_control)
        || value.contains(['\u{2028}', '\u{2029}'])
    {
        return Err(Invalid("Glossary terms need 1–256 UTF-8 bytes on one line"));
    }
    Ok(value.trim())
}

impl Term {
    fn forms(&self) -> impl Iterator<Item = &str> {
        std::iter::once(self.target.as_str()).chain(self.alternatives.iter().map(String::as_str))
    }

    fn pattern(&self, value: &str) -> String {
        if self.case_sensitive {
            value.trim().to_owned()
        } else {
            value.trim().to_lowercase()
        }
    }
}

impl Project {
    pub(crate) fn validate_glossary(&self) -> Result<()> {
        let Some(terms) = &self.glossary else {
            return Ok(());
        };
        if terms.len() > 2_000 {
            return Err(Invalid("A project supports at most 2,000 glossary terms"));
        }
        let mut ids = HashSet::new();
        let mut exact = HashSet::new();
        let mut folded = std::collections::HashMap::new();
        for term in terms {
            check_id(&mut ids, &term.id)?;
            check_locale(&term.locale)?;
            let locale = term.locale.to_ascii_lowercase();
            let source = form(&term.source)?;
            // Only two case-sensitive terms can distinguish different
            // capitalizations of the same word in a single language.
            if !exact.insert((locale.clone(), source))
                || folded
                    .insert((locale, source.to_lowercase()), term.case_sensitive)
                    .is_some_and(|sensitive| !sensitive || !term.case_sensitive)
            {
                return Err(Invalid("Duplicate source term for this language"));
            }
            if term.alternatives.len() > 12 {
                return Err(Invalid("Use up to 12 alternative translations per term"));
            }
            let mut forms = HashSet::new();
            for value in term.forms() {
                if !forms.insert(term.pattern(form(value)?)) {
                    return Err(Invalid("Duplicate translation in glossary term"));
                }
            }
            if term.notes.len() > 2_048
                || term
                    .notes
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
            {
                return Err(Invalid(
                    "Invalid glossary notes or longer than 2,048 UTF-8 bytes",
                ));
            }
        }
        Ok(())
    }
}

// Require boundaries in spaced scripts. A CJK term can occur within a
// continuous string. Symbols and punctuation are literal parts of a term.
static WORD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\w--[\p{Han}\p{Hiragana}\p{Katakana}\p{Hangul}]]").unwrap());

fn boundary(a: Option<char>, b: Option<char>) -> bool {
    let word = |c: char| WORD.is_match(c.encode_utf8(&mut [0; 4]));
    !a.is_some_and(word) || !b.is_some_and(word)
}

fn whole(text: &str, from: usize, to: usize) -> bool {
    boundary(
        text[..from].chars().next_back(),
        text[from..].chars().next(),
    ) && boundary(text[..to].chars().next_back(), text[to..].chars().next())
}

struct Dictionary<'a> {
    scanner: AhoCorasick,
    terms: Vec<(usize, &'a Term)>,
    sensitive: bool,
}

fn scanner(patterns: impl IntoIterator<Item = String>) -> Result<AhoCorasick> {
    AhoCorasick::builder()
        .kind(Some(AhoCorasickKind::ContiguousNFA))
        .build(patterns)
        .map_err(|_| Invalid("Glossary is too complex"))
}

// A page search needs one term and, for issue checks, its approved forms.
pub(crate) struct SourceTerm {
    pub source: String,
    pub case_sensitive: bool,
    scanner: AhoCorasick,
    forms: Option<AhoCorasick>,
}

impl SourceTerm {
    pub fn new(project: &Project, locale: &str, id: &str, issues_only: bool) -> Result<Self> {
        let term = project
            .glossary
            .iter()
            .flatten()
            .find(|t| t.id == id && t.locale.eq_ignore_ascii_case(locale))
            .ok_or(Invalid("Unknown glossary term"))?;
        Ok(Self {
            source: term.source.clone(),
            case_sensitive: term.case_sensitive,
            scanner: scanner([term.pattern(&term.source)])?,
            forms: issues_only
                .then(|| scanner(term.forms().map(|value| term.pattern(value))))
                .transpose()?,
        })
    }

    pub fn first(
        &self,
        source: &str,
        folded: &str,
        target: Option<(&str, &str)>,
    ) -> Option<std::ops::Range<usize>> {
        let hit = self.find(&self.scanner, source, folded)?;
        if let Some(forms) = &self.forms {
            // A missing translation is not a terminology issue.
            let (text, key) = target?;
            if self.find(forms, text, key).is_some() {
                return None;
            }
        }
        Some(hit)
    }

    // As in Glossary::check, offsets refer to the unnormalized source or
    // its lowercase form. The search index's scalar fold agrees on ASCII.
    fn find(
        &self,
        scanner: &AhoCorasick,
        source: &str,
        folded: &str,
    ) -> Option<std::ops::Range<usize>> {
        let lowered;
        let text = if self.case_sensitive {
            source
        } else if source.is_ascii() {
            folded
        } else {
            lowered = source.to_lowercase();
            &lowered
        };
        scanner
            .find_overlapping_iter(text)
            .find(|m| whole(text, m.start(), m.end()))
            .map(|m| m.range())
    }
}

pub(super) struct Glossary<'a> {
    dictionaries: Vec<Dictionary<'a>>,
    // Overlapping literal matches can greatly exceed the input size.
    // Limit both candidate visits and target re-scans per request.
    candidates: usize,
    bytes: usize,
}

impl<'a> Glossary<'a> {
    pub fn new(project: &'a Project, locale: &str) -> Result<Self> {
        let mut dictionaries = Vec::new();
        for sensitive in [true, false] {
            let terms: Vec<_> = project
                .glossary
                .iter()
                .flatten()
                .enumerate()
                .filter(|(_, t)| {
                    t.case_sensitive == sensitive && t.locale.eq_ignore_ascii_case(locale)
                })
                .collect();
            if terms.is_empty() {
                continue;
            }
            let scanner = scanner(terms.iter().map(|(_, t)| t.pattern(&t.source)))?;
            dictionaries.push(Dictionary {
                scanner,
                terms,
                sensitive,
            });
        }
        Ok(Self {
            dictionaries,
            candidates: 1_000_000,
            bytes: 96 * 1024 * 1024,
        })
    }

    // Return None on a resource limit. No partial term check is interpreted
    // as evidence that the translator failed to use an approved form.
    pub fn check(&mut self, source: &str, target: Option<&str>) -> Option<Vec<(&'a Term, bool)>> {
        let mut hits = Vec::new();
        let mut seen = HashSet::new();
        for dictionary in &self.dictionaries {
            let lowered;
            let text = if dictionary.sensitive {
                source
            } else {
                lowered = source.to_lowercase();
                &lowered
            };
            for found in dictionary.scanner.find_overlapping_iter(text) {
                self.candidates = self.candidates.checked_sub(1)?;
                let (index, term) = dictionary.terms[found.pattern().as_usize()];
                if !seen.contains(&index) && whole(text, found.start(), found.end()) {
                    seen.insert(index);
                    hits.push((index, term));
                }
            }
        }
        hits.sort_unstable_by_key(|&(index, _)| index);
        let mut folded = None;
        hits.into_iter()
            .map(|(_, term)| {
                let Some(target) = target else {
                    return Some((term, true));
                };
                let target = if term.case_sensitive {
                    target
                } else {
                    folded.get_or_insert_with(|| target.to_lowercase()).as_str()
                };
                for value in term.forms() {
                    self.bytes = self.bytes.checked_sub(target.len())?;
                    let pattern = term.pattern(value);
                    let mut offset = 0;
                    while let Some(found) = target[offset..].find(&pattern) {
                        self.candidates = self.candidates.checked_sub(1)?;
                        offset += found;
                        if whole(target, offset, offset + pattern.len()) {
                            return Some((term, true));
                        }
                        // Retry at the next codepoint to include overlapping phrases.
                        self.bytes = self.bytes.checked_sub(pattern.len())?;
                        offset += target[offset..].chars().next()?.len_utf8();
                    }
                }
                Some((term, false))
            })
            .collect()
    }
}

// One shared budget per search. Only completed, translated units contribute
// to the count, including those with no glossary matches.
#[derive(Serialize)]
pub(crate) struct GlossaryCheck<'a> {
    #[serde(skip)]
    glossary: Glossary<'a>,
    terms: usize,
    checked: usize,
    pub truncated: bool,
}

#[derive(Serialize)]
pub(crate) struct TermIssue<'a> {
    source: &'a str,
    target: &'a str,
    count: usize,
}

impl<'a> GlossaryCheck<'a> {
    pub fn new(project: &'a Project, locale: &str) -> Result<Self> {
        let glossary = Glossary::new(project, locale)?;
        Ok(Self {
            terms: glossary.dictionaries.iter().map(|d| d.terms.len()).sum(),
            glossary,
            checked: 0,
            truncated: false,
        })
    }

    pub fn issue(&mut self, source: &str, target: &str) -> Option<TermIssue<'a>> {
        let Some(hits) = self.glossary.check(source, Some(target)) else {
            self.truncated = true;
            return None;
        };
        self.checked += 1;
        let mut missing = hits.into_iter().filter(|(_, used)| !used);
        let (first, _) = missing.next()?;
        Some(TermIssue {
            source: &first.source,
            target: &first.target,
            count: 1 + missing.count(),
        })
    }
}
