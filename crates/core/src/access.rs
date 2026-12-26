//! Project permissions for named workspaces. The server supplies a trusted
//! principal and a directory of public identities, never credential material.
use crate::{
    Caller,
    Error::{Conflict, Forbidden, Invalid, MissingAsset, NotFound},
    Result, Store, alternates, assets, card_order, editions, parse, project_media, recording,
    story_tests,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Admin,
    Editor,
    Reviewer,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Account {
    pub username: String,
    pub display_name: String,
    pub role: Role,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Access {
    Owner,
    Editor,
    Reviewer,
}

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS managed_workspace (
            enabled INTEGER PRIMARY KEY CHECK(enabled = 1)
         );
         CREATE TABLE IF NOT EXISTS project_access (
            project_id TEXT PRIMARY KEY NOT NULL REFERENCES projects(id),
            version INTEGER NOT NULL,
            owner TEXT
         );
         CREATE TABLE IF NOT EXISTS project_members (
            project_id TEXT NOT NULL REFERENCES project_access(project_id),
            username TEXT NOT NULL,
            access TEXT NOT NULL CHECK(access IN ('editor', 'reviewer')),
            PRIMARY KEY (project_id, username)
         ) WITHOUT ROWID;",
    )?;
    Ok(())
}

pub(super) fn create_owner(db: &Connection, actor: &Account, id: &str) -> Result<()> {
    db.execute(
        "INSERT INTO project_access(project_id, version, owner) VALUES (?1, 1, ?2)",
        params![id, actor.username],
    )?;
    Ok(())
}

fn effective(actor: &Account, owner: Option<&str>, grant: Option<&str>) -> Option<Access> {
    if actor.role == Role::Admin {
        return Some(Access::Owner);
    }
    let access = if owner == Some(&actor.username) {
        Access::Owner
    } else {
        match grant {
            Some("editor") => Access::Editor,
            Some("reviewer") => Access::Reviewer,
            _ => return None,
        }
    };
    // An account downgrade also caps pre-existing ownership and editor grants.
    Some(if actor.role == Role::Reviewer {
        Access::Reviewer
    } else {
        access
    })
}

struct Scope {
    archived: bool,
    access: Option<Access>,
}

fn scope(db: &Connection, actor: &Account, id: &str) -> Result<Option<Scope>> {
    let mut query = db.prepare_cached(
        "SELECT p.archived, a.owner, m.access
         FROM projects p LEFT JOIN project_access a ON p.id = a.project_id
         LEFT JOIN project_members m ON m.project_id = p.id AND m.username = ?2
         WHERE p.id = ?1",
    )?;
    Ok(query
        .query_row(params![id, actor.username], |r| {
            Ok(Scope {
                archived: r.get(0)?,
                access: effective(
                    actor,
                    r.get::<_, Option<String>>(1)?.as_deref(),
                    r.get::<_, Option<String>>(2)?.as_deref(),
                ),
            })
        })
        .optional()?)
}

pub(super) fn can_edit_active(db: &Connection, actor: &Account, id: &str) -> Result<bool> {
    Ok(matches!(
        scope(db, actor, id)?,
        Some(Scope {
            access: Some(Access::Owner | Access::Editor),
            archived: false
        })
    ))
}

pub(super) fn can_read_media(db: &Connection, actor: &Account, project_id: &str) -> Result<bool> {
    Ok(matches!(
        scope(db, actor, project_id)?,
        Some(Scope {
            access: Some(Access::Owner),
            ..
        }) | Some(Scope {
            access: Some(Access::Editor),
            archived: false
        })
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Id {
    id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct List {
    #[serde(default)]
    archived: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Member {
    username: String,
    access: Access,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    id: String,
    version: i64,
    // Accept an explicit null, never silently clear a missing property.
    #[serde(deserialize_with = "Option::deserialize")]
    owner: Option<String>,
    members: Vec<Member>,
}

pub(super) fn validate_directory(actor: &Account, accounts: &[Account]) -> Result<()> {
    let mut names = HashSet::new();
    if !accounts.contains(actor) || !accounts.iter().any(|a| a.role == Role::Admin) {
        return Err(Forbidden);
    }
    for user in accounts {
        if !(1..=64).contains(&user.username.len())
            || !user
                .username
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            || user.display_name.trim().is_empty()
            || user.display_name.len() > 128
            || user.display_name.contains(char::is_control)
            || !names.insert(user.username.to_ascii_lowercase())
        {
            return Err(Forbidden);
        }
    }
    Ok(())
}

impl Store {
    fn managed_list(&self, actor: &Account, payload: Value) -> Result<Value> {
        let List { archived } = parse(payload)?;
        if archived && actor.role == Role::Reviewer {
            return Err(Forbidden);
        }
        let mut query = self.0.prepare(
            "SELECT p.id, p.revision, r.title, r.updated_at, a.owner, m.access, substr(r.document,1,8)
             FROM projects p JOIN revisions r USING (id, revision)
             LEFT JOIN project_access a ON p.id = a.project_id
             LEFT JOIN project_members m ON m.project_id = p.id AND m.username = ?2
             WHERE p.archived = ?1 AND (?3 OR a.owner = ?2 OR m.username IS NOT NULL)
             ORDER BY r.updated_at DESC, r.title, p.id",
        )?;
        let mut rows = query.query(params![archived, actor.username, actor.role == Role::Admin])?;
        let mut result = Vec::new();
        while let Some(row) = rows.next()? {
            let Some(access) = effective(
                actor,
                row.get::<_, Option<String>>(4)?.as_deref(),
                row.get::<_, Option<String>>(5)?.as_deref(),
            ) else {
                continue;
            };
            if !archived || access == Access::Owner {
                let mut info = json!({
                    "id":row.get::<_,String>(0)?,
                    "revision":row.get::<_,i64>(1)?,
                    "title":row.get::<_,String>(2)?,
                    "updatedAt":row.get::<_,i64>(3)?,
                    "access":access,
                });
                if crate::storage::scenes::paged::is_paged(&row.get::<_, Vec<u8>>(6)?) {
                    info["paged"] = json!(true);
                }
                result.push(info);
            }
        }
        Ok(Value::Array(result))
    }

    fn permissions(&self, id: &str, accounts: &[Account]) -> Result<Value> {
        let (version, owner): (i64, Option<String>) = self
            .0
            .query_row(
                "SELECT version, owner FROM project_access WHERE project_id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .unwrap_or((0, None));
        let mut query = self.0.prepare(
            "SELECT username, access FROM project_members WHERE project_id = ?1 ORDER BY username",
        )?;
        let members = query
            .query_map([id], |r| {
                Ok(json!({
                    "username":r.get::<_,String>(0)?, "access":r.get::<_,String>(1)?,
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(json!({"version":version,"owner":owner,"accounts":accounts,"members":members}))
    }

    fn update_permissions(
        &self,
        actor: &Account,
        accounts: &[Account],
        update: Update,
    ) -> Result<Value> {
        let Update {
            id,
            owner,
            version,
            mut members,
        } = update;
        if version < 0 {
            return Err(Invalid("Invalid access version"));
        }
        let current: i64 = self
            .0
            .query_row(
                "SELECT version FROM project_access WHERE project_id = ?1",
                [&id],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(0);
        if version != current {
            return Err(Conflict);
        }
        let directory: HashMap<_, _> = accounts
            .iter()
            .map(|a| (a.username.as_str(), a.role))
            .collect();
        match owner.as_deref() {
            None if actor.role == Role::Admin => {}
            None => return Err(Forbidden),
            Some(name) if matches!(directory.get(name), Some(Role::Admin | Role::Editor)) => {}
            _ => return Err(Invalid("Invalid project owner")),
        }
        let mut unique = HashSet::new();
        for member in &members {
            let name = member.username.as_str();
            if Some(name) == owner.as_deref()
                || !unique.insert(name)
                || !matches!(
                    (directory.get(name), member.access),
                    (Some(Role::Editor), Access::Editor | Access::Reviewer)
                        | (Some(Role::Reviewer), Access::Reviewer)
                )
            {
                return Err(Invalid("Invalid project member or access level"));
            }
        }
        let next = version.checked_add(1).ok_or(crate::Error::Corrupt)?;
        let mut changed = self.0.execute(
            "INSERT INTO project_access(project_id,version,owner) VALUES (?1,?2,?3)
             ON CONFLICT(project_id) DO UPDATE SET version = excluded.version, owner = excluded.owner",
            params![id, next, owner],
        )?;
        changed += self
            .0
            .execute("DELETE FROM project_members WHERE project_id = ?1", [&id])?;
        let mut insert = self.0.prepare_cached(
            "INSERT INTO project_members(project_id,username,access) VALUES (?1,?2,?3)",
        )?;
        for member in &members {
            let grant = match member.access {
                Access::Reviewer => "reviewer",
                Access::Editor => "editor",
                Access::Owner => return Err(Invalid("Owner must be set separately")),
            };
            changed += insert.execute(params![id, member.username, grant])?;
        }
        // Read back every grant before committing. A partial replacement
        // must not acknowledge a revocation that did not take effect.
        let saved = self.permissions(&id, accounts)?;
        members.sort_unstable_by(|a, b| a.username.cmp(&b.username));
        if saved["version"] != next
            || saved["owner"] != json!(owner)
            || saved["members"] != json!(members)
        {
            return Err(crate::Error::Corrupt);
        }
        self.clear_revoked_reservations(&id, accounts, &actor.username)?;
        self.record_non_script_rows(changed);
        Ok(saved)
    }
}

impl Store {
    pub fn is_managed(&self) -> Result<bool> {
        Ok(self
            .0
            .prepare_cached("SELECT 1 FROM managed_workspace")?
            .exists([])?)
    }

    pub(super) fn require_unmanaged(&self) -> Result<()> {
        if self.is_managed()? {
            Err(Forbidden)
        } else {
            Ok(())
        }
    }

    /// The server keeps scene activity in memory. A membership change
    /// invalidates the whole visible set before anyone can read it again.
    pub fn activity_head(
        &self,
        actor: &Account,
        directory: Option<&[Account]>,
        id: &str,
    ) -> Result<(i64, i64)> {
        if actor.role == Role::Reviewer {
            return Err(Forbidden);
        }
        crate::model::valid_id(id)?;
        let tx = self.begin("sceneActivity")?;
        if let Some(accounts) = directory {
            validate_directory(actor, accounts)?;
            if !self.is_managed()?
                || !matches!(
                    scope(&tx, actor, id)?,
                    Some(Scope {
                        archived: false,
                        access: Some(Access::Owner | Access::Editor)
                    })
                )
            {
                return Err(Forbidden);
            }
        } else {
            self.require_unmanaged()?;
        }
        let head = tx
            .query_row(
                "SELECT p.revision, COALESCE(a.version, 0)
             FROM projects p LEFT JOIN project_access a ON a.project_id = p.id
             WHERE p.id = ?1 AND p.archived = 0",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .ok_or(Forbidden)?;
        tx.commit()?;
        Ok(head)
    }

    /// One-way opt-in. Access checks are persisted even for connections that
    /// were opened before the administrator enabled project permissions.
    pub fn enable_project_access(&mut self) -> Result<()> {
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if tx.execute(
            "INSERT OR IGNORE INTO managed_workspace(enabled) VALUES (1)",
            [],
        )? == 1
        {
            project_media::enable(&tx)?;
            tx.execute("UPDATE scene_reservations SET ended=CAST(unixepoch('subsec')*1000 AS INTEGER), reason='revoked'
                WHERE ended IS NULL AND expires>CAST(unixepoch('subsec')*1000 AS INTEGER)",[])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn managed_call(
        &mut self,
        actor: &Account,
        accounts: &[Account],
        action: &str,
        payload: Value,
    ) -> Result<Value> {
        validate_directory(actor, accounts)?;
        let tx = self.begin(action)?;
        if !self.is_managed()? {
            return Err(Forbidden);
        }
        let result = self.authorize(actor, accounts, action, payload)?;
        tx.commit()?;
        Ok(result)
    }

    /// An authenticated server session in a workspace without project grants.
    /// A shared password verifies workspace access but no individual identity.
    pub fn workspace_call(
        &mut self,
        account: Option<&Account>,
        action: &str,
        mut payload: Value,
    ) -> Result<Value> {
        if account.is_some_and(|user| user.role == Role::Reviewer) {
            // Ordinary get can expose old revisions or archived projects.
            match action {
                "get" if payload.is_object() => {
                    let request: Id = parse(payload).map_err(|_| Forbidden)?;
                    return self.review_project(&request.id);
                }
                "list" if payload == json!({}) || payload == json!({"archived":false}) => {}
                "reviewList" | "reviewCreate" | "reviewReply" => {}
                "scriptPage" | "scriptScene" => {
                    let tx = self.begin(action)?;
                    self.require_unmanaged()?;
                    let page = self.read_paged_review(action, payload)?;
                    tx.commit()?;
                    return Ok(page);
                }
                _ => return Err(Forbidden),
            }
        }
        if matches!(action, "reviewCreate" | "reviewReply" | "reviewUpdate") {
            let fields = payload
                .as_object_mut()
                .ok_or(Invalid("Expected a review object"))?;
            if let Some(user) = account {
                fields.insert("author".into(), json!(user.display_name));
                fields.insert("authorId".into(), json!(user.username));
            } else {
                fields.remove("authorId");
            }
        }
        self.unmanaged(
            action,
            payload,
            account.map_or(Caller::Shared, Caller::Named),
        )
    }

    fn authorize(
        &self,
        actor: &Account,
        accounts: &[Account],
        action: &str,
        mut payload: Value,
    ) -> Result<Value> {
        if actor.role == Role::Reviewer
            && !matches!(
                action,
                "list"
                    | "openProject"
                    | "get"
                    | "reviewList"
                    | "reviewCreate"
                    | "reviewReply"
                    | "scriptPage"
                    | "scriptScene"
            )
        {
            return Err(Forbidden);
        }
        match action {
            "list" => return self.managed_list(actor, payload),
            "writingInbox" => return self.writing_inbox(payload, Caller::Managed(actor)),
            "reviewInbox" => return self.review_inbox(payload, Caller::Managed(actor)),
            "putAsset" => {
                let result = self.put_asset(parse(payload)?)?;
                let hash = result["hash"].as_str().ok_or(MissingAsset)?;
                project_media::uploaded(&self.0, &actor.username, hash)?;
                return Ok(result);
            }
            "getAsset" => {
                let request: assets::Download = parse(payload)?;
                if !project_media::allowed(&self.0, actor, &request.hash)? {
                    return Err(MissingAsset);
                }
                return self.get_asset(request);
            }
            "import" | "articyRead" | "inspectFdx" | "sheetRead" | "sheetBuild" | "twineRead"
            | "twineBuild" => {
                return self.dispatch(action, payload, Caller::Managed(actor));
            }
            action if crate::project_templates::library::personal(action) => {
                return self.dispatch(action, payload, Caller::Managed(actor));
            }
            _ => {}
        }

        // Never authorize one ID and dispatch another. The work commands take
        // their identity from the project, all references use the outer ID.
        let work = match action {
            "createPagedScript" => true,
            "save" | "validate" | "analyze" | "play" | "export" | "translations" | "worldCsv"
            | "assetLinks" | "mergePreview" | "mergeApply" | "lineReport" | "paginate"
            | "screenplayPdf" | "sceneTiming" | "subtitles" | "tableRead" | "chronology"
            | "eventShift" | "eventReview" | "eventCsv" | "relationshipPaths" | "arcPaths"
            | "arcReview" | "choicePaths" | "sceneLeadIns" | "scriptPath" | "planPath"
            | "continuity" | "beatCoverage" | "storyPacing" | "pacingCsv" | "knowledge"
            | "knowledgeAt" | "worldContinuity" | "worldContinuityAt" | "runtimeBuild"
            | "runtimePlay" | "breakdownCheck" | "breakdownSuggest" | "breakdownReport"
            | "storyboardReport" | "localizationCheck" | "xliffExport" | "xliffPreview" => true,
            "get"
            | "scriptPage"
            | "scriptScene"
            | "scriptSceneChanges"
            | "scriptTiming"
            | "scriptSubtitles"
            | "scriptDialogue"
            | "scriptStoryboard"
            | "saveScriptTiming"
            | "saveScenes"
            | "restoreScriptRevision"
            | "restoreScriptText"
            | "saveParagraph"
            | "saveScriptTranslations"
            | "scriptCast"
            | "scriptCharacters"
            | "scriptAppearances"
            | "saveScriptCharacter"
            | "saveScriptAsset"
            | "addScriptAssets"
            | "removeScriptAsset"
            | "saveScriptLinks"
            | "scriptCharacterArcs"
            | "saveScriptArc"
            | "scriptRelationships"
            | "saveScriptRelationship"
            | "scriptStorylines"
            | "saveScriptStoryline"
            | "scriptCopyInfo"
            | "expandScript"
            | "compactScript"
            | "copyScript"
            | "prepareScriptEdit"
            | "saveScriptScene"
            | "checkScriptSceneSave"
            | "placeScriptScene"
            | "saveScriptChoice"
            | "scriptCutImpact"
            | "scriptChoiceContext"
            | "scriptMap"
            | "scriptMapScope"
            | "scriptPlay"
            | "openProject"
            | "openAssignment"
            | "openSceneReview"
            | "history"
            | "checkpointCreate"
            | "templateExtract"
            | "atlasHandoff"
            | "viewList"
            | "viewSave"
            | "viewDelete"
            | "sceneBrief"
            | "sceneReservation"
            | "updateSceneReservation"
            | "assignmentHistory"
            | "sceneReviewQueue"
            | "sceneReviewHistory"
            | "sceneReviewApply"
            | "sceneAssignments"
            | "planDeadlines"
            | "assignScenes"
            | "writingStats"
            | "targetList"
            | "targetSave"
            | "targetDelete"
            | "castViewList"
            | "castViewSave"
            | "castViewDelete"
            | "collectionList"
            | "collectionRead"
            | "collectionSave"
            | "collectionDelete"
            | "collectionPreview"
            | "bookmarkList"
            | "bookmarkSave"
            | "referenceRead"
            | "referenceVersions"
            | "responseBuild"
            | "responseRehearse"
            | "responseTrace"
            | "responseCapture"
            | "wordExport"
            | "wordPreview"
            | "wordApply"
            | "wordNotesPreview"
            | "wordNotesImport"
            | "workbookExport"
            | "castSheetExport"
            | "castSheetPreview"
            | "castSheetApply"
            | "workbookPreview"
            | "workbookApply"
            | "gridPastePreview"
            | "gridPasteApply"
            | "draftReviewList"
            | "draftReviewGet"
            | "draftReviewSave"
            | "draftReviewDelete"
            | "draftSource"
            | "draftPreview"
            | "draftApply"
            | "pastePreview"
            | "pasteApply"
            | "castCopySource"
            | "castCopyPreview"
            | "castCopyApply"
            | "worldCopySource"
            | "worldCopyPreview"
            | "worldCopyApply"
            | "castMergePreview"
            | "castMergeApply"
            | "castNameScan"
            | "castNamePreview"
            | "castNameApply"
            | "dialoguePassPreview"
            | "dialoguePassApply"
            | "dialoguePatterns"
            | "beatSequencePreview"
            | "beatSequenceApply"
            | "sceneInsertPreview"
            | "sceneInsertImpact"
            | "sceneInsertApply"
            | "sceneSplitPreview"
            | "rangePreview"
            | "rangeApply"
            | "passageExport"
            | "dialogueCheckpoint"
            | "dialogueWorkload"
            | "workloadWorkbook"
            | "scriptTransfer"
            | "scriptReferencePage"
            | "scriptMediaPage"
            | "scriptAssets"
            | "scriptAsset"
            | "scriptLinkPage"
            | "scriptRevisionPage"
            | "scriptRevisionScene"
            | "scriptLineSnapshot"
            | "lineHistory"
            | "breakdownChanges"
            | "runtimeUpdate"
            | "projectSearch"
            | "mergeWording"
            | "projectReplace"
            | "scriptFind"
            | "previewScriptReplace"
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
            | "previewScriptDialogue"
            | "previewScriptApproval"
            | "scriptLineFields"
            | "scriptGlossary"
            | "previewScriptPaste"
            | "scriptWorld"
            | "scriptResponses"
            | "scriptXliffScope"
            | "scriptXliffExport"
            | "scriptInsertPreview"
            | "scriptSplitPreview"
            | "scriptLeadIns"
            | "scriptLeadCues"
            | "scriptRoutePreview"
            | "scriptRouteImpact"
            | "scriptRoutePlay"
            | "scriptXliffPreview"
            | "scriptTranslationCsvPreview"
            | "scriptTranslationCheck"
            | "scriptTranslationMemory"
            | "scriptRuntimeBuild"
            | "scriptRuntimePlay"
            | "scriptWorldCsv"
            | "scriptWorldMentions"
            | "scriptEventCheck"
            | "scriptBreakdown"
            | "scriptContinuityCheck"
            | "scriptContinuityLines"
            | "scriptCards"
            | "scriptStructureSearch"
            | "scriptSetup"
            | "scriptPresenceCatalog"
            | "scriptProof"
            | "scriptProofPdf"
            | "scriptReadingCopy"
            | "scriptTableRead"
            | "scriptCastTable"
            | "scriptCopyTarget"
            | "scriptCastCounts"
            | "scriptActorBrief"
            | "castWords"
            | "previewScriptMerge"
            | "scriptNameScan"
            | "previewScriptName"
            | "scriptMergeLines"
            | "restoreText"
            | "restore"
            | "archive"
            | "unarchive"
            | "reviewCreate"
            | "reviewReply"
            | "reviewUpdate"
            | "reviewList"
            | "reviewBatchPreview"
            | "projectAccess"
            | "updateProjectAccess" => false,
            action if recording::handles(action) || editions::handles(action) => false,
            action if story_tests::handles(action) => false,
            action if crate::runtime::responses::tests::handles(action) => false,
            action if crate::sides::handles(action) => false,
            action if card_order::handles(action) => false,
            action if alternates::handles(action) => false,
            action if crate::cuts::handles(action) => false,
            _ => return Err(Forbidden),
        };
        let reference = if work { &payload["project"] } else { &payload };
        let id = reference["id"]
            .as_str()
            .ok_or(Invalid("Missing project ID"))?;
        let Some(Scope { archived, access }) = scope(&self.0, actor, id)? else {
            if work
                && !matches!(
                    action,
                    "mergePreview"
                        | "mergeApply"
                        | "lineReport"
                        | "paginate"
                        | "screenplayPdf"
                        | "sceneTiming"
                        | "subtitles"
                        | "tableRead"
                        | "chronology"
                        | "relationshipPaths"
                        | "arcPaths"
                        | "arcReview"
                        | "choicePaths"
                        | "sceneLeadIns"
                        | "scriptPath"
                        | "planPath"
                        | "beatCoverage"
                        | "storyPacing"
                        | "pacingCsv"
                        | "continuity"
                        | "knowledge"
                        | "knowledgeAt"
                        | "worldContinuity"
                        | "worldContinuityAt"
                        | "breakdownCheck"
                        | "breakdownSuggest"
                        | "breakdownReport"
                        | "storyboardReport"
                        | "localizationCheck"
                        | "xliffExport"
                        | "xliffPreview"
                        | "eventShift"
                        | "eventReview"
                        | "eventCsv"
                        | "runtimeBuild"
                        | "runtimePlay"
                )
                && reference["revision"].as_i64() == Some(0)
            {
                return self.dispatch(action, payload, Caller::Managed(actor));
            }
            return Err(if actor.role == Role::Admin {
                NotFound
            } else {
                Forbidden
            });
        };
        let access = access.ok_or(Forbidden)?;
        if archived
            && (access != Access::Owner
                || !matches!(
                    action,
                    "unarchive" | "projectAccess" | "updateProjectAccess" | "history" | "get"
                ))
        {
            return Err(Forbidden);
        }
        match action {
            "sceneReservation" | "updateSceneReservation" if access != Access::Reviewer => {
                return self.reservation(action, payload, actor, access == Access::Owner);
            }
            "openSceneReview" if access != Access::Reviewer => {
                return self.open_scene_review(payload, access);
            }
            "openAssignment" if access != Access::Reviewer => {
                return self.open_assignment(payload, access);
            }
            "openProject" => {
                let request: Id = parse(payload)?;
                let project = self.active_snapshot(&request.id, access == Access::Reviewer)?;
                return Ok(json!({"project":project,"access":access}));
            }
            "projectAccess" if access == Access::Owner => {
                let request: Id = parse(payload)?;
                return self.permissions(&request.id, accounts);
            }
            "updateProjectAccess" if access == Access::Owner => {
                return self.update_permissions(actor, accounts, parse(payload)?);
            }
            "reviewBatchPreview" if access != Access::Reviewer => {}
            "reviewList" => {
                let mut result = self.review_list(parse(payload)?)?;
                result["access"] = json!(access);
                return Ok(result);
            }
            "reviewCreate" | "reviewReply" | "reviewUpdate"
                if action != "reviewUpdate" || access != Access::Reviewer =>
            {
                payload["author"] = json!(actor.display_name);
                payload["authorId"] = json!(actor.username);
            }
            "scriptPage" | "scriptScene" if access == Access::Reviewer => {
                return self.read_paged_review(action, payload);
            }
            "get" if access == Access::Reviewer => {
                if payload.as_object().is_none_or(|fields| fields.len() != 1) {
                    return Err(Forbidden);
                }
                return Ok(json!(self.active_snapshot(id, true)?));
            }
            "get"
            | "scriptPage"
            | "scriptScene"
            | "scriptSceneChanges"
            | "scriptTiming"
            | "scriptSubtitles"
            | "scriptDialogue"
            | "scriptStoryboard"
            | "saveScriptTiming"
            | "saveScenes"
            | "restoreScriptRevision"
            | "restoreScriptText"
            | "saveParagraph"
            | "saveScriptTranslations"
            | "scriptCast"
            | "scriptCharacters"
            | "scriptAppearances"
            | "saveScriptCharacter"
            | "saveScriptAsset"
            | "addScriptAssets"
            | "removeScriptAsset"
            | "saveScriptLinks"
            | "scriptCharacterArcs"
            | "saveScriptArc"
            | "scriptRelationships"
            | "saveScriptRelationship"
            | "scriptStorylines"
            | "saveScriptStoryline"
            | "scriptCopyInfo"
            | "expandScript"
            | "compactScript"
            | "copyScript"
            | "prepareScriptEdit"
            | "saveScriptScene"
            | "checkScriptSceneSave"
            | "placeScriptScene"
            | "scriptCutImpact"
            | "scriptChoiceContext"
            | "scriptMap"
            | "scriptMapScope"
            | "scriptPlay"
            | "saveScriptChoice"
            | "restore"
            | "history"
            | "checkpointCreate"
            | "scriptTransfer"
            | "scriptReferencePage"
            | "scriptMediaPage"
            | "scriptAssets"
            | "scriptAsset"
            | "scriptLinkPage"
            | "scriptRevisionPage"
            | "scriptRevisionScene"
            | "scriptLineSnapshot"
            | "lineHistory"
            | "restoreText"
            | "breakdownChanges"
            | "runtimeUpdate"
                if access != Access::Reviewer => {}
            "collectionList" | "collectionRead" | "collectionSave" | "collectionDelete"
            | "collectionPreview"
                if access != Access::Reviewer => {}
            "viewList"
            | "viewSave"
            | "viewDelete"
            | "projectSearch"
            | "projectReplace"
            | "scriptFind"
            | "previewScriptReplace"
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
            | "previewScriptDialogue"
            | "previewScriptApproval"
            | "scriptLineFields"
            | "scriptGlossary"
            | "previewScriptPaste"
            | "scriptWorld"
            | "scriptResponses"
            | "scriptXliffScope"
            | "scriptXliffExport"
            | "scriptInsertPreview"
            | "scriptSplitPreview"
            | "scriptLeadIns"
            | "scriptLeadCues"
            | "scriptRoutePreview"
            | "scriptRouteImpact"
            | "scriptRoutePlay"
            | "scriptXliffPreview"
            | "scriptTranslationCsvPreview"
            | "scriptTranslationCheck"
            | "scriptTranslationMemory"
            | "scriptRuntimeBuild"
            | "scriptRuntimePlay"
            | "scriptWorldCsv"
            | "scriptWorldMentions"
            | "scriptEventCheck"
            | "scriptBreakdown"
            | "scriptContinuityCheck"
            | "scriptContinuityLines"
            | "scriptCards"
            | "scriptStructureSearch"
            | "scriptSetup"
            | "scriptPresenceCatalog"
            | "scriptProof"
            | "scriptProofPdf"
            | "scriptReadingCopy"
            | "scriptTableRead"
            | "scriptCastTable"
            | "scriptCopyTarget"
            | "scriptCastCounts"
            | "scriptActorBrief"
            | "castWords"
            | "previewScriptMerge"
            | "scriptNameScan"
            | "previewScriptName"
            | "scriptMergeLines"
                if access != Access::Reviewer => {}
            "castViewList" | "castViewSave" | "castViewDelete" if access != Access::Reviewer => {}
            "mergeWording" if access != Access::Reviewer => {}
            "sceneReviewQueue" | "sceneReviewHistory" | "sceneReviewApply"
                if access != Access::Reviewer => {}
            "sceneBrief" | "assignmentHistory" | "sceneAssignments" | "planDeadlines"
            | "assignScenes"
                if access != Access::Reviewer => {}
            "writingStats" | "targetList" | "targetSave" | "targetDelete"
                if access != Access::Reviewer => {}
            "bookmarkList" | "bookmarkSave" if access != Access::Reviewer => {}
            "templateExtract" | "atlasHandoff" if access != Access::Reviewer => {}
            "referenceRead" | "referenceVersions" if access != Access::Reviewer => {}
            "responseBuild" | "responseRehearse" | "responseTrace" | "responseCapture"
                if access != Access::Reviewer => {}
            "wordExport" | "wordPreview" | "wordApply" | "wordNotesPreview" | "wordNotesImport"
            | "workbookExport" | "workbookPreview" | "workbookApply"
                if access != Access::Reviewer => {}
            "pastePreview" | "pasteApply" if access != Access::Reviewer => {}
            "gridPastePreview" | "gridPasteApply" if access != Access::Reviewer => {}
            "draftReviewList" | "draftReviewGet" | "draftReviewSave" | "draftReviewDelete"
            | "draftSource" | "draftPreview" | "draftApply"
                if access != Access::Reviewer => {}
            "castSheetExport" | "castSheetPreview" | "castSheetApply"
                if access != Access::Reviewer => {}
            "castCopySource" | "worldCopySource" if access != Access::Reviewer => {}
            "castCopyPreview" | "castCopyApply" | "worldCopyPreview" | "worldCopyApply"
                if access != Access::Reviewer =>
            {
                let source = payload["sourceId"]
                    .as_str()
                    .ok_or(Invalid("Missing source project ID"))?;
                if !matches!(
                    scope(&self.0, actor, source)?,
                    Some(Scope {
                        archived: false,
                        access: Some(Access::Editor | Access::Owner)
                    })
                ) {
                    return Err(Forbidden);
                }
            }
            "castMergePreview" | "castMergeApply" if access != Access::Reviewer => {}
            "castNameScan" | "castNamePreview" | "castNameApply" if access != Access::Reviewer => {}
            "dialoguePassPreview" | "dialoguePassApply" | "dialoguePatterns"
                if access != Access::Reviewer => {}
            "beatSequencePreview" | "beatSequenceApply" if access != Access::Reviewer => {}
            "sceneInsertPreview" | "sceneInsertImpact" | "sceneInsertApply"
                if access != Access::Reviewer => {}
            "rangePreview" | "rangeApply" | "passageExport" | "sceneSplitPreview"
                if access != Access::Reviewer => {}
            "dialogueCheckpoint" | "dialogueWorkload" | "workloadWorkbook"
                if access != Access::Reviewer => {}
            action if story_tests::handles(action) && access != Access::Reviewer => {}
            action
                if crate::runtime::responses::tests::handles(action)
                    && access != Access::Reviewer => {}
            action if crate::sides::handles(action) && access != Access::Reviewer => {}
            action if card_order::handles(action) && access != Access::Reviewer => {}
            action if alternates::handles(action) && access != Access::Reviewer => {}
            action if crate::cuts::handles(action) && access != Access::Reviewer => {}
            action
                if (recording::handles(action) || editions::handles(action))
                    && access != Access::Reviewer => {}
            "archive" | "unarchive" if access == Access::Owner => {}
            _ if work && access != Access::Reviewer => {}
            _ => return Err(Forbidden),
        }
        self.dispatch(action, payload, Caller::Managed(actor))
    }
}
