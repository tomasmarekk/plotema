//! Explicit, account-bound reservations protect scene contents. There is
//! no implicit takeover on opening a scene and no background renewal.
use crate::{
    Account, Caller,
    Error::{Conflict, Corrupt, Forbidden, Invalid, ReservationChanged, SceneReserved},
    Result, Role, Store, access,
    model::{Project, valid_id},
    parse,
    storage::Commit,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

type HeldScene = (String, i64, String);

const TTL: i64 = 30 * 60 * 1000;

pub(crate) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS scene_reservations (
           token INTEGER PRIMARY KEY,
           project_id TEXT NOT NULL REFERENCES projects(id),
           scene_id TEXT NOT NULL,
           holder TEXT NOT NULL,
           revision INTEGER NOT NULL,
           started INTEGER NOT NULL,
           expires INTEGER NOT NULL,
           ended INTEGER,
           ended_by TEXT,
           reason TEXT
         );
         CREATE UNIQUE INDEX IF NOT EXISTS reservation_head
           ON scene_reservations(project_id,scene_id) WHERE ended IS NULL;
         CREATE INDEX IF NOT EXISTS reservation_history
           ON scene_reservations(project_id,scene_id,token DESC);",
    )?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: String,
    scene_id: String,
    #[serde(default)]
    history: bool,
    edit: Option<Edit>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Edit {
    Reserve { revision: i64 },
    Extend { token: i64 },
    Release { token: i64 },
}

fn now(db: &Connection) -> Result<i64> {
    Ok(db.query_row(
        "SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER)",
        [],
        |r| r.get(0),
    )?)
}

fn writer(caller: Caller<'_>) -> Option<&str> {
    match caller {
        Caller::Managed(a) | Caller::Named(a) => Some(a.username.as_str()),
        _ => None,
    }
}

struct Lease {
    token: i64,
    holder: String,
    expires: i64,
}

fn current(db: &Connection, id: &str, scene: &str) -> Result<Option<Lease>> {
    Ok(db
        .query_row(
            "SELECT token, holder, expires FROM scene_reservations
         WHERE project_id=?1 AND scene_id=?2 AND ended IS NULL",
            params![id, scene],
            |row| {
                Ok(Lease {
                    token: row.get(0)?,
                    holder: row.get(1)?,
                    expires: row.get(2)?,
                })
            },
        )
        .optional()?)
}

impl Store {
    fn end_reservation(
        &self,
        token: i64,
        time: i64,
        actor: Option<&str>,
        reason: &str,
    ) -> Result<()> {
        let changed = self.0.execute(
            "UPDATE scene_reservations SET ended=?2, ended_by=?3, reason=?4
             WHERE token=?1 AND ended IS NULL",
            params![token, time, actor, reason],
        )?;
        if changed != 1 {
            return Err(ReservationChanged);
        }
        self.record_non_script_rows(changed);
        Ok(())
    }

    pub(crate) fn reservation(
        &self,
        action: &str,
        payload: Value,
        actor: &Account,
        manager: bool,
    ) -> Result<Value> {
        if actor.role == Role::Reviewer {
            return Err(Forbidden);
        }
        let Request {
            id,
            scene_id,
            edit,
            history,
        } = parse(payload)?;
        valid_id(&id)?;
        valid_id(&scene_id)?;
        if (action == "updateSceneReservation") != edit.is_some() {
            return Err(Invalid("Expected a reservation operation"));
        }
        let db = &self.0;
        let revision: i64 = db
            .query_row(
                "SELECT revision FROM projects WHERE id=?1 AND archived=0",
                [&id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or(crate::Error::NotFound)?;
        let time = now(db)?;
        let prior = current(db, &id, &scene_id)?;
        let active = prior.as_ref().filter(|r| r.expires > time);
        let user = actor.username.as_str();
        if let Some(edit) = edit {
            match edit {
                Edit::Reserve { revision: seen } => {
                    if seen != revision {
                        return Err(Conflict);
                    }
                    if active.is_some() {
                        return Err(ReservationChanged);
                    }
                    self.require_active_scene(&id, &scene_id, revision)?;
                    if let Some(old) = &prior {
                        self.end_reservation(old.token, old.expires, None, "expired")?;
                    }
                }
                Edit::Extend { token } | Edit::Release { token } => {
                    let old = active
                        .filter(|r| r.token == token)
                        .ok_or(ReservationChanged)?;
                    let release = matches!(edit, Edit::Release { .. });
                    if old.holder != user && !(release && manager) {
                        return Err(Forbidden);
                    }
                    self.end_reservation(
                        token,
                        time,
                        Some(user),
                        if release { "released" } else { "extended" },
                    )?;
                }
            }
            if !matches!(edit, Edit::Release { .. }) {
                let inserted=db.execute(
                    "INSERT INTO scene_reservations(project_id,scene_id,holder,revision,started,expires)
                     VALUES(?1,?2,?3,?4,?5,?6)",params![id,scene_id,user,revision,time,time+TTL]
                )?;
                if inserted != 1 {
                    return Err(Corrupt);
                }
                self.record_non_script_rows(inserted);
            }
        }
        let held = current(db, &id, &scene_id)?
            .filter(|r| r.expires > time)
            .map(|r| {
                json!({
                    "token":r.token,"holder":r.holder,"expires":r.expires,
                    "mine":r.holder==user,"mayRelease":manager||r.holder==user
                })
            });
        let mut result = json!({"current":held,"now":time,"revision":revision});
        if history {
            let mut query=db.prepare_cached(
                "SELECT holder,revision,started,expires,ended,ended_by,reason FROM scene_reservations
                 WHERE project_id=?1 AND scene_id=?2 ORDER BY token DESC LIMIT 20"
            )?;
            let entries=query.query_map(params![id,scene_id],|row|{
                let expires:i64=row.get(3)?;
                let ended:Option<i64>=row.get(4)?;
                let expired=ended.is_none() && expires<=time;
                Ok(json!({"holder":row.get::<_,String>(0)?,"revision":row.get::<_,i64>(1)?,
                   "started":row.get::<_,i64>(2)?,"expires":expires,
                   "ended":ended.or_else(||expired.then_some(expires)),
                   "by":row.get::<_,Option<String>>(5)?,
                   "reason":row.get::<_,Option<String>>(6)?.or_else(||expired.then(||"expired".into()))}))
            })?.collect::<rusqlite::Result<Vec<_>>>()?;
            result["history"] = json!(entries);
        }
        Ok(result)
    }

    // Reject an explicit paged edit before verifying the entire script on a
    // cold connection. protect_scenes remains authoritative at publication.
    pub(crate) fn check_scene_writer(
        &self,
        id: &str,
        scene: &str,
        caller: Caller<'_>,
    ) -> Result<()> {
        if let Some(lease) = current(&self.0, id, scene)?
            && writer(caller) != Some(lease.holder.as_str())
            && lease.expires > now(&self.0)?
        {
            return Err(SceneReserved);
        }
        Ok(())
    }

    // Only the verified, affected scenes occur in both sides of sparse saves.
    // Full saves and restores additionally cover removals and omissions.
    pub(crate) fn protect_scenes(
        &self,
        previous: &Project,
        next: &Project,
        mode: Commit,
        caller: Caller<'_>,
    ) -> Result<()> {
        let user = writer(caller);
        let (time, held) = self.held_scenes(&next.id)?;
        if held.is_empty() {
            return Ok(());
        }
        let keys: HashSet<_> = held.iter().map(|(id, _, _)| id.as_str()).collect();
        let index = |p: &Project| {
            p.scenes
                .iter()
                .enumerate()
                .filter(|(_, s)| keys.contains(s.id.as_str()))
                .map(|(i, s)| (s.id.clone(), i))
                .collect::<std::collections::HashMap<_, _>>()
        };
        let before = index(previous);
        let after = index(next);
        for (id, token, holder) in &held {
            if mode == Commit::Archive {
                self.end_reservation(*token, time, user, "archived")?;
                continue;
            }
            let Some(&i) = before.get(id) else { continue };
            let proposed = after.get(id).map(|&i| &next.scenes[i]);
            if user != Some(holder.as_str()) {
                let scene = proposed.ok_or(SceneReserved)?;
                if serde_json::to_vec(scene).map_err(|_| Corrupt)?
                    != serde_json::to_vec(&previous.scenes[i]).map_err(|_| Corrupt)?
                {
                    return Err(SceneReserved);
                }
            } else if proposed.is_none_or(|s| s.omitted) {
                self.end_reservation(*token, time, user, "removed")?;
            }
        }
        Ok(())
    }

    fn held_scenes(&self, project: &str) -> Result<(i64, Vec<HeldScene>)> {
        let time = now(&self.0)?;
        let mut query = self.0.prepare_cached(
            "SELECT scene_id,token,holder FROM scene_reservations
             WHERE project_id=?1 AND ended IS NULL AND expires>?2",
        )?;
        let held = query
            .query_map(params![project, time], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok((time, held))
    }

    // Compare the digests of complete records, including translations that
    // the large-script validation view intentionally leaves out.
    pub(crate) fn protect_script_restore(
        &self,
        project: &str,
        caller: Caller<'_>,
        change: impl Fn(&str) -> Option<(bool, bool)>,
    ) -> Result<()> {
        let user = writer(caller);
        let (time, held) = self.held_scenes(project)?;
        for (id, token, holder) in held {
            let Some((changed, removed)) = change(&id) else {
                continue;
            };
            if user == Some(holder.as_str()) {
                if removed {
                    self.end_reservation(token, time, user, "removed")?;
                }
            } else if changed {
                return Err(SceneReserved);
            }
        }
        Ok(())
    }

    pub(crate) fn clear_revoked_reservations(
        &self,
        id: &str,
        accounts: &[Account],
        by: &str,
    ) -> Result<()> {
        let time = now(&self.0)?;
        let mut query=self.0.prepare_cached(
            "SELECT token,holder FROM scene_reservations WHERE project_id=?1 AND ended IS NULL AND expires>?2"
        )?;
        let holders = query
            .query_map(params![id, time], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (token, holder) in holders {
            if let Some(account) = accounts.iter().find(|a| a.username == holder)
                && access::can_edit_active(&self.0, account, id)?
            {
                continue;
            }
            self.end_reservation(token, time, Some(by), "revoked")?;
        }
        Ok(())
    }
}
