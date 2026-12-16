//! Preview and apply both rebuild from versioned workspace records. Never
//! accept a replacement route, an expected outcome, or a scene from the UI.
use super::{
    Conflict, Corrupt, Invalid, Key, Selection, author, check_budget, lookup, named, persist, run,
    select,
};
use crate::{Caller, Project, Result, graph::regression::reconnect::Planner};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::rc::Rc;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Request {
    tests: Vec<Key>,
    #[serde(skip_serializing_if = "Option::is_none")]
    approvals: Option<Vec<String>>,
}

pub(super) fn process(
    store: &crate::Store,
    project: &Project,
    action: &str,
    payload: Value,
    caller: Caller<'_>,
) -> Result<Value> {
    let db = &store.0;
    let Request { tests, approvals } = named(payload)?;
    let apply = action == "storyTestReconnect";
    if apply != approvals.is_some() || approvals.as_ref().is_some_and(|a| a.len() != tests.len()) {
        return Err(Invalid("Review and confirm each changed test"));
    }
    let id = &project.id;
    let mut entries = select(
        db,
        id,
        Selection {
            tests: tests.clone(),
        },
    )?;
    let planner = Planner::new(project);
    let mut remaining =
        100_000usize.saturating_sub(entries.iter().map(|e| e.baseline.route().path.len()).sum());
    let mut edits = Vec::new();
    let mut previous: Option<Rc<Project>> = None;
    for (entry, key) in entries.iter_mut().zip(&tests) {
        let mut proposed = entry.baseline.clone();
        let mut budget = remaining;
        let original = || {
            // Imported tests carry a revision from another workspace.
            if lookup(db, id, key)?.source_revision.is_some() {
                return Ok(None);
            }
            if previous
                .as_ref()
                .is_none_or(|p| p.revision != entry.revision)
            {
                previous = Some(Rc::new(store.snapshot(id, Some(entry.revision), true)?));
            }
            Ok(previous.clone())
        };
        match planner.extend(&mut proposed, &mut budget, original) {
            Ok(links) if proposed.validate().is_ok() => {
                if !links.is_empty() {
                    entry.baseline = proposed;
                    entry.revision = project.revision;
                    remaining = budget;
                }
                edits.push(Some(links));
            }
            // An oversized or inconsistent candidate cannot prevent the
            // writer from inspecting the other tests. Replay the old route.
            _ => edits.push(None),
        }
    }
    let report = run(project, &entries, false)?;
    let results = report["results"].as_array().ok_or(Corrupt)?;
    let mut rows = Vec::new();
    let mut updated = Vec::new();
    for (i, entry) in entries.into_iter().enumerate() {
        let result = &results[i];
        let stamp = if edits[i].as_ref().is_some_and(|links| !links.is_empty())
            && result["passed"] == true
        {
            let bytes = serde_json::to_vec(&(id, &tests[i], &entry)).map_err(|_| Corrupt)?;
            Some(STANDARD.encode(Sha256::digest(bytes)))
        } else {
            None
        };
        if let Some(approvals) = &approvals {
            if stamp.as_ref() != Some(&approvals[i]) {
                return Err(Conflict);
            }
            let mut case = lookup(db, id, &tests[i])?;
            case.entry = entry;
            case.version += 1;
            case.author = author(caller);
            case.source_revision = None;
            let encoded = serde_json::to_string(&case.entry).map_err(|_| Corrupt)?;
            persist(db, id, &case, &encoded)?;
            updated.push(case.summary());
        } else {
            rows.push(
                json!({"testId":entry.test_id,"links":edits[i],"result":result,"stamp":stamp}),
            );
        }
    }
    if apply {
        // Check the final suite once inside the transaction. Recounting all
        // stored test bytes for every row makes large repairs quadratic.
        let (count, steps, observations, bytes): (u32, u32, u32, u32) = db.query_row(
            "SELECT count(*),sum(steps),sum(observations),sum(length(CAST(entry AS BLOB)))
             FROM story_tests WHERE project_id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;
        check_budget(
            count as usize,
            steps as usize,
            observations as usize,
            bytes as usize,
        )?;
        Ok(json!({"tests":updated,"run":report}))
    } else {
        Ok(json!(rows))
    }
}
