//! One instance per exported HTML file. Choices, history and the journal
//! are resolved by the same player as the desktop and server previews.
#![cfg(any(target_arch = "wasm32", test))]
#![deny(unsafe_code)]

#[cfg(target_arch = "wasm32")]
#[allow(unsafe_code)] // Only the exported symbol names require an unsafe attribute.
mod browser;

use plotema_runtime::playtest::{Context, Note, Reaction, Target};
use plotema_runtime::{Error, MAX_STEPS, Player, Result, Story};
use serde::Deserialize;
use serde_json::{Value, json};

const FORMAT: &str = "plotema-playtest-1";
const WITH_NOTES: &str = "plotema-playtest-2";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Annotation {
    index: Option<usize>,
    kind: Target,
    target: String,
    tag: Reaction,
    body: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Route {
    format: String,
    sha256: String,
    locale: String,
    path: Vec<String>,
    #[serde(default)]
    notes: Vec<Note>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
enum Command {
    Choose(String),
    Rewind(usize),
    Locale(String),
    Load(Route),
    Annotate(Annotation),
    Remove(usize),
    Visit(usize),
    Save,
}

struct Session<'a> {
    story: &'a Story,
    player: Player<'a>,
    notes: Vec<Note>,
    contexts: Vec<Context>,
    path: Vec<String>,
}

impl<'a> Session<'a> {
    fn new(story: &'a Story) -> Self {
        Self {
            story,
            player: story.start(),
            notes: Vec::new(),
            contexts: Vec::new(),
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

    // An edit keeps the original visit and language even after navigating away.
    fn annotate(&mut self, input: Annotation) -> Result<()> {
        let i = input.index.unwrap_or(self.notes.len());
        let (path, locale) = if input.index.is_some() {
            let old = self.notes.get(i).ok_or(Error::InvalidState)?;
            (old.path.clone(), old.locale.clone())
        } else {
            (self.path.clone(), self.player.locale().to_owned())
        };
        let note = Note {
            path,
            locale,
            kind: input.kind,
            target: input.target,
            body: input.body,
            tag: input.tag,
        };
        let context = self.story.preview_note(&self.notes, input.index, &note)?;
        if input.index.is_some() {
            self.notes[i] = note;
            self.contexts[i] = context;
        } else {
            self.notes.push(note);
            self.contexts.push(context);
        }
        Ok(())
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
                let mut data = json!({
                    "format": FORMAT, "sha256": self.story.fingerprint(),
                    "locale": self.player.locale(), "path": self.path
                });
                if !self.notes.is_empty() {
                    data["format"] = json!(WITH_NOTES);
                    data["notes"] = json!(self.notes);
                }
                return Ok(data);
            }
            Command::Load(route) => {
                if route.sha256 != self.story.fingerprint() {
                    return Err(Error::WrongPackage);
                }
                let contexts = match route.format.as_str() {
                    FORMAT if route.notes.is_empty() => Vec::new(),
                    WITH_NOTES => self.story.resolve_notes(&route.sha256, &route.notes)?,
                    _ => return Err(Error::InvalidState),
                };
                self.player = self.replay(&route.path, &route.locale)?;
                self.path = route.path;
                self.notes = route.notes;
                self.contexts = contexts;
            }
            Command::Annotate(input) => self.annotate(input)?,
            Command::Remove(i) => {
                if i >= self.notes.len() {
                    return Err(Error::InvalidState);
                }
                self.notes.remove(i);
                self.contexts.remove(i);
            }
            Command::Visit(i) => {
                let note = self.notes.get(i).ok_or(Error::InvalidState)?;
                self.player = self.replay(&note.path, &note.locale)?;
                self.path.clone_from(&note.path);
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
                    "id": line.id, "kind": line.kind, "speaker": line.speaker,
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
        let notes: Vec<_> = self
            .notes
            .iter()
            .zip(&self.contexts)
            .map(|(n, c)| {
                json!({
                    "kind": n.kind, "target": n.target, "body": n.body, "tag": n.tag,
                    "step": n.path.len(), "locale": n.locale, "context": c,
                })
            })
            .collect();
        json!({
            "sceneId": scene.id, "notes": notes,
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
    fn annotations_retain_the_original_visit_after_editing_rewinding_and_reopening() {
        let story = ferry();
        let mut run = Session::new(&story);
        let annotation = |index, body| {
            Command::Annotate(Annotation {
                kind: Target::Choice,
                target: "cross".into(),
                tag: Reaction::Question,
                body: String::from(body),
                index,
            })
        };
        assert!(run.apply(annotation(None, "Hidden")).is_err());
        run.apply(Command::Choose("light".into())).unwrap();
        run.apply(Command::Locale("fr".into())).unwrap();
        run.apply(annotation(None, "Now?")).unwrap();
        run.apply(Command::Rewind(0)).unwrap();
        run.apply(Command::Locale("".into())).unwrap();
        run.apply(annotation(Some(0), "Can I leave?")).unwrap();
        let saved = run.apply(Command::Save).unwrap();
        assert_eq!(saved["format"], WITH_NOTES);
        assert_eq!(saved["path"], json!([]));
        assert_eq!(saved["notes"][0]["path"], json!(["light"]));
        assert_eq!(saved["notes"][0]["locale"], "fr");
        let mut copy = Session::new(&story);
        let load = |v| Command::Load(serde_json::from_value(v).unwrap());
        let before = copy.apply(load(saved.clone())).unwrap();
        let mut bad = saved.clone();
        bad["notes"][0]["path"] = json!([]);
        assert!(copy.apply(load(bad)).is_err());
        assert!(copy.apply(annotation(Some(0), " ")).is_err());
        assert!(copy.apply(Command::Remove(1)).is_err());
        assert_eq!(copy.view(), before);
        assert_eq!(copy.apply(Command::Save).unwrap(), saved);
        let jumped = copy.apply(Command::Visit(0)).unwrap();
        assert_eq!(jumped["choices"][0]["id"], "cross");
        assert_eq!(jumped["locale"], "fr");
        copy.apply(Command::Remove(0)).unwrap();
        assert_eq!(copy.apply(Command::Save).unwrap()["format"], FORMAT);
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
