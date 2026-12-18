//! Read a schedule page without loading dialogue for off-screen scenes.
use super::Assignment;
use crate::{
    Caller,
    Error::{Invalid, NotFound},
    Result, Store,
    model::{check_id, valid_id},
    writing_targets::date,
};
use rusqlite::params;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use unicode_normalization::UnicodeNormalization;

const PAGE: usize = 40;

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
}

fn fold(text: &str) -> String {
    text.trim().nfc().collect::<String>().to_lowercase()
}

impl Store {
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

    pub(super) fn assignment_page(
        &self,
        id: &str,
        revision: i64,
        view: View,
        caller: Caller<'_>,
    ) -> Result<Value> {
        if !date(&view.today)
            || !view.offset.is_multiple_of(PAGE)
            || view.query.chars().count() > 160
        {
            return Err(Invalid("Invalid schedule page"));
        }
        if let Some(target) = &view.locate {
            valid_id(target)?;
        }
        let mut targets = HashSet::new();
        if let Some(ids) = &view.ids {
            if ids.is_empty()
                || ids.len() > PAGE
                || view.offset != 0
                || !view.query.is_empty()
                || view.filter != Filter::All
                || view.locate.is_some()
            {
                return Err(Invalid("Invalid schedule selection"));
            }
            for key in ids {
                check_id(&mut targets, key)?;
            }
        }
        let mine = match caller {
            Caller::Named(u) | Caller::Managed(u) => fold(&format!("@{}", u.username)),
            _ if view.filter == Filter::Mine => {
                return Err(Invalid("A personal schedule requires an account"));
            }
            _ => String::new(),
        };
        let term = fold(&view.query);
        let mut read = self.0.prepare(
            "SELECT s.scene_id,s.position,s.title,s.status,a.writer,a.brief,a.deadline,a.urgent
             FROM temp.inbox_scenes s LEFT JOIN scene_assignments a USING(project_id,scene_id)
             WHERE s.project_id=?1 ORDER BY s.position",
        )?;
        let mut rows = read.query([id])?;
        let mut found = vec![];
        let mut locate = None;
        while let Some(row) = rows.next()? {
            let key: String = row.get(0)?;
            if !targets.is_empty() && !targets.contains(key.as_str()) {
                continue;
            }
            let position = row.get::<_, i64>(1)? as usize;
            let open = row.get::<_, String>(3)? != "final";
            let writer = row.get::<_, Option<String>>(4)?.unwrap_or_default();
            let deadline = row.get::<_, Option<String>>(6)?.unwrap_or_default();
            if !match view.filter {
                Filter::All => true,
                Filter::Open => open,
                Filter::Mine => open && fold(&writer) == mine,
                Filter::Late => open && !deadline.is_empty() && deadline < view.today,
                Filter::Today => open && deadline == view.today,
                Filter::Urgent => open && row.get::<_, Option<bool>>(7)?.unwrap_or(false),
                Filter::Unassigned => open && writer.is_empty(),
            } {
                continue;
            }
            if !term.is_empty()
                && !fold(&key).contains(&term)
                && !fold(&writer).contains(&term)
                && !format!("#{position}").contains(&term)
                && !deadline.contains(&term)
                && !fold(&row.get::<_, String>(2)?).contains(&term)
                && !fold(&row.get::<_, Option<String>>(5)?.unwrap_or_default()).contains(&term)
            {
                continue;
            }
            if view.locate.as_ref() == Some(&key) {
                locate = Some(found.len() / PAGE * PAGE);
            }
            found.push((key, position - 1));
        }
        if (!targets.is_empty() && found.len() != targets.len())
            || (view.locate.is_some() && locate.is_none())
        {
            return Err(NotFound);
        }
        let offset =
            locate.unwrap_or_else(|| view.offset.min(found.len().saturating_sub(1) / PAGE * PAGE));
        let mut detail=self.0.prepare_cached("SELECT version,writer,deadline,urgent,brief,author FROM scene_assignments WHERE project_id=?1 AND scene_id=?2")?;
        let mut tasks = vec![];
        for (scene, position) in found.iter().skip(offset).take(PAGE) {
            use rusqlite::OptionalExtension;
            let entry = detail
                .query_row(params![id, scene], Assignment::read)
                .optional()?
                .unwrap_or_default();
            let mut task = self.assignment_size(id, revision, scene, *position)?;
            task["index"] = json!(position);
            task.as_object_mut()
                .unwrap()
                .extend(json!(entry).as_object().unwrap().clone());
            tasks.push(task);
        }
        Ok(
            json!({"revision":revision,"offset":offset,"pageSize":PAGE,"matches":found.len(),"rows":tasks}),
        )
    }
}
