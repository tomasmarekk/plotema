//! Project-level regression cases. Only explicit captures replace expectations.
//! Both the project head and each edited case must still match the caller's view.
mod arc_visits;
mod echoes;
mod import;
mod planner;
mod reconnect;

use crate::{
    Caller,
    Error::{Conflict, Corrupt, Invalid, NotFound},
    Project, Result, Store,
    graph::regression::{self, Baseline, Route},
    model::check_id,
    parse,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use uuid::Uuid;

const FORMAT: &str = "plotema-tests-1";
const MAX_CASES: usize = 128;
const MAX_SUITE: usize = 16 * 1024 * 1024;

pub(super) fn handles(action: &str) -> bool {
    matches!(
        action,
        "storyTestList"
            | "storyTestCapturePreview"
            | "storyTestArcVisits"
            | "storyTestSave"
            | "storyTestUpdate"
            | "storyTestDelete"
            | "storyTestRun"
            | "storyTestImpact"
            | "storyTestExport"
            | "storyTestImportPreview"
            | "storyTestImport"
            | "storyTestReconnectPreview"
            | "storyTestReconnect"
            | "storyTestSuggest"
            | "storyTestPlan"
            | "storyTestPlanSave"
            | "castPresence"
            | "scriptBeatCoverage"
            | "scriptStoryPath"
            | "scriptComparePaths"
            | "scriptPlanPath"
            | "scriptStoryPacing"
            | "dialogueEchoes"
    )
}

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS story_tests (
            project_id TEXT NOT NULL,
            test_id TEXT NOT NULL,
            revision INTEGER NOT NULL,
            version INTEGER NOT NULL CHECK(version > 0),
            author TEXT NOT NULL,
            notes TEXT NOT NULL,
            entry TEXT NOT NULL,
            steps INTEGER NOT NULL,
            observations INTEGER NOT NULL,
            PRIMARY KEY(project_id,test_id),
            FOREIGN KEY(project_id,revision) REFERENCES revisions(id,revision)
        );
        CREATE TABLE IF NOT EXISTS story_test_sources (
            project_id TEXT NOT NULL,
            test_id TEXT NOT NULL,
            source_revision INTEGER NOT NULL CHECK(source_revision > 0),
            PRIMARY KEY(project_id,test_id),
            FOREIGN KEY(project_id,test_id) REFERENCES story_tests(project_id,test_id) ON DELETE CASCADE
        );",
    )?;
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Suite {
    format: String,
    project_id: String,
    revision: i64,
    tests: Vec<Entry>,
}

// This is the entire public export surface. Workspace notes and account
// identity stay in separate columns and never enter a portable suite.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Entry {
    test_id: String,
    name: String,
    revision: i64,
    baseline: Baseline,
}

struct Case {
    entry: Entry,
    source_revision: Option<i64>,
    version: i64,
    author: String,
    notes: String,
}

impl Case {
    fn summary(&self) -> Value {
        let e = &self.entry;
        let mut summary = json!({
            "testId":e.test_id, "version":self.version, "name":e.name, "notes":self.notes,
            "author":self.author, "revision":e.revision, "route":e.baseline.route(),
            "scenes":e.baseline.scenes(), "status":e.baseline.status()
        });
        if let Some(revision) = self.source_revision {
            summary["sourceRevision"] = json!(revision);
        }
        match e.baseline.checks() {
            [] => {}
            [check] => summary["turn"] = json!(check),
            checks => summary["turns"] = json!(checks),
        }
        summary
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    name: String,
    notes: String,
    route: Route,
    #[serde(skip_serializing_if = "Option::is_none")]
    turn: Option<regression::TurnTarget>,
    #[serde(skip_serializing_if = "Option::is_none")]
    turns: Option<Vec<regression::TurnTarget>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Update {
    test_id: String,
    version: i64,
    name: String,
    notes: String,
    recapture: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Key {
    test_id: String,
    version: i64,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    tests: Vec<Key>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Presence {
    #[serde(skip_serializing_if = "Option::is_none")]
    test: Option<Key>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Comparison {
    tests: [Key; 2],
    side: usize,
    visit: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Pacing {
    storyline_id: String,
    test: Option<Key>,
    positions: Option<Vec<usize>>,
    visit: Option<usize>,
    offset: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Suggest {
    scene_id: Option<String>,
    choice_id: Option<String>,
    stage_id: Option<String>,
}

fn named<T: DeserializeOwned + Serialize>(value: Value) -> Result<T> {
    let parsed = T::deserialize(&value).map_err(|_| Invalid("Malformed story test"))?;
    if json!(parsed) != value {
        return Err(Invalid("Expected named story test fields"));
    }
    Ok(parsed)
}

fn check_name(name: &str) -> Result<()> {
    if name.trim().is_empty() || name.chars().count() > 120 || name.contains(char::is_control) {
        return Err(Invalid("A test name needs 1–120 characters on one line"));
    }
    Ok(())
}

fn metadata(name: String, notes: String) -> Result<(String, String)> {
    let name = name.trim().to_owned();
    check_name(&name)?;
    if notes.chars().count() > 2000
        || notes
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
    {
        return Err(Invalid("Expected test notes up to 2000 characters"));
    }
    Ok((name, notes))
}

fn author(caller: Caller<'_>) -> String {
    match caller {
        Caller::Desktop => "Desktop".into(),
        Caller::Shared => "Shared workspace".into(),
        Caller::Named(account) | Caller::Managed(account) => account.display_name.clone(),
    }
}

fn check_budget(count: usize, steps: usize, observations: usize, bytes: usize) -> Result<()> {
    // Reserve room for the format, project ID, revision and array separators.
    if count > MAX_CASES || steps > 100_000 || observations > 1_000_000 || bytes > MAX_SUITE - 512 {
        return Err(Invalid(
            "Story test suite exceeds its case, step or size limit",
        ));
    }
    Ok(())
}

fn write(store: &Store, id: &str, case: Case) -> Result<Value> {
    let db = &store.0;
    let entry = &case.entry;
    let baseline = &entry.baseline;
    baseline.validate()?;
    let encoded = serde_json::to_string(entry).map_err(|_| Corrupt)?;
    let (n, steps, observed, bytes): (u32, u32, u32, u32) = db.query_row(
        "SELECT count(*), coalesce(sum(steps),0), coalesce(sum(observations),0),
                coalesce(sum(length(CAST(entry AS BLOB))),0)
         FROM story_tests WHERE project_id=?1 AND test_id<>?2",
        params![id, entry.test_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )?;
    check_budget(
        n as usize + 1,
        steps as usize + baseline.route().path.len(),
        observed as usize + baseline.observations(),
        bytes as usize + encoded.len(),
    )?;
    store.record_non_script_rows(persist(db, id, &case, &encoded)?);
    Ok(case.summary())
}

fn persist(db: &Connection, id: &str, case: &Case, encoded: &str) -> Result<usize> {
    let entry = &case.entry;
    let baseline = &entry.baseline;
    let changed = db.execute(
        "INSERT INTO story_tests(project_id,test_id,revision,version,author,notes,entry,steps,observations)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)
         ON CONFLICT(project_id,test_id) DO UPDATE SET revision=excluded.revision,
            version=excluded.version,author=excluded.author,notes=excluded.notes,
            entry=excluded.entry,steps=excluded.steps,observations=excluded.observations
         WHERE story_tests.version=excluded.version-1",
        params![
            id, entry.test_id, entry.revision, case.version, case.author,
            case.notes, encoded, baseline.route().path.len() as i64,
            baseline.observations() as i64,
        ],
    )?;
    if changed != 1 {
        return Err(Conflict);
    }
    let sources = if let Some(source) = case.source_revision {
        db.execute(
            "INSERT INTO story_test_sources(project_id,test_id,source_revision) VALUES (?1,?2,?3)
             ON CONFLICT(project_id,test_id) DO UPDATE SET source_revision=excluded.source_revision",
            params![id, entry.test_id, source],
        )?
    } else if case.version > 1 {
        db.execute(
            "DELETE FROM story_test_sources WHERE project_id=?1 AND test_id=?2",
            params![id, entry.test_id],
        )?
    } else {
        0
    };
    Ok(changed + sources)
}

fn row(row: &rusqlite::Row<'_>) -> Result<Case> {
    let id: String = row.get(0)?;
    let revision: i64 = row.get(1)?;
    let data: String = row.get(5)?;
    let entry: Entry = serde_json::from_str(&data).map_err(|_| Corrupt)?;
    if entry.test_id != id || entry.revision != revision {
        return Err(Corrupt);
    }
    entry.baseline.validate().map_err(|_| Corrupt)?;
    Ok(Case {
        entry,
        source_revision: row.get(6)?,
        version: row.get(2)?,
        author: row.get(3)?,
        notes: row.get(4)?,
    })
}

const CASES: &str = "SELECT test_id,revision,version,author,notes,entry,
    (SELECT source_revision FROM story_test_sources s WHERE s.project_id=t.project_id AND s.test_id=t.test_id)
    FROM story_tests t WHERE project_id=?1";

pub(super) fn visiting(db: &Connection, id: &str, scene: &str) -> Result<Vec<String>> {
    let mut statement = db.prepare_cached(&format!("{CASES} ORDER BY rowid DESC"))?;
    let mut cursor = statement.query([id])?;
    let mut names = Vec::new();
    while let Some(record) = cursor.next()? {
        let entry = row(record)?.entry;
        if entry.baseline.scenes().iter().any(|id| id == scene) {
            names.push(entry.name);
        }
    }
    Ok(names)
}

// Count only recorded decisions, including repeated trips through a loop.
// Visiting the destination on another branch is unaffected.
pub(super) fn crossings(db: &Connection, id: &str, incoming: &HashSet<&str>) -> Result<Value> {
    let mut statement = db.prepare_cached(&format!("{CASES} ORDER BY test_id"))?;
    let mut cursor = statement.query([id])?;
    let mut hits = Vec::new();
    while let Some(record) = cursor.next()? {
        let case = row(record)?;
        let mut counts = BTreeMap::new();
        for choice in &case.entry.baseline.route().path {
            if incoming.contains(choice.as_str()) {
                *counts.entry(choice).or_insert(0usize) += 1;
            }
        }
        if !counts.is_empty() {
            hits.push(json!({"id":case.entry.test_id,"name":case.entry.name,"version":case.version,"counts":counts}));
        }
    }
    Ok(Value::Array(hits))
}

pub(super) fn list(db: &Connection, id: &str) -> Result<Value> {
    let mut statement = db.prepare_cached(&format!("{CASES} ORDER BY rowid DESC"))?;
    let mut cursor = statement.query([id])?;
    let mut out = Vec::new();
    while let Some(record) = cursor.next()? {
        out.push(row(record)?.summary())
    }
    Ok(Value::Array(out))
}

// Read the suite once for both replays. A test can observe a changed menu
// without ever taking the edited choice, even on a custom starting state.
pub(super) fn impact(db: &Connection, original: &Project, draft: &Project) -> Result<Value> {
    if draft.id != original.id || draft.revision != original.revision {
        return Err(Conflict);
    }
    let mut statement = db.prepare_cached(&format!("{CASES} ORDER BY rowid DESC"))?;
    let mut cursor = statement.query([&original.id])?;
    let mut cases = Vec::new();
    while let Some(record) = cursor.next()? {
        cases.push(row(record)?);
    }
    if cases.is_empty() {
        return Ok(json!([]));
    }
    let baselines = cases.iter().map(|c| &c.entry.baseline).collect::<Vec<_>>();
    let before = regression::journeys(original, &baselines)?;
    let after = regression::journeys(draft, &baselines)?;
    Ok(Value::Array(
        cases
            .iter()
            .zip(before)
            .zip(after)
            .map(|((case, original), draft)| {
                let mut result = case.summary();
                result["original"] = original;
                result["draft"] = draft;
                result
            })
            .collect(),
    ))
}

fn checked_key(key: &Key) -> Result<()> {
    check_id(&mut HashSet::new(), &key.test_id)?;
    if !(1..i64::MAX).contains(&key.version) {
        return Err(Invalid("Expected a positive story test version"));
    }
    Ok(())
}

fn lookup(db: &Connection, id: &str, key: &Key) -> Result<Case> {
    checked_key(key)?;
    let mut query = db.prepare_cached(&format!("{CASES} AND test_id=?2 AND version=?3"))?;
    let mut rows = query.query(params![id, key.test_id, key.version])?;
    row(rows.next()?.ok_or(Conflict)?)
}

fn select(db: &Connection, id: &str, selection: Selection) -> Result<Vec<Entry>> {
    if !(1..=MAX_CASES).contains(&selection.tests.len()) {
        return Err(Invalid("Select 1–128 story tests"));
    }
    let mut seen = HashSet::new();
    let mut entries = Vec::new();
    for key in &selection.tests {
        if !seen.insert(&key.test_id) {
            return Err(Invalid("Duplicate story test ID"));
        }
        entries.push(lookup(db, id, key)?.entry);
    }
    Ok(entries)
}

impl Store {
    pub(super) fn story_tests(
        &self,
        action: &str,
        mut payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let fields = payload
            .as_object_mut()
            .ok_or(Invalid("Expected a story test request"))?;
        let Some(Value::String(id)) = fields.remove("id") else {
            return Err(Invalid("Missing project ID"));
        };
        let revision = fields
            .remove("revision")
            .and_then(|v| v.as_i64())
            .filter(|n| *n > 0)
            .ok_or(Invalid("Expected a saved revision"))?;
        let db = &self.0;
        let (head, paged): (i64, bool) = db
            .query_row(
                "SELECT revision,substr(document,1,8) FROM projects JOIN revisions USING(id,revision)
                 WHERE id=?1 AND archived=0",
                [&id],
                |row| Ok((row.get(0)?, crate::storage::scenes::paged::is_paged(&row.get::<_, Vec<u8>>(1)?))),
            )
            .optional()?
            .ok_or(NotFound)?;
        if head != revision {
            return Err(Conflict);
        }
        let snapshot = || self.snapshot(&id, None, true);
        let rules = |route: &Route| {
            if paged {
                Ok(self.test_rules(&id, revision, [route], [])?.0)
            } else {
                snapshot()
            }
        };
        match action {
            "dialogueEchoes" => echoes::report(db, snapshot()?, payload),
            "castPresence" => {
                // Read the active draft and the selected case in the same
                // transaction. Never accept caller-supplied visits or routes.
                let Presence { test } = named(payload)?;
                let case = test.map(|key| lookup(db, &id, &key)).transpose()?;
                let baseline = case.as_ref().map(|case| &case.entry.baseline);
                if paged {
                    crate::cast_presence::paged(self, &id, revision, baseline)
                } else {
                    crate::cast_presence::report(&snapshot()?, baseline)
                }
            }
            "scriptBeatCoverage" if fields.is_empty() => {
                crate::graph::beat_coverage::paged(self.suggestion_rules(&id, revision)?)
            }
            "scriptPlanPath" => {
                if !paged {
                    return Err(Invalid("Expected a paged script"));
                }
                let plan = parse(payload)?;
                let mut result =
                    crate::graph::path_plan::paged(self.suggestion_rules(&id, revision)?, plan)?;
                result["revision"] = json!(revision);
                Ok(result)
            }
            "scriptComparePaths" => {
                if !paged {
                    return Err(Invalid("Expected a paged script"));
                }
                let Comparison { tests, side, visit } = named(payload)?;
                // Pin both sides even when only one visit has changed.
                let entries = select(
                    db,
                    &id,
                    Selection {
                        tests: tests.into(),
                    },
                )?;
                let baseline = &entries
                    .get(side)
                    .ok_or(Invalid("Unknown path side"))?
                    .baseline;
                let route = baseline.route();
                let project = rules(route)?;
                let trace = crate::graph::script_path::trace(
                    &project,
                    route,
                    &baseline.scenes(),
                    Some(visit),
                    true,
                )?;
                let mut result = trace.report(&project, visit, true, |prefix| {
                    self.comparison_places(&id, revision, &project, prefix)
                })?;
                result["revision"] = json!(revision);
                Ok(result)
            }
            "scriptStoryPath" => {
                if !paged {
                    return Err(Invalid("Expected a paged script"));
                }
                let Presence { test: Some(key) } = named(payload)? else {
                    return Err(Invalid("Choose a saved story test"));
                };
                let case = lookup(db, &id, &key)?;
                let baseline = &case.entry.baseline;
                let route = baseline.route();
                // Match every arrival, including repeats. A playable detour
                // back to the same scene is not the selected visit.
                let trace = crate::graph::script_path::trace(
                    &rules(route)?,
                    route,
                    &baseline.scenes(),
                    None,
                    false,
                )?;
                Ok(
                    json!({"revision":revision,"through":trace.visits.len() as i64 - 1,"stop":trace.stop}),
                )
            }
            "scriptStoryPacing" => {
                if !paged {
                    return Err(Invalid("Expected a paged script"));
                }
                let query: Pacing = parse(payload)?;
                let case = query.test.map(|key| lookup(db, &id, &key)).transpose()?;
                let baseline = case.as_ref().map(|case| &case.entry.baseline);
                let story = &query.storyline_id;
                match (query.positions, query.visit, query.offset) {
                    (None, None, None) => self.script_pacing(&id, revision, story, baseline),
                    (Some(positions), None, None) => {
                        self.pacing_labels(&id, revision, story, positions)
                    }
                    (None, Some(visit), offset) => self.pacing_beats(
                        &id,
                        revision,
                        story,
                        baseline,
                        visit,
                        offset.unwrap_or_default(),
                    ),
                    _ => Err(Invalid("Invalid pacing page")),
                }
            }
            "storyTestList" if fields.is_empty() => list(db, &id),
            "storyTestArcVisits" => arc_visits::load(self, &id, revision, paged, payload),
            "storyTestImpact" => {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct Preview {
                    draft: Project,
                }
                let Preview { draft } = parse(payload)?;
                draft.validate()?;
                impact(db, &snapshot()?, &draft)
            }
            "storyTestReconnectPreview" | "storyTestReconnect" => {
                reconnect::process(self, &snapshot()?, action, payload, caller)
            }
            "storyTestImportPreview" | "storyTestImport" => {
                import::transfer(self, &id, revision, paged, action, payload, caller)
            }
            "storyTestPlan" | "storyTestPlanSave" => {
                planner::process(db, &snapshot()?, action, payload, caller)
            }
            "storyTestCapturePreview" => {
                #[derive(Deserialize, Serialize)]
                #[serde(deny_unknown_fields)]
                struct Preview {
                    route: Route,
                }
                let Preview { route } = named(payload)?;
                let project = rules(&route)?;
                let baseline = regression::capture(&project, route)?;
                Ok(capture_preview(&project, &baseline))
            }
            "storyTestSave" => {
                let Save {
                    name,
                    notes,
                    route,
                    turn,
                    turns,
                } = named(payload)?;
                let (name, notes) = metadata(name, notes)?;
                let project = rules(&route)?;
                let mut baseline = regression::capture(&project, route)?;
                match (turn, turns) {
                    (None, None) => {}
                    (Some(target), None) => baseline.check_turns(&project, vec![target])?,
                    (None, Some(targets)) => baseline.check_turns(&project, targets)?,
                    _ => return Err(Invalid("Specify turn or turns, not both")),
                }
                let entry = Entry {
                    test_id: Uuid::new_v4().to_string(),
                    name,
                    revision,
                    baseline,
                };
                write(
                    self,
                    &id,
                    Case {
                        entry,
                        source_revision: None,
                        version: 1,
                        author: author(caller),
                        notes,
                    },
                )
            }
            "storyTestUpdate" => {
                let Update {
                    test_id,
                    version,
                    name,
                    notes,
                    recapture,
                } = parse(payload)?;
                let mut case = lookup(db, &id, &Key { test_id, version })?;
                (case.entry.name, case.notes) = metadata(name, notes)?;
                if recapture {
                    let project = rules(case.entry.baseline.route())?;
                    case.entry.baseline = case.entry.baseline.recapture(&project)?;
                    case.entry.revision = revision;
                    case.source_revision = None;
                    case.author = author(caller);
                }
                case.version += 1;
                write(self, &id, case)
            }
            "storyTestDelete" => {
                let key: Key = parse(payload)?;
                checked_key(&key)?;
                let changed = db.execute(
                    "DELETE FROM story_tests WHERE project_id=?1 AND test_id=?2 AND version=?3",
                    params![id, key.test_id, key.version],
                )?;
                if changed != 1 {
                    return Err(Conflict);
                }
                self.record_non_script_rows(changed);
                Ok(Value::Null)
            }
            "storyTestRun" => {
                let continuity = fields
                    .remove("continuity")
                    .map(parse::<bool>)
                    .transpose()?
                    .unwrap_or(false);
                let tests = select(db, &id, named(payload)?)?;
                if paged && continuity {
                    return Err(Invalid("Continuity requires the full editor"));
                }
                TestScript::load(self, &id, revision, paged, &tests)?.replay(&tests, continuity)
            }
            "storyTestExport" => {
                let tests = select(db, &id, named(payload)?)?;
                let data = serde_json::to_string(&Suite {
                    format: FORMAT.into(),
                    project_id: id,
                    revision,
                    tests,
                })
                .map_err(|_| Corrupt)?;
                if data.len() > MAX_SUITE {
                    return Err(Corrupt);
                }
                Ok(Value::String(data))
            }
            "storyTestSuggest" => {
                let Suggest {
                    scene_id,
                    choice_id,
                    stage_id,
                } = parse(payload)?;
                let graph = || {
                    if paged {
                        self.suggestion_rules(&id, revision)
                    } else {
                        snapshot()
                    }
                };
                match (stage_id, scene_id, choice_id) {
                    (Some(id), None, None) => regression::suggest_stage(&graph()?, &id),
                    (None, Some(scene), choice) => {
                        regression::suggest(&graph()?, &scene, choice.as_deref())
                    }
                    _ => Err(Invalid("Specify a story test scene or an objective stage")),
                }
            }
            _ => Err(Invalid("Invalid story test request")),
        }
    }
}

// An import can refer to scenes that are absent from every local test.
// Resolve the incoming routes before testing eligibility or replaying them.
struct TestScript {
    project: Project,
    totals: Option<(usize, usize)>,
}

impl TestScript {
    fn load(store: &Store, id: &str, revision: i64, paged: bool, tests: &[Entry]) -> Result<Self> {
        if !paged {
            return Ok(Self {
                project: store.snapshot(id, None, true)?,
                totals: None,
            });
        }
        let routes = tests.iter().map(|test| test.baseline.route());
        let recorded = tests.iter().flat_map(|test| test.baseline.scene_ids());
        let (project, scenes, choices) = store.test_rules(id, revision, routes, recorded)?;
        Ok(Self {
            project,
            totals: Some((scenes, choices)),
        })
    }

    fn replay(&self, tests: &[Entry], continuity: bool) -> Result<Value> {
        let mut report = run_with(&self.project, tests, false, continuity)?;
        if let Some((scenes, choices)) = self.totals {
            report["script"] = script_labels(&self.project, tests, &report, scenes, choices);
        }
        Ok(report)
    }
}

// Keep the ordered visits separate from their labels and turning points.
// A loop may visit a scene thousands of times. Each point and caption still
// travels once, and the client never needs the manuscript or character notes.
fn capture_preview(project: &Project, baseline: &Baseline) -> Value {
    let visited: HashSet<_> = baseline.scene_ids().collect();
    let taken: HashSet<_> = baseline.route().path.iter().collect();
    let mut titles = BTreeMap::new();
    let mut prompts = BTreeMap::new();
    for scene in &project.scenes {
        if visited.contains(scene.id.as_str()) {
            titles.insert(&scene.id, &scene.title);
            for choice in &scene.choices {
                if taken.contains(&choice.id) {
                    prompts.insert(&choice.id, &choice.label);
                }
            }
        }
    }
    let mut arcs = Vec::new();
    let mut people = HashSet::new();
    for arc in project.character_arcs.iter().flatten() {
        let mut points = Vec::new();
        for point in &arc.points {
            let Some(scene) = point.scene_id.as_deref().filter(|id| visited.contains(id)) else {
                continue;
            };
            let mut row =
                json!({"id":point.id, "sceneId":scene, "title":point.title, "value":point.value});
            if let Some(expected) = point.expected {
                row["expected"] = json!(expected);
            }
            points.push(row);
        }
        if !points.is_empty() {
            people.insert(&arc.character_id);
            arcs.push(
                json!({"id":arc.id, "characterId":arc.character_id, "title":arc.title,
                "initial":arc.initial, "points":points}),
            );
        }
    }
    let cast: BTreeMap<_, _> = project
        .characters
        .iter()
        .filter(|person| people.contains(&person.id))
        .map(|person| (&person.id, &person.name))
        .collect();
    json!({"trail":baseline.scenes(), "status":baseline.status(), "titles":titles,
        "prompts":prompts, "cast":cast, "characterArcs":arcs})
}

// Keep the response bounded by the selected tests. Titles and labels
// explain the first difference even if the player is on another scene.
fn script_labels(
    project: &Project,
    tests: &[Entry],
    report: &Value,
    scenes: usize,
    choices: usize,
) -> Value {
    let mut ids = HashSet::new();
    for test in tests {
        let mut route = test.baseline.scene_ids();
        ids.extend(route.next());
        ids.extend(route.next_back());
    }
    for row in report["results"].as_array().into_iter().flatten() {
        let difference = &row["first"];
        for value in [
            &row["sceneId"],
            &difference["key"],
            &difference["objectiveId"],
            &difference["expected"],
            &difference["actual"],
        ] {
            if let Some(key) = value.as_str() {
                ids.insert(key);
            }
        }
    }
    // Use the scene at the recorded visit even if the author has since
    // moved the point. Submitting a search must not require the whole script.
    let checked: HashSet<_> = tests
        .iter()
        .flat_map(|test| test.baseline.checked_scene_ids())
        .collect();
    let titles: BTreeMap<_, _> = project
        .scenes
        .iter()
        .filter(|s| ids.contains(s.id.as_str()) || checked.contains(s.id.as_str()))
        .map(|s| (&s.id, &s.title))
        .collect();
    let prompts: BTreeMap<_, _> = project
        .scenes
        .iter()
        .flat_map(|s| &s.choices)
        .filter(|c| ids.contains(c.id.as_str()))
        .map(|c| (&c.id, &c.label))
        .collect();
    let mut objectives = BTreeMap::new();
    let mut stages = BTreeMap::new();
    for goal in project.objectives.iter().flatten() {
        for stage in &goal.stages {
            if ids.contains(stage.id.as_str()) {
                stages.insert(
                    &stage.id,
                    json!({"objectiveId":goal.id,"title":stage.title}),
                );
                objectives.insert(&goal.id, &goal.title);
            }
        }
        if ids.contains(goal.id.as_str()) {
            objectives.insert(&goal.id, &goal.title);
        }
    }
    let mut cast = BTreeMap::new();
    let mut arcs = BTreeMap::new();
    let mut wanted = HashMap::<&str, HashSet<&str>>::new();
    let mut characters = HashSet::new();
    for check in tests.iter().flat_map(|test| test.baseline.checks()) {
        wanted
            .entry(&check.arc_id)
            .or_default()
            .insert(&check.point_id);
        characters.insert(&check.character_id);
    }
    for arc in project.character_arcs.iter().flatten() {
        if let Some(keys) = wanted.get(arc.id.as_str()) {
            let points: BTreeMap<_, _> = arc
                .points
                .iter()
                .filter(|p| keys.contains(p.id.as_str()))
                .map(|p| (&p.id, &p.title))
                .collect();
            arcs.insert(
                &arc.id,
                json!({"title":arc.title, "characterId":arc.character_id,"points":points}),
            );
        }
    }
    for person in &project.characters {
        if characters.contains(&person.id) {
            cast.insert(&person.id, &person.name);
        }
    }
    json!({"scenes":scenes,"choices":choices,"titles":titles,"prompts":prompts,
        "objectives":objectives,"stages":stages,"cast":cast,"arcs":arcs})
}

fn run(project: &Project, tests: &[Entry], offline: bool) -> Result<Value> {
    run_with(project, tests, offline, false)
}

fn run_with(project: &Project, tests: &[Entry], offline: bool, continuity: bool) -> Result<Value> {
    let baselines = tests.iter().map(|t| &t.baseline).collect::<Vec<_>>();
    let mut report = if continuity {
        regression::audit(project, &baselines)?
    } else {
        regression::replay(project, &baselines)?
    };
    let results = report["results"]
        .as_array_mut()
        .filter(|v| v.len() == tests.len())
        .ok_or(Corrupt)?;
    let mut passed = 0;
    for (row, test) in results.iter_mut().zip(tests) {
        row["testId"] = json!(test.test_id);
        if offline {
            row["name"] = json!(test.name);
            if row["passed"].as_bool().ok_or(Corrupt)? {
                passed += 1
            }
        }
    }
    if offline {
        let choices = project
            .scenes
            .iter()
            .map(|s| s.choices.len())
            .sum::<usize>();
        let coverage = |key: &str| {
            report["coverage"][key]
                .as_array()
                .map(Vec::len)
                .ok_or(Corrupt)
        };
        report["coverageTotals"] = json!({"scenes":project.scenes.len(),"choices":choices,"visited":coverage("scenes")?,
            "taken":coverage("taken")?,"allowed":coverage("allowed")?,"denied":coverage("denied")?});
        report["projectId"] = json!(project.id);
        report["revision"] = json!(project.revision);
        report["total"] = json!(tests.len());
        report["passed"] = json!(passed);
        report["failed"] = json!(tests.len() - passed);
    }
    Ok(report)
}

/// Replay an exported suite against an editable project without a workspace.
/// A newer revision may legitimately remove a recorded scene or a choice.
pub fn run_story_tests(project: Value, suite: Value) -> Result<Value> {
    offline_run(project, suite, false)
}

/// Include the current draft's editorial checks alongside the recorded outcomes.
pub fn audit_story_tests(project: Value, suite: Value) -> Result<Value> {
    offline_run(project, suite, true)
}

/// Check an exported Plotema JSON Lines script without creating a workspace.
/// Validate even unvisited scenes. Only source data is kept for the run.
/// A paged export has revision zero and no workspace history.
pub fn run_paged_story_tests(
    input: impl std::io::BufRead,
    suite: impl std::io::Read,
    continuity: bool,
) -> Result<Value> {
    use std::io::Read;
    let mut text = String::new();
    suite
        .take(MAX_SUITE as u64 + 1)
        .read_to_string(&mut text)
        .map_err(|_| Invalid("Could not read the story test suite as UTF-8"))?;
    let suite = import::decode(&text)?;
    drop(text);
    let project = crate::storage::scenes::paged::read_source(input)?;
    if suite.project_id != project.id {
        return Err(Invalid("Expected a story test suite for this project"));
    }
    run_with(&project, &suite.tests, true, continuity)
}

fn offline_run(project: Value, suite: Value, continuity: bool) -> Result<Value> {
    let project: Project = parse(project)?;
    project.validate()?;
    let suite: Suite = named(suite)?;
    if suite.project_id != project.id {
        return Err(Invalid("Expected a story test suite for this project"));
    }
    check_suite(&suite)?;
    run_with(&project, &suite.tests, true, continuity)
}

fn check_suite(suite: &Suite) -> Result<()> {
    if suite.format != FORMAT || suite.revision < 1 || !(1..=MAX_CASES).contains(&suite.tests.len())
    {
        return Err(Invalid("Expected a story test suite for this project"));
    }
    let mut ids = HashSet::new();
    let (mut steps, mut observed, mut bytes) = (0, 0, 0);
    for entry in &suite.tests {
        check_id(&mut ids, &entry.test_id)?;
        check_name(&entry.name)?;
        if !(1..=suite.revision).contains(&entry.revision) {
            return Err(Invalid("Invalid baseline revision"));
        }
        entry.baseline.validate()?;
        steps += entry.baseline.route().path.len();
        observed += entry.baseline.observations();
        bytes += serde_json::to_vec(entry).map_err(|_| Corrupt)?.len();
        check_budget(suite.tests.len(), steps, observed, bytes)?;
    }
    Ok(())
}
