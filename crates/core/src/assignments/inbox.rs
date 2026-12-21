//! A writer's agenda spans active projects, but visibility is decided for
//! each project in the same transaction as the results. Only page through
//! live assignments or decisions. The connection-local index contains scene metadata.
mod reviews;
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

#[derive(Clone, Copy)]
enum Agenda {
    Assignments,
    Reviews,
}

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
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    duplicate: bool,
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

fn index(db: &Connection, project: &Project, agenda: Agenda) -> Result<()> {
    // A review can arrive without a project revision change. Digest every active
    // scene once when the editorial view first needs that script revision.
    let reading =
        matches!(agenda, Agenda::Reviews).then(|| crate::scene_reviews::Context::new(project));
    db.execute(
        "DELETE FROM temp.inbox_scenes WHERE project_id=?1",
        [&project.id],
    )?;
    let mut write = db.prepare_cached(
        "INSERT INTO temp.inbox_scenes (project_id,scene_id,position,title,status,words,lines,writing)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
    )?;
    for (i, scene) in project.scenes.iter().enumerate() {
        if scene.omitted || (reading.is_none() && matches!(scene.status, Status::Final)) {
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
            size.lines as i64,
            reading
                .as_ref()
                .map(|ctx| ctx.digest(scene))
                .transpose()?
                .as_ref()
                .map(|d| d.as_slice())
        ])?;
    }
    db.execute(
        "INSERT INTO temp.inbox_heads (project_id,revision,reviewed) VALUES (?1,?2,?3)
         ON CONFLICT(project_id) DO UPDATE SET revision=excluded.revision,reviewed=excluded.reviewed",
        params![project.id, project.revision, reading.is_some()],
    )?;
    Ok(())
}

impl Store {
    fn init_inbox(&self) -> Result<()> {
        // This is a disposable projection of immutable script revisions.
        // Assignment edits, archive state and permissions are always read live.
        self.0.execute_batch(
            "CREATE TEMP TABLE IF NOT EXISTS inbox_heads (
                project_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, reviewed INTEGER NOT NULL
             ) WITHOUT ROWID;
             CREATE TEMP TABLE IF NOT EXISTS inbox_scenes (
                project_id TEXT NOT NULL, scene_id TEXT NOT NULL, position INTEGER NOT NULL,
                title TEXT NOT NULL, status TEXT NOT NULL, words INTEGER NOT NULL, lines INTEGER NOT NULL, writing BLOB, heading TEXT,
                PRIMARY KEY (project_id,scene_id)
             ) WITHOUT ROWID;
             CREATE INDEX IF NOT EXISTS temp.inbox_order ON inbox_scenes(project_id,position);"
        )?;
        Ok(())
    }

    // Writing assignments are independent of script revisions. Reuse only
    // the stable scene coordinates, never permissions, ownership or briefs.
    pub(crate) fn paged_schedule(&self, id: &str, revision: i64) -> Result<bool> {
        let (head, marker) = self.0.query_row(
            "SELECT revision,substr(document,1,8) FROM projects JOIN revisions USING(id,revision)
             WHERE id=?1 AND archived=0", [id],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Vec<u8>>(1)?))
        ).optional()?.ok_or(Error::NotFound)?;
        if revision != head {
            return Err(Error::Conflict);
        }
        if !crate::storage::scenes::paged::is_paged(&marker) {
            return Ok(false);
        }
        self.init_inbox()?;
        if self
            .0
            .prepare_cached("SELECT 1 FROM temp.inbox_heads WHERE project_id=?1 AND revision=?2")?
            .exists(params![id, revision])?
        {
            return Ok(true);
        }
        self.0
            .execute("DELETE FROM temp.inbox_scenes WHERE project_id=?1", [id])?;
        let mut write = self.0.prepare_cached(
            "INSERT INTO temp.inbox_scenes (project_id,scene_id,position,title,status,words,lines)
             VALUES (?1,?2,?3,?4,?5,-1,-1)",
        )?;
        self.visit_schedule(id, revision, |position, scene_id, title, status| {
            write.execute(params![
                id,
                scene_id,
                position as i64 + 1,
                title,
                status.label()
            ])?;
            Ok(())
        })?;
        self.0.execute(
            "INSERT INTO temp.inbox_heads(project_id,revision,reviewed) VALUES(?1,?2,0)
             ON CONFLICT(project_id) DO UPDATE SET revision=excluded.revision,reviewed=0",
            params![id, revision],
        )?;
        Ok(true)
    }

    // Build the editorial projection once per manuscript revision. The
    // schedule supplies exact titles, including destinations later in the
    // story. No scene text or review notes are retained in the index.
    pub(crate) fn paged_reviews(&self, id: &str, revision: i64) -> Result<bool> {
        if !self.paged_schedule(id, revision)? {
            return Ok(false);
        }
        if self
            .0
            .prepare_cached(
                "SELECT 1 FROM temp.inbox_heads WHERE project_id=?1 AND revision=?2 AND reviewed=1",
            )?
            .exists(params![id, revision])?
        {
            return Ok(true);
        }
        let source = self.script_wording_source(id, revision)?;
        let mut context = crate::scene_reviews::Context::new(&source.header);
        let mut titles = self
            .0
            .prepare("SELECT scene_id,title FROM temp.inbox_scenes WHERE project_id=?1")?;
        let mut rows = titles.query([id])?;
        while let Some(row) = rows.next()? {
            context.destination(row.get(0)?, &row.get::<_, String>(1)?);
        }
        let mut write=self.0.prepare("UPDATE temp.inbox_scenes SET heading=?3,writing=?4,words=?5,lines=?6 WHERE project_id=?1 AND scene_id=?2")?;
        source.visit(|scene, _| {
            if !scene.omitted {
                let size = measure(&scene);
                if write.execute(params![
                    id,
                    scene.id,
                    scene.heading,
                    context.digest(&scene)?.as_slice(),
                    size.words as i64,
                    size.lines as i64
                ])? != 1
                {
                    return Err(Error::Corrupt);
                }
            }
            Ok(())
        })?;
        self.0.execute(
            "UPDATE temp.inbox_heads SET reviewed=1 WHERE project_id=?1 AND revision=?2",
            params![id, revision],
        )?;
        Ok(true)
    }

    fn inbox_books(&self, caller: Caller<'_>, agenda: Agenda) -> Result<Vec<Book>> {
        self.init_inbox()?;
        let condition = match agenda {
            Agenda::Assignments => {
                format!("SELECT 1 FROM scene_assignments a WHERE a.project_id=p.id AND {ACTIVE}")
            }
            Agenda::Reviews => "SELECT 1 FROM scene_reviews e WHERE e.project_id=p.id".to_owned(),
        };
        let mut q = self.0.prepare(&format!(
            "SELECT p.id,p.revision,r.title,h.revision,h.reviewed
             FROM projects p JOIN revisions r USING(id,revision)
             LEFT JOIN temp.inbox_heads h ON h.project_id=p.id
             WHERE p.archived=0 AND EXISTS ({condition})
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
                        duplicate: false,
                    },
                    r.get::<_, Option<i64>>(3)?,
                    r.get::<_, Option<bool>>(4)?.unwrap_or(false),
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut books = Vec::new();
        for (book, cached, reviewed) in heads {
            if let Caller::Managed(actor) = caller
                && !access::can_edit_active(&self.0, actor, &book.id)?
            {
                continue;
            }
            if cached != Some(book.revision) || (matches!(agenda, Agenda::Reviews) && !reviewed) {
                let paged = match agenda {
                    Agenda::Assignments => self.paged_schedule(&book.id, book.revision)?,
                    Agenda::Reviews => self.paged_reviews(&book.id, book.revision)?,
                };
                if !paged {
                    index(&self.0, &self.active_snapshot(&book.id, false)?, agenda)?;
                }
            }
            books.push(book);
        }
        // A search or decision can hide all but one of two identical titles.
        // Disambiguate within the caller's accessible set before any filters.
        let mut titles = BTreeMap::new();
        for book in &books {
            *titles.entry(fold(&book.title)).or_insert(0usize) += 1;
        }
        for book in &mut books {
            book.duplicate = titles[&fold(&book.title)] > 1;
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
        let mut books = self.inbox_books(caller, Agenda::Assignments)?;
        let mut writers = BTreeMap::new();
        let mut counts = Counts::default();
        let mut results = Vec::new();
        let mut read = self.0.prepare(&format!(
            "SELECT a.scene_id,a.writer,a.deadline,a.urgent,s.position,s.title,a.brief
             FROM scene_assignments a JOIN temp.inbox_scenes s USING (project_id,scene_id)
             WHERE a.project_id=?1 AND s.status<>'final' AND {ACTIVE}"
        ))?;
        for (idx, book) in books.iter_mut().enumerate() {
            let mut rows = read.query([&book.id])?;
            let in_book = query.is_empty()
                || fold(&book.title).contains(&query)
                || fold(&book.id).contains(&query);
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
            let mut value = detail.query_row(params![book.id, item.scene_id], |row| {
                Ok(json!({
                    "id": book.id, "revision": book.revision, "project": book.title,
                    "sceneId": item.scene_id, "position": item.position,
                    "deadline": item.deadline, "urgent": item.urgent,
                    "title": row.get::<_, String>(0)?, "status": row.get::<_, String>(1)?,
                    "words": row.get::<_, i64>(2)?, "lines": row.get::<_, i64>(3)?,
                    "version": row.get::<_, i64>(4)?, "writer": row.get::<_, String>(5)?,
                    "brief": row.get::<_, String>(6)?
                }))
            })?;
            // Paged projects defer measurement until an item is visible.
            if value["words"] == -1 {
                let size = self.assignment_size(
                    &book.id,
                    book.revision,
                    &item.scene_id,
                    item.position as usize - 1,
                )?;
                let words = size["words"].as_i64().ok_or(Error::Corrupt)?;
                let lines = size["lines"].as_i64().ok_or(Error::Corrupt)?;
                self.0.execute("UPDATE temp.inbox_scenes SET words=?3,lines=?4 WHERE project_id=?1 AND scene_id=?2",
                    params![book.id,item.scene_id,words,lines])?;
                value["words"] = json!(words);
                value["lines"] = json!(lines);
            }
            items.push(value);
        }
        books.retain(|b| b.count > 0 || Some(&b.id) == req.project_id.as_ref());
        Ok(json!({
            "items": items, "projects": books, "writers": writers.into_values().collect::<Vec<_>>(),
            "counts": counts, "page": page, "size": PAGE, "total": total
        }))
    }

    pub(crate) fn open_assignment(&self, payload: Value, access: impl Serialize) -> Result<Value> {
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
        if self.paged_schedule(&id, revision)? {
            return self.0.query_row(
                "SELECT r.title,r.updated_at FROM temp.inbox_scenes s JOIN revisions r ON r.id=s.project_id
                 WHERE s.project_id=?1 AND s.scene_id=?2 AND r.revision=?3 AND s.status<>'final'",
                params![id,scene_id,revision],
                |r|Ok(json!({"paged":{"id":id,"revision":revision,"title":r.get::<_,String>(0)?,
                    "updatedAt":r.get::<_,i64>(1)?,"initialScene":scene_id,"paged":true,"access":access}}))
            ).optional()?.ok_or(Error::Conflict);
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
        Ok(json!({"project":project,"access":access}))
    }
}
