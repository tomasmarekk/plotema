//! A revision-bound dialogue sheet. Scan the reader's verified text projection,
// then decode only scenes contributing to the requested page or CSV part.
use super::{Directory, Filter, PAGE, fold};
use crate::{
    Error::{Conflict, Corrupt, Invalid},
    Result, Store,
    interchange::{self, DialogueRow, MAX_EXPORT},
    model::{Kind, PAGED_LINES, valid_id},
    parse,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use unicode_normalization::UnicodeNormalization;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    id: String,
    revision: i64,
    #[serde(default)]
    offset: usize,
    #[serde(default)]
    query: String,
    #[serde(default)]
    line_filter: Filter,
    omitted: bool,
    csv: Option<Output>,
    resume: Option<Resume>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Resume {
    anchor: Option<String>,
    line_ids: Vec<String>,
}

// Older clients expect 512 rows. Let new clients fill more of the byte
// budget with short cues while keeping work per reader request bounded.
const MAX_CSV_ROWS: usize = 8192;
const PART_BYTES: usize = 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Output {
    bytes: usize,
    max_rows: Option<usize>,
    line_ids: Option<Vec<String>>,
}

impl Store {
    pub(crate) fn script_dialogue(&self, payload: Value) -> Result<Value> {
        let Request {
            id,
            revision,
            offset,
            query,
            line_filter,
            omitted,
            csv,
            resume,
        } = parse(payload)?;
        valid_id(&id)?;
        line_filter.validate()?;
        if query.chars().count() > 160
            || offset >= PAGED_LINES
            || (csv.is_some() && resume.is_some())
            || line_filter.choices_only
            || line_filter.kind.is_some_and(|k| k != Kind::Dialogue)
            || (csv.is_none() && !offset.is_multiple_of(PAGE))
        {
            return Err(Invalid("Invalid dialogue page or filter"));
        }
        let bytes = csv.as_ref().map_or(0, |v| v.bytes);
        if bytes > MAX_EXPORT || csv.is_some() && (bytes == 0) != (offset == 0) {
            return Err(Invalid("Invalid dialogue export position"));
        }
        let limit = match &csv {
            Some(part) => part.max_rows.unwrap_or(512),
            None => PAGE,
        };
        if !(1..=MAX_CSV_ROWS).contains(&limit) {
            return Err(Invalid("Invalid dialogue part size"));
        }
        if let Some(anchor) = resume.as_ref().and_then(|r| r.anchor.as_deref()) {
            valid_id(anchor)?;
        }
        let mut selected = None;
        if let Some(ids) = csv
            .as_ref()
            .and_then(|v| v.line_ids.as_ref())
            .or_else(|| resume.as_ref().map(|r| &r.line_ids))
        {
            if (csv.is_some() && ids.is_empty()) || ids.len() > PAGED_LINES {
                return Err(Invalid("Invalid dialogue selection"));
            }
            let mut unique = HashSet::with_capacity(ids.len());
            for key in ids {
                valid_id(key)?;
                if !unique.insert(key.as_str()) {
                    return Err(Invalid("Duplicate dialogue line"));
                }
            }
            selected = Some(unique);
        }
        let (head, blob) = self.revision_bytes(&id, None, true)?;
        if head != revision {
            return Err(Conflict);
        }
        let directory = self.read_directory(&id, revision, &blob)?;
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Invalid("Expected a paged script"));
        };
        if !manifest.paged {
            return Err(Invalid("Expected a paged script"));
        }
        let project = self.read_header(&id, revision, &directory)?;
        let names = interchange::cast(&project);
        let locale = line_filter.locale.as_deref();
        let needle = fold(&query.trim().nfc().collect::<String>());
        let mut index = self.1.text.borrow_mut();
        index.prepare(
            self,
            manifest,
            &id,
            revision,
            locale.map(str::to_ascii_lowercase),
        )?;
        let mut total = 0;
        let mut anchor = None;
        let mut count = 0;
        let mut rows = Vec::new();
        let mut text = if csv.is_some() && offset == 0 {
            interchange::csv_header(locale)?
        } else {
            String::new()
        };
        for (position, key) in manifest.keys().enumerate() {
            let [scene] = index.groups.get(key).ok_or(Corrupt)?.scenes.as_slice() else {
                return Err(Corrupt);
            };
            if scene.omitted && !omitted {
                continue;
            }
            let mut loaded = None;
            for (i, line) in scene.blocks.iter().enumerate() {
                let target = line.target.as_deref();
                if line.kind != Kind::Dialogue
                    || !line_filter.matches(Some(line), target)
                    || (!line.folded.contains(&needle)
                        && !target.is_some_and(|t| t.folded.contains(&needle)))
                {
                    continue;
                }
                // Resume counts the entire filtered view. Only CSV narrows
                // the stream to checked IDs. Neither path trusts old offsets.
                let checked = selected
                    .as_mut()
                    .is_none_or(|keys| keys.remove(line.id.as_ref()));
                if let Some(view) = &resume {
                    if view.anchor.as_deref() == Some(line.id.as_ref()) {
                        anchor = Some(total);
                    }
                    total += 1;
                    continue;
                }
                if !checked {
                    continue;
                }
                total += 1;
                // Keep counting after the page fills. A selection containing
                // even one filtered or stale ID must fail as a single unit.
                if total <= offset || count >= limit || text.len() >= PART_BYTES {
                    continue;
                }
                if loaded.is_none() {
                    loaded = Some(self.read_member_at(&id, manifest, position, 0)?);
                }
                let source = loaded.as_ref().ok_or(Corrupt)?;
                if source.id != scene.id
                    || source
                        .blocks
                        .get(i)
                        .is_none_or(|b| b.id != line.id.as_ref())
                {
                    return Err(Corrupt);
                }
                let row = DialogueRow::new(source, i, &names, locale);
                if csv.is_some() {
                    row.write_csv(&mut text)?;
                    if bytes + text.len() > MAX_EXPORT {
                        return Err(Invalid("Export exceeds 64 MiB"));
                    }
                } else {
                    let mut value = json!(row);
                    value["position"] = json!(position);
                    value["productionNumber"] = json!(source.production_number);
                    value["omitted"] = json!(source.omitted);
                    rows.push(value);
                }
                count += 1;
            }
        }
        if let Some(view) = resume.as_ref() {
            let missing = selected.ok_or(Corrupt)?;
            let unavailable: Vec<_> = view
                .line_ids
                .iter()
                .filter(|id| missing.contains(id.as_str()))
                .collect();
            let position = anchor.unwrap_or(offset.min(total.saturating_sub(1)));
            return Ok(json!({
                "offset":position / PAGE * PAGE,"total":total,"unavailable":unavailable
            }));
        }
        if selected.is_some_and(|ids| !ids.is_empty()) || offset > 0 && offset >= total {
            return Err(Invalid("Dialogue selection is outside this view"));
        }
        if csv.is_some() {
            return Ok(json!({"text":text,"bytes":bytes+text.len(),"count":count,"total":total}));
        }
        Ok(json!({
            "offset":offset,"pageSize":PAGE,"total":total,"rows":rows,"csvMaxRows":MAX_CSV_ROWS
        }))
    }
}
