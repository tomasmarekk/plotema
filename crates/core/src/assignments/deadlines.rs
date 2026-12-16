//! Give each writer an independent sequence of available writing days.
//! Calendar days stay independent of time zones and daylight saving time.
use super::{Assignment, Target};
use crate::{
    Error::{Conflict, Invalid},
    Result,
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

fn writer(row: &Assignment) -> String {
    row.writer.trim().nfc().collect::<String>().to_lowercase()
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
        project: &Project,
        entries: &HashMap<String, Assignment>,
        targets: &[Target],
    ) -> Result<HashMap<String, String>> {
        let start = Date::parse(&self.start).ok_or(Invalid("Invalid start date"))?;
        let selected: HashSet<_> = targets.iter().map(|t| &t.id).collect();
        let mut queues = HashMap::<String, Queue>::new();

        // Only the selected slots are released. Account for other chapters,
        // including those hidden by the current search or writer filter.
        for scene in &project.scenes {
            if scene.omitted
                || matches!(scene.status, Status::Final)
                || selected.contains(&scene.id)
            {
                continue;
            }
            if let Some(row) = entries.get(&scene.id).filter(|r| !r.deadline.is_empty()) {
                let queue = queues.entry(writer(row)).or_default();
                let used = queue.occupied.entry(row.deadline.clone()).or_default();
                *used = used.saturating_add(1);
            }
        }

        let mut proposed = HashMap::new();
        for scene in project.scenes.iter().filter(|s| selected.contains(&s.id)) {
            if matches!(scene.status, Status::Final) {
                return Err(Invalid("Only unfinished scenes can be scheduled"));
            }
            let key = entries.get(&scene.id).map(writer).unwrap_or_default();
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
                        proposed.insert(scene.id.clone(), day);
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
