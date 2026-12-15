//! Editorial knowledge is attached to stable script paragraphs. Characters
//! need not speak in the paragraph where they observe or reveal a fact.
use crate::{
    Error::Invalid,
    Result,
    model::{Project, check_id, check_name},
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Fact {
    pub id: String,
    pub title: String,
    pub notes: String,
    pub initial: Vec<String>,
    pub events: Vec<Event>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Event {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub block_id: Option<String>,
    pub kind: Kind,
    pub character_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recipient_id: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Learn,
    Forget,
    Tell,
    Knows,
    Unaware,
}

impl Project {
    pub(super) fn validate_facts(&self, characters: &HashSet<&str>) -> Result<()> {
        let Some(facts) = self.facts.as_ref().filter(|v| !v.is_empty()) else {
            return Ok(());
        };
        if facts.len() > 1_000 || facts.iter().map(|f| f.events.len()).sum::<usize>() > 10_000 {
            return Err(Invalid(
                "A project allows up to 1,000 facts and 10,000 knowledge events",
            ));
        }
        let blocks: HashSet<_> = self
            .scenes
            .iter()
            .flat_map(|scene| scene.blocks.iter().map(|b| b.id.as_str()))
            .collect();
        let mut ids = HashSet::new();
        for fact in facts {
            check_id(&mut ids, &fact.id)?;
            check_name(&fact.title)?;
            if fact.notes.len() > 65_536
                || fact
                    .notes
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
            {
                return Err(Invalid("Invalid fact notes or notes exceed 65,536 bytes"));
            }
            let mut cast: HashSet<_> = fact.initial.iter().map(String::as_str).collect();
            if cast.len() != fact.initial.len() {
                return Err(Invalid("Duplicate initial fact holder"));
            }
            for event in &fact.events {
                check_id(&mut ids, &event.id)?;
                if let Some(id) = event.block_id.as_deref().filter(|id| !id.is_empty())
                    && !blocks.contains(id)
                {
                    return Err(Invalid("Unknown knowledge event paragraph"));
                }
                cast.insert(&event.character_id);
                match (
                    event.kind,
                    event.recipient_id.as_deref().filter(|id| !id.is_empty()),
                ) {
                    (Kind::Tell, Some(other)) if other != event.character_id => {
                        cast.insert(other);
                    }
                    (Kind::Tell, _) => {
                        return Err(Invalid("Telling a fact requires another character"));
                    }
                    (_, Some(_)) => return Err(Invalid("Only a tell event has a recipient")),
                    _ => {}
                }
            }
            // One u128 mask per fact is enough for all participants, including
            // initial holders without any subsequent events.
            if cast.len() > u128::BITS as usize || !cast.is_subset(characters) {
                return Err(Invalid(
                    "A fact allows at most 128 distinct known characters",
                ));
            }
        }
        Ok(())
    }
}
