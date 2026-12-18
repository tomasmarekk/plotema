//! Promote chosen source recordings into the public project in one revision.
//! Raw production audio and take notes stay in the recording tables.
use super::{audio, load, wave};
use crate::{
    Caller,
    Error::{Invalid, NotFound, RecordingConflict},
    Result, Store,
    model::Kind,
    storage::Commit,
};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub(super) fn apply(
    store: &Store,
    id: &str,
    key: &str,
    version: i64,
    revision: i64,
    (read_ids, fit): (Vec<String>, bool),
    caller: Caller<'_>,
) -> Result<Value> {
    let session = load(&store.0, id, key)?.ok_or(NotFound)?;
    if session.summary.version != version {
        return Err(RecordingConflict);
    }
    if !session.issue.plan.locale.is_empty() {
        return Err(Invalid("Only source audio can be linked to the script"));
    }
    store.edit_recording(
        id,
        revision,
        &session.issue.plan,
        Commit::Recording(session.summary.revision),
        caller,
        |project, positions| {
            let selection = session.selected_audio(store, project, positions, read_ids)?;
            let reads: HashMap<_, _> = session
                .issue
                .plan
                .reads
                .iter()
                .map(|r| (r.read_id.as_str(), r.line_id.as_str()))
                .collect();
            let mut blocks: HashMap<_, _> = project
                .scenes
                .iter_mut()
                .flat_map(|scene| &mut scene.blocks)
                .filter(|b| b.kind == Kind::Dialogue)
                .map(|b| (b.id.clone(), b))
                .collect();
            let mut assigned = HashSet::new();
            let assets = project.assets.get_or_insert_with(Vec::new);
            let mut media: HashMap<_, _> = assets
                .iter()
                .filter(|a| a.mime == "audio/wav")
                .map(|a| (a.hash.clone(), a.id.clone()))
                .collect();

            for (row, take) in selection {
                let line = *reads.get(row.read_id.as_str()).ok_or(NotFound)?;
                if !assigned.insert(line) {
                    return Err(Invalid("Choose only one performance for each line"));
                }
                let block = blocks.get_mut(line).ok_or(NotFound)?;
                if block.speaker != session.issue.speaker || block.text != row.text {
                    return Err(RecordingConflict);
                }
                let data = audio::clean(&store.0, id, key, &take)?;
                let timing = block.timing.get_or_insert_default();
                if fit {
                    let duration = wave::analyze(&data)?.duration_ms;
                    timing.duration_ms = Some(
                        i64::try_from(duration)
                            .map_err(|_| Invalid("Invalid duration"))?
                            .max(100),
                    );
                }
                let asset = store.store_wav(row.filename.clone(), &data)?;
                let audio_id = media.entry(asset.hash.clone()).or_insert_with(|| {
                    let asset_id = asset.id.clone();
                    assets.push(asset);
                    asset_id
                });
                timing.audio_id = Some(audio_id.clone());
                timing.offset_ms = None;
            }
            Ok(())
        },
    )
}
