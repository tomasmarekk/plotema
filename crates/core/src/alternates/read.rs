use super::{AlternateConflict, Invalid, Library, Result, valid_id};
use crate::history;
use regex::bytes::{Regex, RegexBuilder};
use rusqlite::{OptionalExtension, Row, params, types::ValueRef};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Index {
    query: Option<String>,
}

#[derive(Default)]
struct Counts {
    count: usize,
    mine: usize,
    shared: usize,
    preferred: Option<String>,
}

fn matcher(query: Option<&str>) -> Result<Option<Regex>> {
    let text = query.unwrap_or_default();
    if text.len() > 1024 {
        return Err(Invalid("Alternative search exceeds 1024 bytes"));
    }
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    RegexBuilder::new(&regex::escape(trimmed))
        .case_insensitive(true)
        .build()
        .map(Some)
        .map_err(|_| Invalid("Invalid alternative search"))
}

fn matches(row: &Row<'_>, filter: Option<&Regex>) -> Result<bool> {
    let Some(filter) = filter else {
        return Ok(true);
    };
    for key in ["wording", "note", "username", "display_name"] {
        if let ValueRef::Text(text) = row.get_ref(key)?
            && filter.is_match(text)
        {
            return Ok(true);
        }
    }
    Ok(match row.get_ref("author_kind")? {
        ValueRef::Text(b"desktop") => filter.is_match(b"Desktop"),
        ValueRef::Text(b"shared") => filter.is_match(b"Shared workspace"),
        _ => false,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Page {
    line_id: Option<String>,
    line_ids: Option<Vec<String>>,
    after: Option<String>,
    version: Option<i64>,
    query: Option<String>,
}

const VISIBLE: &str = "FROM alternates a LEFT JOIN alternate_pins p
     ON p.project_id=a.project_id AND p.principal=?2 AND p.line_id=a.line_id AND p.alt_id=a.alt_id
     WHERE a.project_id=?1 AND (a.owner=?2 OR a.shared=1)";

const FIELDS: &str = "SELECT a.alt_id,a.line_id,a.kind,a.revision,a.version,a.owner=?2,a.shared,
            p.alt_id IS NOT NULL,a.wording,a.note,a.base_text,a.updated_at,
            a.author_kind,a.username,a.display_name,
            (SELECT spans FROM alternate_emphasis WHERE project_id=a.project_id AND alt_id=a.alt_id)";

fn item(row: &Row<'_>) -> rusqlite::Result<Value> {
    let mut value = json!({
        "altId":row.get::<_,String>(0)?,
        "lineId":row.get::<_,String>(1)?,
        "kind":row.get::<_,String>(2)?,
        "revision":row.get::<_,i64>(3)?,
        "version":row.get::<_,i64>(4)?,
        "owned":row.get::<_,bool>(5)?,
        "shared":row.get::<_,bool>(6)?,
        "preferred":row.get::<_,bool>(7)?,
        "text":row.get::<_,String>(8)?,
        "note":row.get::<_,String>(9)?,
        "baseText":row.get::<_,String>(10)?,
        "updatedAt":row.get::<_,i64>(11)?,
        "author":history::author(row,12)?,
    });
    if let Some(spans) = super::library::read_emphasis(row, 15)? {
        value["emphasis"] = json!(spans);
    }
    Ok(value)
}

impl Library<'_> {
    fn version(&self) -> Result<i64> {
        Ok(self.db.query_row(
            "SELECT coalesce(sum(version),0) FROM alternate_versions
             WHERE project_id=?1 AND principal IN ('',?2)",
            params![self.id, self.owner],
            |row| row.get(0),
        )?)
    }

    pub(super) fn item(&self, key: &str) -> Result<Value> {
        self.db
            .prepare_cached(&format!("{FIELDS} {VISIBLE} AND a.alt_id=?3"))?
            .query_row(params![self.id, self.owner, key], item)
            .optional()?
            .ok_or(AlternateConflict)
    }

    pub(super) fn index(&self, input: Index) -> Result<Value> {
        // Count only proposals the caller may see. Never join another
        // writer's preferences, including for a shared proposal.
        let search = matcher(input.query.as_deref())?;
        let fields = if search.is_some() {
            ",a.wording,a.note,a.username,a.display_name,a.author_kind"
        } else {
            ""
        };
        let mut query = self.db.prepare_cached(&format!(
            "SELECT a.line_id,a.kind,a.owner=?2,a.shared,p.alt_id{fields} {VISIBLE}"
        ))?;
        let mut rows = query.query(params![self.id, self.owner])?;
        let mut counts = BTreeMap::<(String, String), Counts>::new();
        while let Some(row) = rows.next()? {
            if !matches(row, search.as_ref())? {
                continue;
            }
            let total = counts.entry((row.get(0)?, row.get(1)?)).or_default();
            total.count += 1;
            total.mine += usize::from(row.get::<_, bool>(2)?);
            total.shared += usize::from(row.get::<_, bool>(3)?);
            if let Some(key) = row.get(4)? {
                total.preferred = Some(key);
            }
        }
        let lines: Vec<_> = counts
            .into_iter()
            .map(|((line, kind), total)| {
                json!({
                    "lineId":line,"kind":kind,"count":total.count,
                    "mine":total.mine,"shared":total.shared,"preferred":total.preferred
                })
            })
            .collect();
        Ok(json!({"head":self.head,"version":self.version()?,"lines":lines}))
    }

    pub(super) fn page(&self, input: Page) -> Result<Value> {
        if let Some(line) = &input.line_id {
            valid_id(line)?;
        }
        if let Some(id) = &input.after {
            valid_id(id)?;
        }
        let version = self.version()?;
        if let Some(expected) = input.version {
            if expected < 0 {
                return Err(Invalid("Invalid alternatives cursor"));
            }
            if version != expected {
                return Err(AlternateConflict);
            }
        }
        let (filter, selection) = if let Some(lines) = input.line_ids {
            if input.line_id.is_some() || lines.is_empty() || lines.len() > 256 {
                return Err(Invalid("Invalid line selection"));
            }
            for line in &lines {
                valid_id(line)?;
            }
            let ids =
                serde_json::to_string(&lines).map_err(|_| Invalid("Invalid line selection"))?;
            (
                " AND a.line_id IN (SELECT value FROM json_each(?4))",
                Some(ids),
            )
        } else if let Some(line) = input.line_id {
            (" AND a.line_id=?4", Some(line))
        } else {
            ("", None)
        };
        let search = matcher(input.query.as_deref())?;
        let mut query = self.db.prepare_cached(&format!(
            "{FIELDS} {VISIBLE} AND a.alt_id>?3{filter} ORDER BY a.alt_id"
        ))?;
        let after = input.after.as_deref().unwrap_or_default();
        let mut rows = if let Some(value) = selection {
            query.query(params![self.id, self.owner, after, value])?
        } else {
            query.query(params![self.id, self.owner, after])?
        };
        let mut result = json!({"head":self.head,"version":version});
        let mut items: Vec<Value> = Vec::new();
        let mut bytes = 0;
        while let Some(row) = rows.next()? {
            if !matches(row, search.as_ref())? {
                continue;
            }
            let value = item(row)?;
            bytes += serde_json::to_vec(&value)
                .map_err(|_| crate::Error::Corrupt)?
                .len()
                + 1;
            if !items.is_empty() && (items.len() == 100 || bytes > 1024 * 1024) {
                result["nextAfter"] = items.last().unwrap()["altId"].clone();
                break;
            }
            items.push(value);
        }
        result["items"] = Value::Array(items);
        Ok(result)
    }
}
