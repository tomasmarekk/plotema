//! Editorial decisions identify the source writing reviewed at a saved revision.
//! The script's manual status alone never creates a sign-off.
use crate::{
    Caller, Commit, Error, Result, Store,
    model::{Project, Scene, Status, valid_id},
    parse,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS scene_reviews (
            project_id TEXT NOT NULL,
            scene_id TEXT NOT NULL,
            version INTEGER NOT NULL,
            revision INTEGER NOT NULL,
            action TEXT NOT NULL,
            reviewer TEXT NOT NULL,
            note TEXT NOT NULL,
            author TEXT NOT NULL,
            username TEXT,
            created_at INTEGER NOT NULL,
            writing BLOB NOT NULL,
            PRIMARY KEY(project_id, scene_id, version),
            FOREIGN KEY(project_id, revision) REFERENCES revisions(id, revision)
         ) WITHOUT ROWID;",
    )?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Queue {
    id: String,
    revision: i64,
    after: Option<usize>,
    decisions: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct History {
    id: String,
    revision: i64,
    scene_id: String,
    version: i64,
    before: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Change {
    id: String,
    revision: i64,
    scene_id: String,
    version: i64,
    action: Action,
    reviewer: Option<String>,
    note: String,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Action {
    Submit,
    Approve,
    Return,
}

impl Action {
    fn fields(self) -> (&'static str, Status) {
        match self {
            Self::Submit => ("submit", Status::Review),
            Self::Approve => ("approve", Status::Final),
            Self::Return => ("return", Status::Draft),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Event {
    version: i64,
    revision: i64,
    action: String,
    reviewer: String,
    author: String,
    username: Option<String>,
    created_at: i64,
    #[serde(skip)]
    writing: Vec<u8>,
}
const HEAD: &str = "version,revision,action,reviewer,author,username,created_at,writing";
impl Event {
    fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            version: row.get(0)?,
            revision: row.get(1)?,
            action: row.get(2)?,
            reviewer: row.get(3)?,
            author: row.get(4)?,
            username: row.get(5)?,
            created_at: row.get(6)?,
            writing: row.get(7)?,
        })
    }
    fn matches(&self, scene: &Scene, context: &Context<'_>) -> Result<bool> {
        matches_review(
            &self.action,
            scene.status.label(),
            &self.writing,
            &context.digest(scene)?,
        )
    }
}

pub(crate) fn matches_review(
    action: &str,
    status: &str,
    submitted: &[u8],
    current: &[u8],
) -> Result<bool> {
    let expected = match action {
        "submit" => Status::Review,
        "approve" => Status::Final,
        "return" => Status::Draft,
        _ => return Err(Error::Corrupt),
    };
    Ok(status == expected.label() && submitted == current)
}

// A speaker rename or a change to the named destination affects the reading.
// Prehash shared labels so many lines referencing one long name stay linear.
pub(crate) struct Context<'a> {
    speakers: HashMap<&'a str, [u8; 32]>,
    targets: HashMap<String, [u8; 32]>,
}
impl<'a> Context<'a> {
    pub(crate) fn new(project: &'a Project) -> Self {
        Self {
            speakers: project
                .characters
                .iter()
                .map(|c| (c.id.as_str(), Sha256::digest(c.name.as_bytes()).into()))
                .collect(),
            targets: project
                .scenes
                .iter()
                .filter(|s| !s.omitted)
                .map(|s| (s.id.clone(), Sha256::digest(s.title.as_bytes()).into()))
                .collect(),
        }
    }
    pub(crate) fn destination(&mut self, id: String, title: &str) {
        self.targets
            .insert(id, Sha256::digest(title.as_bytes()).into());
    }
    pub(crate) fn digest(&self, s: &Scene) -> Result<[u8; 32]> {
        let mut h = Sha256::new();
        // Keep the source pass independent of translations, recordings,
        // production metadata, private notes, assignments and script order.
        let mut field = |v: serde_json::Result<Vec<u8>>| -> Result<()> {
            let bytes = v.map_err(|_| Error::Corrupt)?;
            h.update((bytes.len() as u64).to_le_bytes());
            h.update(bytes);
            Ok(())
        };
        field(serde_json::to_vec(&(
            "source-1",
            &s.title,
            &s.heading,
            &s.synopsis,
            s.blocks.len(),
            s.choices.len(),
        )))?;
        for b in &s.blocks {
            field(serde_json::to_vec(&(
                &b.id,
                b.kind,
                &b.speaker,
                self.speakers.get(b.speaker.as_str()),
                &b.text,
                &b.emphasis,
                &b.dual_with,
            )))?;
            // Leave existing scene fingerprints intact for projects without cues.
            if let Some(extension) = &b.cue_extension {
                field(serde_json::to_vec(&("cue-extension", extension)))?;
            }
        }
        for c in &s.choices {
            field(serde_json::to_vec(&(
                &c.id,
                &c.label,
                &c.target,
                self.targets.get(c.target.as_str()),
                &c.condition,
                &c.effect,
                c.once,
                &c.prior,
                &c.logic,
            )))?;
        }
        Ok(h.finalize().into())
    }
}

fn request<T: serde::de::DeserializeOwned>(payload: Value) -> Result<T> {
    if !payload.is_object() {
        return Err(Error::Invalid("Expected a scene review request"));
    }
    parse(payload)
}

impl Store {
    fn review_script(&self, id: &str, revision: i64) -> Result<Project> {
        valid_id(id)?;
        let project = self.active_snapshot(id, false)?;
        if project.revision != revision {
            return Err(Error::Conflict);
        }
        Ok(project)
    }
    fn latest_decision(&self, id: &str, scene: &str) -> Result<Option<Event>> {
        Ok(self.0.query_row(
            &format!("SELECT {HEAD} FROM scene_reviews WHERE project_id=?1 AND scene_id=?2 ORDER BY version DESC LIMIT 1"),
            params![id,scene],Event::read
        ).optional()?)
    }
    // A submission may leave a manually set Review status untouched. Pin
    // both the immutable script and the append-only decision count for the
    // duration of a paged queue read.
    fn review_page(
        &self,
        id: &str,
        revision: i64,
        after: usize,
        expected: Option<i64>,
    ) -> Result<Value> {
        valid_id(id)?;
        if after >= crate::model::PAGED_SCENES || (after > 0) != expected.is_some() {
            return Err(Error::Invalid("Invalid scene review page"));
        }
        if !self.paged_reviews(id, revision)? {
            return Err(Error::Conflict);
        }
        let decisions: i64 = self.0.query_row(
            "SELECT count(*) FROM scene_reviews WHERE project_id=?1",
            [id],
            |r| r.get(0),
        )?;
        if expected.is_some_and(|count| count != decisions) {
            return Err(Error::Conflict);
        }
        let mut read = self.0.prepare(
            "SELECT e.version,e.revision,e.action,e.reviewer,e.author,e.username,e.created_at,e.writing,
                    s.scene_id,s.position,s.title,s.heading,s.status,s.writing
             FROM temp.inbox_scenes s LEFT JOIN scene_reviews e
             ON e.project_id=s.project_id AND e.scene_id=s.scene_id AND e.version=(
                SELECT max(version) FROM scene_reviews d WHERE d.project_id=s.project_id AND d.scene_id=s.scene_id)
             WHERE s.project_id=?1 AND s.position>?2 ORDER BY s.position LIMIT 513")?;
        let mut rows = read.query(params![id, after as i64])?;
        let mut page = Vec::new();
        let mut bytes = 0;
        let mut last = after;
        let mut next = None;
        while let Some(row) = rows.next()? {
            let status: String = row.get(12)?;
            let position = row.get::<_, u32>(9)? as usize;
            let mut item = json!({"id":row.get::<_,String>(8)?,"position":position,
                "title":row.get::<_,String>(10)?,"heading":row.get::<_,String>(11)?,"status":status});
            if row.get::<_, Option<i64>>(0)?.is_some() {
                let event = Event::read(row)?;
                let valid = matches_review(
                    &event.action,
                    &status,
                    &event.writing,
                    &row.get::<_, Vec<u8>>(13)?,
                )?;
                item["head"] = json!(event);
                item["head"]["current"] = json!(valid);
            }
            bytes += serde_json::to_vec(&item).map_err(|_| Error::Corrupt)?.len();
            if !page.is_empty() && (bytes > 1024 * 1024 || page.len() >= 512) {
                next = Some(last);
                break;
            }
            page.push(item);
            last = position;
        }
        Ok(
            json!({"id":id,"revision":revision,"decisions":decisions,"after":after,"next":next,"rows":page}),
        )
    }
    pub(super) fn scene_review_queue(&self, payload: Value) -> Result<Value> {
        let Queue {
            id,
            revision,
            after,
            decisions,
        } = request(payload)?;
        if let Some(after) = after {
            return self.review_page(&id, revision, after, decisions);
        }
        if decisions.is_some() {
            return Err(Error::Invalid("Missing review page cursor"));
        }
        let project = self.review_script(&id, revision)?;
        let scenes: HashMap<_, _> = project
            .scenes
            .iter()
            .filter(|s| !s.omitted)
            .map(|s| (s.id.as_str(), s))
            .collect();
        let context = Context::new(&project);
        // Only the latest event is needed. Notes are read one scene and page at a time.
        let mut statement = self.0.prepare(&format!(
            "SELECT {HEAD},scene_id FROM scene_reviews
             JOIN (SELECT project_id,scene_id,MAX(version) AS version FROM scene_reviews
                   WHERE project_id=?1 GROUP BY project_id,scene_id)
             USING(project_id,scene_id,version)"
        ))?;
        let mut rows = statement.query([&id])?;
        let mut entries = serde_json::Map::new();
        while let Some(row) = rows.next()? {
            let scene_id: String = row.get(8)?;
            if let Some(scene) = scenes.get(scene_id.as_str()) {
                let decision = Event::read(row)?;
                let mut summary = json!(decision);
                summary["current"] = json!(decision.matches(scene, &context)?);
                entries.insert(scene_id, summary);
            }
        }
        Ok(json!({"entries":entries,"revision":revision}))
    }
    pub(super) fn scene_review_history(&self, payload: Value) -> Result<Value> {
        const SIZE: usize = 12;
        let History {
            id,
            scene_id,
            revision,
            version,
            before,
        } = request(payload)?;
        valid_id(&scene_id)?;
        valid_id(&id)?;
        let active = if self.paged_schedule(&id, revision)? {
            self.0
                .prepare_cached(
                    "SELECT 1 FROM temp.inbox_scenes WHERE project_id=?1 AND scene_id=?2",
                )?
                .exists(params![id, scene_id])?
        } else {
            self.review_script(&id, revision)?
                .scenes
                .iter()
                .any(|s| s.id == scene_id && !s.omitted)
        };
        if !active || version < 0 || before.is_some_and(|cursor| cursor < 2 || cursor > version) {
            return Err(Error::Invalid("Invalid scene or review cursor"));
        }
        if self
            .latest_decision(&id, &scene_id)?
            .map_or(0, |e| e.version)
            != version
        {
            return Err(Error::Conflict);
        }
        let mut statement = self.0.prepare(&format!(
            "SELECT {HEAD},note FROM scene_reviews WHERE project_id=?1 AND scene_id=?2
             AND version<=?3 ORDER BY version DESC LIMIT ?4"
        ))?;
        let end = before.map_or(version, |n| n - 1);
        let mut rows = statement.query(params![id, scene_id, end, SIZE as i64])?;
        let mut items = Vec::new();
        while let Some(row) = rows.next()? {
            let mut event = json!(Event::read(row)?);
            event["note"] = json!(row.get::<_, String>(8)?);
            items.push(event)
        }
        let before = if end > SIZE as i64 {
            Some(end - SIZE as i64 + 1)
        } else {
            None
        };
        Ok(json!({"items":items,"before":before}))
    }
    pub(super) fn scene_review_apply(
        &self,
        payload: Value,
        caller: Caller<'_>,
        paged: bool,
    ) -> Result<Value> {
        let Change {
            id,
            scene_id,
            revision,
            version,
            action,
            reviewer,
            note,
        } = request(payload)?;
        valid_id(&scene_id)?;
        let note = note.trim();
        if version < 0
            || note.chars().count() > 4000
            || note.contains('\0')
            || (matches!(action, Action::Return) && note.is_empty())
            || reviewer.as_ref().is_some_and(|r| {
                !matches!(action, Action::Submit)
                    || r.chars().count() > 100
                    || r.chars().any(char::is_control)
            })
        {
            return Err(Error::Invalid("Invalid scene review"));
        }
        valid_id(&id)?;
        let mut full = None;
        let mut scene;
        let writing;
        if paged {
            if !self.paged_reviews(&id, revision)? {
                return Err(Error::Conflict);
            }
            let (position, digest): (u32, Vec<u8>) = self.0.query_row(
                "SELECT position,writing FROM temp.inbox_scenes WHERE project_id=?1 AND scene_id=?2",
                params![id,scene_id],|row|Ok((row.get(0)?,row.get(1)?))
            ).optional()?.ok_or(Error::Invalid("Review requires an active scene"))?;
            scene =
                self.review_scene(&id, revision, position as usize - 1, &scene_id, |s, _| {
                    Ok(s.clone())
                })?;
            if scene.omitted {
                return Err(Error::Conflict);
            }
            writing = digest.try_into().map_err(|_| Error::Corrupt)?;
        } else {
            let mut project = self.review_script(&id, revision)?;
            let index = project
                .scenes
                .iter()
                .position(|s| s.id == scene_id && !s.omitted)
                .ok_or(Error::Invalid("Review requires an active scene"))?;
            writing = Context::new(&project).digest(&project.scenes[index])?;
            scene = project.scenes.remove(index);
            full = Some((project, index));
        }
        let latest = self.latest_decision(&id, &scene_id)?;
        if latest.as_ref().map_or(0, |e| e.version) != version {
            return Err(Error::Conflict);
        }
        let pending = if let Some(e) = &latest {
            e.action == "submit"
                && matches_review(&e.action, scene.status.label(), &e.writing, &writing)?
        } else {
            false
        };
        let reviewer = match action {
            Action::Submit if !pending => reviewer.unwrap_or_default().trim().to_owned(),
            Action::Approve | Action::Return if pending => {
                latest.map(|e| e.reviewer).unwrap_or_default()
            }
            _ => return Err(Error::Conflict),
        };
        let (action, status) = action.fields();
        scene.status = status;
        let saved = if let Some((mut project, index)) = full {
            project.scenes.insert(index, scene);
            self.write(project, Commit::Save, caller)?
        } else {
            self.save_paged_wording(&id, revision, vec![scene], caller)?
        };
        let saved_revision = saved["revision"].as_i64().ok_or(Error::Corrupt)?;
        let username = match caller {
            Caller::Managed(actor) | Caller::Named(actor) => Some(&actor.username),
            _ => None,
        };
        self.0.execute(
            "INSERT INTO scene_reviews
             (project_id,scene_id,version,revision,action,reviewer,note,author,username,created_at,writing)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,CAST(unixepoch('subsec')*1000 AS INTEGER),?10)",
            params![id,scene_id,version+1,saved_revision,action,reviewer,note,caller.principal().1,username,writing.as_slice()]
        )?;
        if paged {
            // Only status changed. The source fingerprint, word counts and
            // positions remain valid, so the next decision needs no rescan.
            self.0.execute(
                "UPDATE temp.inbox_scenes SET status=?3 WHERE project_id=?1 AND scene_id=?2",
                params![id, scene_id, status.label()],
            )?;
            self.0.execute(
                "UPDATE temp.inbox_heads SET revision=?3 WHERE project_id=?1 AND revision=?2",
                params![id, revision, saved_revision],
            )?;
        }
        Ok(saved)
    }
}
