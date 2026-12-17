//! One instance per exported HTML file. Choices, history and the journal
//! are resolved by the same player as the desktop and server previews.
#![cfg(any(target_arch = "wasm32", test))]
#![deny(unsafe_code)]

#[cfg(target_arch = "wasm32")]
#[allow(unsafe_code)] // Only the exported symbol names require an unsafe attribute.
mod browser;

use plotema_runtime::{Error, MAX_STEPS, Player, Result, Story};
use serde::Deserialize;
use serde_json::{Value, json};

const FORMAT: &str = "plotema-playtest-1";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Route {
    format: String,
    sha256: String,
    locale: String,
    path: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
enum Command {
    Choose(String),
    Rewind(usize),
    Locale(String),
    Load(Route),
    Save,
}

struct Session<'a> {
    story: &'a Story,
    player: Player<'a>,
    path: Vec<String>,
}

impl<'a> Session<'a> {
    fn new(story: &'a Story) -> Self {
        Self {
            story,
            player: story.start(),
            path: Vec::new(),
        }
    }

    fn locale(&self, tag: &str) -> Result<()> {
        if !tag.is_empty() && !self.story.locales().any(|s| s == tag) {
            return Err(Error::InvalidLocale);
        }
        Ok(())
    }

    // The returned file is a sequence of decisions, never a snapshot of
    // flags supplied by the tester. Commit only after the last legal choice.
    fn replay(&self, path: &[String], locale: &str) -> Result<Player<'a>> {
        if path.len() > MAX_STEPS {
            return Err(Error::InvalidState);
        }
        self.locale(locale)?;
        let mut player = self.story.start();
        player.set_locale(locale)?;
        for id in path {
            player.choose(id)?;
        }
        Ok(player)
    }

    fn apply(&mut self, command: Command) -> Result<Value> {
        match command {
            Command::Choose(id) => {
                if self.path.len() == MAX_STEPS {
                    return Err(Error::InvalidState);
                }
                self.player.choose(&id)?;
                self.path.push(id);
            }
            Command::Rewind(n) => {
                let path = self.path.get(..n).ok_or(Error::InvalidState)?;
                self.player = self.replay(path, self.player.locale())?;
                self.path.truncate(n);
            }
            Command::Locale(tag) => {
                self.locale(&tag)?;
                self.player.set_locale(&tag)?;
            }
            Command::Save => {
                return Ok(json!({
                    "format": FORMAT, "sha256": self.story.fingerprint(),
                    "locale": self.player.locale(), "path": self.path
                }));
            }
            Command::Load(route) => {
                if route.format != FORMAT {
                    return Err(Error::InvalidState);
                }
                if route.sha256 != self.story.fingerprint() {
                    return Err(Error::WrongPackage);
                }
                self.player = self.replay(&route.path, &route.locale)?;
                self.path = route.path;
            }
        }
        Ok(self.view())
    }

    fn view(&self) -> Value {
        let player = &self.player;
        let scene = player.scene();
        let lines: Vec<_> = scene
            .lines
            .iter()
            .map(|line| {
                json!({
                    "kind": line.kind, "speaker": line.speaker,
                    "text": player.text(&line.id), "fallback": player.is_fallback(&line.id)
                })
            })
            .collect();
        let choices: Vec<_> = player
            .available()
            .into_iter()
            .map(|id| {
                json!({
                    "id": id, "text": player.text(id), "fallback": player.is_fallback(id)
                })
            })
            .collect();
        json!({
            "title": scene.title, "lines": lines, "choices": choices,
            "locale": player.locale(), "status": player.status(), "journal": player.journal(),
            "depth": self.path.len(), "limit": self.path.len() == MAX_STEPS
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ferry() -> Story {
        Story::from_json(include_bytes!("../../runtime/examples/ferry.json")).unwrap()
    }

    #[test]
    fn returning_to_the_same_scene_recomputes_choices_and_language() {
        let story = ferry();
        let mut run = Session::new(&story);
        let start = run.apply(Command::Locale("fr".into())).unwrap();
        assert_eq!(start["lines"][0]["fallback"], true);
        assert_eq!(start["choices"][0]["text"], "Allumer la lanterne.");
        assert!(run.apply(Command::Choose("cross".into())).is_err());
        assert_eq!(run.view(), start);
        let lit = run.apply(Command::Choose("light".into())).unwrap();
        assert_eq!(lit["choices"][0]["id"], "cross");
        let end = run.apply(Command::Choose("cross".into())).unwrap();
        assert_eq!(end["status"], "ending");
        assert_eq!(end["lines"][0]["text"], "Juste à temps.");
        let route = run.apply(Command::Save).unwrap();
        assert_eq!(
            route,
            json!({"format": FORMAT, "sha256":story.fingerprint(), "path":["light","cross"],"locale":"fr"})
        );
        assert_eq!(run.apply(Command::Rewind(1)).unwrap(), lit);
        assert_eq!(run.apply(Command::Rewind(0)).unwrap(), start);
        let mut other = Session::new(&story);
        assert_eq!(
            other
                .apply(Command::Load(serde_json::from_value(route).unwrap()))
                .unwrap(),
            end
        );
    }

    #[test]
    fn impossible_or_foreign_routes_cannot_change_the_active_reading() {
        let story = ferry();
        let mut run = Session::new(&story);
        let before = run.apply(Command::Choose("light".into())).unwrap();
        let save = run.apply(Command::Save).unwrap();
        for (key, value) in [
            ("sha256", json!("other")),
            ("format", json!("other")),
            ("locale", json!("de")),
            ("path", json!(["light", "light"])),
            ("path", json!(["cross"])),
            ("path", json!(["unknown"])),
        ] {
            let mut bad = save.clone();
            bad[key] = value;
            assert!(
                run.apply(Command::Load(serde_json::from_value(bad).unwrap()))
                    .is_err()
            );
            assert_eq!(run.view(), before);
            assert_eq!(run.apply(Command::Save).unwrap(), save);
        }
        assert!(run.apply(Command::Rewind(2)).is_err());
        assert!(run.apply(Command::Locale("de".into())).is_err());
        assert_eq!(run.view(), before);
        assert!(
            serde_json::from_value::<Command>(json!({"load":{"path":[],"flags":["ready"]}}))
                .is_err()
        );
    }
}
