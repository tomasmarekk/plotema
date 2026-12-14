//! Saved dialogue views live in the workspace, outside the script and its
//! revision history. The caller supplies settings, never the owner's identity.
use crate::{
    Caller,
    Error::{Conflict, Corrupt, Forbidden, Invalid, NotFound},
    Result, Store,
    model::{check_id, check_locale},
    parse,
    report::{MAX_COLUMNS, check_column},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

const MAX_OWNED: i64 = 128;
const MAX_SHARED: i64 = 64;

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS dialogue_views (
            project_id TEXT NOT NULL REFERENCES projects(id),
            view_id TEXT NOT NULL,
            owner TEXT,
            author TEXT NOT NULL,
            version INTEGER NOT NULL,
            name TEXT NOT NULL,
            folded TEXT NOT NULL,
            shared INTEGER NOT NULL,
            settings TEXT NOT NULL,
            PRIMARY KEY (project_id,view_id),
            UNIQUE (project_id,owner,folded)
         ) WITHOUT ROWID;",
    )?;
    Ok(())
}

fn principal(caller: Caller<'_>) -> (String, &str) {
    match caller {
        Caller::Desktop => ("desktop".into(), "Desktop"),
        Caller::Shared => ("shared".into(), "Shared workspace"),
        Caller::Named(user) => (format!("named:{}", user.username), &user.display_name),
        Caller::Managed(user) => (format!("managed:{}", user.username), &user.display_name),
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Column {
    id: String,
    width: u16,
    pinned: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Sort {
    column: String,
    direction: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Rule {
    column: String,
    op: String,
    value: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Group {
    rules: Vec<Rule>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    locale: String,
    query: String,
    speaker: String,
    status: String,
    voice: String,
    columns: Vec<Column>,
    sorts: Vec<Sort>,
    groups: Vec<Group>,
    #[serde(skip_serializing_if = "Option::is_none")]
    since: Option<i64>,
}

fn text(value: &str, max: usize) -> bool {
    value.chars().count() <= max
        && !value
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
}

fn validate(input: &Value, head: i64) -> Result<()> {
    let s = Settings::deserialize(input).map_err(|_| Invalid("Invalid view settings"))?;
    if !s.locale.is_empty() {
        check_locale(&s.locale)?;
    }
    if !s.speaker.is_empty() {
        check_id(&mut HashSet::new(), &s.speaker)?;
    }
    if !text(&s.query, 256)
        || !matches!(
            s.status.as_str(),
            "" | "draft" | "review" | "final" | "missing"
        )
        || !matches!(s.voice.as_str(), "" | "pending" | "recorded" | "pickup")
        || s.since.is_some_and(|n| !(1..=head).contains(&n))
        || !(1..=MAX_COLUMNS).contains(&s.columns.len())
        || s.columns.iter().filter(|c| c.pinned).count() > 3
        || s.sorts.len() > 4
        || s.groups.len() > 6
    {
        return Err(Invalid("Invalid dialogue view filters or limits"));
    }
    let mut visible = HashSet::new();
    for column in &s.columns {
        check_column(&column.id)?;
        if !(96..=720).contains(&column.width) || !visible.insert(&column.id) {
            return Err(Invalid("Invalid width or duplicate column"));
        }
    }
    let mut sorted = HashSet::new();
    for order in &s.sorts {
        check_column(&order.column)?;
        if !matches!(order.direction.as_str(), "ascending" | "descending")
            || !sorted.insert(&order.column)
        {
            return Err(Invalid("Invalid or duplicate dialogue sort"));
        }
    }
    for group in &s.groups {
        if !(1..=8).contains(&group.rules.len()) {
            return Err(Invalid("Expected one to eight rules in each view group"));
        }
        for rule in &group.rules {
            check_column(&rule.column)?;
            if !matches!(
                rule.op.as_str(),
                "is" | "not"
                    | "contains"
                    | "lacks"
                    | "starts"
                    | "empty"
                    | "filled"
                    | "gt"
                    | "lt"
                    | "gte"
                    | "lte"
            ) || !text(&rule.value, 512)
            {
                return Err(Invalid("Invalid view rule"));
            }
        }
    }
    // Serde also accepts positional arrays for structs. Persist only the
    // object form understood by every client, including nested rule objects.
    if &json!(s) != input {
        return Err(Invalid("Expected named view settings"));
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Save {
    view_id: String,
    version: i64,
    name: String,
    shared: bool,
    settings: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Delete {
    view_id: String,
    version: i64,
}

fn check_owner(db: &Connection, id: &str, key: &str, owner: &str, version: i64) -> Result<()> {
    check_id(&mut HashSet::new(), key)?;
    if !(0..i64::MAX).contains(&version) {
        return Err(Invalid("Invalid view version"));
    }
    let existing: Option<(bool, bool, i64)> = db
        .query_row(
            "SELECT owner IS ?3, shared, version FROM dialogue_views
         WHERE project_id=?1 AND view_id=?2",
            params![id, key, owner],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    match existing {
        None if version == 0 => Ok(()),
        Some((true, _, current)) if version == current => Ok(()),
        Some((false, true, _)) if version != 0 => Err(Forbidden),
        // A missing, private, retired or outdated ID cannot be overwritten.
        _ => Err(Conflict),
    }
}

fn list(db: &Connection, id: &str, owner: &str) -> Result<Value> {
    let mut query = db.prepare_cached(
        "SELECT view_id,name,version,shared,author,owner=?2,settings FROM dialogue_views
         WHERE project_id=?1 AND (owner=?2 OR shared=1) ORDER BY folded,view_id",
    )?;
    let mut rows = query.query(params![id, owner])?;
    let mut result = Vec::new();
    while let Some(row) = rows.next()? {
        let settings: Value =
            serde_json::from_str(&row.get::<_, String>(6)?).map_err(|_| Corrupt)?;
        result.push(json!({
            "viewId":row.get::<_,String>(0)?,
            "name":row.get::<_,String>(1)?,
            "version":row.get::<_,i64>(2)?,
            "shared":row.get::<_,bool>(3)?,
            "author":row.get::<_,String>(4)?,
            "canEdit":row.get::<_,bool>(5)?,
            "settings":settings,
        }));
    }
    Ok(Value::Array(result))
}

fn save(
    db: &Connection,
    id: &str,
    owner: &str,
    author: &str,
    head: i64,
    input: Save,
) -> Result<Value> {
    let Save {
        view_id,
        version,
        name,
        shared,
        settings,
    } = input;
    check_owner(db, id, &view_id, owner, version)?;
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 64 || name.contains(char::is_control) {
        return Err(Invalid("A view name must have 1–64 characters on one line"));
    }
    let folded = name.to_lowercase();
    validate(&settings, head)?;
    if db.prepare_cached(
        "SELECT 1 FROM dialogue_views WHERE project_id=?1 AND owner=?2 AND folded=?3 AND view_id<>?4"
    )?.exists(params![id,owner,folded,view_id])? {
        return Err(Invalid("You already have a view with this name"));
    }
    let (own, total): (i64, i64) = db.query_row(
        "SELECT count(*) FILTER (WHERE owner=?2), count(*) FILTER (WHERE shared=1)
         FROM dialogue_views WHERE project_id=?1 AND view_id<>?3",
        params![id, owner, view_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if own >= MAX_OWNED || (shared && total >= MAX_SHARED) {
        return Err(Invalid("Too many dialogue views"));
    }
    // Authorization, version check and write share one IMMEDIATE transaction.
    let next = version + 1;
    db.execute(
        "INSERT INTO dialogue_views(project_id,view_id,owner,author,version,name,folded,shared,settings)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)
         ON CONFLICT(project_id,view_id) DO UPDATE SET author=excluded.author,
         version=excluded.version,name=excluded.name,folded=excluded.folded,
         shared=excluded.shared,settings=excluded.settings",
        params![id,view_id,owner,author,next,name,folded,shared,settings.to_string()],
    )?;
    Ok(
        json!({"viewId":view_id,"name":name,"version":next,"shared":shared,
              "author":author,"canEdit":true,"settings":settings}),
    )
}

impl Store {
    pub(super) fn views(
        &self,
        action: &str,
        mut payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let fields = payload
            .as_object_mut()
            .ok_or(Invalid("Expected view settings"))?;
        let Some(Value::String(id)) = fields.remove("id") else {
            return Err(Invalid("Missing project ID"));
        };
        let db = &self.0;
        let (owner, author) = principal(caller);
        let head: i64 = db
            .query_row(
                "SELECT revision FROM projects WHERE id=?1 AND archived=0",
                [&id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(NotFound)?;
        match action {
            "viewList" if fields.is_empty() => list(db, &id, &owner),
            "viewSave" => save(db, &id, &owner, author, head, parse(payload)?),
            "viewDelete" => {
                let Delete { view_id, version } = parse(payload)?;
                if version <= 0 {
                    return Err(Invalid("Expected a saved view version"));
                }
                check_owner(db, &id, &view_id, &owner, version)?;
                // Retire the ID without retaining any personal settings. A
                // delayed update can never land on a newly created view.
                db.execute(
                    "UPDATE dialogue_views SET owner=NULL,author='',name='',folded='',shared=0,settings=''
                     WHERE project_id=?1 AND view_id=?2",params![id,view_id]
                )?;
                Ok(Value::Null)
            }
            _ => Err(Invalid("Invalid dialogue view request")),
        }
    }
}
