//! Read one page of dialogue for the selected workload cell. Metrics and
//! section totals cover the complete matching set, even on a short page.
use super::{Index, Line, Location, MAX_REPORT_BYTES, Pair, Source, bounded, target};
use crate::{
    Error::{Corrupt, Invalid},
    Result, Store,
    model::{Kind, PAGED_LINES, Scene, Status, Voice},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Detail {
    index: Option<usize>,
    metric: Metric,
    #[serde(default)]
    query: String,
    #[serde(default)]
    offset: usize,
    #[serde(default)]
    ids_only: bool,
}
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum Metric {
    Lines,
    BeforeLines,
    Both,
    Removed,
    Added,
    Entered,
    Left,
    Estimated,
    Edited,
    Recast,
    Moved,
    Translated,
    Missing,
    Draft,
    Review,
    Final,
    NotFinal,
    Pending,
    Recorded,
    Pickup,
    Remaining,
}

impl Detail {
    fn matches(&self, line: &Line, pair: &Pair) -> bool {
        let now = line.group.is_some() && (self.index.is_none() || line.group == self.index);
        let then =
            line.prior_group.is_some() && (self.index.is_none() || line.prior_group == self.index);
        let transferred =
            line.group.is_some() && line.prior_group.is_some() && line.group != line.prior_group;
        use Metric::*;
        match self.metric {
            BeforeLines => then,
            Both => now || then,
            Left => then && transferred,
            Removed => then && line.group.is_none(),
            _ if !now => false,
            Lines => true,
            Added => line.prior_group.is_none(),
            Entered => transferred,
            Estimated => line.estimated,
            Edited => line.edited,
            Recast => line.recast,
            Moved => line.moved,
            metric => pair.current.is_some_and(|p| match metric {
                Translated => p.status.is_some(),
                Missing => p.status.is_none(),
                Draft => p.status == Some(Status::Draft),
                Review => p.status == Some(Status::Review),
                Final => p.status == Some(Status::Final),
                NotFinal => p.status != Some(Status::Final),
                Pending => matches!(p.voice, Voice::Pending),
                Recorded => matches!(p.voice, Voice::Recorded),
                Pickup => matches!(p.voice, Voice::Pickup),
                Remaining => !matches!(p.voice, Voice::Recorded),
                _ => false,
            }),
        }
    }
}

struct Reader<'a> {
    source: &'a Source,
    cast: HashMap<&'a str, usize>,
    loaded: Option<(usize, Scene)>,
}

impl<'a> Reader<'a> {
    fn new(source: &'a Source) -> Self {
        Self {
            source,
            cast: source
                .project
                .characters
                .iter()
                .enumerate()
                .map(|(i, c)| (c.id.as_str(), i))
                .collect(),
            loaded: None,
        }
    }

    fn search(
        &self,
        db: &Store,
        query: &str,
        locale: &str,
        include_omitted: bool,
        found: &mut HashSet<String>,
    ) -> Result<()> {
        let contains = |s: &str| s.to_lowercase().contains(query);
        let cast: HashSet<_> = self
            .source
            .project
            .characters
            .iter()
            .filter(|c| {
                contains(&c.name)
                    || c.profile
                        .as_ref()
                        .and_then(|p| p.actor.as_deref())
                        .is_some_and(contains)
            })
            .map(|c| c.id.as_str())
            .collect();
        self.source.visit(db, |_, scene| {
            if scene.omitted && !include_omitted {
                return Ok(());
            }
            let whole =
                contains(&scene.title) || scene.production_number.as_deref().is_some_and(contains);
            for b in &scene.blocks {
                if b.kind == Kind::Dialogue
                    && !crate::timing::blank(&b.text)
                    && (whole
                        || cast.contains(b.speaker.as_str())
                        || contains(&b.id)
                        || contains(&b.text)
                        || target(b, locale).is_some_and(|t| contains(&t.text)))
                {
                    found.insert(b.id.clone());
                }
            }
            Ok(())
        })
    }

    fn row(
        &mut self,
        db: &Store,
        loc: Option<Location>,
        line: &Line,
        locale: &str,
    ) -> Result<Value> {
        let Some(loc) = loc else {
            return Ok(Value::Null);
        };
        let scene = self.source.scene(db, loc.position, &mut self.loaded)?;
        let b = scene
            .blocks
            .get(loc.offset)
            .filter(|b| b.id == line.id && b.kind == Kind::Dialogue)
            .ok_or(Corrupt)?;
        let person = self
            .cast
            .get(b.speaker.as_str())
            .map(|i| &self.source.project.characters[*i]);
        let speaker=person.map(|c|json!({"id":c.id,"name":c.name,"profile":{"actor":c.profile.as_ref().and_then(|p|p.actor.as_deref())}}));
        let translations = target(b, locale).map(|t| json!({(locale):t}));
        Ok(
            json!({"id":b.id,"sceneIndex":loc.position,"scene":{"id":scene.id,"title":scene.title,"omitted":scene.omitted,"productionNumber":scene.production_number,"status":scene.status},
            "speaker":speaker,"block":{"id":b.id,"speaker":b.speaker,"text":b.text,"kind":b.kind,
            "meta":{"translations":translations,"voice":loc.voice,"status":b.meta.as_ref().and_then(|m|m.status)}}}),
        )
    }
}

pub(super) type Search = Option<(String, HashSet<String>)>;

impl Index {
    pub(super) fn summary(&self) -> Result<Value> {
        let r = &self.report;
        let p = &self.head.project;
        let mut portraits = HashSet::new();
        let characters:Vec<_>=p.characters.iter().map(|c|{
            let portrait=c.profile.as_ref().and_then(|profile|profile.portrait.as_deref());
            portraits.extend(portrait);
            json!({"id":c.id,"name":c.name,"color":c.color,"description":"","profile":{"portrait":portrait}})
        }).collect();
        let assets:Vec<_>=p.assets.iter().flatten().filter(|a|portraits.contains(a.id.as_str())).map(|a|json!({"id":a.id,"name":a.name,"bytes":a.bytes,"mime":a.mime,"hash":a.hash,"description":""})).collect();
        let fields: Vec<_> = p
            .line_fields
            .iter()
            .flatten()
            .map(|f| json!({"id":f.id,"name":f.name,"kind":f.kind}))
            .collect();
        let groups = bounded(&r.groups)?;
        let mut summary = json!({"revision":r.revision,"locale":r.locale,"groupBy":r.group_by,"includeOmitted":r.include_omitted,
            "scoped":r.scoped,"totals":r.totals,"lineCount":r.lines.len(),"lines":[],"locales":self.locales,
            "characters":characters,"assets":assets,"lineFields":fields});
        if let Some(rev) = r.baseline {
            summary["baseline"] = json!(rev)
        }
        summary["groups"] = groups;
        serde_json::to_writer(crate::Budget(MAX_REPORT_BYTES), &summary)
            .map_err(|_| Invalid("Workload exceeds 16 MiB. Select fewer lines"))?;
        Ok(summary)
    }

    pub(super) fn detail(&self, db: &Store, filter: Detail) -> Result<Value> {
        let report = &self.report;
        if filter.index.is_some_and(|i| i >= report.groups.len())
            || filter.query.chars().count() > 256
            || filter.offset >= 2 * PAGED_LINES
        {
            return Err(Invalid("Invalid workload detail"));
        }
        let query = filter.query.trim().to_lowercase();
        let mut current = Reader::new(&self.head);
        let mut prior = Reader::new(self.prior.as_ref().unwrap_or(&self.head));
        let mut search = self.search.borrow_mut();
        if !query.is_empty() && search.as_ref().is_none_or(|(q, _)| q != &query) {
            let mut found = HashSet::new();
            current.search(
                db,
                &query,
                &report.locale,
                report.include_omitted,
                &mut found,
            )?;
            if self.prior.is_some() {
                prior.search(
                    db,
                    &query,
                    &report.locale,
                    report.include_omitted,
                    &mut found,
                )?
            }
            *search = Some((query.clone(), found));
        }
        let mut total = 0;
        let mut active = 0;
        let mut words = 0;
        let mut target = 0;
        let mut ms = 0;
        let mut estimated = false;
        let mut rows = vec![];
        let mut ids = vec![];
        let mut bytes = 0;
        let mut full = false;
        for (line, pair) in report.lines.iter().zip(&self.positions) {
            if !filter.matches(line, pair)
                || (!query.is_empty()
                    && search
                        .as_ref()
                        .is_some_and(|(_, set)| !set.contains(&line.id)))
            {
                continue;
            }
            if pair.current.is_some() {
                if filter.ids_only && active >= filter.offset && ids.len() < 32_000 {
                    ids.push(&line.id)
                }
                active += 1;
                words += line.words;
                target += line.target_words;
                ms += line.speech_ms;
                estimated |= line.estimated;
            }
            if !filter.ids_only && total >= filter.offset && rows.len() < 20 && !full {
                let row = json!({"line":line,"current":current.row(db,pair.current,line,&report.locale)?,"prior":prior.row(db,pair.prior,line,&report.locale)?});
                bytes += serde_json::to_vec(&row).map_err(|_| Corrupt)?.len();
                if bytes > MAX_REPORT_BYTES / 2 && !rows.is_empty() {
                    full = true
                } else {
                    rows.push(row)
                }
            }
            total += 1;
        }
        if filter.offset > 0 && filter.offset >= if filter.ids_only { active } else { total } {
            return Err(Invalid("Invalid workload position"));
        }
        bounded(
            &json!({"revision":report.revision,"offset":filter.offset,"total":total,"active":active,
            "words":words,"target":target,"ms":ms,"estimated":estimated,"rows":rows,"lineIds":ids}),
        )
    }
}
