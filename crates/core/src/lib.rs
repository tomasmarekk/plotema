//! Shared command boundary for native and browser clients.
mod access;
mod alternates;
mod asset_links;
mod assets;
mod assignments;
pub mod backup;
mod bible;
mod bookmarks;
mod breakdown;
mod calendar;
mod card_order;
mod card_report;
mod cast_copy;
mod cast_merge;
mod cast_presence;
mod character_arcs;
mod chronology;
mod collections;
mod cuts;
mod dialogue_pass;
mod dialogue_patterns;
mod draft;
mod editions;
mod emphasis;
mod facts;
mod graph;
mod history;
mod interchange;
mod line_history;
mod localization;
mod logic;
mod merge;
mod model;
mod objectives;
mod office_package;
mod office_reader;
mod pacing;
mod packet;
mod pagination;
mod pdf;
mod production;
mod project_copy;
mod project_media;
mod project_templates;
mod recording;
mod references;
mod report;
mod response_model;
mod review_copy;
mod reviews;
mod runtime;
mod scene_insert;
mod scene_reviews;
mod scene_split;
mod screenplay;
mod script_range;
mod search;
mod sides;
mod spreadsheet;
pub mod stdio;
mod storage;
mod story_tests;
mod storyboard;
mod table_read;
mod timing;
mod views;
mod word_review;
mod workload;
mod workload_xlsx;
mod world;
mod world_copy;
mod world_tracks;
mod writing_targets;
mod writing_terms;

pub use access::{Account, Role};
use model::Project;
pub use plotema_runtime::responses::live::CAPTURE_LIMIT;
use rusqlite::{Transaction, TransactionBehavior};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use storage::Commit;
pub use storage::Store;
pub use storage::scenes::paged::PagedImport;
pub use story_tests::{audit_story_tests, run_paged_story_tests, run_story_tests};

struct Budget(usize);

impl std::io::Write for Budget {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        self.0 = self
            .0
            .checked_sub(data.len())
            .ok_or(std::io::ErrorKind::FileTooLarge)?;
        Ok(data.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Invalid(&'static str),
    #[error("Project or revision was not found")]
    NotFound,
    #[error("This action requires project access")]
    Forbidden,
    #[error("Media file was not found")]
    MissingAsset,
    #[error("This project changed since it was opened")]
    Conflict,
    #[error("Another writer has reserved a scene in this change")]
    SceneReserved,
    #[error("The scene reservation changed or expired")]
    ReservationChanged,
    #[error("These bookmarks changed since they were opened")]
    BookmarkConflict,
    #[error("The saved comparison changed or was removed")]
    DraftReviewConflict,
    #[error("These alternatives changed since they were opened")]
    AlternateConflict,
    #[error("The wording or the collection of alternatives exceeds its limit")]
    AlternateLimit,
    #[error("This review changed since it was opened")]
    ReviewConflict,
    #[error("Stored review could not be decoded")]
    CorruptReview,
    #[error("This recording changed since it was opened")]
    RecordingConflict,
    #[error("Stored recording could not be decoded")]
    CorruptRecording,
    #[error("Stored screenplay edition failed integrity verification")]
    CorruptEdition,
    #[error("Database operation failed")]
    Database(#[from] rusqlite::Error),
    #[error("Stored revision could not be decoded")]
    Corrupt,
    #[error("Stored media failed integrity verification")]
    CorruptMedia,
    #[error(
        "Rename the scene heading or title. A numbered OMITTED heading hides the scene on import."
    )]
    OmittedHeading,
    #[error("Remove [[ and /* from the scene heading or title, or export to FDX.")]
    FountainHeadingMarkup,
    #[error("The print fonts cannot render every character in this screenplay")]
    PdfGlyphs,
    #[error("The screenplay exceeds the PDF size limit")]
    PdfSize,
}

impl Error {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Invalid(_) => "invalid",
            Self::Forbidden => "forbidden",
            Self::OmittedHeading => "spOmittedHeading",
            Self::FountainHeadingMarkup => "spHeadingMarkup",
            Self::PdfGlyphs => "spGlyphs",
            Self::PdfSize => "spTooLarge",
            Self::NotFound | Self::MissingAsset => "not_found",
            Self::Conflict | Self::ReviewConflict | Self::RecordingConflict => "conflict",
            Self::DraftReviewConflict => "draftReviewConflict",
            Self::BookmarkConflict => "bookmarkConflict",
            Self::AlternateConflict => "alternateConflict",
            Self::SceneReserved => "sceneReserved",
            Self::ReservationChanged => "reservationChanged",
            Self::AlternateLimit => "alternateLimit",
            Self::Database(_)
            | Self::Corrupt
            | Self::CorruptMedia
            | Self::CorruptEdition
            | Self::CorruptReview
            | Self::CorruptRecording => "storage",
        }
    }
}

type Result<T> = std::result::Result<T, Error>;

/// Compile a project snapshot without opening a workspace. Referenced audio
/// is identified by its content hash, never read from local storage.
pub fn build_runtime(payload: Value) -> Result<Value> {
    runtime::build(parse(payload)?)
}

/// Compile a JSON Lines transfer with its optional original workspace revision.
/// Transfers use revision zero unless the caller provides the source revision.
pub fn build_paged_runtime(
    input: impl std::io::BufRead,
    revision: Option<i64>,
    options: Value,
    emit: bool,
) -> Result<Value> {
    runtime::build_paged(input, revision, options, emit)
}

/// Compile selected dialogue events directly from a paged JSON Lines transfer.
pub fn build_paged_responses(
    input: impl std::io::BufRead,
    revision: Option<i64>,
    options: Value,
    emit: bool,
) -> Result<Value> {
    runtime::responses::offline_paged(input, revision, options, emit)
}

/// Compile explicitly selected dialogue events using the same checks as the editor.
pub fn build_responses(payload: Value) -> Result<Value> {
    runtime::responses::offline(payload)
}

// Only managed callers participate in ownership and media grants. Attribution
// also applies to workspace-wide accounts, without changing their permissions.
#[derive(Clone, Copy)]
enum Caller<'a> {
    Desktop,
    Shared,
    Named(&'a Account),
    Managed(&'a Account),
}

impl<'a> Caller<'a> {
    // Namespace personal workspace settings by authenticated mode as well
    // as username. A shared password does not identify individual writers.
    fn principal(self) -> (String, &'a str) {
        match self {
            Self::Desktop => ("desktop".into(), "Desktop"),
            Self::Shared => ("shared".into(), "Shared workspace"),
            Self::Named(user) => (format!("named:{}", user.username), &user.display_name),
            Self::Managed(user) => (format!("managed:{}", user.username), &user.display_name),
        }
    }
}

fn parse<T: DeserializeOwned>(payload: Value) -> Result<T> {
    serde_json::from_value(payload).map_err(|_| Error::Invalid("Invalid request"))
}

#[derive(Deserialize)]
struct Library {
    #[serde(default)]
    archived: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Reference {
    id: String,
    revision: Option<i64>,
    from_revision: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Work {
    project: Project,
    #[serde(default)]
    path: Vec<String>,
    start: Option<String>,
    format: Option<String>,
    #[serde(default)]
    initial: Vec<String>,
    #[serde(default)]
    initial_values: BTreeMap<String, i32>,
    line_ids: Option<Vec<String>>,
    locale: Option<String>,
    first_scene_number: Option<usize>,
    screenplay: Option<interchange::ScreenplayOptions>,
}

#[derive(Deserialize)]
struct Import {
    text: String,
    format: String,
    #[serde(default)]
    title: String,
}

#[derive(Deserialize)]
struct Translations {
    project: Project,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WorldCsv {
    project: Project,
    ids: Option<Vec<String>>,
}

impl Store {
    // Each entry point owns its complete transaction. The first read fixes
    // the authorization snapshot, and writes reserve the SQLite lock before
    // even checking the workspace mode. No command handler begins a nested one.
    fn begin(&self, action: &str) -> Result<Transaction<'_>> {
        Ok(Transaction::new_unchecked(
            &self.0,
            Self::transaction_behavior(action),
        )?)
    }

    fn transaction_behavior(action: &str) -> TransactionBehavior {
        match action {
            "save"
            | "saveScenes"
            | "restoreScriptRevision"
            | "restoreScriptText"
            | "saveParagraph"
            | "saveScriptTranslations"
            | "saveScriptTiming"
            | "saveScriptScene"
            | "checkScriptSceneSave"
            | "placeScriptScene"
            | "saveScriptChoice"
            | "saveScriptCharacter"
            | "saveScriptAsset"
            | "addScriptAssets"
            | "removeScriptAsset"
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
            | "saveScriptSetup"
            | "saveScriptPresence"
            | "saveScriptLinks"
            | "saveScriptArc"
            | "saveScriptRelationship"
            | "saveScriptStoryline"
            | "expandScript"
            | "compactScript"
            | "copyScript"
            | "createPagedScript"
            | "mergeApply"
            | "archive"
            | "unarchive"
            | "restore"
            | "restoreText"
            | "checkpointCreate"
            | "editionCreate"
            | "viewSave"
            | "viewDelete"
            | "targetSave"
            | "assignScenes"
            | "updateSceneReservation"
            | "sceneReviewApply"
            | "targetDelete"
            | "castViewSave"
            | "castViewDelete"
            | "collectionSave"
            | "collectionDelete"
            | "bookmarkSave"
            | "alternateSave"
            | "alternatePrefer"
            | "alternateDelete"
            | "alternateApply"
            | "wordApply"
            | "wordNotesImport"
            | "workbookApply"
            | "castSheetApply"
            | "gridPasteApply"
            | "draftApply"
            | "draftReviewSave"
            | "draftReviewDelete"
            | "pasteApply"
            | "castCopyApply"
            | "worldCopyApply"
            | "castMergeApply"
            | "castNameApply"
            | "dialoguePassApply"
            | "sceneInsertApply"
            | "beatSequenceApply"
            | "rangeApply"
            | "cutSave"
            | "cutUpdate"
            | "cutDelete"
            | "cutInsertApply"
            | "cardApply"
            | "cardPlanSave"
            | "cardPlanDelete"
            | "storyTestSave"
            | "storyTestPlanSave"
            | "storyTestImport"
            | "storyTestReconnect"
            | "storyTestUpdate"
            | "storyTestDelete"
            | "responseTestSave"
            | "responseTestAccept"
            | "responseTestRename"
            | "responseTestDelete"
            | "sidesSave"
            | "sidesDelete"
            | "templateSave"
            | "templateDelete"
            | "putAsset"
            | "reviewCreate"
            | "reviewReply"
            | "reviewUpdate"
            | "recordingIssue"
            | "recordingLog"
            | "recordingAudioAdd"
            | "recordingAudioRemove"
            | "recordingAudioLink"
            | "recordingApply"
            | "recordingDraftSave"
            | "recordingDraftDelete"
            | "updateProjectAccess" => TransactionBehavior::Immediate,
            _ => TransactionBehavior::Deferred,
        }
    }

    pub fn call(&mut self, action: &str, payload: Value) -> Result<Value> {
        self.unmanaged(action, payload, Caller::Desktop)
    }

    fn unmanaged(&self, action: &str, payload: Value, caller: Caller<'_>) -> Result<Value> {
        let tx = self.begin(action)?;
        self.require_unmanaged()?;
        let value = self.dispatch(action, payload, caller)?;
        tx.commit()?;
        Ok(value)
    }

    fn dispatch(&self, action: &str, payload: Value, caller: Caller<'_>) -> Result<Value> {
        match action {
            "scriptTransfer" => self.script_transfer(payload, caller),
            "scriptPage" => self.script_page(payload, false),
            "scriptScene" => self.script_scene(payload, false),
            "scriptTiming" => self.script_timing(payload),
            "scriptSubtitles" => self.script_subtitles(payload),
            "scriptDialogue" => self.script_dialogue(payload),
            "scriptLineFields" => self.script_line_fields(payload),
            "scriptGlossary" => self.script_glossary(payload),
            "previewScriptDialogue" => self.edit_script_dialogue(payload, caller, false),
            "previewScriptApproval" => self.script_approval(payload, caller, false),
            "previewScriptPaste" => self.paste_dialogue(action, payload, caller),
            "scriptStoryboard" => self.script_storyboard(payload),
            "saveScriptTiming" => self.save_script_timing(payload, caller),
            "scriptSceneChanges" => self.script_scene_changes(payload),
            "scriptCast" => self.script_cast(payload),
            "scriptCharacterArcs" => self.script_character_arcs(payload),
            "saveScriptArc" => self.save_script_arc(payload, caller),
            "scriptStorylines" => self.script_storylines(payload),
            "scriptRelationships" => self.script_relationships(payload),
            "saveScriptRelationship" => self.save_script_relationship(payload, caller),
            "scriptCharacters" => self.script_characters(payload),
            "scriptCastTable" => self.script_cast_table(payload),
            "scriptNameScan" => self.script_name_scan(payload),
            "previewScriptName" => self.edit_script_name(payload, caller, false),
            "previewScriptMerge" => self.merge_script_cast(payload, caller, false),
            "scriptMergeLines" => self.script_merge_lines(payload),
            "scriptCastCounts" => self.script_cast_counts(payload),
            "scriptActorBrief" => self.script_actor_brief(payload),
            "castWords" => self.cast_words(payload),
            "scriptAppearances" => self.script_appearances(payload),
            "scriptCopyInfo" => self.script_copy_info(payload),
            "createPagedScript" => self.create_paged_script(payload, caller),
            "alternateApply" if payload["paged"] == true => {
                self.commit_script_revision(action, payload, caller)
            }
            "draftApply"
            | "recordingApply"
            | "recordingAudioLink"
            | "expandScript"
            | "compactScript"
            | "restoreScriptRevision"
            | "saveScriptAsset"
            | "addScriptAssets"
            | "removeScriptAsset"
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
            | "saveScriptSetup"
            | "saveScriptStoryline"
            | "saveScriptPresence"
            | "saveScriptLinks" => self.commit_script_revision(action, payload, caller),
            "copyScript" => self.copy_script(payload, caller),
            "saveScriptCharacter" => self.save_script_character(payload, caller),
            "scriptCutImpact" => self.script_cut_impact(payload),
            "scriptChoiceContext" => self.script_choice_context(payload),
            "scriptMap" => self.script_map(payload),
            "scriptMapScope" => self.script_map_scope(payload),
            "scriptPlay" => self.script_play(payload),
            "saveScriptChoice" => self.save_script_choice(payload, caller),
            "prepareScriptEdit" => self.prepare_script_edit(payload),
            "saveScriptScene" => self.save_script_scene(payload, caller),
            "checkScriptSceneSave" => self.check_script_scene_save(payload, caller),
            "placeScriptScene" => self.place_script_scene(payload, caller),
            "saveScenes" => self.save_scenes(parse(payload)?, caller),
            "restoreScriptText" => self.restore_script_text(payload, caller),
            "saveParagraph" => self.save_paragraph(payload, caller),
            "saveScriptTranslations" => self.save_script_translations(payload, caller),
            "mergePreview" | "mergeApply" => self.merge(action, parse(payload)?, caller),
            "mergeWording" => merge::wording::preview(parse(payload)?),
            action if recording::handles(action) => self.recording(action, payload, caller),
            action if editions::handles(action) => self.editions(action, payload, caller),
            action if story_tests::handles(action) => self.story_tests(action, payload, caller),
            action if runtime::responses::tests::handles(action) => {
                self.response_tests(action, payload, caller)
            }
            action if sides::handles(action) => self.sides(action, payload),
            "templateExtract" => self.project_template(action, payload, caller),
            action if project_templates::library::personal(action) => {
                self.project_template(action, payload, caller)
            }
            action if card_order::handles(action) => self.cards(action, payload, caller),
            "atlasHandoff" => self.atlas_handoff(payload),
            action if alternates::handles(action) => self.alternates(action, payload, caller),
            action if cuts::handles(action) => self.cuts(action, payload, caller),
            "wordExport" | "wordPreview" | "wordApply" => self.word_review(action, payload, caller),
            "wordNotesPreview" | "wordNotesImport" => self.word_notes(action, payload, caller),
            "workbookExport" | "workbookPreview" | "workbookApply" => {
                self.review_workbook(action, payload, caller)
            }
            "pastePreview" | "pasteApply" => self.paste(action, payload, caller),
            "gridPastePreview" | "gridPasteApply" => self.paste_dialogue(action, payload, caller),
            "draftReviewList" | "draftReviewGet" | "draftReviewSave" | "draftReviewDelete" => {
                self.draft_review(action, payload, caller)
            }
            "draftSource" => self.draft_source(payload),
            "draftPreview" => self.compare_draft(action, payload, caller),
            "castSheetExport" | "castSheetPreview" | "castSheetApply" => {
                self.cast_sheet(action, payload, caller)
            }
            "scriptSetup" => self.script_setup(payload),
            "scriptPresenceCatalog" => self.script_presence_catalog(payload),
            "scriptProof" => self.script_proof(payload, false),
            "scriptProofPdf" => self.script_proof(payload, true),
            "scriptReadingCopy" => self.script_reading_copy(payload),
            "scriptTableRead" => self.script_table_read(payload),
            "scriptCards" => self.script_cards(payload),
            "scriptStructureSearch" => self.script_structure_search(payload),
            "scriptCopyTarget" => self.script_copy_target(payload),
            "castCopyApply" | "worldCopyApply" if payload["paged"] == true => {
                self.commit_script_revision(action, payload, caller)
            }
            "castCopySource" | "castCopyPreview" | "castCopyApply" => {
                self.cast_copy(action, payload, caller)
            }
            "worldCopySource" | "worldCopyPreview" | "worldCopyApply" => {
                self.world_copy(action, payload, caller)
            }
            "castMergePreview" | "castMergeApply" => {
                self.cast_merge(parse(payload)?, action == "castMergeApply", caller)
            }
            "castNameScan" | "castNamePreview" | "castNameApply" => {
                self.cast_name(action, payload, caller)
            }
            "dialoguePassPreview" | "dialoguePassApply" | "dialoguePatterns" => {
                self.dialogue_pass(action, payload, caller)
            }
            "sceneInsertPreview" | "sceneInsertImpact" | "sceneInsertApply" => {
                self.scene_insert(parse(payload)?, action, caller)
            }
            "beatSequencePreview" | "beatSequenceApply" => {
                self.beat_sequence(parse(payload)?, action == "beatSequenceApply", caller)
            }
            "sceneSplitPreview" => self.scene_split_preview(parse(payload)?),
            "rangePreview" | "rangeApply" => {
                self.script_range(parse(payload)?, action == "rangeApply", caller)
            }
            "passageExport" => self.passage_export(parse(payload)?),
            "reviewList" => self.review_list(parse(payload)?),
            "reviewBatchPreview" => self.review_batch_preview(parse(payload)?),
            "reviewCreate" | "reviewReply" | "reviewUpdate" => {
                self.review_change(action, payload, caller)
            }
            "putAsset" => self.put_asset(parse(payload)?),
            "getAsset" => self.get_asset(parse(payload)?),
            "list" => self.list(parse::<Library>(payload)?.archived),
            "get" => {
                let preview =
                    payload.get("allowPagedPreview").and_then(Value::as_bool) == Some(true);
                let request: Reference = parse(payload)?;
                if let (true, Some(revision)) = (preview, request.revision) {
                    return self.revision_preview(&request.id, revision);
                }
                Ok(json!(self.read(&request.id, request.revision)?))
            }
            "history" => self.history(&parse::<Reference>(payload)?.id),
            "breakdownChanges" => self.breakdown_changes(payload),
            "runtimeUpdate" => self.runtime_update(payload),
            "checkpointCreate" => self.checkpoint_create(parse(payload)?, caller),
            "viewList" | "viewSave" | "viewDelete" | "collectionList" | "collectionRead"
            | "castViewList" | "castViewSave" | "castViewDelete" | "collectionSave"
            | "collectionDelete" | "targetList" | "targetSave" | "targetDelete" => {
                self.views(action, payload, caller)
            }
            "writingStats" => self.writing_stats(payload),
            "reviewInbox" => self.review_inbox(payload, caller),
            "openSceneReview" => self.open_scene_review(payload, "owner"),
            "writingInbox" => self.writing_inbox(payload, caller),
            "openAssignment" => self.open_assignment(payload, "owner"),
            "sceneReviewQueue" => self.scene_review_queue(payload),
            "sceneReviewHistory" => self.scene_review_history(payload),
            "sceneReviewApply" => self.scene_review_apply(payload, caller, false),
            "sceneReservation" | "updateSceneReservation" => match caller {
                Caller::Named(actor) => {
                    self.reservation(action, payload, actor, actor.role == Role::Admin)
                }
                _ => Err(Error::Forbidden),
            },
            "sceneBrief" => self.scene_brief(payload),
            "assignmentHistory" => self.assignment_history(payload),
            "sceneAssignments" | "assignScenes" | "planDeadlines" => {
                self.assignments(action, payload, caller)
            }
            "collectionPreview" => self.collection_preview(payload),
            "bookmarkList" | "bookmarkSave" => self.bookmarks(action, payload, caller),
            "referenceRead" | "referenceVersions" => self.references(action, payload),
            "scriptReferencePage" => self.script_reference_page(payload),
            "scriptWorld" => self.script_world(payload),
            "scriptXliffScope" => self.script_xliff_scope(payload),
            "scriptXliffExport" => self.script_xliff_export(payload),
            "scriptLeadIns" => self.script_lead_ins(parse(payload)?),
            "scriptLeadCues" => self.script_lead_cues(parse(payload)?),
            "scriptRoutePlay" => self.script_route_play(payload),
            "scriptRoutePreview" | "scriptRouteImpact" => {
                self.insert_route(action, parse(payload)?, caller)
            }
            "scriptInsertPreview" => self.paste(action, payload, caller),
            "scriptSplitPreview" => self.script_split_preview(parse(payload)?),
            "scriptXliffPreview" => self.script_xliff_preview(payload),
            "scriptTranslationCsvPreview" => self.script_translation_csv_preview(payload),
            "scriptTranslationCheck" | "scriptTranslationMemory" => {
                self.script_translation_assistance(action, payload)
            }
            "scriptRuntimeBuild" => self.script_runtime_build(payload),
            "scriptRuntimePlay" => self.script_runtime_play(payload),
            "scriptResponses" => self.script_responses(payload),
            "scriptEventCheck" => self.script_event_check(payload),
            "scriptBreakdown" => self.script_breakdown(payload),
            "scriptContinuityCheck" => self.script_continuity_check(payload),
            "scriptContinuityLines" => self.script_continuity_lines(payload),
            "scriptWorldMentions" => self.script_world_mentions(payload),
            "scriptWorldCsv" => self.script_world_csv(payload),
            "scriptMediaPage" => self.script_media_page(payload),
            "scriptAssets" => self.script_assets(payload),
            "scriptAsset" => self.script_asset(payload),
            "scriptLinkPage" => self.script_link_page(payload),
            "scriptRevisionPage" => self.script_revision_page(payload),
            "scriptRevisionScene" => self.script_revision_scene(payload),
            "scriptLineSnapshot" => self.script_line_snapshot(payload),
            "lineHistory" => self.line_history(payload),
            "scriptFind" | "previewScriptReplace" => {
                self.script_find(action, parse(payload)?, caller)
            }
            "projectSearch" | "projectReplace" => self.search(action, parse(payload)?),
            "restoreText" => {
                let (project, source_revision) = self.restore_text(payload)?;
                self.write(project, Commit::RestoreText(source_revision), caller)
            }
            "restore" | "archive" | "unarchive" => {
                let request: Reference = parse(payload)?;
                let revision = request.revision.ok_or(Error::Invalid("Missing revision"))?;
                if action != "restore" {
                    let mode = if action == "archive" {
                        Commit::Archive
                    } else {
                        Commit::Unarchive
                    };
                    if let Some(saved) = self.archive_paged(&request.id, revision, mode, caller)? {
                        return Ok(saved);
                    }
                }
                let mut project = self.read(
                    &request.id,
                    if action == "restore" {
                        Some(
                            request
                                .from_revision
                                .ok_or(Error::Invalid("Missing source revision"))?,
                        )
                    } else {
                        None
                    },
                )?;
                let mode = match action {
                    "restore" => Commit::Restore(project.revision),
                    _ if project.revision != revision => return Err(Error::Conflict),
                    "archive" => Commit::Archive,
                    _ => Commit::Unarchive,
                };
                project.revision = revision;
                self.write(project, mode, caller)
            }
            "articyRead" => interchange::articy::read(parse(payload)?),
            "twineRead" => interchange::twine::preview(parse(payload)?),
            "twineBuild" => interchange::twine::build(parse(payload)?),
            "sheetBuild" => interchange::sheet::build::prepare(parse(payload)?),
            "sheetRead" => interchange::sheet::read(parse(payload)?),
            "inspectFdx" => interchange::inspect_fdx(parse(payload)?),
            "import" => {
                let import: Import = parse(payload)?;
                let project = interchange::import(&import.text, &import.format, import.title)?;
                project.validate()?;
                Ok(json!(project))
            }
            "translations" => {
                let Translations { project, text } = parse(payload)?;
                project.validate()?;
                interchange::translations::preview(&project, &text)
            }
            "localizationCheck" | "xliffExport" | "xliffPreview" => {
                localization::run(action, payload)
            }
            "worldCsv" => {
                let WorldCsv { project, ids } = parse(payload)?;
                project.validate()?;
                world::csv(&project, ids.as_deref()).map(Value::String)
            }
            "lineReport" => report::csv(parse(payload)?).map(Value::String),
            "dialogueCheckpoint" => self.dialogue_checkpoint(payload),
            "dialogueWorkload" | "workloadWorkbook" => self.workload(action, payload),
            "paginate" => Ok(json!(pagination::paginate(parse(payload)?)?)),
            "screenplayPdf" => pdf::export(payload).map(Value::String),
            "assetLinks" => asset_links::apply(parse(payload)?),
            "sceneTiming" => timing::preview(parse(payload)?),
            "chronology" => chronology::analyze(parse(payload)?),
            "arcPaths" => graph::arc_paths::analyze(parse(payload)?),
            "arcReview" => graph::arc_paths::review(parse(payload)?),
            "choicePaths" => graph::choice_paths::analyze(parse(payload)?),
            "sceneLeadIns" => graph::lead_ins::analyze(parse(payload)?),
            "scriptPath" => graph::script_path::inspect(parse(payload)?),
            "planPath" => graph::path_plan::plan(parse(payload)?),
            "beatCoverage" => graph::beat_coverage::report(parse(payload)?),
            "storyPacing" | "pacingCsv" => pacing::report(action, parse(payload)?),
            "continuity" => graph::continuity::check(parse(payload)?),
            "knowledge" => graph::knowledge::check(parse(payload)?, graph::draft),
            "knowledgeAt" => graph::knowledge::at(parse(payload)?, graph::draft),
            "worldContinuity" => graph::world_continuity::check(parse(payload)?, graph::draft),
            "worldContinuityAt" => graph::world_continuity::at(parse(payload)?, graph::draft),
            "storyboardReport" => storyboard::report(parse(payload)?),
            "breakdownCheck" | "breakdownSuggest" | "breakdownReport" => {
                breakdown::run(action, payload)
            }
            "relationshipPaths" => bible::relationship_paths::analyze(parse(payload)?),
            "eventShift" => chronology::shift(parse(payload)?),
            "eventReview" => chronology::review(parse(payload)?),
            "eventCsv" => chronology::csv(parse(payload)?).map(Value::String),
            "responseBuild" | "responseRehearse" | "responseTrace" | "responseCapture" => {
                self.response_command(action, payload)
            }
            "runtimeBuild" => build_runtime(payload),
            "runtimePlay" => runtime::play(parse(payload)?),
            "subtitles" => timing::subtitles(parse(payload)?).map(Value::String),
            "tableRead" => table_read::prepare(parse(payload)?),
            "save" | "validate" | "analyze" | "play" | "export" => {
                let Work {
                    project,
                    path,
                    start,
                    format,
                    initial,
                    initial_values,
                    line_ids,
                    locale,
                    first_scene_number,
                    screenplay,
                } = parse(payload)?;
                project.validate()?;
                match action {
                    "save" => self.write(project, Commit::Save, caller),
                    "validate" => Ok(Value::Null),
                    "analyze" => Ok(graph::analyze(&project)),
                    "play" => {
                        graph::play(&project, start.as_deref(), &path, &initial, &initial_values)
                    }
                    _ => interchange::export(
                        &project,
                        format.as_deref().unwrap_or_default(),
                        line_ids.as_deref(),
                        locale.as_deref().filter(|s| !s.is_empty()),
                        first_scene_number,
                        screenplay,
                    )
                    .map(Value::String),
                }
            }
            _ => Err(Error::Invalid("Unknown action")),
        }
    }
}
