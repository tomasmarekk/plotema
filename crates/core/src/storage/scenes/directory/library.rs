//! Storage changes append a revision to the same project. Only an explicit
//! library copy gets a new identity and an independent revision history.
use super::{Directory, Header, TABLE, binding, publish, upsert};
use crate::{
    Caller,
    Error::{Conflict, Corrupt, Invalid, NotFound},
    Result, Store, line_history,
    model::{MAX_BYTES, MAX_LINES, MAX_SCENES, Project, Scene, check_name, valid_id},
    parse,
    storage::{
        Commit, SavedHead, decode,
        scenes::{self, INSERT, LOOKUP, Manifest, encode_manifest, paged, put_group, read_scene},
        verified_snapshot,
    },
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Preview {
    id: String,
    revision: i64,
    #[serde(default)]
    background: bool,
    #[serde(default, rename = "sameProject")]
    same_project: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CopyRequest {
    id: String,
    revision: i64,
    title: String,
    paged: bool,
}

pub(super) fn metadata(
    db: &Connection,
    id: &str,
    revision: i64,
    head: &SavedHead,
) -> Result<(Directory, Project, Vec<u8>)> {
    if !paged::is_paged(&head.blob) {
        return Err(Invalid("Expected a paged script"));
    }
    let directory = Directory::open(db, id, revision, &head.blob)?;
    let Directory::Shared { manifest, .. } = &directory else {
        return Err(Corrupt);
    };
    let (prefix, suffix) = manifest.metadata();
    let data = [prefix, suffix].concat();
    let project = decode(id, revision, &data)?;
    if !project.scenes.is_empty() || project.updated_at != head.updated_at {
        return Err(Corrupt);
    }
    Ok((directory, project, data))
}

// Only the directory binding changes when the same ordered scenes receive
// a new title, project ID, cast, revision number or archive status.
pub(super) fn rebind(
    db: &Connection,
    id: &str,
    encoded: &[u8],
    manifest: &Manifest,
    header: &Header,
) -> Result<Vec<u8>> {
    if encoded.len() > paged::METADATA {
        return Err(Invalid("Paged script metadata exceeds 32 MiB"));
    }
    let mut body = paged::start_manifest(encoded, manifest.count)?;
    for key in manifest.keys() {
        body.extend_from_slice(key);
    }
    body.extend_from_slice(encoded);
    let blob = encode_manifest(db, id, &body, true)?;
    let bytes = serde_json::to_vec(header).map_err(|_| Corrupt)?;
    upsert(db, TABLE)?.execute(params![id, -1, binding(id, &blob, &bytes), bytes])?;
    Ok(blob)
}

pub(super) fn summary(project: &Project, paged: bool) -> Value {
    json!({"id":project.id,"title":project.title,"updatedAt":project.updated_at,"revision":project.revision,"paged":paged})
}

enum Records {
    Regular(Vec<Scene>),
    Paged {
        source: String,
        manifest: Manifest,
        header: Header,
    },
}

struct Plan {
    target: Project,
    records: Records,
    entries: usize,
    scene_bytes: usize,
    largest: usize,
}

impl Plan {
    fn regular(mut project: Project) -> Result<Self> {
        let rows = std::mem::take(&mut project.scenes);
        let mut scene_bytes = rows.len().saturating_sub(1);
        let mut largest = 0;
        let mut entries = 0;
        for row in &rows {
            let n = serde_json::to_vec(row).map_err(|_| Corrupt)?.len();
            largest = largest.max(n);
            scene_bytes += n;
            entries += row.blocks.len() + row.choices.len();
        }

        Ok(Self {
            target: project,
            records: Records::Regular(rows),
            entries,
            scene_bytes,
            largest,
        })
    }
    fn count(&self) -> usize {
        match &self.records {
            Records::Regular(rows) => rows.len(),
            Records::Paged { manifest, .. } => manifest.count,
        }
    }

    // In-place changes include the actual title and next revision. For copies
    // the client adds the escaped UTF-8 bytes of the proposed title.
    fn preview(&self) -> Result<Value> {
        let metadata = self.target.encoded()?.len();
        Ok(json!({"scenes":self.count(),"entries":self.entries,
        "metadataBytes":metadata,"bytes":metadata+self.scene_bytes,
        "largeScene":self.largest>paged::SCENE,
        "limits":{"bytes":MAX_BYTES,"scenes":MAX_SCENES,"entries":MAX_LINES,
        "pagedBytes":paged::TOTAL,"metadataBytes":paged::METADATA,"sceneBytes":paged::SCENE}}))
    }

    fn into_regular(mut self, db: &Connection) -> Result<Project> {
        if self.count() > MAX_SCENES
            || self.entries > MAX_LINES
            || self.target.encoded()?.len() + self.scene_bytes > MAX_BYTES
        {
            return Err(Invalid("The script exceeds the full editor limits"));
        }
        self.target.scenes = match self.records {
            Records::Regular(rows) => rows,
            Records::Paged {
                source, manifest, ..
            } => read_rows(db, &source, &manifest)?,
        };
        self.target.validate()?;
        self.target.revision = 0;
        self.target.updated_at = 0;
        Ok(self.target)
    }
}

fn read_rows(db: &Connection, source: &str, manifest: &Manifest) -> Result<Vec<Scene>> {
    let mut query = db.prepare_cached(LOOKUP)?;
    let mut rows = Vec::with_capacity(manifest.count);
    for key in manifest.keys() {
        let bytes = read_scene(&mut query, source, key, paged::SCENE)?.ok_or(Corrupt)?;
        rows.push(serde_json::from_slice(&bytes).map_err(|_| Corrupt)?);
    }
    Ok(rows)
}

impl Store {
    pub(crate) fn script_copy_info(&self, payload: Value) -> Result<Value> {
        let Preview {
            id,
            revision,
            background,
            same_project,
        } = parse(payload)?;
        match self.plan_format(&id, revision, background, same_project)? {
            Some(plan) => plan.preview(),
            None => Ok(json!({"pending":true})),
        }
    }

    fn plan_format(
        &self,
        id: &str,
        revision: i64,
        background: bool,
        same_project: bool,
    ) -> Result<Option<Plan>> {
        valid_id(id)?;
        let head = self
            .load_head(id, revision, Commit::Save)?
            .ok_or(NotFound)?;
        let prepare = |project: &mut Project| {
            if !same_project {
                project.id = Uuid::new_v4().to_string();
                project.title.clear();
                project.revision = 0;
            }
            self.advance(project)
        };
        let (mut target, records, entries, scene_bytes, largest) = if paged::is_paged(&head.blob) {
            if background
                && self.prepare_paged_check(id.to_owned(), revision, &head, paged::PREPARE_BYTES)?
            {
                return Ok(None);
            }
            let (directory, project, data) = metadata(&self.0, id, revision, &head)?;
            let Directory::Shared {
                manifest, header, ..
            } = directory
            else {
                return Err(Corrupt);
            };
            let verified = self.verified_paged(id, revision, &head)?;
            let (size, entries) = verified.dimensions();
            (
                project,
                Records::Paged {
                    source: id.to_owned(),
                    manifest,
                    header,
                },
                entries,
                size.checked_sub(data.len()).ok_or(Corrupt)?,
                0,
            )
        } else {
            let doc = self.unpack_head(id, &head)?.document;
            let (mut project, _) = verified_snapshot(id, revision, &doc)?;
            if project.updated_at != head.updated_at {
                return Err(Corrupt);
            }
            prepare(&mut project)?;
            return Ok(Some(Plan::regular(project)?));
        };
        prepare(&mut target)?;
        Ok(Some(Plan {
            target,
            records,
            entries,
            scene_bytes,
            largest,
        }))
    }

    pub(crate) fn copy_script(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        let CopyRequest {
            id,
            revision,
            title,
            paged,
        } = parse(payload)?;
        check_name(&title)?;
        let mut plan = self
            .plan_format(&id, revision, false, false)?
            .ok_or(Corrupt)?;
        plan.target.title = title;
        if self.load_head(&plan.target.id, 0, Commit::Save)?.is_some() {
            return Err(Conflict);
        }
        if !paged {
            let project = plan.into_regular(&self.0)?;
            let saved = self.persist(project, Commit::Save, caller, None)?;
            return Ok(summary(&saved, false));
        }
        self.store_paged(plan, caller, None)
    }

    pub(crate) fn create_paged_script(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Seed {
            project: Project,
        }
        let Seed { mut project } = parse(payload)?;
        if project.revision != 0 || project.updated_at != 0 {
            return Err(Invalid("Expected a new project"));
        }
        project.validate()?;
        if self.load_head(&project.id, 0, Commit::Save)?.is_some() {
            return Err(Conflict);
        }
        self.advance(&mut project)?;
        self.store_paged(Plan::regular(project)?, caller, None)
    }

    // Use the immutable issue to rebuild the bounded view. The take log
    // may have moved on by the time the client recovers its receipt.
    fn recording_result(&self, id: &str, revision: i64, session: &Value) -> Result<Value> {
        let plan = crate::recording::issued_plan(
            &self.0,
            id,
            session
                .as_str()
                .ok_or(Invalid("Expected a recording session"))?,
        )?;
        let (project, positions, ordinals) = self.recording_plan(id, revision, &plan)?;
        Self::recording_view(&project, &positions, &ordinals, None)
    }

    // A disconnected client can safely submit the same frozen draft again.
    // The receipt is committed with the revision and never stores draft text.
    pub(crate) fn commit_script_revision(
        &self,
        action: &str,
        mut payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let paged_result = action != "compactScript";
        let recording = matches!(action, "recordingApply" | "recordingAudioLink");
        let session_restore =
            action == "restoreScriptRevision" && payload.get("recordingSessionId").is_some();
        let apply = |mut payload: Value| match action {
            "draftApply" => self.compare_draft(action, payload, caller),
            "recordingApply" | "recordingAudioLink" => self.recording(action, payload, caller),
            "restoreScriptRevision" if session_restore => {
                let session = payload
                    .as_object_mut()
                    .and_then(|obj| obj.remove("recordingSessionId"))
                    .ok_or(Invalid("Expected a recording session"))?;
                let restored = self.restore_script_revision(payload, caller)?;
                self.recording_result(
                    restored["id"].as_str().ok_or(Corrupt)?,
                    restored["revision"].as_i64().ok_or(Corrupt)?,
                    &session,
                )
            }
            "alternateApply" => self.alternates(action, payload, caller),
            "applyScriptReplace" => self.script_find(action, parse(payload)?, caller),
            "applyScriptDialogue" => self.edit_script_dialogue(payload, caller, true),
            "applyScriptApproval" => self.script_approval(payload, caller, true),
            "saveScriptLineFields" => self.save_script_line_fields(payload, caller),
            "saveScriptTerm" => self.save_script_term(payload, caller),
            "applyScriptPaste" => self.paste_dialogue(action, payload, caller),
            "applyScriptWorkbook" => self.review_workbook(action, payload, caller),
            "applyScriptInsert" => self.paste(action, payload, caller),
            "applyScriptSplit" => self.apply_script_split(parse(payload)?, caller),
            "applyScriptRoute" => self.insert_route(action, parse(payload)?, caller),
            "applyScriptXliff" => self.apply_script_xliff(payload, caller),
            "applyScriptTranslationCsv" => self.apply_script_translation_csv(payload, caller),
            "applyScriptReview" => self.scene_review_apply(payload, caller, true),
            "saveScriptSetup" => self.save_script_setup(payload, caller),
            "saveScriptPresence" => self.save_script_presence(payload, caller),
            "saveScriptCards" => self.save_script_cards(payload, caller),
            "saveScriptStoryline" => self.save_script_storyline(payload, caller),
            "applyScriptName" => self.edit_script_name(payload, caller, true),
            "applyScriptMerge" => self.merge_script_cast(payload, caller, true),
            "applyScriptCast" => self.cast_sheet(action, payload, caller),
            "castCopyApply" => self.cast_copy(action, payload, caller),
            "worldCopyApply" => self.world_copy(action, payload, caller),
            "saveScriptWorld" => self.save_script_world(payload, caller),
            "expandScript" => self.expand_script(payload, caller),
            "compactScript" => self.compact_script(payload, caller),
            "restoreScriptRevision" => self.restore_script_revision(payload, caller),
            "saveScriptAsset" => self.save_script_asset(payload, caller),
            "saveScriptLinks" => self.save_script_links(payload, caller),
            "addScriptAssets" => self.add_script_assets(payload, caller),
            "removeScriptAsset" => self.remove_script_asset(payload, caller),
            _ => Err(Invalid("Unknown revision action")),
        };
        let Some(token) = payload
            .as_object_mut()
            .and_then(|obj| obj.remove("requestId"))
        else {
            if action == "saveScriptTerm" {
                return Err(Invalid("Expected a request ID"));
            }
            return apply(payload);
        };
        let request = token.as_str().ok_or(Invalid("Invalid request ID"))?;
        if !Uuid::try_parse(request).is_ok_and(|u| !u.is_nil() && u.to_string() == request) {
            return Err(Invalid("Invalid request ID"));
        }
        let id = payload["id"]
            .as_str()
            .ok_or(Invalid("Expected a project"))?
            .to_owned();
        valid_id(&id)?;
        let principal = caller.principal().0;
        let mut hash = Sha256::new();
        hash.update(action);
        hash.update(serde_json::to_vec(&payload).map_err(|_| Corrupt)?);
        let digest: [u8; 32] = hash.finalize().into();
        let saved = self
            .0
            .query_row(
                "SELECT principal,digest,r.revision,p.revision FROM script_format_receipts r
             JOIN projects p ON p.id=r.project_id WHERE project_id=?1 AND request_id=?2",
                params![id, request],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Vec<u8>>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, i64>(3)?,
                    ))
                },
            )
            .optional()?;
        if let Some((actor, stored, committed, revision)) = saved {
            if actor != principal
                || stored != digest
                || revision < committed
                || ((recording || session_restore || action == "draftApply")
                    && revision != committed)
            {
                return Err(Conflict);
            }
            // The reader can undo exactly its own edit. Never let a retry
            // claim a colleague's later revision as the one to undo.
            if matches!(
                action,
                "alternateApply"
                    | "applyScriptReplace"
                    | "applyScriptDialogue"
                    | "applyScriptApproval"
                    | "saveScriptLineFields"
                    | "saveScriptTerm"
                    | "applyScriptPaste"
                    | "saveScriptWorld"
                    | "applyScriptCast"
                    | "applyScriptMerge"
                    | "applyScriptName"
                    | "applyScriptReview"
                    | "applyScriptWorkbook"
                    | "applyScriptInsert"
                    | "applyScriptSplit"
                    | "applyScriptRoute"
                    | "applyScriptXliff"
                    | "applyScriptTranslationCsv"
                    | "saveScriptCards"
                    | "saveScriptStoryline"
                    | "saveScriptSetup"
                    | "saveScriptPresence"
                    | "castCopyApply"
                    | "worldCopyApply"
                    | "saveScriptAsset"
                    | "saveScriptLinks"
                    | "addScriptAssets"
                    | "removeScriptAsset"
            ) && revision != committed
            {
                return Err(Conflict);
            }
            // A colleague may have edited the script since the acknowledgement
            // went missing. Never return a stale head or reverse a later switch.
            let head = self
                .load_head(&id, revision, Commit::Save)?
                .ok_or(NotFound)?;
            if recording {
                return if paged::is_paged(&head.blob) {
                    self.recording_result(&id, revision, &payload["sessionId"])
                } else {
                    Ok(json!(self.read(&id, None)?))
                };
            }
            if session_restore {
                return self.recording_result(&id, revision, &payload["recordingSessionId"]);
            }
            if action == "draftApply" && !paged::is_paged(&head.blob) {
                return Ok(json!(self.read(&id, None)?));
            }
            if paged_result != paged::is_paged(&head.blob) {
                return Err(Conflict);
            }
            if paged_result {
                let (directory, project, _) = metadata(&self.0, &id, revision, &head)?;
                if action == "applyScriptRoute" {
                    let choice = payload["choiceId"].as_str().ok_or(Corrupt)?;
                    let source = self.alternate_source_scene(&id, revision, choice)?;
                    let mut target = source
                        .choices
                        .into_iter()
                        .find(|c| c.id == choice)
                        .ok_or(Corrupt)?
                        .target;
                    if !payload["fork"].is_null() {
                        // A fork always writes the verified transitions followed
                        // by the new answer as one contiguous range.
                        let Directory::Shared { manifest, .. } = &directory else {
                            return Err(Corrupt);
                        };
                        let first = directory.locate(&self.0, &id, &target)?;
                        let count = payload["insert"]["copy"]["transitions"]
                            .as_array()
                            .ok_or(Corrupt)?
                            .len();
                        target = self.read_member_at(&id, manifest, first + count, 0)?.id;
                    }
                    return Ok(
                        json!({"id":id,"revision":revision,"updatedAt":project.updated_at,"sceneId":target}),
                    );
                }
                if matches!(action, "applyScriptInsert" | "applyScriptSplit") {
                    return self.replay_script_insert(&directory, &project, &payload);
                }
                if action == "saveScriptStoryline" {
                    return super::storylines::replay(&project, payload);
                }
                if matches!(action, "applyScriptMerge" | "applyScriptName") {
                    let key = if action == "applyScriptMerge" {
                        "keepId"
                    } else {
                        "characterId"
                    };
                    let person = project
                        .characters
                        .iter()
                        .position(|c| payload[key] == c.id)
                        .ok_or(Corrupt)?;
                    return Ok(super::roster::sheet(&project, Some(person)));
                }
                if matches!(action, "castCopyApply" | "worldCopyApply") {
                    return super::transfer::replay(&project, action, &payload);
                }
                if matches!(
                    action,
                    "draftApply"
                        | "alternateApply"
                        | "applyScriptReplace"
                        | "applyScriptDialogue"
                        | "applyScriptApproval"
                        | "saveScriptLineFields"
                        | "saveScriptTerm"
                        | "applyScriptPaste"
                        | "saveScriptWorld"
                        | "applyScriptCast"
                        | "applyScriptReview"
                        | "applyScriptWorkbook"
                        | "applyScriptXliff"
                        | "applyScriptTranslationCsv"
                        | "saveScriptCards"
                        | "saveScriptSetup"
                        | "saveScriptPresence"
                ) {
                    return Ok(
                        json!({"id":id, "revision":revision, "updatedAt":project.updated_at}),
                    );
                }
                return Ok(summary(&project, true));
            }
            return Ok(json!(self.read(&id, None)?));
        }
        let result = apply(payload)?;
        let receipt = if matches!(action, "castCopyApply" | "worldCopyApply") {
            &result["project"]
        } else {
            &result
        };
        let revision = receipt["revision"].as_i64().ok_or(Corrupt)?;
        if self.0.execute(
            "INSERT INTO script_format_receipts(project_id,request_id,principal,digest,revision)
             VALUES (?1,?2,?3,?4,?5)",
            params![id, request, principal, digest, revision],
        )? != 1
        {
            return Err(Conflict);
        }
        self.record_non_script_rows(1);
        Ok(result)
    }

    // The edit that reached a full-document limit belongs in this revision.
    // Compare against the actual head, never a client-provided base. Passing
    // the previous project also preserves reservation and line-history checks.
    fn expand_script(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Expand {
            id: String,
            revision: i64,
            project: Option<Project>,
        }
        let Expand {
            id,
            revision,
            project,
        } = parse(payload)?;
        valid_id(&id)?;
        let head = self
            .load_head(&id, revision, Commit::Save)?
            .ok_or(NotFound)?;
        if paged::is_paged(&head.blob) {
            return Err(Conflict);
        }
        let current = self.unpack_head(&id, &head)?;
        let (previous, _) = verified_snapshot(&id, revision, &current.document)?;
        if previous.updated_at != head.updated_at {
            return Err(Corrupt);
        }
        let mut next = match project {
            Some(mut draft) => {
                if draft.id != id || draft.revision != revision {
                    return Err(Conflict);
                }
                draft.validate_paged()?;
                crate::merge::approvals::on_save(&previous, &mut draft);
                draft
            }
            None => decode(&id, revision, &current.document.data)?,
        };
        self.advance(&mut next)?;
        let plan = Plan::regular(next)?;
        if plan.scene_bytes > paged::SOURCE {
            let mut source = 0;
            let Records::Regular(rows) = &plan.records else {
                return Err(Corrupt);
            };
            for row in rows {
                source += paged::source_size(row)?;
                if source > paged::SOURCE {
                    return Err(Invalid("Scene data without translations exceeds 128 MiB"));
                }
            }
        }
        self.store_paged(plan, caller, Some(&previous))
    }

    // Only the current revision owns the scene directory. Reconstruct an older
    // version directly from its immutable manifest, with the full-editor budget.
    pub(in crate::storage) fn historical_script(
        &self,
        id: &str,
        revision: i64,
        blob: &[u8],
    ) -> Result<Project> {
        let manifest = Manifest::open(&self.0, id, blob)?
            .filter(|m| m.paged)
            .ok_or(Corrupt)?;
        let limit = || Invalid("The script exceeds the full editor limits");
        if manifest.count > MAX_SCENES {
            return Err(limit());
        }
        let (prefix, suffix) = manifest.metadata();
        let mut remaining = MAX_BYTES
            .checked_sub(prefix.len() + suffix.len() + manifest.count - 1)
            .ok_or_else(limit)?;
        let mut project = super::reading::decode_header(id, revision, &manifest)?;
        manifest.visit(&self.0, id, &mut Default::default(), |_, bytes| {
            remaining = remaining.checked_sub(bytes.len()).ok_or_else(limit)?;
            let scene: Scene = serde_json::from_slice(bytes).map_err(|_| Corrupt)?;
            project.scenes.push(scene);
            Ok(false)
        })?;
        project.validate()?;
        Ok(project)
    }

    // A script can return to the full editor when its verified content fits.
    // Bound the read before materializing any translated scenes.
    fn compact_script(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Compact {
            id: String,
            revision: i64,
        }
        let Compact { id, revision } = parse(payload)?;
        valid_id(&id)?;
        let head = self
            .load_head(&id, revision, Commit::Save)?
            .ok_or(NotFound)?;
        if !paged::is_paged(&head.blob) {
            return Err(Conflict);
        }
        let (directory, mut project, _) = metadata(&self.0, &id, revision, &head)?;
        let Directory::Shared { manifest, .. } = directory else {
            return Err(Corrupt);
        };
        let (size, entries) = self.verified_paged(&id, revision, &head)?.dimensions();
        if manifest.count > MAX_SCENES || entries > MAX_LINES || size > MAX_BYTES {
            return Err(Invalid("The script exceeds the full editor limits"));
        }
        project.scenes = read_rows(&self.0, &id, &manifest)?;
        self.require_media(&project, caller)?;
        let previous = decode(&id, revision, &project.encoded()?)?;
        self.advance(&mut project)?;
        project.validate()?;
        let data = project.encoded()?;
        let bytes = scenes::pack(&self.0, &project, &data, &Default::default())?;
        self.publish_head(&project, Commit::Save)?;
        // The new revision has exactly the same scenes as its predecessor.
        self.record_revision(&project, Some(&previous), Commit::Save, caller, &bytes)?;
        Ok(json!(project))
    }

    fn store_paged(
        &self,
        plan: Plan,
        caller: Caller<'_>,
        previous: Option<&Project>,
    ) -> Result<Value> {
        let encoded = plan.target.encoded()?;
        if encoded.len() > paged::METADATA {
            return Err(Invalid("Paged script metadata exceeds 32 MiB"));
        }
        if encoded.len() + plan.scene_bytes > paged::TOTAL || plan.largest > paged::SCENE {
            return Err(Invalid(
                "Paged script exceeds 1 GiB or one scene exceeds 4 MiB",
            ));
        }
        let mut project = plan.target;
        self.require_media(&project, caller)?;
        self.publish_head(&project, Commit::Save)?;
        let db = &self.0;
        let dest = &project.id;
        match plan.records {
            Records::Regular(rows) => {
                let mut body = paged::start_manifest(&encoded, rows.len())?;
                scenes::create_table(db)?;
                let mut query = db.prepare_cached(LOOKUP)?;
                let mut insert = db.prepare_cached(INSERT)?;
                for row in &rows {
                    let data = serde_json::to_vec(row).map_err(|_| Corrupt)?;
                    let key = Sha256::digest(&data).into();
                    put_group(&mut query, &mut insert, dest, &key, &data)?;
                    body.extend_from_slice(&key);
                }
                body.extend_from_slice(&encoded);
                let blob = encode_manifest(db, dest, &body, true)?;
                project.scenes = rows;
                project.validate_paged()?;
                publish(db, &project, &blob, &vec![1; project.scenes.len()])?;
                self.record_revision(&project, previous, Commit::Save, caller, &blob)?;
            }
            Records::Paged {
                source: id,
                manifest,
                header,
            } => {
                let blob = rebind(db, dest, &encoded, &manifest, &header)?;
                self.record_revision(&project, None, Commit::Save, caller, &blob)?;
                // Copy only records referenced by the verified head. Old versions
                // and branch-specific review data belong to the source alone.
                let mut query = db.prepare_cached(LOOKUP)?;
                let mut copy=db.prepare_cached(
                    "INSERT INTO scene_versions(project_id,digest,content)
                     SELECT ?1,digest,content FROM scene_versions WHERE project_id=?2 AND digest=?3")?;
                for key in manifest.keys() {
                    let bytes = read_scene(&mut query, &id, key, paged::SCENE)?.ok_or(Corrupt)?;
                    let scene = serde_json::from_slice(&bytes).map_err(|_| Corrupt)?;
                    line_history::record_added_scene(db, dest, &scene)?;
                    if copy.execute(params![dest, id, key])? != 1 {
                        return Err(Corrupt);
                    }
                }
                if db.execute(
                    "INSERT INTO script_directory(project_id,page,binding,contents)
                     SELECT ?1,page,NULL,contents FROM script_directory
                     WHERE project_id=?2 AND page>=0 AND page<?3",
                    params![dest, id, header.pages.len() as i64],
                )? != header.pages.len()
                {
                    return Err(Corrupt);
                }
            }
        }
        Ok(summary(&project, true))
    }

    pub(crate) fn archive_paged(
        &self,
        id: &str,
        revision: i64,
        mode: Commit,
        caller: Caller<'_>,
    ) -> Result<Option<Value>> {
        let head = self.load_head(id, revision, mode)?.ok_or(NotFound)?;
        if !paged::is_paged(&head.blob) {
            return Ok(None);
        }
        let (directory, previous, data) = metadata(&self.0, id, revision, &head)?;
        let Directory::Shared {
            manifest, header, ..
        } = directory
        else {
            return Err(Corrupt);
        };
        let mut next = decode(id, revision, &data)?;
        self.require_media(&next, caller)?;
        let mut verified = self.verified_paged(id, revision, &head)?;
        self.advance(&mut next)?;
        let encoded = next.encoded()?;
        let blob = rebind(&self.0, id, &encoded, &manifest, &header)?;
        self.publish_head(&next, mode)?;
        self.record_revision(&next, Some(&previous), mode, caller, &blob)?;
        verified.ordered(self, &blob, &next, data.len(), encoded.len(), 0)?;
        Ok(Some(summary(&next, true)))
    }
}
