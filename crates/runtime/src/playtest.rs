//! Notes identify a visit by its decisions, even after the reader rewinds.
//! Only the runtime can confirm what was visible when a note was written.
use crate::{Error, MAX_STEPS, Result, Story, package::bounded};
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Target {
    Scene,
    Line,
    Choice,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Reaction {
    Comment,
    Question,
    Problem,
    Highlight,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Note {
    #[serde(deserialize_with = "bounded::<_, _, MAX_STEPS>")]
    pub path: Vec<String>,
    pub locale: String,
    pub kind: Target,
    pub target: String,
    pub tag: Reaction,
    pub body: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Feedback {
    pub sha256: String,
    #[serde(deserialize_with = "bounded::<_, _, 128>")]
    pub notes: Vec<Note>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Context {
    pub scene_id: String,
    pub title: String,
    pub excerpt: String,
    pub fallback: bool,
}

fn excerpt(text: &str) -> String {
    let mut chars = text.chars();
    let mut result: String = chars.by_ref().take(160).collect();
    if chars.next().is_some() {
        result.push('…');
    }
    result
}

impl Note {
    fn resolve(&self, story: &Story) -> Result<Context> {
        if self.body.trim().is_empty()
            || self.body.chars().count() > 2000
            || self
                .body
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
            || (!self.locale.is_empty() && !story.locales().any(|tag| tag == self.locale))
        {
            return Err(Error::InvalidState);
        }
        let mut player = story.start();
        player.set_locale(&self.locale)?;
        for id in &self.path {
            player.choose(id)?;
        }
        let scene = player.scene();
        let id = self.target.as_str();
        let visible = match self.kind {
            Target::Scene => scene.id == id,
            Target::Line => story
                .lines
                .get(id)
                .is_some_and(|&(i, _)| story.package.scenes[i].id == scene.id),
            Target::Choice => player.can_choose(id),
        };
        if !visible {
            return Err(Error::InvalidState);
        }
        let (text, fallback) = match self.kind {
            Target::Scene => ("", false),
            _ => (
                player.text(id).ok_or(Error::InvalidState)?,
                player.is_fallback(id),
            ),
        };
        Ok(Context {
            scene_id: scene.id.clone(),
            title: excerpt(&scene.title),
            excerpt: excerpt(text),
            fallback,
        })
    }
}

// Reserve room for a full main path in a 16 MiB file.
fn capacity(notes: &[&Note]) -> Result<()> {
    if notes.is_empty()
        || notes.len() > 128
        || notes.iter().map(|n| n.path.len()).sum::<usize>() > MAX_STEPS
        || serde_json::to_vec(notes)?.len() > 2 * 1024 * 1024
    {
        return Err(Error::InvalidState);
    }
    Ok(())
}

impl Story {
    /// Resolve a single addition or replacement without replaying previously
    /// checked visits. Do not mutate the collection until this succeeds.
    pub fn preview_note(
        &self,
        existing: &[Note],
        replacement: Option<usize>,
        note: &Note,
    ) -> Result<Context> {
        let mut proposed: Vec<_> = existing.iter().collect();
        if let Some(i) = replacement {
            *proposed.get_mut(i).ok_or(Error::InvalidState)? = note;
        } else {
            proposed.push(note);
        }
        capacity(&proposed)?;
        note.resolve(self)
    }

    /// Validate every visit before returning any results.
    pub fn resolve_notes(&self, fingerprint: &str, notes: &[Note]) -> Result<Vec<Context>> {
        if fingerprint != self.fingerprint() {
            return Err(Error::WrongPackage);
        }
        capacity(&notes.iter().collect::<Vec<_>>())?;
        notes.iter().map(|note| note.resolve(self)).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn note() -> Note {
        Note {
            path: vec!["light".into()],
            locale: "fr".into(),
            kind: Target::Choice,
            target: "cross".into(),
            tag: Reaction::Question,
            body: "Can I cross now?".into(),
        }
    }

    #[test]
    fn the_same_scene_has_different_visible_choices_before_and_after_a_loop() {
        let story = Story::from_json(include_bytes!("../examples/ferry.json")).unwrap();
        let hash = story.fingerprint();
        let mut first = note();
        first.target = "light".into();
        first.path.clear();
        let result = story.resolve_notes(hash, &[first, note()]).unwrap();
        assert_eq!(result[0].scene_id, result[1].scene_id);
        assert_eq!(result[0].excerpt, "Allumer la lanterne.");
        assert!(!result[0].fallback);
        let mut hidden = note();
        hidden.path.clear();
        assert!(story.resolve_notes(hash, &[note(), hidden]).is_err());
        let mut line = note();
        line.kind = Target::Line;
        line.target = "arrival".into();
        assert!(story.resolve_notes(hash, &[line]).is_err());
        assert!(story.resolve_notes("other", &[note()]).is_err());
    }

    #[test]
    fn reject_untrusted_context_and_bound_all_paths_and_text_together() {
        let story = Story::from_json(include_bytes!("../examples/ferry.json")).unwrap();
        let bad = |mut data: serde_json::Value| {
            let mut raw = serde_json::to_value(note()).unwrap();
            raw.as_object_mut()
                .unwrap()
                .append(data.as_object_mut().unwrap());
            if let Ok(n) = serde_json::from_value::<Note>(raw) {
                assert!(story.resolve_notes(story.fingerprint(), &[n]).is_err());
            }
        };
        for value in [
            json!({"kind":"block"}),
            json!({"locale":"it"}),
            json!({"body":" "}),
            json!({"body":"bad\u{0}"}),
            json!({"body":"🚢".repeat(2001)}),
            json!({"tag":"other"}),
            json!({"path":["cross"]}),
            json!({"excerpt":"fake"}),
        ] {
            bad(value);
        }
        let mut many = (0..129).map(|_| note()).collect::<Vec<_>>();
        assert!(story.resolve_notes(story.fingerprint(), &many).is_err());
        many.pop();
        assert!(story.resolve_notes(story.fingerprint(), &many).is_ok());
        assert_eq!(excerpt(&"日".repeat(165)).chars().count(), 161);
        for n in &mut many {
            n.path = vec!["light".into(); 800];
        }
        assert!(story.resolve_notes(story.fingerprint(), &many).is_err());
    }
}
