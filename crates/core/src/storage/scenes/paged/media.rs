//! A portable script carries the current catalog in first-use order. The
//! header, not a free-standing list from the sender, determines every file.
use super::record;
use crate::{
    Caller, Error,
    Error::Invalid,
    Result, Store,
    assets::{self, Asset},
    model::Project,
    project_media,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, io::BufRead};

pub(super) const FORMAT: &str = "plotema-script-media/1";
pub(super) const LIMIT: usize = 128 * 1024 * 1024;

#[derive(Serialize)]
pub(super) struct Summary {
    files: usize,
    bytes: usize,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct File {
    hash: String,
    mime: String,
    base64: String,
}

// IDs, names and descriptions remain independent, even when two catalog
// entries refer to the same bytes. No other workspace files travel with them.
pub(super) fn files(project: &Project) -> Result<Vec<&Asset>> {
    let mut seen = HashMap::new();
    let mut unique = Vec::new();
    for asset in project.assets.as_deref().unwrap_or_default() {
        asset.validate()?;
        let spec = (asset.mime.as_str(), asset.bytes);
        match seen.insert(asset.hash.as_str(), spec) {
            Some(other) if other != spec => return Err(Invalid("Inconsistent media metadata")),
            None => unique.push(asset),
            _ => {}
        }
    }
    Ok(unique)
}

pub(super) fn encode(store: &Store, asset: &Asset) -> Result<Vec<u8>> {
    let (mime, data) = store.verified_media(&asset.hash)?;
    if mime != asset.mime || data.len() != asset.bytes {
        return Err(Error::CorruptMedia);
    }
    serde_json::to_vec(&File {
        hash: asset.hash.clone(),
        mime,
        base64: STANDARD.encode(data),
    })
    .map_err(|_| Error::CorruptMedia)
}

// Preview drops each validated file immediately. Publication repeats the
// checks and inserts it inside the same transaction as the first revision.
pub(super) fn read(
    input: &mut impl BufRead,
    project: &Project,
    destination: Option<(&Store, Caller<'_>)>,
) -> Result<Summary> {
    let files = files(project)?;
    let mut summary = Summary {
        files: files.len(),
        bytes: 0,
    };
    for asset in files {
        summary.bytes += asset.bytes;
        if summary.bytes > LIMIT {
            return Err(Invalid("Bundled media exceeds 128 MiB"));
        }
        let length = asset.bytes.div_ceil(3) * 4;
        let file: File = record(input, length + 256)?;
        if file.hash != asset.hash || file.mime != asset.mime || file.base64.len() != length {
            return Err(Invalid("Media does not match the catalog"));
        }
        let invalid = || Invalid("Invalid bundled media");
        let bytes = STANDARD.decode(file.base64).map_err(|_| invalid())?;
        if bytes.len() != asset.bytes {
            return Err(invalid());
        }
        assets::verify_bytes(&asset.hash, &asset.mime, &bytes).map_err(|_| invalid())?;
        if let Some((store, caller)) = destination {
            store.import_media(asset, &bytes)?;
            if let Caller::Managed(account) = caller {
                project_media::uploaded(&store.0, &account.username, &asset.hash)?;
            }
        }
    }
    Ok(summary)
}
