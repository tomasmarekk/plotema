//! Revision-bound editable downloads over the authenticated command channel.
//! The client publishes the file only after every page has arrived.
use super::super::read_scene;
use super::{FORMAT, Header, LOOKUP, METADATA, Manifest, SCENE, is_paged};
use crate::{
    Caller,
    Error::{Corrupt, Invalid, NotFound},
    Result, Store,
    model::{Project, valid_id},
    parse,
    storage::{Commit, decode},
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    #[serde(default)]
    offset: usize,
}

pub(super) fn header(mut project: Project, scene_count: usize, paged: bool) -> Result<Vec<u8>> {
    project.revision = 0;
    project.updated_at = 0;
    if !paged && project.encoded()?.len() + 12 > METADATA {
        return Err(Invalid("Paged script metadata exceeds 32 MiB"));
    }
    serde_json::to_vec(&Header {
        format: FORMAT.to_owned(),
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
    while next < count && next - offset < 256 && data.len() - start < 2 * 1024 * 1024 {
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

impl Store {
    pub(crate) fn script_transfer(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        let Request {
            id,
            revision,
            offset,
        } = parse(payload)?;
        valid_id(&id)?;
        let head = self
            .load_head(&id, revision, Commit::Save)?
            .ok_or(NotFound)?;
        let mut data = Vec::new();
        let (count, next) = if is_paged(&head.blob) {
            let manifest = Manifest::open(&self.0, &id, &head.blob)?
                .filter(|m| m.paged)
                .ok_or(Corrupt)?;
            let count = manifest.count;
            if offset == 0 {
                // Check even the last translation before releasing the header.
                // Later reads verify their own digest against this immutable revision.
                drop(self.verified_paged(&id, revision, &head)?);
                let (prefix, suffix) = manifest.metadata();
                let project = decode(&id, revision, &[prefix, suffix].concat())?;
                self.require_media(&project, caller)?;
                data = header(project, count, true)?;
                data.push(b'\n');
            }
            let mut keys = manifest.keys().skip(offset);
            let mut query = self.0.prepare_cached(LOOKUP)?;
            let next = append(&mut data, count, offset, |_| {
                read_scene(&mut query, &id, keys.next().ok_or(Corrupt)?, SCENE)?.ok_or(Corrupt)
            })?;
            (count, next)
        } else {
            let mut project = self.snapshot(&id, Some(revision), true)?;
            let scenes = std::mem::take(&mut project.scenes);
            let count = scenes.len();
            if offset == 0 {
                self.require_media(&project, caller)?;
                data = header(project, count, false)?;
                data.push(b'\n');
            }
            let next = append(&mut data, count, offset, |i| {
                serde_json::to_vec(&scenes[i]).map_err(|_| Corrupt)
            })?;
            (count, next)
        };
        let mut page =
            json!({"id":id,"revision":revision,"offset":offset,"count":count,"next":next});
        page["text"] = Value::String(String::from_utf8(data).map_err(|_| Corrupt)?);
        Ok(page)
    }
}
