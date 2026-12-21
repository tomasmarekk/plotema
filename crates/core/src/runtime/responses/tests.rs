//! Shared dialogue checks are workspace data. Keep the immutable source
//! revision for readable comparisons, but freeze the observed decisions too:
//! future changes to the player must not rewrite the expected outcome.
use super::{Conflict, Invalid, Project, Result, Store, parse, trace};
use crate::{Caller, Error::Corrupt};
use plotema_runtime::{
    MAX_BYTES,
    responses::{
        Trace,
        regression::{Case, FORMAT, MAX_CALLS, MAX_TESTS, Observations, Outcome, Suite},
    },
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;

pub(crate) fn handles(action: &str) -> bool {
    matches!(
        action,
        "responseTestList"
            | "responseTestSave"
            | "responseTestRename"
            | "responseTestRun"
            | "responseTestAccept"
            | "responseTestRead"
            | "responseTestDelete"
            | "responseTestExport"
    )
}

pub(crate) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS response_tests (
        project_id TEXT NOT NULL,
        test_id TEXT NOT NULL,
        version INTEGER NOT NULL CHECK(version>0),
        revision INTEGER NOT NULL,
        name TEXT NOT NULL,
        author TEXT NOT NULL,
        calls INTEGER NOT NULL,
        entry TEXT NOT NULL,
        PRIMARY KEY(project_id,test_id),
        FOREIGN KEY(project_id,revision) REFERENCES revisions(id,revision)
    )",
    )?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Key {
    test_id: String,
    version: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    name: String,
    trace: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Run {
    test: Key,
    step: Option<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rename {
    test: Key,
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Export {
    tests: Vec<Key>,
}

fn name(text: String) -> Result<String> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > 120 || text.chars().any(char::is_control) {
        return Err(Invalid(
            "Expected a single-line test name up to 120 characters",
        ));
    }
    Ok(text.to_owned())
}

fn lookup(db: &Connection, id: &str, key: &Key) -> Result<(Case, String)> {
    let (revision, name, author, calls, entry): (i64, String, String, u32, String) = db.query_row(
        "SELECT revision,name,author,calls,entry FROM response_tests WHERE project_id=?1 AND test_id=?2 AND version=?3",
        params![id, key.test_id, key.version],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
    ).optional()?.ok_or(Conflict)?;
    let case: Case = serde_json::from_str(&entry).map_err(|_| Corrupt)?;
    if case.test_id != key.test_id
        || case.revision != revision
        || case.name != name
        || case.trace.steps.len() != calls as usize
        || case.validate().is_err()
    {
        return Err(Corrupt);
    }
    Ok((case, author))
}

fn write(db: &Connection, id: &str, case: &Case, version: i64, author: &str) -> Result<Value> {
    case.validate()
        .map_err(|_| Invalid("Invalid response test"))?;
    let (count, calls, bytes): (u32, u32, u32) = db.query_row(
        "SELECT COUNT(*),COALESCE(SUM(calls),0),COALESCE(SUM(length(CAST(entry AS BLOB))),0)
         FROM response_tests WHERE project_id=?1 AND test_id<>?2",
        params![id, case.test_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let entry = serde_json::to_string(case).map_err(|_| Corrupt)?;
    let steps = case.trace.steps.len();
    if count as usize >= MAX_TESTS
        || calls as usize + steps > MAX_CALLS
        || bytes as usize + entry.len() > MAX_BYTES - 512
    {
        return Ok(json!({"issue":"rcLimit"}));
    }
    let changed = db.execute(
        "INSERT INTO response_tests(project_id,test_id,version,revision,name,author,calls,entry)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8)
         ON CONFLICT(project_id,test_id) DO UPDATE SET
           version=excluded.version,revision=excluded.revision,name=excluded.name,author=excluded.author,
           calls=excluded.calls,entry=excluded.entry WHERE response_tests.version=excluded.version-1",
        params![id, case.test_id, version, case.revision, case.name, author, steps as u32, entry])?;
    if changed != 1 {
        return Err(Conflict);
    }
    Ok(
        json!({"testId":case.test_id,"name":case.name,"version":version,"revision":case.revision,"author":author,"calls":steps}),
    )
}

fn list(db: &Connection, id: &str) -> Result<Value> {
    let mut q = db.prepare(
        "SELECT test_id,name,revision,author,version,calls FROM response_tests
        WHERE project_id=?1 ORDER BY name COLLATE NOCASE,test_id",
    )?;
    let records = q
        .query_map([id], |r| {
            Ok(json!({
                "testId": r.get::<_,String>(0)?, "name": r.get::<_,String>(1)?,
                "revision": r.get::<_,i64>(2)?, "author": r.get::<_,String>(3)?,
                "version": r.get::<_,i64>(4)?, "calls": r.get::<_,u32>(5)?
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Value::Array(records))
}

fn capture(p: &Project, recording: &Trace) -> Result<std::result::Result<Observations, Value>> {
    match trace::prepare(p, recording)? {
        trace::Prepared::Blocked(issue) => Ok(Err(issue)),
        trace::Prepared::Ready(bank) => match bank.observe(recording) {
            Ok(actual) => Ok(Ok(actual)),
            Err(blocked) => Ok(Err(json!(blocked))),
        },
    }
}

fn assignments(p: &Project, values: &BTreeMap<String, i32>) -> Value {
    Value::Array(
        values
            .iter()
            .map(|(id, value)| {
                let variable = p.variables.iter().flatten().find(|v| &v.id == id);
                json!({"id":id,"name":variable.map(|v| &v.name),"value":value})
            })
            .collect(),
    )
}

fn performance(p: &Project, row: &Outcome) -> Result<Value> {
    let mut lines = Vec::new();
    if !row.response.is_empty() {
        let v = p
            .responses
            .iter()
            .flatten()
            .find(|event| event.id == row.event)
            .and_then(|event| event.variants.iter().find(|v| v.id == row.response))
            .ok_or(Corrupt)?;
        for id in &v.line_ids {
            let block = p
                .scenes
                .iter()
                .flat_map(|s| &s.blocks)
                .find(|b| &b.id == id)
                .ok_or(Corrupt)?;
            let cast = p
                .characters
                .iter()
                .find(|c| c.id == block.speaker)
                .ok_or(Corrupt)?;
            lines.push(json!({"id":id,"speaker":cast.id,"name":cast.name,"text":block.text}));
        }
    }
    Ok(
        json!({"event":row.event,"response":row.response,"lines":lines,"effects":assignments(p,&row.effects)}),
    )
}

fn run(store: &Store, p: &Project, case: &Case, step: Option<usize>) -> Result<Value> {
    let actual = match capture(p, &case.trace)? {
        Ok(result) => result,
        Err(mut blocked) => {
            if let Some(call) = blocked["step"]
                .as_u64()
                .and_then(|i| case.trace.steps.get(i as usize))
            {
                blocked["key"] = json!(&call.key);
            }
            return Ok(blocked);
        }
    };
    if let Some(step) = step {
        let old = trace::snapshot(store, &p.id, Some(case.revision), &case.trace, "")?;
        let row = case
            .expected
            .rows
            .get(step)
            .ok_or(Invalid("Unknown response test step"))?;
        return Ok(
            json!({"before":performance(&old,row)?,"after":performance(p,&actual.rows[step])?}),
        );
    }
    let diff = case.expected.compare(&actual).map_err(|_| Corrupt)?;
    let initial = if diff.initial_changed {
        let old = trace::snapshot(store, &p.id, Some(case.revision), &case.trace, "")?;
        let filtered = |a: &Observations, b: &Observations| {
            a.initial
                .iter()
                .filter(|(id, value)| b.initial.get(*id) != Some(*value))
                .map(|(id, n)| (id.clone(), *n))
                .collect::<BTreeMap<_, _>>()
        };
        json!({"before":assignments(&old,&filtered(&case.expected,&actual)),"after":assignments(p,&filtered(&actual,&case.expected))})
    } else {
        Value::Null
    };
    let mut changes = Vec::with_capacity(diff.changes.len());
    for change in diff.changes {
        let call = &case.trace.steps[change.step];
        let mut value = json!(change);
        value["key"] = json!(call.key);
        value["atMs"] = json!(call.at_ms);
        changes.push(value);
    }
    Ok(json!({"initial":initial,"changes":changes}))
}

impl Store {
    pub(in crate::runtime::responses) fn check_response_revision(
        &self,
        id: &str,
        revision: i64,
    ) -> Result<()> {
        let head: i64 = self
            .0
            .query_row(
                "SELECT revision FROM projects WHERE id=?1 AND archived=0",
                [id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(crate::Error::NotFound)?;
        if head != revision {
            return Err(Conflict);
        }
        Ok(())
    }

    pub(crate) fn response_tests(
        &self,
        action: &str,
        mut payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let fields = payload
            .as_object_mut()
            .ok_or(Invalid("Missing response test request"))?;
        let Some(Value::String(id)) = fields.remove("id") else {
            return Err(Invalid("Missing project ID"));
        };
        let revision = fields
            .remove("revision")
            .and_then(|n| n.as_i64())
            .ok_or(Invalid("Missing project revision"))?;
        let db = &self.0;
        self.check_response_revision(&id, revision)?;
        let author = caller.principal().1;
        let snapshot = |input: &Trace| trace::snapshot(self, &id, Some(revision), input, "");
        match action {
            "responseTestList" if fields.is_empty() => list(db, &id),
            "responseTestSave" => {
                let Save {
                    name: title,
                    trace: input,
                } = parse(payload)?;
                let name = name(title)?;
                if input.len() > trace::INPUT_LIMIT {
                    return Ok(json!({"issue":"rtLimit"}));
                }
                let trace = Trace::from_json(input.as_bytes())
                    .map_err(|_| Invalid("Invalid response test inputs"))?;
                let expected = match capture(&snapshot(&trace)?, &trace)? {
                    Ok(result) => result,
                    Err(issue) => return Ok(issue),
                };
                let case = Case {
                    test_id: Uuid::new_v4().to_string(),
                    name,
                    revision,
                    trace,
                    expected,
                };
                write(db, &id, &case, 1, author)
            }
            "responseTestRun" => {
                let Run { test, step } = parse(payload)?;
                let (case, _) = lookup(db, &id, &test)?;
                run(self, &snapshot(&case.trace)?, &case, step)
            }
            "responseTestRead" => {
                let (case, _) = lookup(db, &id, &parse(payload)?)?;
                let winners: Vec<_> = case
                    .expected
                    .rows
                    .iter()
                    .map(|row| (!row.response.is_empty()).then_some(&row.response))
                    .collect();
                Ok(json!({"trace":case.trace,"winners":winners}))
            }
            "responseTestAccept" => {
                let key: Key = parse(payload)?;
                let (mut case, _) = lookup(db, &id, &key)?;
                case.expected = match capture(&snapshot(&case.trace)?, &case.trace)? {
                    Ok(result) => result,
                    Err(issue) => return Ok(issue),
                };
                case.revision = revision;
                write(db, &id, &case, key.version + 1, author)
            }
            "responseTestRename" => {
                let Rename { test, name: title } = parse(payload)?;
                let (mut case, by) = lookup(db, &id, &test)?;
                case.name = name(title)?;
                write(db, &id, &case, test.version + 1, &by)
            }
            "responseTestDelete" => {
                let key: Key = parse(payload)?;
                let changed = db.execute(
                    "DELETE FROM response_tests WHERE project_id=?1 AND test_id=?2 AND version=?3",
                    params![id, key.test_id, key.version],
                )?;
                if changed != 1 {
                    return Err(Conflict);
                }
                Ok(Value::Null)
            }
            "responseTestExport" => {
                let Export { tests } = parse(payload)?;
                let mut ids = HashSet::new();
                if tests.is_empty()
                    || tests.len() > MAX_TESTS
                    || !tests.iter().all(|key| ids.insert(&key.test_id))
                {
                    return Err(Invalid("Select distinct response tests"));
                }
                let tests = tests
                    .iter()
                    .map(|key| lookup(db, &id, key).map(|(case, _)| case))
                    .collect::<Result<Vec<_>>>()?;
                let content = serde_json::to_string(&Suite {
                    format: FORMAT.into(),
                    project_id: id,
                    tests,
                })
                .map_err(|_| Corrupt)?;
                if content.len() > MAX_BYTES {
                    return Err(Corrupt);
                }
                Ok(json!({"content":content}))
            }
            _ => Err(Invalid("Invalid response test action or payload")),
        }
    }
}
