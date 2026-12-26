//! A revision-bound dialogue sheet. Scan the reader's verified text projection,
// then decode only scenes contributing to the requested page or CSV part.
use super::super::production_view;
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
    #[serde(default)]
    ids_only: bool,
    paste_scope: Option<Vec<String>>,
    workbook_scope: Option<WorkbookScope>,
    production: Option<production_view::Request>,
    #[serde(default)]
    catalog: bool,
    csv: Option<Output>,
    resume: Option<Resume>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WorkbookScope {
    line_ids: Option<Vec<String>>,
    scene_id: Option<String>,
    speaker: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Resume {
    anchor: Option<String>,
    line_ids: Vec<String>,
    #[serde(default)]
    include_page: bool,
}

// Keep even a batch of maximum-length line IDs near 4 MiB.
// Clients can cancel or restart from their original selection between parts.
const ID_BATCH: usize = 32_000;
// Older clients expect 512 rows. Let new clients fill more of the byte
// budget with short cues while keeping work per reader request bounded.
const MAX_CSV_ROWS: usize = 8192;
const PART_BYTES: usize = 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Output {
    bytes: usize,
    max_rows: Option<usize>,
    columns: Option<Vec<String>>,
    line_ids: Option<Vec<String>>,
}

// Keep only the nearest editable line on either side. An omitted scene
// can fill several pages of its own. None of its rows is an edit target.
#[derive(Default)]
struct Window<'a> {
    rows: Vec<(usize, usize, &'a str, &'a str)>,
    previous: Option<&'a str>,
    next: Option<&'a str>,
}

impl Store {
    pub(crate) fn script_dialogue(&self, payload: Value) -> Result<Value> {
        self.dialogue_page(payload, None)
    }

    // Resolve filtered results once, inside the authenticated read. Avoid
    // sending hundreds of thousands of IDs to the client and back.
    pub(crate) fn workload_scope(
        &self,
        id: &str,
        revision: i64,
        mut view: Value,
    ) -> Result<Vec<String>> {
        let options = view
            .as_object_mut()
            .ok_or(Invalid("Expected dialogue filters"))?;
        if options.keys().any(|k| {
            !matches!(
                k.as_str(),
                "query" | "omitted" | "lineFilter" | "production"
            )
        }) {
            return Err(Invalid("Invalid dialogue filters"));
        }
        options.insert("id".into(), json!(id));
        options.insert("revision".into(), json!(revision));
        options.insert("idsOnly".into(), json!(true));
        let mut ids = Vec::new();
        self.dialogue_page(view, Some(&mut ids))?;
        Ok(ids)
    }

    fn dialogue_page(&self, payload: Value, workload: Option<&mut Vec<String>>) -> Result<Value> {
        let Request {
            id,
            revision,
            offset,
            query,
            line_filter,
            omitted,
            ids_only,
            paste_scope,
            workbook_scope,
            csv,
            production,
            catalog,
            resume,
        } = parse(payload)?;
        valid_id(&id)?;
        line_filter.validate()?;
        if query.chars().count() > if production.is_some() { 256 } else { 160 }
            || (catalog
                && (csv.is_some()
                    || paste_scope.is_some()
                    || ids_only
                    || resume.is_some()
                    || production.is_some()
                    || !query.is_empty()))
            || (production.is_some()
                && (line_filter.speaker.is_some()
                    || line_filter.listener.is_some()
                    || line_filter.voice.is_some()
                    || line_filter.translation.is_some()
                    || line_filter.both_ways))
            || offset >= PAGED_LINES
            || (csv.is_some() && resume.is_some())
            || ids_only && (csv.is_some() || resume.is_some() || !offset.is_multiple_of(ID_BATCH))
            || paste_scope.as_ref().is_some_and(|ids| {
                ids.len() > 20_000 || offset != 0 || ids_only || csv.is_some() || resume.is_some()
            })
            || line_filter.choices_only
            || line_filter.term_id.is_some()
            || line_filter.glossary_issues
            || line_filter.kind.is_some_and(|k| k != Kind::Dialogue)
            || (csv.is_none() && !offset.is_multiple_of(PAGE))
        {
            return Err(Invalid("Invalid dialogue page or filter"));
        }
        if let Some(scope) = &workbook_scope {
            if offset != 0
                || ids_only
                || catalog
                || paste_scope.is_some()
                || csv.is_some()
                || resume.is_some()
            {
                return Err(Invalid("Invalid dialogue workbook scope"));
            }
            if let Some(id) = &scope.speaker {
                valid_id(id)?;
            }
            if let Some(id) = &scope.scene_id {
                valid_id(id)?;
            }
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
            .or_else(|| workbook_scope.as_ref().and_then(|w| w.line_ids.as_ref()))
            .or_else(|| paste_scope.as_ref().filter(|ids| !ids.is_empty()))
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
        if catalog {
            return production_view::catalog(self, &directory, &project, offset);
        }
        let names = interchange::cast(&project);
        let locale = line_filter.locale.as_deref();
        let needle = fold(&query.trim().nfc().collect::<String>());
        let mut index = self.1.text.borrow_mut();
        let order = production
            .map(|view| view.ordered(self, &directory, &project, omitted, &query, locale))
            .transpose()?;
        let mut passages = Vec::new();
        let workbook_speaker = workbook_scope
            .as_ref()
            .and_then(|scope| scope.speaker.as_deref());
        let mut spoken = HashSet::new();
        if order.is_none() || workbook_speaker.is_some() {
            index.prepare(
                self,
                manifest,
                &id,
                revision,
                locale.map(str::to_ascii_lowercase),
            )?;

            for (position, key) in manifest.keys().enumerate() {
                let [scene] = index.groups.get(key).ok_or(Corrupt)?.scenes.as_slice() else {
                    return Err(Corrupt);
                };
                if let Some(person) = workbook_speaker {
                    spoken.extend(
                        scene
                            .blocks
                            .iter()
                            .filter(|b| b.speaker.as_ref() == person)
                            .map(|b| b.id.as_ref()),
                    );
                }
                if order.is_none() && (!scene.omitted || omitted) {
                    passages.push((position, scene))
                }
            }
        }
        let plain = passages.iter().flat_map(|&(position, scene)| {
            let filter = &line_filter;
            let search = &needle;
            scene
                .blocks
                .iter()
                .enumerate()
                .filter_map(move |(i, line)| {
                    let target = line.target.as_deref();
                    (line.kind == Kind::Dialogue
                        && filter.matches(Some(line), target)
                        && (line.folded.contains(search)
                            || target.is_some_and(|t| t.folded.contains(search))))
                    .then_some((
                        position,
                        i,
                        scene.id.as_str(),
                        line.id.as_ref(),
                        scene.omitted,
                    ))
                })
        });
        let custom = order.iter().flat_map(|rows| rows.iter()).map(|hit| {
            (
                hit.position,
                hit.block,
                hit.scene.as_ref(),
                hit.id.as_ref(),
                hit.omitted,
            )
        });
        // Resolve the workbook from the very same sorted and filtered
        // stream. Only return IDs for an exportable set and three samples.
        if let Some(scope) = &workbook_scope {
            let mut ids = Vec::new();
            let mut samples = Vec::new();
            let mut scenes = HashSet::new();
            let mut count = 0;
            let mut cut = 0;
            for (position, i, scene_id, line_id, omitted) in plain.chain(custom) {
                if selected.as_mut().is_some_and(|s| !s.remove(line_id))
                    || scope.scene_id.as_ref().is_some_and(|id| id != scene_id)
                    || workbook_speaker.is_some() && !spoken.contains(line_id)
                {
                    continue;
                }
                if omitted {
                    cut += 1;
                    continue;
                }
                count += 1;
                scenes.insert(position);
                if count <= 20_000 {
                    ids.push(line_id);
                }
                if count <= 3 {
                    let scene = self.read_member_at(&id, manifest, position, 0)?;
                    let b = scene.blocks.get(i).ok_or(Corrupt)?;
                    if scene.id != scene_id || b.id != line_id {
                        return Err(Corrupt);
                    }
                    samples.push(json!({"id":line_id,"sceneId":scene_id,"title":scene.title.chars().take(200).collect::<String>(),
                        "name":names.get(b.speaker.as_str()).copied().unwrap_or_default(),"text":b.text.chars().take(320).collect::<String>()}));
                }
            }
            if selected.is_some_and(|s| !s.is_empty()) {
                return Err(Conflict);
            }
            if count > 20_000 {
                ids.clear();
            }
            let people: Vec<_> = project
                .characters
                .iter()
                .map(|c| (&c.id, &c.name))
                .collect();
            return Ok(
                json!({"revision":revision,"lineIds":ids,"count":count,"scenes":scenes.len(),"omitted":cut,"sample":samples,"people":people}),
            );
        }
        if let Some(ids) = workload {
            ids.extend(
                plain
                    .chain(custom)
                    .map(|(_, _, _, line, _)| line.to_owned()),
            );
            return Ok(Value::Null);
        }
        let mut total: usize = 0;
        let mut anchor = None;
        let mut count = 0;
        let mut cut = 0;
        // A resume can move to a different page. Remember only the requested
        // fallback and the page that might contain the anchor. Decode neither
        // until the final selection is known.
        let mut page = Window::default();
        let mut fallback = Window::default();
        let mut last_editable = None;
        let mut ids: Vec<&str> = Vec::new();
        let report = csv
            .as_ref()
            .and_then(|part| part.columns.as_ref())
            .map(|cols| crate::report::Projection::new(&project, cols, locale))
            .transpose()?;
        let mut text = if csv.is_some() && offset == 0 {
            if let Some(report) = &report {
                report.header.clone()
            } else {
                interchange::csv_header(locale)?
            }
        } else {
            String::new()
        };
        let mut loaded = None;
        let mut loaded_position = None;
        for (position, i, scene_id, line_id, cut_scene) in plain.chain(custom) {
            // Select exactly the same stream as the sheet. No scene text,
            // cast notes or translation payloads need to leave this scan.
            if ids_only {
                if total >= offset && ids.len() < ID_BATCH {
                    ids.push(line_id);
                }
                total += 1;
                continue;
            }
            // Resume counts the entire filtered view. Only CSV narrows
            // the stream to checked IDs. Neither path trusts old offsets.
            let checked = selected.as_mut().is_none_or(|keys| keys.remove(line_id));
            // Resolve checked rows in grid order, even when the user selected
            // pages backwards. An unrestricted keyed paste needs counts only.
            if paste_scope.is_some() {
                if checked {
                    total += 1;
                    if cut_scene {
                        cut += 1;
                    } else if selected.is_some() {
                        ids.push(line_id);
                    }
                }
                continue;
            }
            if csv.is_none() {
                let hit = (position, i, scene_id, line_id);
                if let Some(view) = &resume {
                    if view.include_page && anchor.is_none() && total.is_multiple_of(PAGE) {
                        if total == offset + PAGE {
                            std::mem::swap(&mut page, &mut fallback);
                        }
                        page.rows.clear();
                        page.previous = last_editable;
                        page.next = None;
                    }
                    if view.anchor.as_deref() == Some(line_id) {
                        anchor = Some(total);
                    }
                } else if total == offset {
                    page.previous = last_editable;
                }
                if !cut_scene {
                    last_editable = Some(hit.3);
                    if page.rows.len() == PAGE && page.next.is_none() {
                        page.next = last_editable;
                    }
                    if !fallback.rows.is_empty() && fallback.next.is_none() {
                        fallback.next = last_editable;
                    }
                }
                if page.rows.len() < PAGE
                    && resume
                        .as_ref()
                        .map_or(total >= offset, |view| view.include_page)
                {
                    page.rows.push(hit);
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
            if loaded_position != Some(position) {
                loaded_position = Some(position);
                loaded = Some(self.read_member_at(&id, manifest, position, 0)?);
            }
            let source = loaded.as_ref().ok_or(Corrupt)?;
            if source.id != scene_id || source.blocks.get(i).is_none_or(|b| b.id != line_id) {
                return Err(Corrupt);
            }
            if let Some(report) = &report {
                report.write(&mut text, source, &source.blocks[i], &names)?;
            } else {
                DialogueRow::new(source, i, &names, locale).write_csv(&mut text)?;
            }
            if bytes + text.len() > MAX_EXPORT {
                return Err(Invalid("Export exceeds 64 MiB"));
            }
            count += 1;
        }
        if paste_scope.is_some() {
            return Ok(json!({"lineIds":ids,"total":total,"omitted":cut}));
        }
        if resume.is_none()
            && (selected.as_ref().is_some_and(|ids| !ids.is_empty())
                || offset > 0 && offset >= total)
        {
            return Err(Invalid("Dialogue selection is outside this view"));
        }
        if ids_only {
            return Ok(json!({"lineIds":ids,"total":total,"offset":offset}));
        }
        if csv.is_some() {
            return Ok(json!({"text":text,"bytes":bytes+text.len(),"count":count,"total":total}));
        }
        let start = anchor.unwrap_or(offset.min(total.saturating_sub(1))) / PAGE * PAGE;
        let mut response = if let Some(view) = &resume {
            let missing = selected.ok_or(Corrupt)?;
            let unavailable: Vec<_> = view
                .line_ids
                .iter()
                .filter(|id| missing.contains(id.as_str()))
                .collect();
            let info = json!({"offset":start,"total":total,"unavailable":unavailable});
            if !view.include_page {
                return Ok(info);
            }
            if anchor.is_none() && !fallback.rows.is_empty() {
                page = fallback;
            }
            info
        } else {
            Value::Null
        };

        let mut rows = Vec::with_capacity(page.rows.len());
        for chunk in page.rows.chunk_by(|a, b| a.0 == b.0) {
            let (position, _, scene_id, _) = chunk[0];
            let source = self.read_member_at(&id, manifest, position, 0)?;
            if source.id != scene_id {
                return Err(Corrupt);
            }
            for &(_, i, _, line_id) in chunk {
                if source.blocks.get(i).is_none_or(|b| b.id != line_id) {
                    return Err(Corrupt);
                }
                let mut value = json!(DialogueRow::new(&source, i, &names, locale));
                value["position"] = json!(position);
                value["productionNumber"] = json!(source.production_number);
                value["omitted"] = json!(source.omitted);
                if order.is_some() {
                    let meta = source.blocks[i].meta.as_ref();
                    value["values"] = json!(meta.and_then(|m| m.values.as_ref()));
                    value["direction"] = json!(
                        meta.and_then(|m| m.direction.as_deref())
                            .unwrap_or_default()
                    );
                }
                rows.push(value);
            }
        }
        let data = json!({
            "offset":start,"pageSize":PAGE,"total":total,"rows":rows,
            "csvMaxRows":MAX_CSV_ROWS,"resumePage":true,"productionEdit":true,"productionViews":true,"productionFields":true,"removeTranslation":true,"pasteRows":true,"idBatch":ID_BATCH,
            "previousEditable":page.previous,"nextEditable":page.next
        });
        if resume.is_some() {
            response["page"] = data;
            Ok(response)
        } else {
            Ok(data)
        }
    }
}
