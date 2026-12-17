//! A library copy starts a new revision history from the current script.
//! The source project, reviews, assignments and membership never move.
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
use rusqlite::{Connection, params};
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

fn summary(project: &Project, paged: bool) -> Value {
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

    // The title in the preview is empty. Its escaped UTF-8 payload will be
    // added to both byte counts by the client and recomputed on submission.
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
            } => {
                let mut query = db.prepare_cached(LOOKUP)?;
                let mut rows = Vec::with_capacity(manifest.count);
                for key in manifest.keys() {
                    let bytes =
                        read_scene(&mut query, &source, key, paged::SCENE)?.ok_or(Corrupt)?;
                    rows.push(serde_json::from_slice(&bytes).map_err(|_| Corrupt)?);
                }
                rows
            }
        };
        self.target.validate()?;
        self.target.revision = 0;
        self.target.updated_at = 0;
        Ok(self.target)
    }
}

impl Store {
    pub(crate) fn script_copy_info(&self, payload: Value) -> Result<Value> {
        let Preview {
            id,
            revision,
            background,
        } = parse(payload)?;
        match self.plan_copy(&id, revision, background)? {
            Some(plan) => plan.preview(),
            None => Ok(json!({"pending":true})),
        }
    }

    fn plan_copy(&self, id: &str, revision: i64, background: bool) -> Result<Option<Plan>> {
        valid_id(id)?;
        let head = self
            .load_head(id, revision, Commit::Save)?
            .ok_or(NotFound)?;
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
            project.id = Uuid::new_v4().to_string();
            project.title.clear();
            project.revision = 0;
            self.advance(&mut project)?;
            return Ok(Some(Plan::regular(project)?));
        };
        target.id = Uuid::new_v4().to_string();
        target.title.clear();
        target.revision = 0;
        self.advance(&mut target)?;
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
        let mut plan = self.plan_copy(&id, revision, false)?.ok_or(Corrupt)?;
        plan.target.title = title;
        if self.load_head(&plan.target.id, 0, Commit::Save)?.is_some() {
            return Err(Conflict);
        }
        if !paged {
            let project = plan.into_regular(&self.0)?;
            let saved = self.persist(project, Commit::Save, caller, None)?;
            return Ok(summary(&saved, false));
        }
        self.store_paged(plan, caller)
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
        self.store_paged(Plan::regular(project)?, caller)
    }

    fn store_paged(&self, plan: Plan, caller: Caller<'_>) -> Result<Value> {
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
                // The full editor has a stricter project, source and count budget.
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
                self.record_revision(&project, None, Commit::Save, caller, &blob)?;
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
