//! Decode immutable scenes on bounded workers. Only the caller touches
//! the input, applies aggregate limits and emits records in manifest order.
//! Each worker owns at most one scene. An early error drops both ends of
//! every queue before the scope joins the workers.
use super::{Checked, SCENE, without_translations};
use crate::{
    Error::Corrupt,
    Result,
    model::Scene,
    storage::scenes::{Key, Manifest, decode_scene},
};
use std::{sync::mpsc, thread};

struct Record {
    scene: Scene,
    source: usize,
    data: Vec<u8>,
}

impl Record {
    fn verify(key: &Key, compressed: &[u8]) -> Result<Self> {
        let data = decode_scene(compressed, key, SCENE)?;
        let mut scene: Scene = serde_json::from_slice(&data).map_err(|_| Corrupt)?;
        if serde_json::to_vec(&scene).map_err(|_| Corrupt)? != data {
            return Err(Corrupt);
        }
        let source = without_translations(&mut scene).map_err(|_| Corrupt)?;
        Ok(Self {
            scene,
            source,
            data,
        })
    }
}

pub(super) fn read(
    manifest: &Manifest,
    count: usize,
    mut fetch: impl FnMut(&Key) -> Result<Vec<u8>>,
    checked: &mut Checked,
    mut emit: impl FnMut(&[u8]) -> Result<()>,
) -> Result<()> {
    let offset = checked.project.scenes.len();
    // The final worker drain must never wait on a record we did not submit.
    if count > manifest.count.checked_sub(offset).ok_or(Corrupt)? {
        return Err(Corrupt);
    }
    let mut consume = |record: Record| {
        checked
            .push(record.scene, record.data.len(), record.source)
            .map_err(|_| Corrupt)?;
        emit(&record.data)
    };
    let workers = if count < super::PARALLEL_SCENES {
        0
    } else {
        thread::available_parallelism().map_or(0, |n| n.get().saturating_sub(1).min(8))
    };
    thread::scope(|scope| {
        let mut lanes = Vec::new();
        for _ in 0..workers {
            let (input, jobs) = mpsc::sync_channel::<(Key, Vec<u8>)>(1);
            let (output, results) = mpsc::sync_channel(1);
            let worker = thread::Builder::new().spawn_scoped(scope, move || {
                while let Ok((key, bytes)) = jobs.recv() {
                    if output.send(Record::verify(&key, &bytes)).is_err() {
                        break;
                    }
                }
            });
            if worker.is_err() {
                break;
            }
            lanes.push((input, results));
        }

        for (i, key) in manifest.keys().skip(offset).take(count).enumerate() {
            if lanes.is_empty() {
                consume(Record::verify(key, &fetch(key)?)?)?;
                continue;
            }
            let (input, results) = &lanes[i % lanes.len()];
            if i >= lanes.len() {
                consume(results.recv().map_err(|_| Corrupt)??)?;
            }
            let bytes = fetch(key)?;
            input.send((*key, bytes)).map_err(|_| Corrupt)?;
        }
        // The final partial turn starts at the next worker, not always zero.
        for i in count..count + lanes.len() {
            let (_, results) = &lanes[i % lanes.len()];
            consume(results.recv().map_err(|_| Corrupt)??)?;
        }
        Ok(())
    })
}
