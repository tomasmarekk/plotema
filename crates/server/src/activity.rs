//! Voluntary, short-lived scene pointers for named editors. No draft content,
//! history or project mutations. Closing a session drops all its pointers.
use plotema_core::{Account, Error};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub id: String,
    // Omitted when just looking. An explicit null scene leaves the room.
    update: Option<Update>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    tab: String,
    sequence: u64,
    scene: Option<String>,
    cursor: Option<Cursor>,
}

// A missing offset points at an existing paragraph whose draft text differs.
// Positions are native textarea offsets in the saved revision, never a range.
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Cursor {
    revision: i64,
    line: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    offset: Option<u32>,
}

#[derive(Default)]
pub struct Visits(Vec<Visit>);

struct Visit {
    project: String,
    membership: i64,
    scene: Option<String>,
    cursor: Option<Cursor>,
    tab: String,
    sequence: u64,
    seen: Instant,
}

const EXPIRY: Duration = Duration::from_secs(26);
const CURSOR_EXPIRY: Duration = Duration::from_secs(6);
const TABS: usize = 12;

pub(crate) fn identifier(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

impl Visits {
    pub fn expire(&mut self, now: Instant) {
        self.0.retain_mut(|entry| {
            let age = now.duration_since(entry.seen);
            if age >= CURSOR_EXPIRY {
                entry.cursor = None;
            }
            age < EXPIRY
        });
    }

    pub fn update<'a>(
        &mut self,
        request: &'a Request,
        head: (i64, i64),
        now: Instant,
    ) -> Result<Option<&'a str>, Error> {
        self.expire(now);
        let Some(update) = &request.update else {
            return Ok(None);
        };
        if update.sequence == 0
            || !identifier(&update.tab)
            || update.scene.as_deref().is_some_and(|id| !identifier(id))
            || update.cursor.as_ref().is_some_and(|c| {
                update.scene.is_none()
                    || !identifier(&c.line)
                    || c.revision < 1
                    || c.offset.is_some_and(|pos| pos > 8 * 1024 * 1024)
            })
        {
            return Err(Error::Invalid("Invalid scene activity"));
        }
        let visit = Visit {
            project: request.id.clone(),
            membership: head.1,
            scene: update.scene.clone(),
            cursor: update
                .cursor
                .as_ref()
                .filter(|c| c.revision == head.0)
                .cloned(),
            tab: update.tab.clone(),
            sequence: update.sequence,
            seen: now,
        };
        // Keep a short-lived record of a departure too, so a delayed heartbeat
        // cannot bring someone back after they stopped sharing.
        if let Some(old) = self.0.iter_mut().find(|v| v.tab == update.tab) {
            if old.sequence >= update.sequence {
                return Ok(None);
            }
            *old = visit;
        } else if self.0.len() < TABS {
            self.0.push(visit);
        } else {
            return Err(Error::Invalid("Too many tabs sharing a scene"));
        }
        Ok(update.scene.as_deref())
    }
}

// Multiple open tabs or devices still represent a single writer. Never
// reveal tab IDs, sequence numbers, account roles or exact activity times.
pub fn snapshot<'a>(
    project: &str,
    selected: Option<&str>,
    (revision, membership): (i64, i64),
    peers: impl Iterator<Item = (&'a Account, &'a Visits)>,
) -> Value {
    let mut latest = BTreeMap::new();
    for (actor, visits) in peers {
        for visit in &visits.0 {
            if visit.project != project || visit.membership != membership {
                continue;
            }
            let Some(scene) = &visit.scene else { continue };
            let row = latest.entry(&actor.username).or_insert((
                visit.seen,
                actor,
                scene,
                visit.cursor.as_ref(),
            ));
            if visit.seen > row.0 {
                *row = (visit.seen, actor, scene, visit.cursor.as_ref());
            }
        }
    }
    let people: Vec<_> = latest
        .into_values()
        .map(|(_, actor, scene, cursor)| {
            let mut profile = json!({
                "username":actor.username,"displayName":actor.display_name,"sceneId":scene
            });
            if selected == Some(scene.as_str())
                && let Some(cursor) = cursor.filter(|c| c.revision == revision)
            {
                profile["cursor"] = json!(cursor);
            }
            profile
        })
        .collect();
    json!({"revision":revision, "people":people})
}

#[cfg(test)]
mod tests {
    use super::*;
    use plotema_core::Role;

    fn request(tab: &str, sequence: u64, scene: Option<&str>) -> Request {
        Request {
            id: "play".into(),
            update: Some(Update {
                tab: tab.into(),
                sequence,
                scene: scene.map(str::to_owned),
                cursor: None,
            }),
        }
    }

    #[test]
    fn cursors_require_matching_scene_and_revision_and_expire_before_presence() {
        let who = Account {
            username: "a".into(),
            display_name: "Alice".into(),
            role: Role::Editor,
        };
        let now = Instant::now();
        let mut visits = Visits::default();
        let head = (5, 1);
        let cursor = json!({"revision":5,"line":"signal","offset":12});
        let show = |v: &Visits, selection, head| {
            snapshot("play", selection, head, std::iter::once((&who, v)))["people"].clone()
        };
        let mut point = request("tab", 1, Some("pier"));
        point.update.as_mut().unwrap().cursor =
            Some(serde_json::from_value(cursor.clone()).unwrap());
        assert_eq!(visits.update(&point, head, now).unwrap(), Some("pier"));
        let here = Some("pier");
        assert_eq!(show(&visits, here, head)[0]["cursor"], cursor);
        assert!(show(&visits, None, head)[0].get("cursor").is_none());
        assert!(
            show(&visits, Some("bridge"), head)[0]
                .get("cursor")
                .is_none()
        );
        assert!(show(&visits, here, (6, 1))[0].get("cursor").is_none());
        assert_eq!(show(&visits, here, (5, 2)), json!([]));
        visits.expire(now + CURSOR_EXPIRY);
        assert_eq!(show(&visits, here, head)[0]["sceneId"], "pier");
        assert!(show(&visits, here, head)[0].get("cursor").is_none());

        let update = point.update.as_mut().unwrap();
        update.sequence = 2;
        update.cursor.as_mut().unwrap().offset = None;
        visits.update(&point, head, now + CURSOR_EXPIRY).unwrap();
        assert_eq!(
            show(&visits, here, head)[0]["cursor"],
            json!({"revision":5,"line":"signal"})
        );
        visits
            .update(&request("tab", 3, Some("pier")), head, now + CURSOR_EXPIRY)
            .unwrap();
        assert_eq!(
            visits.update(&point, head, now + CURSOR_EXPIRY).unwrap(),
            None
        );
        assert!(show(&visits, here, head)[0].get("cursor").is_none());
        point.update.as_mut().unwrap().sequence = 4;
        visits.update(&point, (4, 1), now + CURSOR_EXPIRY).unwrap();
        assert!(show(&visits, here, head)[0].get("cursor").is_none());
    }

    #[test]
    fn malformed_cursor_updates_cannot_publish_text_or_replace_presence() {
        let mut visits = Visits::default();
        for (scene, cursor) in [
            (
                Some("pier"),
                json!({"revision":1,"line":"line","offset":-1}),
            ),
            (
                Some("pier"),
                json!({"revision":1,"line":"line","offset":8388609}),
            ),
            (Some("pier"), json!({"revision":0,"line":"line"})),
            (Some("pier"), json!({"revision":1,"line":"bad id"})),
            (
                Some("pier"),
                json!({"revision":1,"line":"line","text":"draft"}),
            ),
            (None, json!({"revision":1,"line":"line"})),
        ] {
            let result = serde_json::from_value::<Request>(json!({"id":"play","update":{
                "tab":"t","scene":scene,"sequence":1,"cursor":cursor
            }}));
            if let Ok(request) = result {
                assert!(visits.update(&request, (1, 1), Instant::now()).is_err());
            }
            assert!(visits.0.is_empty());
        }
    }

    #[test]
    fn activity_expires_and_late_updates_cannot_reverse_a_departure() {
        let who = Account {
            username: "a".into(),
            display_name: "Alice".into(),
            role: Role::Editor,
        };
        let now = Instant::now();
        let head = (5, 1);
        let mut v = Visits::default();
        let people =
            |v: &Visits| snapshot("play", None, head, std::iter::once((&who, v)))["people"].clone();
        v.update(&request("t", 1, Some("pier")), head, now).unwrap();
        v.update(
            &request("u", 1, Some("dock")),
            head,
            now + Duration::from_secs(1),
        )
        .unwrap();
        assert_eq!(
            people(&v),
            json!([{"username":"a","displayName":"Alice","sceneId":"dock"}])
        );
        v.update(&request("u", 3, None), head, now + Duration::from_secs(2))
            .unwrap();
        v.update(
            &request("u", 2, Some("late")),
            head,
            now + Duration::from_secs(3),
        )
        .unwrap();
        assert_eq!(people(&v)[0]["sceneId"], "pier");
        v.expire(now + EXPIRY);
        assert_eq!(people(&v), json!([]));
        assert!(
            v.update(&request("t", 4, Some("bad scene")), head, now + EXPIRY)
                .is_err()
        );
    }
}
