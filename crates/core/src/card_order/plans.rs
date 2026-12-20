//! Personal arrangements are separate from script history. A shared plan
//! exposes only the order and its attribution to other project editors.
use super::{Order, arrange};
use crate::{
    Caller,
    Error::{Conflict, Corrupt, Forbidden, Invalid, NotFound},
    Result,
    model::{MAX_BYTES, Project},
    parse,
};
use miniz_oxide::{deflate::compress_to_vec_zlib, inflate::decompress_to_vec_zlib_with_limit};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

pub(crate) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS card_plans (
            project_id TEXT NOT NULL,
            plan_id TEXT NOT NULL,
            revision INTEGER NOT NULL,
            version INTEGER NOT NULL,
            owner TEXT NOT NULL,
            author TEXT NOT NULL,
            name TEXT NOT NULL,
            folded TEXT NOT NULL,
            shared INTEGER NOT NULL,
            arrangement BLOB NOT NULL,
            PRIMARY KEY (project_id,plan_id),
            FOREIGN KEY (project_id,revision) REFERENCES revisions(id,revision),
            UNIQUE (project_id,owner,folded)
         ) WITHOUT ROWID;",
    )?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Save {
    plan_id: Option<String>,
    version: Option<i64>,
    name: String,
    shared: bool,
    order: Order,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Get {
    plan_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Delete {
    plan_id: String,
    version: i64,
}

fn info(row: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "planId":row.get::<_, String>(0)?,
        "name":row.get::<_, String>(1)?,
        "revision":row.get::<_, i64>(2)?,
        "version":row.get::<_, i64>(3)?,
        "shared":row.get::<_, bool>(4)?,
        "author":row.get::<_, String>(5)?,
        "owned":row.get::<_, bool>(6)?,
    }))
}

fn owned(db: &Connection, id: &str, owner: &str, key: &str, version: i64) -> Result<()> {
    if !(1..i64::MAX).contains(&version) {
        return Err(Invalid("Expected a saved plan version"));
    }
    let existing: Option<(bool, i64)> = db
        .query_row(
            "SELECT owner=?2,version FROM card_plans
             WHERE project_id=?1 AND (owner=?2 OR shared=1) AND plan_id=?3",
            params![id, owner, key],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match existing {
        Some((true, current)) if current == version => Ok(()),
        Some((false, _)) => Err(Forbidden),
        _ => Err(Conflict),
    }
}

pub(super) fn access(
    db: &Connection,
    id: &str,
    caller: Caller<'_>,
    action: &str,
    payload: Value,
) -> Result<Value> {
    let (owner, _) = caller.principal();
    if !db
        .prepare_cached("SELECT 1 FROM projects WHERE id=?1 AND archived=0")?
        .exists([id])?
    {
        return Err(NotFound);
    }
    match action {
        "cardPlanList" if payload.as_object().is_some_and(|v| v.is_empty()) => {
            let mut query = db.prepare_cached(
                "SELECT plan_id,name,revision,version,shared,author,owner=?2 FROM card_plans
                 WHERE project_id=?1 AND (owner=?2 OR shared=1) ORDER BY folded,plan_id",
            )?;
            let rows = query.query_map(params![id, owner], info)?;
            Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
        }
        "cardPlanGet" => {
            let Get { plan_id } = parse(payload)?;
            let (mut plan, data): (Value, Vec<u8>) = db
                .query_row(
                    "SELECT plan_id,name,revision,version,shared,author,owner=?2,arrangement
                     FROM card_plans WHERE project_id=?1 AND (owner=?2 OR shared=1) AND plan_id=?3",
                    params![id, owner, plan_id],
                    |row| Ok((info(row)?, row.get(7)?)),
                )
                .optional()?
                .ok_or(NotFound)?;
            // Stale proposals remain inspectable even when the script has
            // since gained or lost scenes. Apply always validates anew.
            let bytes = decompress_to_vec_zlib_with_limit(&data, MAX_BYTES).map_err(|_| Corrupt)?;
            let order: Order = serde_json::from_slice(&bytes).map_err(|_| Corrupt)?;
            plan["order"] = json!(order);
            Ok(plan)
        }
        "cardPlanDelete" => {
            let Delete { plan_id, version } = parse(payload)?;
            owned(db, id, &owner, &plan_id, version)?;
            db.execute(
                "DELETE FROM card_plans WHERE project_id=?1 AND plan_id=?2",
                params![id, plan_id],
            )?;
            Ok(Value::Null)
        }
        _ => Err(Invalid("Invalid card plan request")),
    }
}

pub(super) fn save(
    db: &Connection,
    project: Project,
    caller: Caller<'_>,
    input: Save,
    paged: bool,
) -> Result<Value> {
    let (owner, author) = caller.principal();
    let id = &project.id;
    let (plan_id, version) = match (input.plan_id, input.version) {
        (None, None) => (Uuid::new_v4().to_string(), 1),
        (Some(key), Some(version)) => {
            owned(db, id, &owner, &key, version)?;
            (key, version + 1)
        }
        _ => return Err(Invalid("Provide both a plan ID and version when updating")),
    };
    let name = input.name.trim();
    if name.is_empty() || name.chars().count() > 64 || name.contains(char::is_control) {
        return Err(Invalid("A plan name must have 1–64 characters on one line"));
    }
    let folded = name.to_lowercase();
    if db.prepare_cached(
        "SELECT 1 FROM card_plans WHERE project_id=?1 AND owner=?2 AND folded=?3 AND plan_id<>?4"
    )?.exists(params![id,owner,folded,plan_id])? {
        return Err(Invalid("You already have a plan with this name"));
    }
    let (own, shared): (i64, i64) = db.query_row(
        "SELECT count(*) FILTER (WHERE owner=?2), count(*) FILTER (WHERE shared=1)
         FROM card_plans WHERE project_id=?1 AND plan_id<>?3",
        params![id, owner, plan_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if own >= 128 || (input.shared && shared >= 64) {
        return Err(Invalid("Too many scene card plans"));
    }
    let checked = arrange(project, &input.order, paged)?;
    let data = serde_json::to_vec(&input.order).map_err(|_| Invalid("Invalid card order"))?;
    let compressed = compress_to_vec_zlib(&data, 3);
    if version == 1 {
        db.execute(
            "INSERT INTO card_plans(project_id,plan_id,revision,version,owner,author,name,folded,shared,arrangement)
             VALUES (?1,?2,?3,1,?4,?5,?6,?7,?8,?9)",
            params![checked.id,plan_id,checked.revision,owner,author,name,folded,input.shared,compressed],
        )?;
    } else {
        db.execute(
            "UPDATE card_plans SET revision=?3,version=?4,author=?5,name=?6,folded=?7,shared=?8,arrangement=?9
             WHERE project_id=?1 AND plan_id=?2",
            params![checked.id,plan_id,checked.revision,version,author,name,folded,input.shared,compressed],
        )?;
    }
    Ok(json!({
        "planId":plan_id,"name":name,"revision":checked.revision,"version":version,
        "owned":true,"author":author,"shared":input.shared,"order":input.order
    }))
}
