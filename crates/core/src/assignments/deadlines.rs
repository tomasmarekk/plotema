//! Give each writer an independent sequence of available writing days.
//! Calendar days stay independent of time zones and daylight saving time.
use super::{Assignment, Target};
use crate::{
    Error::{Conflict, Invalid},
    Result, Store,
    calendar::Date,
    model::{Project, Status},
    writing_targets::date,
};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Plan {
    start: String,
    days: u8,
    limit: u8,
    // Only saves carry the exact set of dates the editor reviewed.
    deadlines: Option<HashMap<String, String>>,
}

#[derive(Default)]
struct Queue {
    offset: i64,
    occupied: HashMap<String, u8>,
}

pub(super) fn writer(name: &str) -> String {
    name.trim().nfc().collect::<String>().to_lowercase()
}

impl Plan {
    pub(super) fn validate(&self, preview: bool) -> Result<()> {
        if !date(&self.start)
            || !(1..=127).contains(&self.days)
            || !(1..=100).contains(&self.limit)
            || self.deadlines.is_some() == preview
        {
            return Err(Invalid("Invalid deadline plan"));
        }
        Ok(())
    }

    pub(super) fn schedule(
        &self,
        store: &Store,
        id: &str,
        project: Option<&Project>,
        entries: &HashMap<String, Assignment>,
        targets: &[Target],
    ) -> Result<HashMap<String, String>> {
        let start = Date::parse(&self.start).ok_or(Invalid("Invalid start date"))?;
        let selected: HashSet<_> = targets.iter().map(|t| t.id.as_str()).collect();
        let mut queues = HashMap::<String, Queue>::new();
        let mut ordered = Vec::with_capacity(targets.len());

        // Both editors reserve capacity against every active scene, even
        // when the author is looking at just one day or a filtered page.
        let mut observe = |key: &str, complete: bool, name: &str, deadline: &str| -> Result<()> {
            if selected.contains(key) {
                if complete {
                    return Err(Invalid("Only unfinished scenes can be scheduled"));
                }
                ordered.push(key.to_owned());
            } else if !complete && !deadline.is_empty() {
                let queue = queues.entry(writer(name)).or_default();
                let used = queue.occupied.entry(deadline.to_owned()).or_default();
                *used = used.saturating_add(1);
            }
            Ok(())
        };
        if let Some(project) = project {
            for scene in project.scenes.iter().filter(|s| !s.omitted) {
                let (name, deadline) = entries
                    .get(&scene.id)
                    .map(|r| (r.writer.as_str(), r.deadline.as_str()))
                    .unwrap_or_default();
                observe(
                    &scene.id,
                    matches!(scene.status, Status::Final),
                    name,
                    deadline,
                )?;
            }
        } else {
            // The assignment map contains only the requested rows. Read other
            // writers' occupied dates without retrieving briefs or script text.
            let mut query = store.0.prepare(
                "SELECT s.scene_id, s.status='final', coalesce(a.writer,''), coalesce(a.deadline,'')
                 FROM temp.inbox_scenes s LEFT JOIN scene_assignments a USING(project_id,scene_id)
                 WHERE s.project_id=?1 ORDER BY s.position"
            )?;
            let mut rows = query.query([id])?;
            while let Some(row) = rows.next()? {
                observe(
                    &row.get::<_, String>(0)?,
                    row.get(1)?,
                    &row.get::<_, String>(2)?,
                    &row.get::<_, String>(3)?,
                )?;
            }
        }
        if ordered.len() != selected.len() {
            return Err(Conflict);
        }
        let mut proposed = HashMap::new();
        for scene in ordered {
            let key = entries
                .get(&scene)
                .map(|row| writer(&row.writer))
                .unwrap_or_default();
            let queue = queues.entry(key).or_default();
            // Each queue only moves forward, even on projects where every
            // existing reservation belongs to a single writer.
            loop {
                let weekday = (start.weekday() + queue.offset) % 7;
                if self.days & (1 << weekday) != 0 {
                    let day = start.offset(queue.offset);
                    if day.len() != 10 {
                        return Err(Invalid("Deadline exceeds calendar range"));
                    }
                    let used = queue.occupied.entry(day.clone()).or_default();
                    if *used < self.limit {
                        *used += 1;
                        proposed.insert(scene, day);
                        break;
                    }
                }
                queue.offset += 1;
            }
        }
        // Another editor may occupy a slot without modifying any of our
        // selected rows. Under the save transaction compare the resulting
        // dates, allowing unrelated changes that do not move any deadline.
        if self
            .deadlines
            .as_ref()
            .is_some_and(|seen| seen != &proposed)
        {
            return Err(Conflict);
        }
        Ok(proposed)
    }
}
