//! Voluntary, short-lived scene pointers for named editors. No draft content,
//! history or project mutations. Closing a session drops all its pointers.
use plotema_core::{Account, Error};
use serde::Deserialize;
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
}

#[derive(Default)]
pub struct Visits(Vec<Visit>);

struct Visit {
    project: String,
    membership: i64,
    scene: Option<String>,
    tab: String,
    sequence: u64,
    seen: Instant,
}

const EXPIRY: Duration = Duration::from_secs(26);
const TABS: usize = 12;

fn identifier(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

impl Visits {
    pub fn expire(&mut self, now: Instant) {
        self.0
            .retain(|entry| now.duration_since(entry.seen) < EXPIRY);
    }

    pub fn update(
        &mut self,
        request: &Request,
        head: (i64, i64),
        now: Instant,
    ) -> Result<(), Error> {
        self.expire(now);
        let Some(update) = &request.update else {
            return Ok(());
        };
        if update.sequence == 0
            || !identifier(&update.tab)
            || update.scene.as_deref().is_some_and(|id| !identifier(id))
        {
            return Err(Error::Invalid("Invalid scene activity"));
        }
        let visit = Visit {
            project: request.id.clone(),
            membership: head.1,
            scene: update.scene.clone(),
            tab: update.tab.clone(),
            sequence: update.sequence,
            seen: now,
        };
        // Keep a short-lived record of a departure too, so a delayed heartbeat
        // cannot bring someone back after they stopped sharing.
        if let Some(old) = self.0.iter_mut().find(|v| v.tab == update.tab) {
            if old.sequence < update.sequence {
                *old = visit;
            }
        } else if self.0.len() < TABS {
            self.0.push(visit);
        } else {
            return Err(Error::Invalid("Too many tabs sharing a scene"));
        }
        Ok(())
    }
}

// Multiple open tabs or devices still represent a single writer. Never
// reveal tab IDs, sequence numbers, account roles or exact activity times.
pub fn snapshot<'a>(
    project: &str,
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
            let row = latest
                .entry(&actor.username)
                .or_insert((visit.seen, actor, scene));
            if visit.seen > row.0 {
                *row = (visit.seen, actor, scene);
            }
        }
    }
    let people: Vec<_> = latest
        .into_values()
        .map(|(_, actor, scene)| {
            json!({
                "username":actor.username,"displayName":actor.display_name,"sceneId":scene
            })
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
            }),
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
            |v: &Visits| snapshot("play", head, std::iter::once((&who, v)))["people"].clone();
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
