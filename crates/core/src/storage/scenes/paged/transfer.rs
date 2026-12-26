//! Revision-bound editable downloads over the authenticated command channel.
//! The client publishes the file only after every page has arrived.
use super::super::read_scene;
use super::{FORMAT, Header, LOOKUP, METADATA, Manifest, SCENE, is_paged, media};
use crate::{
    Caller,
    Error::{Corrupt, Invalid, MissingAsset, NotFound},
    Result, Store,
    assets::Asset,
    model::{Project, valid_id},
    parse, project_media,
    storage::{Commit, decode},
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    id: String,
    revision: i64,
    #[serde(default)]
    offset: usize,
    #[serde(default)]
    summary: bool,
    #[serde(default)]
    include_media: bool,
}

const PAGE_BYTES: usize = 2 * 1024 * 1024;
const PAGE_ROWS: usize = 256;

pub(super) fn header(project: Project, scene_count: usize, paged: bool) -> Result<Vec<u8>> {
    encode_header(project, scene_count, paged, FORMAT)
}

pub(super) fn header_with_media(
    project: Project,
    scene_count: usize,
    paged: bool,
) -> Result<Vec<u8>> {
    encode_header(project, scene_count, paged, media::FORMAT)
}

fn encode_header(
    mut project: Project,
    scene_count: usize,
    paged: bool,
    format: &str,
) -> Result<Vec<u8>> {
    project.revision = 0;
    project.updated_at = 0;
    if !paged && project.encoded()?.len() + 12 > METADATA {
        return Err(Invalid("Paged script metadata exceeds 32 MiB"));
    }
    serde_json::to_vec(&Header {
        format: format.to_owned(),
        scene_count,
        project,
    })
    .map_err(|_| Corrupt)
}

// Limit the scene payload independently of the single metadata record.
// Never split a scene, UTF-8 character or JSON escape across calls.
fn append(
    data: &mut Vec<u8>,
    count: usize,
    offset: usize,
    mut read: impl FnMut(usize) -> Result<Vec<u8>>,
) -> Result<usize> {
    if offset >= count {
        return Err(Invalid("Invalid script transfer offset"));
    }
    let start = data.len();
    let mut next = offset;
    while next < count && next - offset < PAGE_ROWS && data.len() - start < PAGE_BYTES {
        let bytes = read(next)?;
        if bytes.len() > SCENE {
            return Err(Invalid("A scene exceeds 4 MiB"));
        }
        data.extend_from_slice(&bytes);
        data.push(b'\n');
        next += 1;
    }
    Ok(next)
}

// Never split a file. A single large file may exceed the target page size,
// but do not append it to another file.
fn append_files(
    store: &Store,
    caller: Caller<'_>,
    data: &mut Vec<u8>,
    files: &[&Asset],
    offset: usize,
) -> Result<usize> {
    let mut next = offset;
    for file in files.iter().skip(offset).take(PAGE_ROWS) {
        if !data.is_empty() && data.len() + file.bytes.div_ceil(3) * 4 > PAGE_BYTES {
            break;
        }
        // The header checks the whole catalog. Later pages recheck only the
        // requested files against the caller's current grants.
        if offset != 0
            && let Caller::Managed(actor) = caller
            && !project_media::allowed(&store.0, actor, &file.hash)?
        {
            return Err(MissingAsset);
        }
        data.extend_from_slice(&media::encode(store, file)?);
        data.push(b'\n');
        next += 1;
    }
    Ok(next)
}

impl Request {
    fn page(
        &self,
        store: &Store,
        caller: Caller<'_>,
        project: Option<Project>,
        scene_count: usize,
        paged: bool,
        read: impl FnMut(usize) -> Result<Vec<u8>>,
    ) -> Result<Value> {
        let offset = self.offset;
        let mut data = Vec::new();
        let mut file_count = 0;
        let mut next = offset;
        if let Some(project) = project {
            if offset == 0 {
                store.require_media(&project, caller)?;
            }
            if self.summary || self.include_media {
                let files = media::files(&project)?;
                file_count = files.len();
                let bytes: u64 = files.iter().map(|file| file.bytes as u64).sum();
                if self.summary {
                    return Ok(json!({
                        "id":self.id,"revision":self.revision,
                        "assets":project.assets.as_ref().map_or(0, Vec::len),
                        "files":file_count,"bytes":bytes,
                    }));
                }
                if bytes > media::LIMIT as u64 {
                    return Err(Invalid("Bundled media exceeds 128 MiB"));
                }
                if offset < file_count {
                    next = append_files(store, caller, &mut data, &files, offset)?;
                }
            }
            if offset == 0 {
                let mut first = if self.include_media {
                    header_with_media(project, scene_count, paged)?
                } else {
                    header(project, scene_count, paged)?
                };
                first.push(b'\n');
                first.extend_from_slice(&data);
                data = first;
            }
        }
        // Offsets always count records after the header. Scene pages start
        // on a separate response so their payload budget stays independent.
        if offset >= file_count {
            next = file_count + append(&mut data, scene_count, offset - file_count, read)?;
        }
        let count = file_count + scene_count;
        let mut page = json!({"id":self.id,"revision":self.revision,"offset":offset,"count":count,"next":next});
        page["text"] = Value::String(String::from_utf8(data).map_err(|_| Corrupt)?);
        Ok(page)
    }
}

impl Store {
    pub(crate) fn script_transfer(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        let request: Request = parse(payload)?;
        if request.summary && (request.include_media || request.offset != 0) {
            return Err(Invalid("Expected a script transfer summary request"));
        }
        let id = &request.id;
        let revision = request.revision;
        valid_id(id)?;
        let head = self
            .load_head(id, revision, Commit::Save)?
            .ok_or(NotFound)?;
        let metadata = request.offset == 0 || request.include_media;
        if is_paged(&head.blob) {
            let manifest = Manifest::open(&self.0, id, &head.blob)?
                .filter(|m| m.paged)
                .ok_or(Corrupt)?;
            if request.offset == 0 && !request.summary {
                // Check even the last translation before releasing the header.
                // Later reads verify their own digest against this immutable revision.
                drop(self.verified_paged(id, revision, &head)?);
            }
            let project = if metadata {
                let (prefix, suffix) = manifest.metadata();
                Some(decode(id, revision, &[prefix, suffix].concat())?)
            } else {
                None
            };
            let mut query = self.0.prepare_cached(LOOKUP)?;
            request.page(self, caller, project, manifest.count, true, |i| {
                let key = manifest.keys().nth(i).ok_or(Corrupt)?;
                read_scene(&mut query, id, key, SCENE)?.ok_or(Corrupt)
            })
        } else {
            let mut project = self.snapshot(id, Some(revision), true)?;
            let scenes = std::mem::take(&mut project.scenes);
            request.page(
                self,
                caller,
                metadata.then_some(project),
                scenes.len(),
                false,
                |i| serde_json::to_vec(&scenes[i]).map_err(|_| Corrupt),
            )
        }
    }
}
