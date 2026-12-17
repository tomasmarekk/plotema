//! Editor-reviewed path plans. The client never supplies the path, the
//! coverage data or the baseline used for a generated story test.
use super::{
    CASES, Case, Entry, author, import::Usage, list, metadata, named, persist, row, run_with,
};
use crate::{
    Caller,
    Error::{Conflict, Corrupt, Invalid},
    Project, Result,
    graph::regression::planner::{self, Focus},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Preview {
    focus: Focus,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Pick {
    index: usize,
    name: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    focus: Focus,
    stamp: String,
    picks: Vec<Pick>,
}

pub(super) fn process(
    db: &Connection,
    project: &Project,
    action: &str,
    payload: Value,
    caller: Caller<'_>,
) -> Result<Value> {
    let mut picks = BTreeMap::new();
    let (focus, expected) = if action == "storyTestPlanSave" {
        let req: Save = named(payload)?;
        if req.picks.is_empty() {
            return Err(Invalid("Select a proposed test"));
        }
        for pick in req.picks {
            let (name, _) = metadata(pick.name, String::new())?;
            if picks.insert(pick.index, name).is_some() {
                return Err(Invalid("Repeated test selection"));
            }
        }
        (req.focus, Some(req.stamp))
    } else {
        (named::<Preview>(payload)?.focus, None)
    };

    let mut usage = Usage::default();
    let mut digest = Sha256::new();
    let mut existing = Vec::new();
    digest
        .update(serde_json::to_vec(&(&project.id, project.revision, focus)).map_err(|_| Corrupt)?);
    {
        let mut stmt = db.prepare_cached(&format!("{CASES} ORDER BY test_id"))?;
        let mut cursor = stmt.query([&project.id])?;
        while let Some(record) = cursor.next()? {
            let case = row(record)?;
            usage.include(
                &case.entry,
                record.get_ref(5)?.as_bytes().map_err(|_| Corrupt)?.len(),
            )?;
            digest.update(
                serde_json::to_vec(&(&case.entry.test_id, case.version)).map_err(|_| Corrupt)?,
            );
            existing.push(case.entry.baseline);
        }
    }
    let report = planner::plan(project, focus, &existing.iter().collect::<Vec<_>>())?;
    let mut rows = Vec::new();
    let mut entries = Vec::new();
    for candidate in report.candidates {
        // A placeholder UUID has exactly the size of the assigned UUID.
        // Count the escaped UTF-8 test name separately in the preview.
        let entry = Entry {
            test_id: Uuid::nil().to_string(),
            name: String::new(),
            revision: project.revision,
            baseline: candidate.baseline,
        };
        entry.baseline.validate()?;
        let bytes = serde_json::to_vec(&entry).map_err(|_| Corrupt)?;
        digest.update(&bytes);
        let mut row = json!({"path":entry.baseline.route().path,"hits":candidate.hits, "visits":candidate.visits,
            "status":entry.baseline.status(),"observations":entry.baseline.observations(),"bytes":bytes.len()});
        if !candidate.mismatches.is_empty() {
            row["mismatches"] = json!(candidate.mismatches);
        }
        rows.push(row);
        entries.push(entry);
    }
    let mut preview = json!({"focus":focus,"complete":report.complete,"remaining":usage.remaining(),
        "targets":report.targets,"rows":rows,"existing":existing.len(),"failed":report.failed,"custom":report.custom});
    digest.update(serde_json::to_vec(&preview).map_err(|_| Corrupt)?);
    let stamp = STANDARD.encode(digest.finalize());
    let Some(expected) = expected else {
        preview["stamp"] = json!(stamp);
        return Ok(preview);
    };
    if expected != stamp {
        return Err(Conflict);
    }
    if picks.keys().any(|&i| i >= entries.len()) {
        return Err(Invalid("Unknown planned test"));
    }

    let mut added = Vec::new();
    for (index, mut entry) in entries.into_iter().enumerate() {
        let Some(name) = picks.remove(&index) else {
            continue;
        };
        entry.test_id = Uuid::new_v4().to_string();
        entry.name = name;
        let encoded = serde_json::to_string(&entry).map_err(|_| Corrupt)?;
        usage.include(&entry, encoded.len())?;
        let case = Case {
            entry,
            source_revision: None,
            version: 1,
            author: author(caller),
            notes: String::new(),
        };
        persist(db, &project.id, &case, &encoded)?;
        added.push(case.entry);
    }
    // A replay failure rolls back every insert in the immediate transaction.
    let result = run_with(project, &added, false, focus == Focus::Continuity)?;
    Ok(json!({"tests":list(db,&project.id)?,"run":result}))
}
