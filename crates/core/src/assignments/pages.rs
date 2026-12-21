//! Read a schedule page without transferring off-screen briefs or dialogue.
//! Calendar counts and deadline order need only the scene directory. Measure
//! the manuscript lazily for word sorting, writer totals and explicit handoff.
use super::{Assignment, deadlines::writer};
use crate::{
    Caller,
    Error::{Conflict, Corrupt, Invalid, NotFound},
    Result, Store,
    model::{PAGED_SCENES, check_id, valid_id},
    writing_targets::{date, measure},
};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};

const PAGE: usize = 40;
const HANDOFF: usize = PAGE * 32;

#[derive(Deserialize, Default, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Filter {
    #[default]
    All,
    Open,
    Mine,
    Late,
    Today,
    Urgent,
    Unassigned,
}

#[derive(Deserialize, Default, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Order {
    #[default]
    Script,
    Words,
    Writer,
    Deadline,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Period {
    Month,
    Day,
    Undated,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Calendar {
    focus: String,
    mode: Period,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Collect {
    Csv,
    Plan,
    Write,
    Selection,
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields, default)]
struct Board {
    calendar: Option<Calendar>,
    order: Order,
    writer: Option<String>,
    workload: bool,
    scope: Option<String>,
    scopes: bool,
    collect: Option<Collect>,
    snapshot: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct View {
    today: String,
    #[serde(default)]
    query: String,
    #[serde(default)]
    filter: Filter,
    #[serde(default)]
    offset: usize,
    locate: Option<String>,
    ids: Option<Vec<String>>,
    board: Option<Board>,
}

#[derive(Default, Serialize)]
struct Day {
    count: usize,
    overdue: usize,
}

#[derive(Serialize)]
struct Member {
    writer: String,
    key: String,
    scenes: usize,
    words: usize,
}

#[derive(Serialize)]
struct Row {
    id: String,
    index: usize,
    status: String,
    writer: String,
    #[serde(skip)]
    key: String,
    deadline: String,
    urgent: bool,
    version: i64,
    words: i64,
    lines: i64,
}

impl Row {
    fn open(&self) -> bool {
        self.status != "final"
    }

    fn in_period(&self, calendar: &Calendar) -> bool {
        match calendar.mode {
            Period::Month => self.deadline.starts_with(&calendar.focus[..7]),
            Period::Day => self.deadline == calendar.focus,
            Period::Undated => self.deadline.is_empty(),
        }
    }
}

fn order(rows: &mut [Row], board: &Board) {
    match board.order {
        Order::Script => {}
        Order::Writer => rows.sort_by(|a, b| a.key.cmp(&b.key)),
        Order::Words => rows.sort_by_key(|r| std::cmp::Reverse(r.words)),
        Order::Deadline => {
            let month = board
                .calendar
                .as_ref()
                .is_some_and(|c| c.mode == Period::Month);
            rows.sort_by(|a, b| {
                let key = |r: &Row| (month || !r.open(), r.deadline.is_empty());
                key(a)
                    .cmp(&key(b))
                    .then_with(|| a.deadline.cmp(&b.deadline))
                    .then_with(|| b.open().cmp(&a.open()))
                    .then_with(|| b.urgent.cmp(&a.urgent))
            });
        }
    }
}

// A script revision alone cannot detect an assignment change between two
// chunks of an export. Include identity and version in presentation order.
fn snapshot(rows: &[Row]) -> String {
    let mut digest = Sha256::new();
    for row in rows {
        digest.update((row.id.len() as u64).to_le_bytes());
        digest.update(row.id.as_bytes());
        digest.update(row.version.to_le_bytes());
    }
    crate::review_copy::hex(&digest.finalize())
}

impl Store {
    // Keep membership local to this connection. The project row holds the
    // compact picker catalog and marks a completely indexed revision.
    fn scope_data(&self, id: &str, revision: i64, scope: &str) -> Result<Vec<u8>> {
        self.0.execute_batch(
            "CREATE TEMP TABLE IF NOT EXISTS schedule_scopes (
             project_id TEXT NOT NULL, revision INTEGER NOT NULL, scope TEXT NOT NULL,
             data BLOB NOT NULL, PRIMARY KEY(project_id,scope)) WITHOUT ROWID;",
        )?;
        let mut read = self.0.prepare_cached(
            "SELECT data FROM temp.schedule_scopes WHERE project_id=?1 AND revision=?2 AND scope=?3"
        )?;
        if !read.exists(params![id, revision, "project"])? {
            let project = self.schedule_structure(id, revision)?;
            self.0
                .execute("DELETE FROM temp.schedule_scopes WHERE project_id=?1", [id])?;
            let mut insert = self.0.prepare_cached(
                "INSERT INTO temp.schedule_scopes (project_id,revision,scope,data) VALUES (?1,?2,?3,?4)"
            )?;
            let mut catalog = Vec::new();
            crate::writing_targets::schedule_scopes(
                &project,
                |key, name, kind, depth, members| {
                    catalog.push(json!({"id":key,"name":name,"kind":kind,"depth":depth,"count":members.len()}));
                    let data = serde_json::to_vec(&members).map_err(|_| Corrupt)?;
                    insert.execute(params![id, revision, key, data])?;
                    Ok(())
                },
            )?;
            let data = serde_json::to_vec(&catalog).map_err(|_| Corrupt)?;
            insert.execute(params![id, revision, "project", data])?;
        }
        read.query_row(params![id, revision, scope], |r| r.get(0))
            .optional()?
            .ok_or(NotFound)
    }

    pub(super) fn active_assignment_target(&self, id: &str, scene_id: &str) -> Result<()> {
        if !self
            .0
            .prepare_cached("SELECT 1 FROM temp.inbox_scenes WHERE project_id=?1 AND scene_id=?2")?
            .exists(params![id, scene_id])?
        {
            return Err(Invalid("Assignment requires an active scene"));
        }
        Ok(())
    }

    fn schedule_sizes(
        &self,
        id: &str,
        revision: i64,
        found: &mut [Row],
        team_only: bool,
    ) -> Result<()> {
        let missing: Vec<_> = found
            .iter()
            .enumerate()
            .filter(|(_, r)| r.words < 0 && (!team_only || r.open() && !r.key.is_empty()))
            .map(|(i, r)| (i, r.index))
            .collect();
        if missing.is_empty() {
            return Ok(());
        }
        let mut update = self.0.prepare_cached(
            "UPDATE temp.inbox_scenes SET words=?3,lines=?4 WHERE project_id=?1 AND scene_id=?2",
        )?;
        let mut cursor = missing.iter();
        self.visit_review_scenes(
            id,
            revision,
            missing.iter().map(|(_, p)| *p),
            |position, scene, _| {
                let (i, _) = *cursor.next().ok_or(Corrupt)?;
                let row = &mut found[i];
                if row.index != position || row.id != scene.id {
                    return Err(Corrupt);
                }
                let size = measure(scene);
                row.words = size.words as i64;
                row.lines = size.lines as i64;
                update.execute(params![id, row.id, row.words, row.lines])?;
                Ok(())
            },
        )
    }

    pub(super) fn assignment_page(
        &self,
        id: &str,
        revision: i64,
        view: View,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let extended = view.board.is_some();
        let board = view.board.unwrap_or_default();
        let collecting = board.collect.is_some();
        let step = if collecting { HANDOFF } else { PAGE };
        if !date(&view.today)
            || !view.offset.is_multiple_of(step)
            || view.query.chars().count() > 160
            || board.calendar.as_ref().is_some_and(|c| !date(&c.focus))
            || board
                .writer
                .as_ref()
                .is_some_and(|w| w.trim().is_empty() || w.chars().count() > 240)
            || board.scope.as_deref() == Some("project")
            || (board.scopes
                && (board.scope.is_some() || view.locate.is_some() || view.offset != 0))
            || (collecting && (view.locate.is_some() || board.workload || board.scopes))
            || board.snapshot.is_some() != (collecting && view.offset > 0)
        {
            return Err(Invalid("Invalid schedule page"));
        }
        if let Some(target) = &view.locate {
            valid_id(target)?;
        }
        let mut targets = HashSet::new();
        if let Some(ids) = &view.ids {
            // A checked writing set can span pages and filters. Read it by
            // identity, without applying the final visible page's filters.
            let batch = matches!(board.collect, Some(Collect::Write | Collect::Selection));
            let limit = if batch { PAGED_SCENES } else { PAGE };
            if ids.is_empty()
                || ids.len() > limit
                || !view.query.is_empty()
                || view.filter != Filter::All
                || view.locate.is_some()
                || (!batch && (extended || view.offset != 0))
                || board.calendar.is_some()
                || board.scope.is_some()
                || board.scopes
                || board.writer.is_some()
                || board.order != Order::Script
            {
                return Err(Invalid("Invalid schedule selection"));
            }
            for key in ids {
                check_id(&mut targets, key)?;
            }
        }
        let mine = match caller {
            Caller::Named(u) | Caller::Managed(u) => writer(&format!("@{}", u.username)),
            _ if view.filter == Filter::Mine => {
                return Err(Invalid("A personal schedule requires an account"));
            }
            _ => String::new(),
        };
        if board.scopes {
            let data = self.scope_data(id, revision, "project")?;
            let scopes: Value = serde_json::from_slice(&data).map_err(|_| Corrupt)?;
            return Ok(json!({"revision":revision,"scopes":scopes}));
        }
        let members: Option<HashSet<usize>> = if let Some(scope) = &board.scope {
            let data = self.scope_data(id, revision, scope)?;
            Some(serde_json::from_slice(&data).map_err(|_| Corrupt)?)
        } else {
            None
        };
        let term = writer(&view.query);
        let mut read = self.0.prepare(
            "SELECT s.scene_id,s.position,s.title,s.status,a.writer,a.brief,a.deadline,a.urgent,
                    coalesce(a.version,0),s.words,s.lines
             FROM temp.inbox_scenes s LEFT JOIN scene_assignments a USING(project_id,scene_id)
             WHERE s.project_id=?1 ORDER BY s.position",
        )?;
        let mut rows = read.query([id])?;
        let mut found = vec![];
        while let Some(row) = rows.next()? {
            let key: String = row.get(0)?;
            if !targets.is_empty() && !targets.contains(key.as_str()) {
                continue;
            }
            let position = row.get::<_, i64>(1)? as usize;
            if members
                .as_ref()
                .is_some_and(|set| !set.contains(&(position - 1)))
            {
                continue;
            }
            let status = row.get::<_, String>(3)?;
            let open = status != "final";
            let name = row.get::<_, Option<String>>(4)?.unwrap_or_default();
            let person = writer(&name);
            let deadline = row.get::<_, Option<String>>(6)?.unwrap_or_default();
            let urgent = row.get::<_, Option<bool>>(7)?.unwrap_or(false);
            if !match view.filter {
                Filter::All => true,
                Filter::Open => open,
                Filter::Mine => open && person == mine,
                Filter::Late => open && !deadline.is_empty() && deadline < view.today,
                Filter::Today => open && deadline == view.today,
                Filter::Urgent => open && urgent,
                Filter::Unassigned => open && name.is_empty(),
            } {
                continue;
            }
            if !term.is_empty()
                && !writer(&key).contains(&term)
                && !person.contains(&term)
                && !format!("#{position}").contains(&term)
                && !deadline.contains(&term)
                && !writer(&row.get::<_, String>(2)?).contains(&term)
                && !writer(&row.get::<_, Option<String>>(5)?.unwrap_or_default()).contains(&term)
            {
                continue;
            }
            found.push(Row {
                id: key,
                index: position - 1,
                status,
                writer: name,
                key: person,
                deadline,
                urgent,
                version: row.get(8)?,
                words: row.get(9)?,
                lines: row.get(10)?,
            });
        }
        drop(rows);
        if !targets.is_empty() && found.len() != targets.len() {
            return Err(NotFound);
        }
        let mut team = HashMap::new();
        if board.workload {
            self.schedule_sizes(id, revision, &mut found, true)?;
            for row in found.iter().filter(|r| r.open() && !r.key.is_empty()) {
                let member = team.entry(row.key.clone()).or_insert_with(|| Member {
                    writer: row.writer.clone(),
                    key: row.key.clone(),
                    scenes: 0,
                    words: 0,
                });
                member.scenes += 1;
                member.words += row.words as usize;
            }
        }
        if let Some(name) = &board.writer {
            let key = writer(name);
            found.retain(|r| r.open() && r.key == key);
        }
        let mut days = BTreeMap::<String, Day>::new();
        let mut undated = 0;
        if extended && !collecting {
            for r in &found {
                if r.deadline.is_empty() {
                    undated += 1;
                } else {
                    let day = days.entry(r.deadline.clone()).or_default();
                    day.count += 1;
                    day.overdue += usize::from(r.open() && r.deadline < view.today);
                }
            }
        }
        if let Some(calendar) = &board.calendar {
            found.retain(|r| r.in_period(calendar));
        }
        if board.order == Order::Words {
            self.schedule_sizes(id, revision, &mut found, false)?;
        }
        order(&mut found, &board);
        let matches = found.len();
        if collecting {
            let token = snapshot(&found);
            if board.snapshot.is_some_and(|s| s != token)
                || (view.offset > 0 && view.offset >= matches)
            {
                return Err(Conflict);
            }
            let batch = &mut found[view.offset..(view.offset + step).min(matches)];
            let selection = board.collect == Some(Collect::Selection);
            if selection || board.collect == Some(Collect::Csv) {
                self.schedule_sizes(id, revision, batch, false)?;
            }
            // Only a selection for the assignment editor needs the private
            // brief and editor label. Keep exports and writing sets minimal.
            let mut details = self.0.prepare_cached(if selection {
                "SELECT s.title, coalesce(a.brief,''), coalesce(a.author,'')
                 FROM temp.inbox_scenes s LEFT JOIN scene_assignments a USING(project_id,scene_id)
                 WHERE s.project_id=?1 AND s.scene_id=?2"
            } else {
                "SELECT title FROM temp.inbox_scenes WHERE project_id=?1 AND scene_id=?2"
            })?;
            let mut output = Vec::with_capacity(batch.len());
            for row in batch {
                let mut value = if board.collect == Some(Collect::Write) {
                    json!({"id":row.id,"index":row.index,"version":row.version})
                } else {
                    json!(row)
                };
                if board.collect == Some(Collect::Plan) {
                    let fields = value.as_object_mut().ok_or(Corrupt)?;
                    fields.remove("words");
                    fields.remove("lines");
                }
                details.query_row(params![id, row.id], |r| {
                    value["title"] = json!(r.get::<_, String>(0)?);
                    if selection {
                        value["brief"] = json!(r.get::<_, String>(1)?);
                        value["author"] = json!(r.get::<_, String>(2)?);
                    }
                    Ok(())
                })?;
                output.push(value);
            }
            return Ok(
                json!({"revision":revision,"offset":view.offset,"matches":matches,"pageSize":step,
                "snapshot":token,"rows":output}),
            );
        }
        let offset = if let Some(target) = &view.locate {
            found
                .iter()
                .position(|row| row.id == *target)
                .ok_or(NotFound)?
                / PAGE
                * PAGE
        } else {
            view.offset.min(matches.saturating_sub(1) / PAGE * PAGE)
        };
        let mut detail=self.0.prepare_cached("SELECT version,writer,deadline,urgent,brief,author FROM scene_assignments WHERE project_id=?1 AND scene_id=?2")?;
        let mut tasks = vec![];
        for row in found.iter().skip(offset).take(PAGE) {
            let entry = detail
                .query_row(params![id, row.id], Assignment::read)
                .optional()?
                .unwrap_or_default();
            let mut task = self.assignment_size(id, revision, &row.id, row.index)?;
            task["index"] = json!(row.index);
            task.as_object_mut()
                .unwrap()
                .extend(json!(entry).as_object().unwrap().clone());
            tasks.push(task);
        }
        let mut response = json!({"revision":revision,"offset":offset,"pageSize":PAGE,"matches":matches,"rows":tasks});
        if extended {
            let mut team: Vec<_> = team.into_values().collect();
            team.sort_by(|a, b| {
                b.words
                    .cmp(&a.words)
                    .then_with(|| b.scenes.cmp(&a.scenes))
                    .then_with(|| a.key.cmp(&b.key))
            });
            response["board"] = json!({"days":days,"undated":undated,"team":team,
                "snapshot":snapshot(&found),
                "open":found.iter().filter(|r|r.open()).count()});
        }
        Ok(response)
    }
}
