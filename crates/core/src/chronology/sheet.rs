use super::{DAY, Date, Project, Result, Schedule};
use crate::interchange::{check_size, csv_cell};
use std::{collections::HashMap, fmt::Write};

fn stamp(out: &mut String, minute: Option<i64>, origin: Option<Date>) -> Result<()> {
    if let Some(minute) = minute {
        let days = minute.div_euclid(DAY);
        let clock = minute.rem_euclid(DAY);
        write!(
            out,
            ",{minute},{},{:02}:{:02},",
            days + 1,
            clock / 60,
            clock % 60
        )
        .unwrap();
        if let Some(date) = origin {
            csv_cell(out, [date.offset(days)])?;
        }
    } else {
        out.push_str(",,,,");
    }
    Ok(())
}

pub(super) fn render(
    project: &Project,
    schedule: &Schedule<'_>,
    selected: &[usize],
) -> Result<String> {
    let mut out = String::from(concat!(
        "\u{feff}id,title,status,branch,color,start_minute,start_day,start_time,start_date,",
        "end_minute,end_day,end_time,end_date,duration_minutes,scene,location,",
        "characters,storylines,after,description\r\n"
    ));
    let scenes = project
        .scenes
        .iter()
        .map(|s| (s.id.as_str(), s.title.as_str()))
        .collect::<HashMap<_, _>>();
    let cast = project
        .characters
        .iter()
        .map(|c| (c.id.as_str(), c.name.as_str()))
        .collect::<HashMap<_, _>>();
    let locations = project
        .locations
        .iter()
        .flatten()
        .map(|v| (v.id.as_str(), v.name.as_str()))
        .collect::<HashMap<_, _>>();
    let storylines = project
        .storylines
        .iter()
        .flatten()
        .map(|s| (s.id.as_str(), s.title.as_str()))
        .collect::<HashMap<_, _>>();
    for &index in selected {
        let event = &schedule.events[index];
        csv_cell(&mut out, [&event.id])?;
        for field in [
            event.title.as_str(),
            event.status.label(),
            &event.branch,
            &event.color,
        ] {
            out.push(',');
            csv_cell(&mut out, [field])?;
        }
        stamp(&mut out, event.start, schedule.origin)?;
        stamp(
            &mut out,
            event.start.map(|s| s + event.duration),
            schedule.origin,
        )?;
        write!(&mut out, ",{},", event.duration).unwrap();
        csv_cell(
            &mut out,
            event.scene_id.as_deref().and_then(|id| scenes.get(id)),
        )?;
        out.push(',');
        csv_cell(
            &mut out,
            event
                .location_id
                .as_deref()
                .and_then(|id| locations.get(id)),
        )?;
        out.push(',');
        csv_cell(
            &mut out,
            event.character_ids.iter().map(|id| cast[id.as_str()]),
        )?;
        out.push(',');
        csv_cell(
            &mut out,
            event.storyline_ids.iter().map(|id| storylines[id.as_str()]),
        )?;
        out.push(',');
        csv_cell(
            &mut out,
            event.after.iter().map(|link| {
                let before = &schedule.events[schedule.positions[link.event_id.as_str()]];
                format!("{} (+{} min)", before.title, link.delay)
            }),
        )?;
        out.push(',');
        csv_cell(&mut out, [&event.description])?;
        out.push_str("\r\n");
        check_size(&out)?;
    }
    Ok(out)
}
