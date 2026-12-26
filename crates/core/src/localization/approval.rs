//! Review one language against an immutable script. Filtering, exception counts
//! and the final write all use the same pass, including the text of choices.
use super::{BlockKind, Unit, placeholders_match, scene_units};
use crate::{
    Caller,
    Error::{Conflict, Corrupt, Invalid},
    Result, Store,
    model::{PAGED_LINES, Status, check_locale, valid_id},
    parse, timing,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

const PAGE: usize = 40;

// Even a single paragraph can be megabytes. Only abbreviate the display
// copy, never the text used to search, compare placeholders or save.
fn excerpt(text: &str) -> std::borrow::Cow<'_, str> {
    match text.char_indices().nth(4096) {
        Some((end, _)) => format!("{}…", &text[..end]).into(),
        None => text.into(),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Filter {
    query: String,
    kind: String,
    status: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    locale: String,
    filter: Filter,
    #[serde(default, deserialize_with = "selection")]
    selected: Option<Vec<String>>,
    offset: Option<usize>,
    expected: Option<usize>,
}

// Only an omitted selection means all filtered candidates. Never silently
// broaden an empty selection (or an explicit null) to the entire script.
fn selection<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<Vec<String>>, D::Error> {
    Vec::deserialize(d).map(Some)
}

#[derive(Default, Serialize)]
struct Preview {
    revision: i64,
    offset: usize,
    total: usize,
    eligible: usize,
    changed: usize,
    scenes: usize,
    missing: usize,
    placeholders: usize,
    omitted: usize,
    #[serde(rename = "final")]
    approved: usize,
    limited: bool,
    rows: Vec<Value>,
}

impl Filter {
    fn validate(&mut self) -> Result<()> {
        if self.query.len() > 4096
            || !matches!(
                self.kind.as_str(),
                "" | "dialogue" | "directions" | "choice"
            )
            || !matches!(
                self.status.as_str(),
                "" | "pending" | "missing" | "draft" | "review" | "final"
            )
        {
            return Err(Invalid("Unknown translation filter"));
        }
        self.query = self.query.trim().to_lowercase();
        Ok(())
    }

    fn accepts(&self, unit: &Unit<'_>, status: &str) -> bool {
        let kind = match unit.block.map(|b| b.kind) {
            None => "choice",
            Some(BlockKind::Dialogue) => "dialogue",
            _ => "directions",
        };
        (self.kind.is_empty() || self.kind == kind)
            && match self.status.as_str() {
                "" => true,
                "pending" => matches!(status, "draft" | "review"),
                other => other == status,
            }
    }
}

impl Store {
    pub(crate) fn script_approval(
        &self,
        payload: Value,
        caller: Caller<'_>,
        apply: bool,
    ) -> Result<Value> {
        let Request {
            id,
            revision,
            locale,
            mut filter,
            selected,
            offset,
            expected,
        } = parse(payload)?;
        check_locale(&locale)?;
        filter.validate()?;
        if apply != expected.is_some() || (apply && offset.is_some()) {
            return Err(Invalid("Confirm the reviewed number of translations"));
        }
        let mut pending = if let Some(selected) = selected {
            if selected.is_empty() || selected.len() > PAGED_LINES {
                return Err(Invalid("Select translations to approve"));
            }
            let mut ids = HashSet::with_capacity(selected.len());
            for key in selected {
                valid_id(&key)?;
                if !ids.insert(key) {
                    return Err(Invalid("Duplicate translation"));
                }
            }
            Some(ids)
        } else {
            None
        };
        let script = self.script_wording_source(&id, revision)?;
        let names: HashMap<_, _> = script
            .header
            .characters
            .iter()
            .map(|c| (c.id.as_str(), c.name.as_str()))
            .collect();
        let titles: HashMap<_, _> = if filter.query.is_empty() {
            HashMap::new()
        } else {
            script.scene_titles()?.into_iter().collect()
        };
        let mut preview = Preview {
            revision,
            offset: offset.unwrap_or_default(),
            ..Preview::default()
        };
        let matches = |s: &str| s.to_lowercase().contains(&filter.query);
        let mut bytes = 0;
        let mut edits = Vec::new();
        script.visit(|mut scene, _| {
            let in_scene = filter.query.is_empty() || [
                scene.id.as_str(), &scene.title, &scene.heading,
                scene.section.as_deref().unwrap_or_default(),
                scene.production_number.as_deref().unwrap_or_default()
            ].into_iter().any(matches);
            let mut changes = HashSet::new();
            for unit in scene_units(&scene) {
                let target = unit.target(&locale).filter(|t| !timing::blank(&t.text));
                let text = target.map_or("", |t| t.text.as_str());
                let status = target.map_or("missing", |t| t.status.label());
                if !filter.accepts(&unit, status) {
                    continue;
                }
                let speaker = names.get(unit.speaker).copied().unwrap_or_default();
                if !in_scene && ![
                    unit.id, unit.source, text, speaker, unit.direction,
                    names.get(unit.listener).copied().unwrap_or_default(),
                    titles.get(unit.destination).map_or("", String::as_str),
                ].into_iter().any(matches) {
                    continue;
                }
                let reason = if scene.omitted {
                    preview.omitted += 1;
                    Some("omitted")
                } else if target.is_none() {
                    preview.missing += 1;
                    Some("missing")
                } else if !placeholders_match(unit.source, text) {
                    preview.placeholders += 1;
                    Some("placeholders")
                } else if status == "final" {
                    preview.approved += 1;
                    Some("final")
                } else {
                    preview.eligible += 1;
                    if pending.as_mut().is_none_or(|ids| ids.remove(unit.id)) {
                        changes.insert(unit.id.to_owned());
                        preview.changed += 1;
                    }
                    None
                };
                if !apply && preview.total >= preview.offset && preview.rows.len() < PAGE {
                    let kind = unit.block.map_or_else(|| json!("choice"), |b| json!(b.kind));
                    preview.rows.push(json!({
                        "id":unit.id,"kind":kind,"sceneId":scene.id,"title":scene.title,
                        "speaker":speaker,"source":excerpt(unit.source),"text":excerpt(text),"status":status,"reason":reason
                    }));
                }
                preview.total += 1;
            }
            if changes.is_empty() {
                return Ok(());
            }
            preview.scenes += 1;
            if preview.limited {
                return Ok(());
            }
            // Never mutate the caller's payload. Resolve both kinds against
            // this revision, preserving the original locale spelling.
            let blocks = scene.blocks.iter_mut().map(|b| (&b.id, b.meta.as_mut().and_then(|m| m.translations.as_mut())));
            let choices = scene.choices.iter_mut().map(|c| (&c.id, c.translations.as_mut()));
            for (key, values) in blocks.chain(choices) {
                if changes.remove(key) {
                    let (_, target) = values.ok_or(Corrupt)?.iter_mut().find(|(k,_)| k.eq_ignore_ascii_case(&locale)).ok_or(Corrupt)?;
                    target.status = Status::Final;
                }
            }
            if !changes.is_empty() {
                return Err(Corrupt);
            }
            preview.limited = !Self::fits_dialogue_change(&scene, &mut bytes)?;
            if apply && !preview.limited {
                self.check_scene_writer(&id, &scene.id, caller)?;
                edits.push(scene);
            }
            Ok(())
        })?;
        if pending.is_some_and(|ids| !ids.is_empty()) {
            return Err(Invalid(
                "Select only eligible translations in these results",
            ));
        }
        if !apply {
            return Ok(json!(preview));
        }
        if preview.limited || preview.changed == 0 {
            return Err(Invalid("Expected an editable translation selection"));
        }
        if expected != Some(preview.changed) {
            return Err(Conflict);
        }
        self.save_paged_wording(&id, revision, edits, caller)
    }
}
