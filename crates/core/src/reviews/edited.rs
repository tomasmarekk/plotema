//! Compare current writing with the same baseline used in the review panel.
//! Deleted sources belong to the Removed filter. Moving alone is not an edit.
use super::{CorruptReview, Kind, Result, ReviewRoute, Status, Store, Thread, suggestion};
use std::collections::{BTreeMap, HashMap, HashSet};

pub(super) fn threads(
    store: &Store,
    id: &str,
    revision: i64,
    routes: &HashMap<i64, ReviewRoute>,
) -> Result<HashSet<i64>> {
    // All headers together are bounded by the review budget. No event
    // histories or copies of the live paragraphs are needed.
    let mut groups = BTreeMap::new();
    let mut stmt = store
        .0
        .prepare("SELECT thread_id, header FROM review_threads WHERE project_id=?1")?;
    let mut rows = stmt.query([id])?;
    while let Some(row) = rows.next()? {
        let key = row.get::<_, i64>(0)?;
        let route = routes.get(&key).ok_or(CorruptReview)?;
        if route.removed {
            continue;
        }
        let thread: Thread =
            serde_json::from_str(row.get_ref(1)?.as_str().map_err(|_| CorruptReview)?)
                .map_err(|_| CorruptReview)?;
        if thread.id != key {
            return Err(CorruptReview);
        }
        groups
            .entry(route.position.ok_or(CorruptReview)?)
            .or_insert_with(Vec::new)
            .push(thread);
    }
    let mut result = HashSet::new();
    store.visit_review_scenes(
        id,
        revision,
        groups.keys().copied(),
        |position, scene, project| {
            let threads = groups.get(&position).ok_or(CorruptReview)?;
            let blocks: HashMap<_, _> = scene.blocks.iter().map(|b| (b.id.as_str(), b)).collect();
            let choices: HashMap<_, _> = scene.choices.iter().map(|c| (c.id.as_str(), c)).collect();
            let mut batches = HashMap::new();
            for thread in threads {
                if routes[&thread.id].scene_id != scene.id {
                    return Err(CorruptReview);
                }
                if let Some(s) = &thread.suggestion
                    && let Status::Accepted { revision } = s.status
                {
                    batches
                        .entry((revision, thread.anchor.input.target_id.as_str()))
                        .or_insert_with(Vec::new)
                        .push(thread);
                }
            }
            let mut expected = HashMap::new();
            for (key, batch) in batches {
                expected.insert(key, suggestion::accepted_text(&batch)?);
            }
            for thread in threads {
                let a = &thread.anchor;
                let key = a.input.target_id.as_str();
                let text = match thread.suggestion.as_ref().map(|s| &s.status) {
                    Some(Status::Accepted { revision }) => &expected[&(*revision, key)],
                    _ => &a.text,
                };
                let changed = match a.input.kind {
                    Kind::Scene => *text != scene.title,
                    Kind::Block => blocks.get(key).is_some_and(|b| {
                        if *text != b.text {
                            return true;
                        }
                        if let Some(speaker) = &a.speaker_id {
                            return speaker != &b.speaker || a.block_kind != Some(b.kind);
                        }
                        let name = project
                            .characters
                            .iter()
                            .find(|c| c.id == b.speaker)
                            .map_or("", |c| c.name.as_str());
                        name != a.speaker
                    }),
                    Kind::Choice => choices.get(key).is_some_and(|c| {
                        *text != c.label || a.destination.as_ref().is_some_and(|d| d != &c.target)
                    }),
                };
                if changed {
                    result.insert(thread.id);
                }
            }
            Ok(())
        },
    )?;
    Ok(result)
}
