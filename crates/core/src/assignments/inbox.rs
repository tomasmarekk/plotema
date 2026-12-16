//! A writer's agenda spans active projects, but visibility is decided for
//! each project in the same transaction as the results. Only page through
//! live assignments. The connection-local index contains scene metadata.
use crate::{
    Caller, Error, Result, Store, access,
    calendar::Date,
    model::{Project, Status, valid_id},
    parse,
    writing_targets::{date, measure},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use unicode_normalization::UnicodeNormalization;

const PAGE: usize = 40;

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Filter {
    All,
    Late,
    Today,
    Week,
    Undated,
    Urgent,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Order {
    Deadline,
    Priority,
    Project,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    today: String,
    writer: String,
    project_id: Option<String>,
    filter: Filter,
    order: Order,
    query: String,
    page: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Open {
    id: String,
    revision: i64,
    scene_id: String,
    version: i64,
}

#[derive(Default, Serialize)]
struct Counts {
    all: usize,
    late: usize,
    today: usize,
    week: usize,
    undated: usize,
    urgent: usize,
}

#[derive(Serialize)]
struct Book {
    id: String,
    revision: i64,
    title: String,
    count: usize,
}

struct Item {
    book: usize,
    scene_id: String,
    position: i64,
    deadline: String,
    urgent: bool,
}

fn fold(value: &str) -> String {
    value.trim().nfc().collect::<String>().to_lowercase()
}

const ACTIVE: &str = "(a.writer<>'' OR a.deadline<>'' OR a.urgent<>0 OR a.brief<>'')";

fn index(db: &Connection, project: &Project) -> Result<()> {
    db.execute(
        "DELETE FROM temp.inbox_scenes WHERE project_id=?1",
        [&project.id],
    )?;
    let mut write = db.prepare_cached(
        "INSERT INTO temp.inbox_scenes (project_id,scene_id,position,title,status,words,lines)
         VALUES (?1,?2,?3,?4,?5,?6,?7)",
    )?;
    for (i, scene) in project.scenes.iter().enumerate() {
        if scene.omitted || matches!(scene.status, Status::Final) {
            continue;
        }
        let size = measure(scene);
        write.execute(params![
            project.id,
            scene.id,
            i as i64 + 1,
            scene.title,
            scene.status.label(),
            size.words as i64,
            size.lines as i64
        ])?;
    }
    db.execute(
        "INSERT INTO temp.inbox_heads (project_id,revision) VALUES (?1,?2)
         ON CONFLICT(project_id) DO UPDATE SET revision=excluded.revision",
        params![project.id, project.revision],
    )?;
    Ok(())
}

impl Store {
    fn inbox_books(&self, caller: Caller<'_>) -> Result<Vec<Book>> {
        // This is a disposable projection of immutable script revisions.
        // Assignment edits, archive state and permissions are always read live.
        self.0.execute_batch(
            "CREATE TEMP TABLE IF NOT EXISTS inbox_heads (
                project_id TEXT PRIMARY KEY, revision INTEGER NOT NULL
             ) WITHOUT ROWID;
             CREATE TEMP TABLE IF NOT EXISTS inbox_scenes (
                project_id TEXT NOT NULL, scene_id TEXT NOT NULL, position INTEGER NOT NULL,
                title TEXT NOT NULL, status TEXT NOT NULL, words INTEGER NOT NULL, lines INTEGER NOT NULL,
                PRIMARY KEY (project_id,scene_id)
             ) WITHOUT ROWID;"
        )?;
        let mut q = self.0.prepare(&format!(
            "SELECT p.id,p.revision,r.title,h.revision
             FROM projects p JOIN revisions r USING(id,revision)
             LEFT JOIN temp.inbox_heads h ON h.project_id=p.id
             WHERE p.archived=0 AND EXISTS (
                SELECT 1 FROM scene_assignments a WHERE a.project_id=p.id AND {ACTIVE}
             )
             ORDER BY r.title COLLATE NOCASE, p.id"
        ))?;
        let heads = q
            .query_map([], |r| {
                Ok((
                    Book {
                        id: r.get(0)?,
                        revision: r.get(1)?,
                        title: r.get(2)?,
                        count: 0,
                    },
                    r.get::<_, Option<i64>>(3)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut books = Vec::new();
        for (book, cached) in heads {
            if let Caller::Managed(actor) = caller
                && !access::can_edit_active(&self.0, actor, &book.id)?
            {
                continue;
            }
            if cached != Some(book.revision) {
                index(&self.0, &self.active_snapshot(&book.id, false)?)?;
            }
            books.push(book);
        }
        Ok(books)
    }

    pub(crate) fn writing_inbox(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        if !payload.is_object() {
            return Err(Error::Invalid("Expected an inbox request"));
        }
        let req: Request = parse(payload)?;
        if !date(&req.today) || req.query.chars().count() > 160 || req.writer.len() > 512 {
            return Err(Error::Invalid("Invalid writing inbox filter"));
        }
        if let Some(id) = &req.project_id {
            valid_id(id)?;
        }
        let filter_writer = match req.writer.as_str() {
            "all" => None,
            "unassigned" => Some(String::new()),
            "mine" => match caller {
                Caller::Named(u) | Caller::Managed(u) => Some(fold(&format!("@{}", u.username))),
                _ => return Err(Error::Invalid("A personal inbox requires an account")),
            },
            v => Some(fold(
                v.strip_prefix("writer:")
                    .filter(|s| !s.trim().is_empty())
                    .ok_or(Error::Invalid("Unknown writer filter"))?,
            )),
        };
        let mut week = Date::parse(&req.today)
            .ok_or(Error::Invalid("Invalid date"))?
            .offset(7);
        if week.len() > 10 {
            week = "9999-12-31".to_string();
        }
        let query = fold(&req.query);
        let mut books = self.inbox_books(caller)?;
        let mut writers = BTreeMap::new();
        let mut counts = Counts::default();
        let mut results = Vec::new();
        let mut read = self.0.prepare(&format!(
            "SELECT a.scene_id,a.writer,a.deadline,a.urgent,s.position,s.title,a.brief
             FROM scene_assignments a JOIN temp.inbox_scenes s USING (project_id,scene_id)
             WHERE a.project_id=?1 AND {ACTIVE}"
        ))?;
        for (idx, book) in books.iter_mut().enumerate() {
            let mut rows = read.query([&book.id])?;
            let in_book = query.is_empty() || fold(&book.title).contains(&query);
            while let Some(row) = rows.next()? {
                let writer: String = row.get(1)?;
                let key = fold(&writer);
                if !key.is_empty() {
                    writers.entry(key.clone()).or_insert(writer);
                }
                if filter_writer.as_ref().is_some_and(|filter| *filter != key) {
                    continue;
                }
                let position: i64 = row.get(4)?;
                let scene_id: String = row.get(0)?;
                let deadline: String = row.get(2)?;
                if !in_book
                    && !key.contains(&query)
                    && !deadline.contains(&query)
                    && !fold(&scene_id).contains(&query)
                    && !format!("#{position}").contains(&query)
                    && !fold(&row.get::<_, String>(5)?).contains(&query)
                    && !fold(&row.get::<_, String>(6)?).contains(&query)
                {
                    continue;
                }
                book.count += 1;
                if req.project_id.as_ref().is_some_and(|id| *id != book.id) {
                    continue;
                }
                let urgent: bool = row.get(3)?;
                let undated = deadline.is_empty();
                let today = deadline == req.today;
                let late = !undated && deadline < req.today;
                let upcoming = deadline > req.today && deadline <= week;
                counts.all += 1;
                counts.today += usize::from(today);
                counts.late += usize::from(late);
                counts.week += usize::from(upcoming);
                counts.undated += usize::from(undated);
                counts.urgent += usize::from(urgent);
                if match req.filter {
                    Filter::All => true,
                    Filter::Today => today,
                    Filter::Late => late,
                    Filter::Week => upcoming,
                    Filter::Undated => undated,
                    Filter::Urgent => urgent,
                } {
                    results.push(Item {
                        book: idx,
                        scene_id,
                        position,
                        deadline,
                        urgent,
                    })
                }
            }
        }
        results.sort_unstable_by(|a, b| {
            let script = || (a.book, a.position).cmp(&(b.book, b.position));
            let priority = || b.urgent.cmp(&a.urgent);
            let due =
                || (a.deadline.is_empty(), &a.deadline).cmp(&(b.deadline.is_empty(), &b.deadline));
            match req.order {
                Order::Project => script(),
                Order::Priority => priority().then_with(due).then_with(script),
                Order::Deadline => due().then_with(priority).then_with(script),
            }
        });
        let total = results.len();
        let page = req.page.min(total.saturating_sub(1) / PAGE);
        let mut detail = self.0.prepare(
            "SELECT s.title,s.status,s.words,s.lines,a.version,a.writer,a.brief
             FROM scene_assignments a JOIN temp.inbox_scenes s USING(project_id,scene_id)
             WHERE a.project_id=?1 AND a.scene_id=?2",
        )?;
        let mut items = Vec::new();
        for item in results.into_iter().skip(page * PAGE).take(PAGE) {
            let book = &books[item.book];
            items.push(detail.query_row(params![book.id, item.scene_id], |row| {
                Ok(json!({
                    "id": book.id, "revision": book.revision, "project": book.title,
                    "sceneId": item.scene_id, "position": item.position,
                    "deadline": item.deadline, "urgent": item.urgent,
                    "title": row.get::<_, String>(0)?, "status": row.get::<_, String>(1)?,
                    "words": row.get::<_, i64>(2)?, "lines": row.get::<_, i64>(3)?,
                    "version": row.get::<_, i64>(4)?, "writer": row.get::<_, String>(5)?,
                    "brief": row.get::<_, String>(6)?
                }))
            })?);
        }
        books.retain(|b| b.count > 0 || Some(&b.id) == req.project_id.as_ref());
        Ok(json!({
            "items": items, "projects": books, "writers": writers.into_values().collect::<Vec<_>>(),
            "counts": counts, "page": page, "size": PAGE, "total": total
        }))
    }

    pub(crate) fn open_assignment(&self, payload: Value) -> Result<Project> {
        if !payload.is_object() {
            return Err(Error::Invalid("Expected an assignment"));
        }
        let Open {
            id,
            scene_id,
            revision,
            version,
        } = parse(payload)?;
        valid_id(&id)?;
        valid_id(&scene_id)?;
        let sql = format!(
            "SELECT a.version FROM scene_assignments a
             WHERE a.project_id=?1 AND a.scene_id=?2 AND {ACTIVE}"
        );
        let live = self
            .0
            .query_row(&sql, params![id, scene_id], |r| r.get::<_, i64>(0))
            .optional()?;
        if live != Some(version) {
            return Err(Error::Conflict);
        }
        let project = self.active_snapshot(&id, false)?;
        if project.revision != revision
            || !project
                .scenes
                .iter()
                .any(|s| s.id == scene_id && !s.omitted && !matches!(s.status, Status::Final))
        {
            return Err(Error::Conflict);
        }
        Ok(project)
    }
}
