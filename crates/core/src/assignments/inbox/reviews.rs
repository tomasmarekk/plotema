//! One editorial entry per active scene. Never infer approval from a manual
//! scene status, or confuse the decision author with the person who submitted.
use super::{Agenda, PAGE, fold};
use crate::{Caller, Error, Result, Store, model::valid_id, parse, scene_reviews::matches_review};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Filter {
    Active,
    Pending,
    Returned,
    Changed,
    Approved,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Order {
    Newest,
    Oldest,
    Project,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    audience: String,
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
    assignment_version: i64,
}

#[derive(Default, Serialize)]
struct Counts {
    active: usize,
    pending: usize,
    returned: usize,
    changed: usize,
    approved: usize,
}

struct Item {
    book: usize,
    scene_id: String,
    position: i64,
    created_at: i64,
    version: i64,
    phase: Filter,
}

impl Store {
    pub(crate) fn review_inbox(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        if !payload.is_object() {
            return Err(Error::Invalid("Expected a review inbox request"));
        }
        let req: Request = parse(payload)?;
        if req.query.chars().count() > 160 || req.audience.len() > 512 {
            return Err(Error::Invalid("Invalid review inbox filter"));
        }
        if let Some(project) = &req.project_id {
            valid_id(project)?
        }
        let audience = req.audience.as_str();
        let user = match caller {
            Caller::Named(u) | Caller::Managed(u) => Some(fold(&u.username)),
            _ => None,
        };
        let handle = user.as_ref().map(|u| format!("@{u}"));
        let recipient = match audience {
            "all" => None,
            "unassigned" => Some(String::new()),
            "mine" | "reviewing" | "submitted" | "writing" if user.is_some() => None,
            v => Some(fold(
                v.strip_prefix("reviewer:")
                    .filter(|s| !s.trim().is_empty())
                    .ok_or(Error::Invalid("Invalid review audience"))?,
            )),
        };
        let query = fold(&req.query);
        let mut books = self.inbox_books(caller, Agenda::Reviews)?;
        let mut reviewers = BTreeMap::new();
        let mut counts = Counts::default();
        let mut results = Vec::new();
        // Every approval or return directly follows a submission. Another
        // submission may replace an outdated one without a decision.
        let mut read=self.0.prepare(
            "WITH latest AS (
                SELECT project_id,scene_id,max(version) AS version FROM scene_reviews
                WHERE project_id=?1 GROUP BY project_id,scene_id
             )
             SELECT e.scene_id,s.position,e.version,e.created_at,e.action,s.status,e.writing,s.writing,
                    e.reviewer,sub.username,a.writer,s.title,e.author,e.username,sub.author,e.note
             FROM latest JOIN scene_reviews e USING(project_id,scene_id,version)
             JOIN temp.inbox_scenes s USING(project_id,scene_id)
             JOIN scene_reviews sub ON sub.project_id=e.project_id AND sub.scene_id=e.scene_id
                AND sub.version=e.version-(e.action<>'submit')
             LEFT JOIN scene_assignments a ON a.project_id=e.project_id AND a.scene_id=e.scene_id"
        )?;
        for (idx, book) in books.iter_mut().enumerate() {
            let in_book = query.is_empty()
                || fold(&book.title).contains(&query)
                || fold(&book.id).contains(&query);
            let mut rows = read.query([&book.id])?;
            while let Some(row) = rows.next()? {
                let reviewer: String = row.get(8)?;
                let key = fold(&reviewer);
                if !key.is_empty() {
                    reviewers.entry(key.clone()).or_insert(reviewer);
                }
                if recipient.as_ref().is_some_and(|s| *s != key) {
                    continue;
                }
                let sender: Option<String> = row.get(9)?;
                let writer: Option<String> = row.get(10)?;
                let reviewing = handle.as_ref() == Some(&key);
                let submitted = sender.as_deref().is_some_and(|s| Some(fold(s)) == user);
                let writing = writer.as_deref().is_some_and(|s| Some(fold(s)) == handle);
                if !match audience {
                    "mine" => reviewing || submitted || writing,
                    "reviewing" => reviewing,
                    "submitted" => submitted,
                    "writing" => writing,
                    _ => true,
                } {
                    continue;
                }
                let scene_id: String = row.get(0)?;
                let position: i64 = row.get(1)?;
                if !in_book
                    && !fold(&scene_id).contains(&query)
                    && !format!("#{position}").contains(&query)
                    && !key.contains(&query)
                    && !fold(writer.as_deref().unwrap_or_default()).contains(&query)
                    && !sender
                        .as_deref()
                        .is_some_and(|s| format!("@{}", fold(s)).contains(&query))
                {
                    let mut found = false;
                    for i in [11, 12, 13, 14, 15] {
                        if let Some(value) = row.get::<_, Option<String>>(i)? {
                            let value = if i == 13 { format!("@{value}") } else { value };
                            if fold(&value).contains(&query) {
                                found = true;
                                break;
                            }
                        }
                    }
                    if !found {
                        continue;
                    }
                }
                book.count += 1;
                if req.project_id.as_ref().is_some_and(|id| *id != book.id) {
                    continue;
                }
                let action: String = row.get(4)?;
                let current = matches_review(
                    &action,
                    &row.get::<_, String>(5)?,
                    &row.get::<_, Vec<u8>>(6)?,
                    &row.get::<_, Vec<u8>>(7)?,
                )?;
                let phase = match action.as_str() {
                    "return" => {
                        counts.returned += 1;
                        Filter::Returned
                    }
                    _ if !current => {
                        counts.changed += 1;
                        Filter::Changed
                    }
                    "submit" => {
                        counts.pending += 1;
                        Filter::Pending
                    }
                    _ => {
                        counts.approved += 1;
                        Filter::Approved
                    }
                };
                let active = phase != Filter::Approved;
                counts.active += usize::from(active);
                if req.filter == phase || (req.filter == Filter::Active && active) {
                    results.push(Item {
                        book: idx,
                        scene_id,
                        position,
                        created_at: row.get(3)?,
                        version: row.get(2)?,
                        phase,
                    });
                }
            }
        }
        results.sort_unstable_by(|a, b| {
            let script = || (a.book, a.position).cmp(&(b.book, b.position));
            match req.order {
                Order::Newest => b.created_at.cmp(&a.created_at).then_with(script),
                Order::Oldest => a.created_at.cmp(&b.created_at).then_with(script),
                Order::Project => script(),
            }
        });
        let total = results.len();
        let page = req.page.min(total.saturating_sub(1) / PAGE);
        let mut items = Vec::new();
        let mut details=self.0.prepare(
            "SELECT s.title,s.status,e.revision,e.reviewer,e.note,e.author,e.username,sub.author,sub.username,
                    coalesce(a.writer,''),coalesce(a.version,0)
             FROM scene_reviews e JOIN temp.inbox_scenes s USING(project_id,scene_id)
             JOIN scene_reviews sub ON sub.project_id=e.project_id AND sub.scene_id=e.scene_id
                AND sub.version=e.version-(e.action<>'submit')
             LEFT JOIN scene_assignments a ON a.project_id=e.project_id AND a.scene_id=e.scene_id
             WHERE e.project_id=?1 AND e.scene_id=?2 AND e.version=?3"
        )?;
        for item in results.into_iter().skip(page * PAGE).take(PAGE) {
            let book = &books[item.book];
            items.push(details.query_row(params![book.id,item.scene_id,item.version],|r|Ok(json!({
                "id":book.id,"revision":book.revision,"project":book.title,
                "sceneId":item.scene_id,"position":item.position,"version":item.version,
                "createdAt":item.created_at,"phase":item.phase,"title":r.get::<_,String>(0)?,
                "status":r.get::<_,String>(1)?,"eventRevision":r.get::<_,i64>(2)?,
                "reviewer":r.get::<_,String>(3)?,"note":r.get::<_,String>(4)?,
                "author":r.get::<_,String>(5)?,"username":r.get::<_,Option<String>>(6)?,
                "submitter":r.get::<_,String>(7)?,"submittedBy":r.get::<_,Option<String>>(8)?,
                "writer":r.get::<_,String>(9)?,"assignmentVersion":r.get::<_,i64>(10)?
            })))?);
        }
        books.retain(|b| b.count > 0 || Some(&b.id) == req.project_id.as_ref());
        Ok(
            json!({"items":items,"projects":books,"reviewers":reviewers.into_values().collect::<Vec<_>>(),
            "counts":counts,"page":page,"size":PAGE,"total":total}),
        )
    }

    pub(crate) fn open_scene_review(
        &self,
        payload: Value,
        access: impl Serialize,
    ) -> Result<Value> {
        if !payload.is_object() {
            return Err(Error::Invalid("Expected a scene review"));
        }
        let Open {
            id,
            revision,
            scene_id,
            version,
            assignment_version,
        } = parse(payload)?;
        valid_id(&id)?;
        valid_id(&scene_id)?;
        let versions = self
            .0
            .query_row(
                "SELECT e.version,coalesce(a.version,0) FROM scene_reviews e
             LEFT JOIN scene_assignments a USING(project_id,scene_id)
             WHERE e.project_id=?1 AND e.scene_id=?2 ORDER BY e.version DESC LIMIT 1",
                params![id, scene_id],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()?;
        if versions != Some((version, assignment_version)) {
            return Err(Error::Conflict);
        }
        if self.paged_schedule(&id, revision)? {
            return self.0.query_row(
                "SELECT r.title,r.updated_at FROM temp.inbox_scenes s JOIN revisions r ON r.id=s.project_id
                 WHERE s.project_id=?1 AND s.scene_id=?2 AND r.revision=?3",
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
                .any(|s| s.id == scene_id && !s.omitted)
        {
            return Err(Error::Conflict);
        }
        Ok(json!({"project":project,"access":access}))
    }
}
