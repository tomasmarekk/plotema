//! An explicitly joined, temporary draft for one saved paragraph.
//! The server orders writes and acknowledges a retry without applying it twice.
//! The editor reconciles against its acknowledged copy before resubmitting.
mod changes;
use plotema_core::{Account, Error, Store};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};

const IDLE: Duration = Duration::from_secs(120);
const MAX_TEXT: usize = 64 * 1024;
const MAX_ROOMS: usize = 128;
const MAX_TABS: usize = 8;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub id: String,
    scene_id: String,
    line_id: String,
    revision: i64,
    tab: String,
    op: Op,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Op {
    Join {
        position: usize,
    },
    Sync {
        room: u64,
        version: u64,
        edit: Option<Edit>,
        #[serde(default)]
        pointing: bool,
        offset: Option<u32>,
    },
    Leave {
        room: u64,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    number: u64,
    text: String,
}

impl Request {
    // A client can never provide the opening text. Use the saved revision
    // through the regular authorized scene lookup while holding the store.
    pub fn opening(
        &self,
        store: &mut Store,
        user: &Account,
        accounts: Option<&[Account]>,
        head: i64,
    ) -> Result<Option<String>, Error> {
        if !crate::activity::identifier(&self.tab)
            || self.line_id.len() > 128
            || self.scene_id.len() > 128
            || self.revision < 1
        {
            return Err(Error::Invalid("Invalid writing session"));
        }
        let Op::Join { position } = self.op else {
            return Ok(None);
        };
        if head != self.revision {
            return Err(Error::Conflict);
        }
        let where_ =
            json!({"id":self.id,"sceneId":self.scene_id,"position":position,"revision":head});
        let scene = if let Some(directory) = accounts {
            store.managed_call(user, directory, "scriptScene", where_)?
        } else {
            store.workspace_call(Some(user), "scriptScene", where_)?
        };
        if scene["scene"]["omitted"] == true {
            return Err(Error::Conflict);
        }
        let text = scene["scene"]["blocks"]
            .as_array()
            .and_then(|blocks| blocks.iter().find(|b| b["id"] == self.line_id))
            .and_then(|b| b["text"].as_str())
            .ok_or(Error::NotFound)?;
        check_text(text)?;
        Ok(Some(text.to_owned()))
    }
}

fn check_text(text: &str) -> Result<(), Error> {
    if text.len() > MAX_TEXT || text.contains(['\0', '\r']) {
        return Err(Error::Invalid("Invalid paragraph or larger than 64 KiB"));
    }
    Ok(())
}

#[derive(Default)]
pub struct Rooms {
    next: u64,
    rooms: Vec<Room>,
}

struct Room {
    id: u64,
    project: String,
    scene: String,
    line: String,
    revision: i64,
    membership: i64,
    version: u64,
    text: String,
    peers: Vec<Peer>,
    changes: changes::Changes,
}
struct Peer {
    session: String,
    tab: String,
    username: String,
    name: String,
    seen: Instant,
    accepted: u64,
    joined_at: u64,
    cursor: Option<(u64, u32)>,
}

impl Rooms {
    pub fn retain(&mut self, now: Instant, active: impl Fn(&str) -> bool) {
        self.rooms.retain_mut(|room| {
            room.peers
                .retain(|p| now.duration_since(p.seen) < IDLE && active(&p.session));
            !room.peers.is_empty()
        });
    }

    pub fn apply(
        &mut self,
        session: &str,
        user: &Account,
        request: Request,
        head: (i64, i64),
        opening: Option<String>,
        now: Instant,
    ) -> Result<Value, Error> {
        let Request {
            id,
            scene_id,
            line_id,
            revision,
            tab,
            op,
        } = request;
        // A newly admitted editor must not inherit text shared before the
        // membership change. A delayed update cannot recreate a cleared room.
        self.rooms
            .retain(|r| r.project != id || r.membership == head.1);
        let is_tab = |p: &Peer| p.session == session && p.tab == tab;
        let location = self.rooms.iter().position(|r| {
            r.project == id && r.scene == scene_id && r.line == line_id && r.revision == revision
        });
        let index = match op {
            Op::Join { .. } => {
                if self
                    .rooms
                    .iter()
                    .flat_map(|r| &r.peers)
                    .filter(|p| p.session == session && p.tab != tab)
                    .count()
                    >= MAX_TABS
                    || self
                        .rooms
                        .iter()
                        .enumerate()
                        .any(|(n, r)| Some(n) != location && r.peers.iter().any(is_tab))
                {
                    return Err(Error::Invalid("Too many writing sessions"));
                }
                if let Some(index) = location {
                    index
                } else {
                    if self.rooms.len() >= MAX_ROOMS {
                        return Err(Error::Invalid("No free writing session"));
                    }
                    self.next += 1;
                    self.rooms.push(Room {
                        id: self.next,
                        project: id,
                        scene: scene_id,
                        line: line_id,
                        revision,
                        membership: head.1,
                        version: 0,
                        text: opening.ok_or(Error::Conflict)?,
                        peers: vec![],
                        changes: changes::Changes::default(),
                    });
                    self.rooms.len() - 1
                }
            }
            Op::Sync { room, .. } | Op::Leave { room } => location
                .filter(|&n| self.rooms[n].id == room)
                .ok_or(Error::Conflict)?,
        };
        let room = &mut self.rooms[index];
        let pos = room.peers.iter().position(is_tab);
        let peer = if let Some(n) = pos {
            &mut room.peers[n]
        } else if matches!(op, Op::Join { .. }) {
            room.peers.push(Peer {
                session: session.into(),
                tab: tab.clone(),
                username: user.username.clone(),
                name: user.display_name.clone(),
                seen: now,
                accepted: 0,
                joined_at: room.version,
                cursor: None,
            });
            room.peers.last_mut().unwrap()
        } else {
            return Err(Error::Forbidden);
        };
        let mut visible = false;
        let mut range_base = None;
        let known = match op {
            Op::Join { .. } => None,
            Op::Leave { .. } => {
                room.peers.retain(|p| !is_tab(p));
                if room.peers.is_empty() {
                    self.rooms.swap_remove(index);
                }
                return Ok(Value::Null);
            }
            Op::Sync {
                version,
                edit,
                pointing,
                offset,
                ..
            } => {
                if offset.is_some() && (!pointing || edit.is_some()) {
                    return Err(Error::Invalid("Only a synchronized cursor can be shared"));
                }
                visible = pointing;
                if version > room.version {
                    return Err(Error::Conflict);
                }
                if version >= peer.joined_at {
                    range_base = Some(version);
                }
                if let Some(edit) = edit {
                    check_text(&edit.text)?;
                    if edit.number == 0 || edit.number < peer.accepted {
                        return Err(Error::Conflict);
                    }
                    // For an ambiguous response the client resends the exact
                    // same offer. The acknowledgement survives a later edit.
                    if version == room.version && edit.number > peer.accepted {
                        peer.accepted = edit.number;
                        room.changes.push(&room.text, &edit.text);
                        room.text = edit.text;
                        room.version += 1;
                    }
                    // An acknowledged offer is already in the sender's local
                    // copy. On a lost response, describe only later changes.
                    if edit.number == peer.accepted {
                        range_base = range_base.and_then(|v| v.checked_add(1));
                    }
                }
                peer.cursor = offset
                    .filter(|&at| {
                        version == room.version && at as usize <= room.text.encode_utf16().count()
                    })
                    .map(|at| (version, at));
                Some(version)
            }
        };
        peer.seen = now;
        let accepted = peer.accepted;
        let people: BTreeMap<_, _> = room.peers.iter().map(|p| (&p.username, &p.name)).collect();
        let cursors: BTreeMap<_, _> = room
            .peers
            .iter()
            .filter(|p| {
                visible
                    && p.username != user.username
                    && now.duration_since(p.seen) < Duration::from_secs(6)
            })
            .filter_map(|p| {
                p.cursor
                    .filter(|(v, _)| *v == room.version)
                    .map(|(_, offset)| (&p.username, offset))
            })
            .collect();
        let mut snapshot = json!({
            "room":room.id,"version":room.version,"accepted":accepted,
            "people":people,"cursors":cursors,"revision":head.0
        });
        if known != Some(room.version) {
            snapshot["text"] = json!(room.text);
            if let Some(ranges) = range_base
                .and_then(|v| room.version.checked_sub(v))
                .and_then(|count| room.changes.ranges(count))
            {
                snapshot["ranges"] = json!(ranges);
            }
        }
        Ok(snapshot)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn idle_and_closed_tabs_cannot_recover_prior_words() {
        let mut sessions = Rooms::default();
        let editor = Account {
            username: "j".into(),
            display_name: "Jo".into(),
            role: plotema_core::Role::Editor,
        };
        let now = Instant::now();
        let head = (1, 1);
        let req = |op| Request {
            id: "a".into(),
            scene_id: "s".into(),
            line_id: "l".into(),
            revision: 1,
            tab: "t".into(),
            op,
        };
        let join = || req(Op::Join { position: 0 });
        let first = sessions
            .apply("s", &editor, join(), head, Some("First".into()), now)
            .unwrap();
        sessions.retain(now + IDLE, |_| true);
        assert!(sessions.rooms.is_empty());
        let later = now + IDLE + Duration::from_secs(1);
        let second = sessions
            .apply("s", &editor, join(), head, Some("Second".into()), later)
            .unwrap();
        assert_ne!(first["room"], second["room"]);
        let delayed = req(Op::Sync {
            room: first["room"].as_u64().unwrap(),
            version: 0,
            pointing: false,
            offset: None,
            edit: Some(Edit {
                number: 1,
                text: "Delayed".into(),
            }),
        });
        assert!(matches!(
            sessions.apply("s", &editor, delayed, head, None, later),
            Err(Error::Conflict)
        ));
        assert_eq!(sessions.rooms[0].text, "Second");
        sessions.retain(later, |_| false);
        assert!(sessions.rooms.is_empty());
    }
}
