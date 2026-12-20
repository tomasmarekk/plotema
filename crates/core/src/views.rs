//! Saved table views and script collections live in the workspace, outside the script and its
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

// Only these internal names can be interpolated into SQL. Each library has
// independent IDs, quotas and names but the same ownership and version rules.
#[derive(Clone, Copy, PartialEq)]
enum Library {
    Dialogue,
    Cast,
    Targets,
    Collections,
}
impl Library {
    fn table(self) -> &'static str {
        match self {
            Self::Dialogue => "dialogue_views",
            Self::Cast => "cast_views",
            Self::Targets => "writing_targets",
            Self::Collections => "script_collections",
        }
    }
}

pub(super) fn init(db: &Connection) -> Result<()> {
    for table in [
        Library::Dialogue.table(),
        Library::Collections.table(),
        Library::Cast.table(),
        Library::Targets.table(),
    ] {
        db.execute_batch(&format!(
            "CREATE TABLE IF NOT EXISTS {table} (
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
         ) WITHOUT ROWID;"
        ))?;
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Column {
    pub(crate) id: String,
    pub(crate) width: u16,
    pub(crate) pinned: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Sort {
    pub(crate) column: String,
    pub(crate) direction: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Rule {
    pub(crate) column: String,
    pub(crate) op: String,
    pub(crate) value: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Group {
    pub(crate) rules: Vec<Rule>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Settings {
    pub(crate) locale: String,
    pub(crate) query: String,
    pub(crate) speaker: String,
    pub(crate) status: String,
    pub(crate) voice: String,
    pub(crate) columns: Vec<Column>,
    pub(crate) sorts: Vec<Sort>,
    pub(crate) groups: Vec<Group>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) since: Option<i64>,
}

fn text(value: &str, max: usize) -> bool {
    value.chars().count() <= max
        && !value
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
}

fn validate(input: &Value, head: i64) -> Result<()> {
    checked_settings(input, head).map(|_| ())
}

pub(crate) fn checked_settings(input: &Value, head: i64) -> Result<Settings> {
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
    Ok(s)
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct CastSettings {
    columns: Vec<String>,
    query: String,
    story: String,
    missing: String,
    sorts: Vec<Sort>,
    groups: Vec<Group>,
}

// Counts are derived from live credits, never editable character properties.
// A view stores just the criteria. It may outlive a referenced storyline.
fn cast_count(column: &str) -> bool {
    matches!(
        column,
        "count:lines"
            | "count:pending"
            | "count:recorded"
            | "count:pickup"
            | "count:scenes"
            | "count:words"
    )
}

fn validate_cast(input: &Value) -> Result<()> {
    let bad = || Invalid("Invalid character view");
    let s = CastSettings::deserialize(input).map_err(|_| bad())?;
    crate::interchange::sheet::check_cast_columns(&s.columns)?;
    if !s.story.is_empty() {
        check_id(&mut HashSet::new(), &s.story)?;
    }
    if !text(&s.query, 256)
        || (!s.missing.is_empty() && !s.columns.contains(&s.missing))
        || s.sorts.len() > 4
        || s.groups.len() > 6
        || &json!(s) != input
    {
        return Err(bad());
    }
    let available = |k: &String| k == "name" || cast_count(k) || s.columns.contains(k);
    let mut sorted = HashSet::new();
    for sort in &s.sorts {
        if !available(&sort.column)
            || !matches!(sort.direction.as_str(), "ascending" | "descending")
            || !sorted.insert(&sort.column)
        {
            return Err(bad());
        }
    }
    for group in &s.groups {
        if !(1..=8).contains(&group.rules.len()) {
            return Err(bad());
        }
        for rule in &group.rules {
            let value = rule.value.as_str();
            let op = rule.op.as_str();
            let valid = if cast_count(&rule.column) {
                matches!(op, "is" | "not" | "gt" | "gte" | "lt" | "lte")
                    && (1..=9).contains(&value.len())
                    && value.bytes().all(|c| c.is_ascii_digit())
            } else if matches!(op, "empty" | "filled") {
                value.is_empty()
            } else {
                matches!(op, "is" | "not" | "contains" | "lacks" | "starts")
                    && !value.trim().is_empty()
                    && text(value, 512)
            };
            if !available(&rule.column) || !valid {
                return Err(bad());
            }
        }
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

fn check_owner(
    table: &str,
    db: &Connection,
    id: &str,
    key: &str,
    owner: &str,
    version: i64,
) -> Result<()> {
    check_id(&mut HashSet::new(), key)?;
    if !(0..i64::MAX).contains(&version) {
        return Err(Invalid("Invalid view version"));
    }
    let existing: Option<(bool, bool, i64)> = db
        .query_row(
            &format!(
                "SELECT owner IS ?3, shared, version FROM {table}
         WHERE project_id=?1 AND view_id=?2"
            ),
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

fn list(
    library: Library,
    db: &Connection,
    id: &str,
    owner: &str,
    key: Option<&str>,
) -> Result<Value> {
    let table = library.table();
    // A fixed collection may contain ten thousand scene IDs. Read its settings
    // only when the writer opens it, never for every entry in the menu.
    let settings = if library != Library::Collections || key.is_some() {
        "settings"
    } else {
        "NULL"
    };
    let mut query = db.prepare_cached(&format!(
        "SELECT view_id,name,version,shared,author,owner=?2,{settings} FROM {table}
         WHERE project_id=?1 AND (owner=?2 OR shared=1) AND (?3 IS NULL OR view_id=?3) ORDER BY folded,view_id"
    ))?;
    let mut rows = query.query(params![id, owner, key])?;
    let mut result = Vec::new();
    while let Some(row) = rows.next()? {
        let mut item = json!({
            "viewId":row.get::<_,String>(0)?,
            "name":row.get::<_,String>(1)?,
            "version":row.get::<_,i64>(2)?,
            "shared":row.get::<_,bool>(3)?,
            "author":row.get::<_,String>(4)?,
            "canEdit":row.get::<_,bool>(5)?,
        });
        if let Some(raw) = row.get::<_, Option<String>>(6)? {
            item["settings"] = serde_json::from_str(&raw).map_err(|_| Corrupt)?;
        }
        result.push(item);
    }
    if key.is_some() {
        return result.pop().ok_or(NotFound);
    }
    Ok(Value::Array(result))
}

fn save(
    library: Library,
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
    let table = library.table();
    check_owner(table, db, id, &view_id, owner, version)?;
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 64 || name.contains(char::is_control) {
        return Err(Invalid("A view name must have 1–64 characters on one line"));
    }
    let folded = name.to_lowercase();
    match library {
        Library::Dialogue => validate(&settings, head)?,
        Library::Cast => validate_cast(&settings)?,
        Library::Targets => crate::writing_targets::validate(&settings, head)?,
        Library::Collections => crate::collections::validate(&settings)?,
    }
    if db
        .prepare_cached(&format!(
            "SELECT 1 FROM {table} WHERE project_id=?1 AND owner=?2 AND folded=?3 AND view_id<>?4"
        ))?
        .exists(params![id, owner, folded, view_id])?
    {
        return Err(Invalid("You already have a view with this name"));
    }
    let (own, total): (i64, i64) = db.query_row(
        &format!(
            "SELECT count(*) FILTER (WHERE owner=?2), count(*) FILTER (WHERE shared=1)
         FROM {table} WHERE project_id=?1 AND view_id<>?3"
        ),
        params![id, owner, view_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if own >= MAX_OWNED || (shared && total >= MAX_SHARED) {
        return Err(Invalid(match library {
            Library::Dialogue => "Too many dialogue views",
            Library::Cast => "Too many character views",
            Library::Targets => "Too many writing targets",
            Library::Collections => "Too many script collections",
        }));
    }
    // Authorization, version check and write share one IMMEDIATE transaction.
    let next = version + 1;
    db.execute(
        &format!("INSERT INTO {table}(project_id,view_id,owner,author,version,name,folded,shared,settings)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)
         ON CONFLICT(project_id,view_id) DO UPDATE SET author=excluded.author,
         version=excluded.version,name=excluded.name,folded=excluded.folded,
         shared=excluded.shared,settings=excluded.settings"),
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
        let library = match action {
            "viewList" | "viewSave" | "viewDelete" => Library::Dialogue,
            "castViewList" | "castViewSave" | "castViewDelete" => Library::Cast,
            "targetList" | "targetSave" | "targetDelete" => Library::Targets,
            "collectionList" | "collectionRead" | "collectionSave" | "collectionDelete" => {
                Library::Collections
            }
            _ => return Err(Invalid("Invalid view action")),
        };
        let table = library.table();
        let fields = payload
            .as_object_mut()
            .ok_or(Invalid("Expected view settings"))?;
        let Some(Value::String(id)) = fields.remove("id") else {
            return Err(Invalid("Missing project ID"));
        };
        let db = &self.0;
        let (owner, author) = caller.principal();
        let head: i64 = db
            .query_row(
                "SELECT revision FROM projects WHERE id=?1 AND archived=0",
                [&id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(NotFound)?;
        match action {
            "viewList" | "castViewList" | "collectionList" | "targetList" if fields.is_empty() => {
                list(library, db, &id, &owner, None)
            }
            "collectionRead" if fields.len() == 1 => {
                let key = fields
                    .get("viewId")
                    .and_then(Value::as_str)
                    .ok_or(Invalid("Missing collection ID"))?;
                list(library, db, &id, &owner, Some(key))
            }
            "viewSave" | "castViewSave" | "collectionSave" | "targetSave" => {
                if library == Library::Targets {
                    let revision = fields
                        .remove("revision")
                        .and_then(|v| v.as_i64())
                        .ok_or(Invalid("Missing project revision"))?;
                    if revision != head {
                        return Err(Conflict);
                    }
                }
                save(library, db, &id, &owner, author, head, parse(payload)?)
            }
            "viewDelete" | "castViewDelete" | "collectionDelete" | "targetDelete" => {
                let Delete { view_id, version } = parse(payload)?;
                if version <= 0 {
                    return Err(Invalid("Expected a saved view version"));
                }
                check_owner(table, db, &id, &view_id, &owner, version)?;
                // Retire the ID without retaining any personal settings. A
                // delayed update can never land on a newly created view.
                db.execute(
                    &format!("UPDATE {table} SET owner=NULL,author='',name='',folded='',shared=0,settings=''
                     WHERE project_id=?1 AND view_id=?2"),params![id,view_id]
                )?;
                Ok(Value::Null)
            }
            _ => Err(Invalid("Invalid view request")),
        }
    }
}
