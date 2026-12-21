//! Screenplay setup and fresh page proofs share the saved manuscript. The
//! browser edits only numbering, omissions, scene breaks and title fields.
use super::{Directory, LOOKUP, PAGE, paged, read_scene};
use crate::{
    Caller,
    Error::{Corrupt, Invalid, NotFound},
    Result, Store, interchange,
    model::{MAX_LINES, PAGED_LINES, PAGED_SCENES, Scene, valid_id},
    pagination, parse, pdf,
    screenplay::{TitlePage, Visit},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Read {
    id: String,
    revision: i64,
    offset: usize,
    #[serde(default)]
    proof: bool,
}

// Skip paragraph and production payloads at deserialization. Directory
// headings can be truncated and are unsuitable for a full heading search.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Heading {
    id: String,
    title: String,
    heading: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    section: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    production_number: Option<String>,
    #[serde(default)]
    omitted: bool,
    #[serde(default)]
    page_break_before: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Row {
    id: String,
    number: String,
    omitted: bool,
    page_break: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Save {
    id: String,
    revision: i64,
    rows: Vec<Row>,
    title_page: Option<TitlePage>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Proof {
    id: String,
    revision: i64,
    start: usize,
    end: usize,
    #[serde(default, deserialize_with = "Visit::list")]
    visits: Option<Vec<Visit>>,
    options: pagination::ProofOptions,
    pages: Option<Vec<usize>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadingCopy {
    id: String,
    revision: i64,
    start: usize,
    end: usize,
    #[serde(default, deserialize_with = "Visit::list")]
    visits: Option<Vec<Visit>>,
    format: interchange::ReadingFormat,
}

impl Store {
    pub(crate) fn script_setup(&self, payload: Value) -> Result<Value> {
        let Read {
            id,
            revision,
            offset,
            proof,
        } = parse(payload)?;
        let (_, directory, project) = self.read_script_metadata(&id, revision)?;
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        let total = directory.count();
        if offset >= total {
            return Err(NotFound);
        }
        let mut lookup = self.0.prepare_cached(LOOKUP)?;
        let mut rows = Vec::new();
        let mut size = 0;
        for key in manifest.keys().skip(offset).take(256) {
            let bytes = read_scene(&mut lookup, &id, key, paged::SCENE)?.ok_or(Corrupt)?;
            let mut row: Heading = serde_json::from_slice(&bytes).map_err(|_| Corrupt)?;
            if proof && row.omitted {
                row.title = "OMITTED".into();
                row.heading.clear();
                row.section = None;
            }
            size += serde_json::to_vec(&row).map_err(|_| Corrupt)?.len();
            if !rows.is_empty() && size > 1024 * 1024 {
                break;
            }
            rows.push(row);
        }
        let mut page =
            json!({"id":id, "revision":revision, "offset":offset,"total":total,"rows":rows});
        if offset == 0 {
            page["title"] = json!(project.title);
            if proof {
                page["hasContact"] = json!(
                    project
                        .title_page
                        .as_ref()
                        .is_some_and(|p| !p.contact.is_empty())
                );
            } else if let Some(title) = &project.title_page {
                page["titlePage"] = json!(title);
            }
        }
        Ok(page)
    }

    pub(crate) fn save_script_setup(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        let Save {
            id,
            revision,
            rows,
            title_page,
        } = parse(payload)?;
        if rows.len() > PAGED_SCENES || (rows.is_empty() && title_page.is_none()) {
            return Err(Invalid("Expected screenplay changes"));
        }
        let mut edits = HashMap::with_capacity(rows.len());
        for row in rows {
            valid_id(&row.id)?;
            if edits.insert(row.id.clone(), row).is_some() {
                return Err(Invalid("Repeated screenplay scene"));
            }
        }
        self.revise_scene_headers(id, revision, caller, |mut project, touched| {
            if let Some(page) = title_page {
                project.title_page = page
                    .fields()
                    .iter()
                    .any(|(_, text)| !text.is_empty())
                    .then_some(page);
            }
            for scene in &mut project.scenes {
                if let Some(row) = edits.remove(&scene.id) {
                    let number = (!row.number.is_empty()).then_some(row.number);
                    if scene.production_number != number
                        || scene.omitted != row.omitted
                        || scene.page_break_before != row.page_break
                    {
                        scene.production_number = number;
                        scene.omitted = row.omitted;
                        scene.page_break_before = row.page_break;
                        touched.insert(scene.id.clone());
                    }
                }
            }
            if !edits.is_empty() {
                return Err(NotFound);
            }
            // Global validation runs after all edits so swapping issued
            // numbers is atomic, even when both scenes are on different pages.
            Ok(project)
        })
    }

    fn has_production_numbers(&self, id: &str, directory: &Directory) -> Result<bool> {
        // A selected range with no issued numbers must not invent new ones
        // when there are production numbers elsewhere in the script.
        for i in 0..directory.count().div_ceil(PAGE) {
            if directory
                .page(&self.0, id, i)?
                .iter()
                .any(|e| e.number.is_some())
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    // Resolve only positions in the authenticated revision. Count repeated
    // visits against the same input budgets as a saved paged manuscript.
    fn reading_scenes<'a>(
        &'a self,
        id: &'a str,
        directory: &'a Directory,
        range: std::ops::Range<usize>,
        visits: Option<Vec<Visit>>,
    ) -> Result<impl Iterator<Item = Result<Scene>> + 'a> {
        let Directory::Shared { manifest, .. } = directory else {
            return Err(Corrupt);
        };
        let valid = match &visits {
            Some(path) => {
                range.start == 0
                    && range.end == path.len()
                    && path.len() <= MAX_LINES + 1
                    && path.iter().all(|v| v.position < directory.count())
            }
            None => range.end <= directory.count(),
        };
        if range.is_empty() || !valid {
            return Err(Invalid("Invalid screenplay range"));
        }
        let mut lookup = self.0.prepare_cached(LOOKUP)?;
        let mut bytes = 0;
        let mut lines = 0;
        Ok(range.map(move |index| {
            let visit = visits.as_ref().map(|path| &path[index]);
            let position = visit.map_or(index, |v| v.position);
            let key = manifest.keys().nth(position).ok_or(Corrupt)?;
            let raw = read_scene(&mut lookup, id, key, paged::SCENE)?.ok_or(Corrupt)?;
            bytes += raw.len();
            let mut scene: Scene = serde_json::from_slice(&raw).map_err(|_| Corrupt)?;
            lines += scene.blocks.len();
            if bytes > paged::TOTAL || lines > PAGED_LINES {
                return Err(Invalid("Reading path exceeds the paged script limit"));
            }
            if let Some(visit) = visit {
                if scene.id != visit.scene_id {
                    return Err(crate::Error::Conflict);
                }
                // A route has ordinal visits, not issued production numbers.
                scene.production_number = None;
            }
            Ok(scene)
        }))
    }

    pub(crate) fn script_table_read(&self, payload: Value) -> Result<Value> {
        let request: crate::table_read::Saved = parse(payload)?;
        let (_, directory, project) = self.read_script_metadata(&request.id, request.revision)?;
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        let valid = match &request.visits {
            Some(batch) => {
                request.scene_id.is_none()
                    && batch.len() <= 128
                    && request.end.saturating_sub(request.offset) == batch.len()
                    && batch.iter().all(|v| v.position < directory.count())
            }
            None => true,
        };
        if request.offset >= request.end || request.end > directory.count() || !valid {
            return Err(Invalid("Invalid rehearsal range"));
        }
        crate::table_read::saved(&project, &request, |index| {
            let visit = request
                .visits
                .as_ref()
                .map(|batch| &batch[index - request.offset]);
            let position = visit.map_or(index, |v| v.position);
            let scene = self.read_member_at(&request.id, manifest, position, 0)?;
            if visit.is_some_and(|v| v.scene_id != scene.id) {
                return Err(crate::Error::Conflict);
            }
            Ok(scene)
        })
    }

    pub(crate) fn script_reading_copy(&self, payload: Value) -> Result<Value> {
        let ReadingCopy {
            id,
            revision,
            start,
            end,
            visits,
            format,
        } = parse(payload)?;
        let (_, directory, project) = self.read_script_metadata(&id, revision)?;
        let manuscript = visits.is_none();
        let scenes = self.reading_scenes(&id, &directory, start..end, visits)?;
        let first =
            (manuscript && !self.has_production_numbers(&id, &directory)?).then_some(start + 1);
        interchange::reading_copy(&project, format, first, scenes).map(Value::String)
    }

    pub(crate) fn script_proof(&self, payload: Value, export: bool) -> Result<Value> {
        let Proof {
            id,
            revision,
            start,
            end,
            visits,
            options,
            pages,
        } = parse(payload)?;
        let (_, directory, project) = self.read_script_metadata(&id, revision)?;
        if !export && pages.is_some() {
            return Err(Invalid("Invalid screenplay range"));
        }
        let manuscript = visits.is_none();
        let scenes = self.reading_scenes(&id, &directory, start..end, visits)?;
        let numbered = manuscript && self.has_production_numbers(&id, &directory)?;
        let layout = pagination::saved_proof(&project, options, start + 1, numbered, scenes)?;
        if export {
            pdf::selected(layout, pages).map(Value::String)
        } else {
            serde_json::to_value(layout).map_err(|_| Corrupt)
        }
    }
}
