//! Bring recorded behavior into another workspace without accepting the
//! receiving draft's answers. The preview and commit use the same plan.
use super::{
    CASES, Case, Conflict, Corrupt, Invalid, MAX_CASES, MAX_SUITE, Suite, TestScript, author,
    check_budget, check_id, check_suite, list, persist, row,
};
use crate::{Caller, Result, Store, parse};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Preview {
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Apply {
    text: String,
    stamp: String,
    picks: Vec<String>,
    allow_copy: bool,
}

const MALFORMED: &str = "Invalid story test suite";

pub(super) fn decode(text: &str) -> Result<Suite> {
    if text.len() > MAX_SUITE {
        return Err(Invalid("Story test file exceeds 16 MiB"));
    }
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    // Keep the original stream to detect duplicate keys. Require named
    // objects even where serde would accept positional tuples.
    let suite: Suite = serde_json::from_str(text).map_err(|_| Invalid(MALFORMED))?;
    check_id(&mut HashSet::new(), &suite.project_id)?;
    if suite.revision > (1_i64 << 53) - 1 {
        return Err(Invalid(MALFORMED));
    }
    check_suite(&suite)?;
    let wire: Value = serde_json::from_str(text).map_err(|_| Invalid(MALFORMED))?;
    if wire != json!(suite) {
        return Err(Invalid(MALFORMED));
    }
    Ok(suite)
}

fn available_name(name: &str, used: &mut HashSet<String>) -> String {
    let name = name.trim();
    if used.insert(name.to_lowercase()) {
        return name.to_owned();
    }
    for i in 2.. {
        let suffix = format!(" ({i})");
        let base = name.chars().take(120 - suffix.len()).collect::<String>();
        let candidate = format!("{}{suffix}", base.trim_end());
        if used.insert(candidate.to_lowercase()) {
            return candidate;
        }
    }
    unreachable!()
}

fn fingerprint(entry: &super::Entry) -> Result<[u8; 32]> {
    Ok(Sha256::digest(serde_json::to_vec(&entry.baseline).map_err(|_| Corrupt)?).into())
}

#[derive(Default, Clone, Copy)]
pub(super) struct Usage {
    count: usize,
    steps: usize,
    observations: usize,
    bytes: usize,
}
impl Usage {
    pub(super) fn include(&mut self, entry: &super::Entry, bytes: usize) -> Result<()> {
        self.count += 1;
        self.steps += entry.baseline.route().path.len();
        self.observations += entry.baseline.observations();
        self.bytes += bytes;
        check_budget(self.count, self.steps, self.observations, self.bytes)
    }
    pub(super) fn remaining(self) -> Value {
        json!({"count":MAX_CASES-self.count,"steps":100_000-self.steps,
            "observations":1_000_000-self.observations,"bytes":MAX_SUITE-512-self.bytes})
    }
}

pub(super) fn transfer(
    store: &Store,
    id: &str,
    revision: i64,
    paged: bool,
    action: &str,
    payload: Value,
    caller: Caller<'_>,
) -> Result<Value> {
    let db = &store.0;
    let apply = action == "storyTestImport";
    if !payload.is_object() {
        return Err(Invalid(MALFORMED));
    }
    let (text, stamp, mut picks, allow_copy) = if apply {
        let Apply {
            text,
            stamp,
            picks,
            allow_copy,
        } = parse(payload)?;
        let n = picks.len();
        let selection = picks.into_iter().collect::<HashSet<_>>();
        if !(1..=MAX_CASES).contains(&n) || selection.len() != n {
            return Err(Invalid("Choose distinct story tests to import"));
        }
        (text, stamp, selection, allow_copy)
    } else {
        let Preview { text } = parse(payload)?;
        (text, String::new(), HashSet::new(), false)
    };
    let suite = decode(&text)?;
    let foreign = suite.project_id != id;
    if apply && foreign && !allow_copy {
        return Err(Invalid("Confirm import from another project"));
    }
    // Revision alone does not guard concurrent edits to workspace tests.
    let mut digest = Sha256::new();
    digest.update(Sha256::digest(text.as_bytes()));
    digest.update(serde_json::to_vec(&(id, revision)).map_err(|_| Corrupt)?);
    let mut names = HashSet::new();
    let mut existing = HashMap::new();
    let mut usage = Usage::default();
    {
        let mut stmt = db.prepare_cached(&format!("{CASES} ORDER BY test_id"))?;
        let mut cursor = stmt.query([id])?;
        while let Some(record) = cursor.next()? {
            let case = row(record)?;
            let entry = case.entry;
            usage.include(
                &entry,
                record.get_ref(5)?.as_bytes().map_err(|_| Corrupt)?.len(),
            )?;
            digest
                .update(serde_json::to_vec(&(&entry.test_id, case.version)).map_err(|_| Corrupt)?);
            names.insert(entry.name.to_lowercase());
            existing.insert(fingerprint(&entry)?, entry.name);
        }
    }
    let current = STANDARD.encode(digest.finalize());
    if apply && current != stamp {
        return Err(Conflict);
    }
    let script = TestScript::load(store, id, revision, paged, &suite.tests)?;
    let starts = script
        .project
        .scenes
        .iter()
        .map(|s| s.id.as_str())
        .collect::<HashSet<_>>();
    let mut preview = if apply {
        Value::Null
    } else {
        script.replay(&suite.tests, false)?
    };
    let mut rows = vec![];
    let mut pending = vec![];
    let mut imported = vec![];
    let mut seen = HashMap::new();
    for (index, mut entry) in suite.tests.into_iter().enumerate() {
        let fingerprint = fingerprint(&entry)?;
        let key = std::mem::replace(&mut entry.test_id, Uuid::new_v4().to_string());
        let source = std::mem::replace(&mut entry.revision, revision);
        let visits = entry.baseline.scenes();
        let first = visits.first().ok_or(Corrupt)?;
        let disconnected = foreign && !starts.contains(first.as_str());
        let duplicate = existing.get(&fingerprint);
        let repeat = seen.get(&fingerprint).cloned();
        let selectable = !disconnected && duplicate.is_none() && repeat.is_none();
        let name = entry.name.clone();
        if selectable {
            entry.name = available_name(&name, &mut names);
            seen.insert(fingerprint, entry.name.clone());
        }
        let encoded = serde_json::to_string(&entry).map_err(|_| Corrupt)?;
        if !apply {
            rows.push(
                json!({"testId":key,"name":name,"target":entry.name,"revision":source,
                "start":first,"end":visits.last(),"steps":entry.baseline.route().path.len(),
                "observations":entry.baseline.observations(),"bytes":encoded.len(),
                "disconnected":disconnected,"duplicate":duplicate,"repeat":repeat,
                "result":preview["results"][index].take()}),
            );
        } else if picks.remove(&key) {
            if !selectable {
                return Err(Invalid("Unavailable story test"));
            }
            usage.include(&entry, encoded.len())?;
            pending.push((
                Case {
                    entry,
                    source_revision: Some(source),
                    version: 1,
                    author: author(caller),
                    notes: String::new(),
                },
                encoded,
            ));
        }
    }
    if !apply {
        let mut plan = json!({"stamp":current,"sourceId":suite.project_id,"revision":suite.revision,
            "foreign":foreign,"remaining":usage.remaining(),"rows":rows});
        if paged {
            plan["script"] = preview["script"].take();
        }
        return Ok(plan);
    }
    if !picks.is_empty() {
        return Err(Invalid("Unknown imported test"));
    }
    // Replay the selection again inside the write transaction. Changing the
    // expected frames to match a new head requires a later explicit recapture.
    for (case, encoded) in pending {
        store.record_non_script_rows(persist(db, id, &case, &encoded)?);
        imported.push(case.entry);
    }
    let report = script.replay(&imported, false)?;
    Ok(json!({"tests":list(db,id)?,"run":report}))
}
