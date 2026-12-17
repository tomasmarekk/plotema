//! A change to an unchecked point can affect arrival at a later checkpoint.
//! Resolve the actual paths once per editor session. Moving a slider or
//! trying another placement never uploads a script or rewrites a baseline.
use super::{CASES, Corrupt, Result, Store, TestScript, Value, json, parse, regression, row};
use crate::model::valid_id;
use serde::Deserialize;
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    arc_id: String,
}

pub(super) fn load(
    store: &Store,
    id: &str,
    revision: i64,
    paged: bool,
    payload: Value,
) -> Result<Value> {
    let Request { arc_id } = parse(payload)?;
    valid_id(&arc_id)?;
    let mut entries = Vec::new();
    let mut versions = Vec::new();
    {
        let mut statement = store
            .0
            .prepare_cached(&format!("{CASES} ORDER BY rowid DESC"))?;
        let mut cursor = statement.query([id])?;
        while let Some(record) = cursor.next()? {
            let case = row(record)?;
            if case
                .entry
                .baseline
                .checks()
                .iter()
                .any(|check| check.arc_id == arc_id)
            {
                entries.push(case.entry);
                versions.push(case.version);
            }
        }
    }
    if entries.is_empty() {
        return Ok(json!({"revision":revision,"scenes":[],"sites":[],"tests":[]}));
    }
    let script = TestScript::load(store, id, revision, paged, &entries)?;
    let project = &script.project;
    let baselines = entries.iter().map(|e| &e.baseline).collect::<Vec<_>>();
    let visits = regression::visits(project, &baselines)?;
    // Intern scene identities separately from the checkpoint labels. A loop
    // can return to the same scene ten thousand times. Include the unobserved
    // visits too, since a writer might place a new point at any of them.
    let mut scenes = Vec::new();
    let mut indices = HashMap::new();
    let mut sites = Vec::new();
    let mut targets = HashMap::new();
    let mut tests = Vec::with_capacity(entries.len());
    let titles: HashMap<_, _> = project
        .scenes
        .iter()
        .map(|s| (s.id.as_str(), s.title.as_str()))
        .collect();
    for ((entry, version), path) in entries.iter().zip(versions).zip(visits) {
        let watched = entry
            .baseline
            .checks()
            .iter()
            .filter(|c| c.arc_id == arc_id);
        let last = watched.clone().next_back().ok_or(Corrupt)?.step;
        let visits: Vec<_> = path
            .into_iter()
            .take(last + 1)
            .map(|index| {
                let key = project.scenes[index].id.as_str();
                *indices.entry(key).or_insert_with(|| {
                    scenes.push(key);
                    scenes.len() - 1
                })
            })
            .collect();
        let recorded = entry.baseline.scene_ids().collect::<Vec<_>>();
        let mut checks = Vec::new();
        for check in watched {
            let scene = *recorded.get(check.step).ok_or(Corrupt)?;
            let key = (scene, &check.character_id, &check.point_id);
            let site = *targets.entry(key).or_insert_with(|| {
                sites.push(json!({
                    "sceneId":scene, "title":titles.get(scene),
                    "characterId":check.character_id, "pointId":check.point_id
                }));
                sites.len() - 1
            });
            checks.push(
                json!({"step":check.step,"site":site,"arrival":check.arrival,"after":check.after}),
            );
        }
        tests.push(json!({"testId":entry.test_id,"name":entry.name,"version":version,"visits":visits,"checks":checks}));
    }
    Ok(json!({"revision":revision,"scenes":scenes,"sites":sites,"tests":tests}))
}
