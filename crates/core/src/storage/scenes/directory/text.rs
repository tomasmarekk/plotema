//! Literal paragraph search. One connection keeps a projection of at most one
//! script. Only verified immutable groups can be reused after a scene save.
mod dialogue;
mod responses;
mod structure;

use super::{Directory, Key, Manifest, PAGE, PageRequest, translations::visible};
use crate::{
    Error::{Corrupt, Invalid},
    Result, Store,
    localization::{Approved, TranslationLimits, block_context, choice_context},
    model::{
        Kind, MAX_LINES, PAGED_LINES, Project, SceneData, Status, TranslationData, Voice,
        check_locale, valid_id,
    },
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    collections::{BTreeMap, HashMap, HashSet},
    hash::{Hash, Hasher},
    num::NonZeroU32,
};
use unicode_normalization::UnicodeNormalization;

#[derive(Default)]
pub(in crate::storage) struct TextIndex {
    project: String,
    locale: Option<String>,
    revision: i64,
    external: i64,
    local: u64,
    groups: HashMap<Key, Group>,
}

struct Group {
    stored_hash: Key,
    bytes: usize,
    scenes: Vec<Passage>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Progress {
    Missing,
    Draft,
    Review,
    Final,
    Unfinished,
}

impl Progress {
    fn matches(&self, target: Option<&Target>) -> bool {
        match self {
            Self::Missing => target.is_none(),
            Self::Draft => target.is_some_and(|t| t.status == Status::Draft),
            Self::Review => target.is_some_and(|t| t.status == Status::Review),
            Self::Final => target.is_some_and(|t| t.status == Status::Final),
            Self::Unfinished => target.is_none_or(|t| t.status != Status::Final),
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Filter {
    kind: Option<Kind>,
    pub(super) locale: Option<String>,
    translation: Option<Progress>,
    #[serde(default)]
    choices_only: bool,
    speaker: Option<String>,
    listener: Option<String>,
    voice: Option<Voice>,
    #[serde(default)]
    both_ways: bool,
    pub(super) term_id: Option<String>,
    #[serde(default)]
    pub(super) term_issue_only: bool,
    #[serde(default)]
    pub(super) glossary_issues: bool,
    #[serde(default)]
    pub(super) placeholder_issues: bool,
    #[serde(default, deserialize_with = "translation_limits")]
    pub(super) translation_limits: Option<TranslationLimits>,
    #[serde(default)]
    pub(super) inconsistent_finals: bool,
}

// An explicit null or positional array must not silently broaden the search.
fn translation_limits<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<TranslationLimits>, D::Error> {
    let fields = serde_json::Map::deserialize(d)?;
    serde_json::from_value(Value::Object(fields))
        .map(Some)
        .map_err(serde::de::Error::custom)
}

pub(super) enum Check<'a, 'p> {
    Glossary(&'a mut crate::localization::GlossaryCheck<'p>),
    Placeholders(&'a mut crate::localization::PlaceholderCheck),
    Limits(&'a TranslationLimits, &'a mut usize),
    Consistency(&'a mut usize),
}

impl Filter {
    pub(super) fn checks_translation(&self) -> bool {
        self.term_id.is_some()
            || self.term_issue_only
            || self.glossary_issues
            || self.placeholder_issues
            || self.translation_limits.is_some()
            || self.inconsistent_finals
    }

    pub(super) fn validate(&self) -> Result<()> {
        if self.inconsistent_finals
            && (self.locale.is_none()
                || !matches!(self.translation, None | Some(Progress::Final))
                || self.term_id.is_some()
                || self.term_issue_only
                || self.glossary_issues
                || self.placeholder_issues
                || self.translation_limits.is_some())
        {
            return Err(Invalid(
                "Consistency checks require one language and only final translations",
            ));
        }
        if let Some(limits) = &self.translation_limits {
            if self.locale.is_none()
                || self.term_id.is_some()
                || self.term_issue_only
                || self.glossary_issues
                || self.placeholder_issues
            {
                return Err(Invalid(
                    "Translation limits require a language and no other quality filter",
                ));
            }
            limits.validate(true)?;
        }
        if self.placeholder_issues
            && (self.locale.is_none()
                || self.term_id.is_some()
                || self.term_issue_only
                || self.glossary_issues)
        {
            return Err(Invalid(
                "Placeholder issues require a language and no glossary filter",
            ));
        }
        if self.glossary_issues
            && (self.locale.is_none() || self.term_id.is_some() || self.term_issue_only)
        {
            return Err(Invalid(
                "Glossary issues require a language and no selected term",
            ));
        }
        if self.term_issue_only && self.term_id.is_none() {
            return Err(Invalid("Term issues require a glossary term"));
        }
        if let Some(locale) = &self.locale {
            check_locale(locale)?;
            if self.choices_only
                && (self.kind.is_some()
                    || self.speaker.is_some()
                    || self.listener.is_some()
                    || self.voice.is_some())
            {
                return Err(Invalid("Cannot combine choices and paragraph filters"));
            }
        } else if self.translation.is_some() || self.choices_only || self.term_id.is_some() {
            return Err(Invalid("Translation status requires a language"));
        }
        for id in [&self.speaker, &self.listener, &self.term_id]
            .into_iter()
            .flatten()
        {
            valid_id(id)?;
        }
        if self.both_ways
            && (self.speaker.is_none() || self.listener.is_none() || self.speaker == self.listener)
        {
            return Err(Invalid("A conversation requires two different characters"));
        }
        if (self.speaker.is_some() || self.listener.is_some() || self.voice.is_some())
            && self.kind.is_some_and(|kind| kind != Kind::Dialogue)
        {
            return Err(Invalid(
                "Speaker, listener and recording filters require dialogue",
            ));
        }
        Ok(())
    }

    fn matches(&self, block: Option<&Paragraph>, target: Option<&Target>) -> bool {
        if self
            .translation
            .as_ref()
            .is_some_and(|state| !state.matches(target))
        {
            return false;
        }
        let Some(line) = block else {
            return self.kind.is_none()
                && self.speaker.is_none()
                && self.listener.is_none()
                && self.voice.is_none();
        };
        if self.choices_only {
            return false;
        }
        if self.kind.is_some_and(|kind| kind != line.kind) {
            return false;
        }
        if self.speaker.is_none() && self.listener.is_none() && self.voice.is_none() {
            return true;
        }
        if line.kind != Kind::Dialogue
            || self
                .voice
                .is_some_and(|v| v.label() != line.voice().label())
        {
            return false;
        }
        let speaker = line.speaker.as_ref();
        let listener = line
            .meta
            .as_ref()
            .and_then(|m| m.listener.as_deref())
            .unwrap_or_default();
        let pair = |a: &str, b: &str| {
            self.speaker.as_deref().is_none_or(|id| id == a)
                && self.listener.as_deref().is_none_or(|id| id == b)
        };
        pair(speaker, listener) || self.both_ways && pair(listener, speaker)
    }
}

pub(super) fn add_speakers(rows: &mut [Value], project: &Project) {
    let names: HashMap<_, _> = project
        .characters
        .iter()
        .map(|person| (person.id.as_str(), person.name.as_str()))
        .collect();
    for row in rows {
        if let Some(name) = row["line"]["speaker"].as_str().and_then(|id| names.get(id)) {
            row["line"]["name"] = json!(name);
        }
    }
}

// The default cold read skips production metadata, choices and translations.
// Language searches borrow unescaped strings while decoding a single group
// and keep only nonempty translations for the requested language.
#[derive(Deserialize)]
#[serde(transparent)]
struct Borrowed<'a>(#[serde(borrow)] Cow<'a, str>);

impl AsRef<str> for Borrowed<'_> {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

struct Target {
    text: Box<str>,
    folded: Box<str>,
    status: Status,
    // The source cue is validated at 100 ms to one hour. Cache only its
    // duration in the same immutable group as the selected translation.
    duration_ms: Option<NonZeroU32>,
}

fn target<K: AsRef<str>, T: AsRef<str>>(
    translations: Option<&BTreeMap<K, TranslationData<T>>>,
    locale: Option<&str>,
    duration_ms: Option<i64>,
) -> Option<Box<Target>> {
    let locale = locale?;
    let (_, translation) = translations?
        .iter()
        .find(|(key, _)| key.as_ref().eq_ignore_ascii_case(locale))?;
    let text = translation.text.as_ref();
    if !visible(text) {
        return None;
    }
    // Keep the original target for glossary checks, as for the source.
    Some(Box::new(Target {
        folded: fold(&text.nfc().collect::<String>()).into_boxed_str(),
        text: text.into(),
        status: translation.status,
        duration_ms: duration_ms.and_then(|ms| NonZeroU32::new(ms as u32)),
    }))
}

struct Label {
    id: Box<str>,
    destination: Box<str>,
    text: Box<str>,
    folded: Box<str>,
    target: Option<Box<Target>>,
}

#[derive(Deserialize)]
struct Passage {
    id: String,
    status: Status,
    #[serde(default)]
    omitted: bool,
    blocks: Box<[Paragraph]>,
    #[serde(skip)]
    choices: Box<[Label]>,
}

#[derive(Deserialize)]
struct Cue {
    listener: Option<Box<str>>,
    tags: Option<Box<str>>,
    direction: Option<Box<str>>,
    assignee: Option<Box<str>>,
    voice: Option<Voice>,
    #[serde(skip)]
    localized_voice: Option<Voice>,
    #[serde(skip)]
    extension: Option<Box<str>>,
}

#[derive(Deserialize)]
struct Paragraph {
    // A cached group is immutable. Keep the exact slice sizes rather than
    // spare capacity for three strings and a growable list per scene.
    id: Box<str>,
    kind: Kind,
    speaker: Box<str>,
    meta: Option<Box<Cue>>,
    text: Box<str>,
    #[serde(skip)]
    folded: Box<str>,
    #[serde(skip)]
    target: Option<Box<Target>>,
}

fn fold(text: &str) -> String {
    text.chars().flat_map(char::to_lowercase).collect()
}

// Store a small locator as the key instead of nine string slices for every
// distinct context. Both hashing and equality use Full's exact context.
struct Context<'a> {
    scene: &'a Passage,
    index: usize,
    choice: bool,
}

impl Context<'_> {
    fn fields(&self) -> [&str; 9] {
        if self.choice {
            let label = &self.scene.choices[self.index];
            return choice_context(&label.text, &label.destination);
        }
        let line = &self.scene.blocks[self.index];
        let meta = line.meta.as_deref();
        let cue = self.scene.blocks[..self.index]
            .last()
            .filter(|b| b.kind == Kind::Parenthetical && line.kind == Kind::Dialogue)
            .map_or("", |b| b.text.trim());
        block_context(
            Some(line.kind),
            &line.text,
            &line.speaker,
            meta.and_then(|m| m.listener.as_deref()).unwrap_or_default(),
            meta.and_then(|m| m.direction.as_deref())
                .unwrap_or_default(),
            cue,
            meta.and_then(|m| m.extension.as_deref())
                .unwrap_or_default(),
        )
    }
}

impl Hash for Context<'_> {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.fields().hash(state);
    }
}

impl PartialEq for Context<'_> {
    fn eq(&self, other: &Self) -> bool {
        self.fields() == other.fields()
    }
}

impl Eq for Context<'_> {}

fn approved<'a>(scenes: &[&'a Passage]) -> Approved<'a, Context<'a>, (usize, usize)> {
    let mut groups = Approved::new();
    for (position, &scene) in scenes.iter().enumerate() {
        if scene.omitted {
            continue;
        }
        let blocks = scene
            .blocks
            .iter()
            .enumerate()
            .map(|(i, b)| (i, false, &b.text, b.target.as_deref()));
        let choices = scene
            .choices
            .iter()
            .enumerate()
            .map(|(i, c)| (i, true, &c.text, c.target.as_deref()));
        for (index, choice, source, target) in blocks.chain(choices) {
            if let Some(t) = target
                && t.status == Status::Final
                && visible(source)
            {
                groups.add(
                    Context {
                        scene,
                        index,
                        choice,
                    },
                    (position, index),
                    &t.text,
                );
            }
        }
    }
    groups
}

impl Passage {
    fn project<K: AsRef<str>, T: AsRef<str>>(
        scene: &SceneData<BTreeMap<K, TranslationData<T>>>,
        locale: Option<&str>,
    ) -> Self {
        Self {
            id: scene.id.clone(),
            status: scene.status,
            omitted: scene.omitted,
            choices: if locale.is_some() {
                scene
                    .choices
                    .iter()
                    .map(|choice| Label {
                        id: choice.id.as_str().into(),
                        destination: choice.target.as_str().into(),
                        folded: Box::default(),
                        text: choice.label.as_str().into(),
                        target: target(choice.translations.as_ref(), locale, None),
                    })
                    .collect()
            } else {
                Box::default()
            },
            blocks: scene
                .blocks
                .iter()
                .map(|b| Paragraph {
                    id: b.id.as_str().into(),
                    kind: b.kind,
                    speaker: b.speaker.as_str().into(),
                    meta: b.meta.as_ref().map(|m| {
                        Box::new(Cue {
                            listener: m.listener.as_deref().map(Into::into),
                            voice: m.voice,
                            localized_voice: locale.and_then(|tag| b.recording_voice(tag)),
                            extension: b.cue_extension.as_deref().map(Into::into),
                            tags: m.tags.as_deref().map(Into::into),
                            direction: m.direction.as_deref().map(Into::into),
                            assignee: m.assignee.as_deref().map(Into::into),
                        })
                    }),
                    text: b.text.as_str().into(),
                    folded: Box::default(),
                    target: target(
                        b.meta.as_ref().and_then(|m| m.translations.as_ref()),
                        locale,
                        b.timing.as_ref().and_then(|t| t.duration_ms),
                    ),
                })
                .collect(),
        }
    }

    fn prepare(&mut self, localized: bool) {
        // Language searches need the original source for glossary boundaries
        // and a folded NFC key for literal queries. Normalize display text
        // only for the returned page instead of caching a third copy.
        let blocks = self.blocks.iter_mut().map(|b| (&mut b.text, &mut b.folded));
        let labels = self
            .choices
            .iter_mut()
            .map(|c| (&mut c.text, &mut c.folded));
        for (text, folded) in blocks.chain(labels) {
            if text.is_ascii() {
                *folded = text.to_ascii_lowercase().into_boxed_str();
            } else {
                let normalized = text.nfc().collect::<String>();
                *folded = fold(&normalized).into_boxed_str();
                if !localized {
                    *text = normalized.into_boxed_str();
                }
            }
        }
    }
}

impl Paragraph {
    fn voice(&self) -> Voice {
        self.meta
            .as_ref()
            .and_then(|m| m.voice)
            .unwrap_or(Voice::Pending)
    }
}

fn query_excerpt(text: &str, at: Option<usize>, len: usize) -> Value {
    if text.is_ascii() {
        excerpt(text, at, len)
    } else {
        excerpt(&text.nfc().collect::<String>(), at, len)
    }
}

fn excerpt(text: &str, at: Option<usize>, len: usize) -> Value {
    let end = at.map_or(0, |start| start + len);
    let at = at.unwrap_or(0);
    if at == end {
        let stop = text.char_indices().nth(76).map_or(text.len(), |(i, _)| i);
        return json!({"before":"","match":"","after":&text[..stop],
                "left":false,"right":stop != text.len()});
    }
    // A lowercased scalar can expand. Locate its original byte range before
    // slicing so the snippet stays intact even around multi-byte characters.
    let mut offset = 0;
    let mut first = 0;
    let mut last = 0;
    for (i, c) in text.char_indices() {
        if offset <= at {
            first = i;
        }
        offset += c.to_lowercase().map(char::len_utf8).sum::<usize>();
        if offset >= end {
            last = i + c.len_utf8();
            break;
        }
    }
    matched_excerpt(text, first, last)
}

fn matched_excerpt(text: &str, first: usize, last: usize) -> Value {
    let start = text[..first]
        .char_indices()
        .rev()
        .nth(23)
        .map_or(0, |(i, _)| i);
    let stop = text[last..]
        .char_indices()
        .nth(52)
        .map_or(text.len(), |(i, _)| last + i);
    json!({"before": &text[start..first], "match": &text[first..last],
               "after": &text[last..stop], "left":start != 0, "right":stop != text.len()})
}

impl TextIndex {
    fn prepare(
        &mut self,
        store: &Store,
        manifest: &Manifest,
        id: &str,
        revision: i64,
        locale: Option<String>,
    ) -> Result<()> {
        let db = &store.0;
        let local = store.script_changes();
        let external = db.pragma_query_value(None, "data_version", |r| r.get::<_, i64>(0))?;
        if self.project != id || self.locale != locale {
            self.groups.clear();
        }
        let keys: HashSet<_> = manifest.keys().collect();
        self.groups.retain(|key, _| keys.contains(key));
        // A write to another project on this connection can change the
        // local counter without advancing this script. Recheck stored bytes
        // just as for an external commit. Keep the existing fast path for
        // immutable groups reused across a local revision change.
        let recheck =
            self.external != external || (self.revision == revision && self.local != local);
        let mut lengths = if !recheck {
            self.groups.iter().map(|(k, g)| (*k, g.bytes)).collect()
        } else {
            HashMap::new()
        };
        let checked = manifest.visit_stored(db, id, &mut lengths, |key, stored, limit| {
            let stored_hash: Key = Sha256::digest(stored).into();
            if let Some(group) = self.groups.get(key)
                && group.stored_hash == stored_hash
            {
                return Ok((group.bytes, true));
            }
            let bytes = super::super::decode_scene(stored, key, limit)?;
            let data = [b"[".as_slice(), &bytes, b"]"].concat();
            let mut scenes: Vec<Passage> = if locale.is_some() {
                type Tracks<'a> = BTreeMap<&'a str, TranslationData<Borrowed<'a>>>;
                let group: Vec<SceneData<Tracks<'_>>> =
                    serde_json::from_slice(&data).map_err(|_| Corrupt)?;
                group
                    .iter()
                    .map(|scene| Passage::project(scene, locale.as_deref()))
                    .collect()
            } else {
                serde_json::from_slice(&data).map_err(|_| Corrupt)?
            };
            if !(1..=super::GROUP_LIMIT).contains(&scenes.len()) {
                return Err(Corrupt);
            }
            for scene in &mut scenes {
                scene.prepare(locale.is_some());
            }
            self.groups.insert(
                *key,
                Group {
                    stored_hash,
                    bytes: bytes.len(),
                    scenes,
                },
            );
            Ok((bytes.len(), true))
        });
        if let Err(error) = checked {
            self.groups.clear();
            return Err(error);
        }
        self.project = id.to_owned();
        self.locale = locale;
        self.external = external;
        self.local = local;
        self.revision = revision;
        Ok(())
    }

    pub(super) fn recording_queue(
        &mut self,
        store: &Store,
        manifest: &Manifest,
        id: &str,
        revision: i64,
        selection: &crate::recording::Queue,
    ) -> Result<Value> {
        let translated = !selection.locale.is_empty();
        self.prepare(
            store,
            manifest,
            id,
            revision,
            translated.then(|| selection.locale.to_ascii_lowercase()),
        )?;
        let needle = fold(&selection.query.trim().nfc().collect::<String>());
        let mut line_ids = Vec::new();
        let mut total = 0;
        let mut unapproved = 0;
        let mut rows = Vec::new();
        let mut first = None;
        let mut last = None;
        for (position, key) in manifest.keys().enumerate() {
            let [scene] = self.groups.get(key).ok_or(Corrupt)?.scenes.as_slice() else {
                return Err(Corrupt);
            };
            if scene.omitted
                || selection
                    .scene_id
                    .as_ref()
                    .is_some_and(|id| id != &scene.id)
            {
                continue;
            }
            for line in &scene.blocks {
                // General script searches still filter the source production
                // status. Only a recording queue selects a language track.
                let voice = if translated {
                    line.meta
                        .as_ref()
                        .and_then(|m| m.localized_voice)
                        .unwrap_or(Voice::Pending)
                } else {
                    line.voice()
                };
                if line.kind != Kind::Dialogue
                    || line.speaker.as_ref() != selection.speaker
                    || !visible(&line.text)
                    || selection.voice.is_some_and(|v| v != voice)
                {
                    continue;
                }
                let target = line.target.as_deref();
                if !needle.is_empty()
                    && !line.folded.contains(&needle)
                    && !target.is_some_and(|t| t.folded.contains(&needle))
                {
                    continue;
                }
                if translated && target.is_none_or(|t| t.status != Status::Final) {
                    unapproved += 1;
                    continue;
                }
                if total >= selection.offset && line_ids.len() < selection.limit {
                    first.get_or_insert(position);
                    last = Some(position);
                    line_ids.push(&line.id);
                    // Bound the picker independently of the full source and
                    // never mix a translation preview with its original text.
                    let text = target.map_or(&*line.text, |t| &*t.text);
                    let mut chars = text.nfc();
                    let mut sample: String = chars.by_ref().take(180).collect();
                    if chars.next().is_some() {
                        sample.push('…');
                    }
                    rows.push(json!({"scene":position+1, "text":sample, "voice":voice}));
                }
                total += 1;
            }
        }
        Ok(
            json!({"lineIds":line_ids,"rows":rows,"total":total,"unapproved":unapproved,"first":first,"last":last}),
        )
    }

    // Locate stable line IDs without materializing every language. Paged
    // manifests always have one scene per group, even after a reorder.
    pub(super) fn line_positions(
        &mut self,
        store: &Store,
        manifest: &Manifest,
        id: &str,
        revision: i64,
        wanted: &HashSet<&str>,
        include_omitted: bool,
    ) -> Result<Vec<(usize, String)>> {
        self.prepare(store, manifest, id, revision, self.locale.clone())?;
        let mut locations = Vec::new();
        for (position, key) in manifest.keys().enumerate() {
            let [scene] = self.groups.get(key).ok_or(Corrupt)?.scenes.as_slice() else {
                return Err(Corrupt);
            };
            if (include_omitted || !scene.omitted)
                && scene.blocks.iter().any(|b| wanted.contains(b.id.as_ref()))
            {
                locations.push((position, scene.id.clone()));
            }
        }
        Ok(locations)
    }

    pub(super) fn search(
        &mut self,
        store: &Store,
        directory: &Directory,
        req: &PageRequest,
        revision: i64,
        term: Option<&crate::localization::SourceTerm>,
        mut check: Option<Check<'_, '_>>,
    ) -> Result<(usize, Vec<Value>, Option<usize>)> {
        let locale = req
            .line_filter
            .as_ref()
            .and_then(|f| f.locale.as_deref())
            .map(str::to_ascii_lowercase);
        let localized = locale.is_some();
        let db = &store.0;
        let inline;
        let scenes: Vec<&Passage> = match directory {
            Directory::Inline(project) => {
                inline = project
                    .scenes
                    .iter()
                    .map(|scene| {
                        let mut entry = Passage::project(scene, locale.as_deref());
                        entry.prepare(localized);
                        entry
                    })
                    .collect::<Vec<_>>();
                inline.iter().collect()
            }
            Directory::Shared { manifest, .. } => {
                self.prepare(store, manifest, &req.id, revision, locale)?;
                let mut order = Vec::with_capacity(directory.count());
                for key in manifest.keys() {
                    order.extend(&self.groups.get(key).ok_or(Corrupt)?.scenes);
                }
                order
            }
        };
        let limit = match directory {
            Directory::Shared { manifest, .. } if manifest.paged => PAGED_LINES,
            _ => MAX_LINES,
        };
        if scenes.len() != directory.count()
            || scenes
                .iter()
                .map(|s| s.blocks.len() + s.choices.len())
                .sum::<usize>()
                > limit
        {
            return Err(Corrupt);
        }
        // The comparison set is the complete active script. Only the result
        // list and its checked count are narrowed by the user's filters.
        let finals = matches!(check, Some(Check::Consistency(_))).then(|| approved(&scenes));
        let needle = fold(&req.query.trim().nfc().collect::<String>());
        let mut matches = 0;
        let mut match_index = None;
        let mut rows = Vec::new();
        let mut entries = Vec::new();
        let mut page = None;
        'scenes: for (position, scene) in scenes.iter().enumerate() {
            if scene.omitted
                || req
                    .status
                    .is_some_and(|s| scene.status.label() != s.label())
            {
                continue;
            }
            let match_line = req
                .match_target
                .as_ref()
                .filter(|target| target.scene_id == scene.id)
                .and_then(|target| target.line_id.as_deref());
            let blocks = scene.blocks.iter().enumerate().map(|(index, line)| {
                (
                    index,
                    Some(line),
                    &line.id,
                    &line.text,
                    &line.folded,
                    line.target.as_deref(),
                )
            });
            let choices = scene
                .choices
                .iter()
                .enumerate()
                .filter(|(_, c)| visible(&c.text))
                .map(|(index, c)| (index, None, &c.id, &c.text, &c.folded, c.target.as_deref()));
            for (index, block, id, text, folded, target) in blocks.chain(choices) {
                if req.line_filter.as_ref().is_some_and(|f| {
                    // The translation reading queue skips blank sources.
                    // The production sheet must retain their stable IDs.
                    f.locale.is_some() && !visible(text) || !f.matches(block, target)
                }) {
                    continue;
                }
                let at = folded.find(&needle);
                let translated = target.and_then(|t| t.folded.find(&needle));
                if at.is_none() && translated.is_none() {
                    continue;
                }
                let mut term_issue = None;
                let mut placeholder_issue = None;
                let mut limit_issues = None;
                let mut inconsistent = None;
                if let Some(check) = &mut check {
                    let Some(t) = target else {
                        continue;
                    };
                    let truncated = match check {
                        Check::Glossary(g) => {
                            term_issue = g.issue(text, &t.text);
                            g.truncated
                        }
                        Check::Placeholders(p) => {
                            placeholder_issue = p.issue(text, &t.text);
                            p.truncated
                        }
                        Check::Limits(limits, checked) => {
                            let Some(issues) = limits.evaluate(
                                &t.text,
                                block.is_some_and(|b| b.kind == Kind::Dialogue),
                                block.is_none(),
                                t.duration_ms.map(|ms| i64::from(ms.get())),
                            ) else {
                                continue;
                            };
                            **checked += 1;
                            if issues.iter().any(Option::is_some) {
                                limit_issues = Some(issues);
                            }
                            false
                        }
                        Check::Consistency(checked) => {
                            if t.status != Status::Final {
                                continue;
                            }
                            **checked += 1;
                            let context = Context {
                                scene,
                                index,
                                choice: block.is_none(),
                            };
                            inconsistent = finals.as_ref().ok_or(Corrupt)?.other(&context, &t.text);
                            false
                        }
                    };
                    if truncated {
                        break 'scenes;
                    }
                    if term_issue.is_none()
                        && placeholder_issue.is_none()
                        && limit_issues.is_none()
                        && inconsistent.is_none()
                    {
                        continue;
                    }
                }
                let hit = if let Some(term) = term {
                    let translation = target.map(|t| (t.text.as_ref(), t.folded.as_ref()));
                    let Some(range) = term.first(text, folded, translation) else {
                        continue;
                    };
                    Some((range, term.case_sensitive))
                } else {
                    None
                };
                // Rank only completed matches, even outside the requested page.
                if match_line == Some(id.as_ref()) {
                    match_index = Some(matches);
                }
                if matches >= req.offset && rows.len() < PAGE {
                    if page != Some(position / PAGE) {
                        entries = directory.page(db, &req.id, position / PAGE)?;
                        page = Some(position / PAGE);
                    }
                    let entry = entries.get(position % PAGE).ok_or(Corrupt)?;
                    if entry.id != scene.id
                        || entry.omitted
                        || entry.blocks != scene.blocks.len()
                        || entry.status.label() != scene.status.label()
                    {
                        return Err(Corrupt);
                    }
                    let mut row = entry.summary(position);
                    let snippet =
                        if let Some((range, sensitive)) = hit.filter(|_| needle.is_empty()) {
                            if sensitive {
                                matched_excerpt(text, range.start, range.end)
                            } else {
                                excerpt(text, Some(range.start), range.len())
                            }
                        } else if localized {
                            query_excerpt(text, at, needle.len())
                        } else {
                            excerpt(text, at, needle.len())
                        };
                    row["line"] = json!({"id":id, "index":index, "excerpt":snippet});
                    if let Some((position, index)) = inconsistent {
                        let other = scenes[position];
                        let (line_id, target) = if block.is_some() {
                            let line = &other.blocks[index];
                            (&line.id, &line.target)
                        } else {
                            let label = &other.choices[index];
                            (&label.id, &label.target)
                        };
                        let text = &target.as_deref().ok_or(Corrupt)?.text;
                        row["line"]["inconsistentWith"] = json!({
                            "sceneId":other.id, "lineId":line_id, "position":position,
                            "excerpt": query_excerpt(text, None, 0)
                        });
                    }
                    if let Some(issue) = term_issue {
                        row["line"]["termIssue"] = json!(issue);
                    }
                    if let Some(issue) = placeholder_issue {
                        row["line"]["placeholderIssue"] = json!(issue);
                    }
                    if let Some(issues) = limit_issues {
                        row["line"]["limitIssues"] = Value::Array(
                            issues
                                .into_iter()
                                .flatten()
                                .map(|issue| json!(issue))
                                .collect(),
                        );
                    }
                    if let Some(t) = target {
                        row["line"]["translation"] = json!({"status": t.status, "excerpt":query_excerpt(&t.text, translated, needle.len())});
                    }
                    if block.is_none() {
                        row["line"]["choice"] = json!(true);
                    }
                    if let Some(line) = block
                        && req.line_filter.is_some()
                    {
                        row["line"]["kind"] = json!(line.kind);
                        if line.kind == Kind::Dialogue {
                            row["line"]["speaker"] = json!(line.speaker);
                            row["line"]["voice"] = json!(line.voice());
                        }
                    }
                    rows.push(row);
                }
                matches += 1;
            }
        }
        Ok((matches, rows, match_index))
    }
}
