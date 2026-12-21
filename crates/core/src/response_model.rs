//! Reactive dialogue stores performance rules and stable script anchors only.
//! A cut or retyped line can become unavailable and be repaired later.
use crate::{
    Error::Invalid,
    Result,
    logic::{ChoiceLogic, Variables},
    model::{Project, check_id},
};
use serde::{
    Deserialize, Deserializer, Serialize,
    de::{Error, SeqAccess, Visitor},
};
use serde_json::Value;
use std::collections::HashSet;

const MAX_EVENTS: usize = 1_000;
const PER_EVENT: usize = 500;
const MAX_VARIANTS: usize = 10_000;
const MAX_COOLDOWN: u32 = 86_400_000;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Policy {
    Ordered,
    Rotate,
    Shuffle,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ResponseEvent {
    pub(crate) id: String,
    pub(crate) key: String,
    pub(crate) description: String,
    pub(crate) policy: Policy,
    pub(crate) cooldown_ms: u32,
    pub(crate) variants: Vec<ResponseVariant>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ResponseVariant {
    pub(crate) id: String,
    pub(crate) line_ids: Vec<String>,
    pub(crate) priority: u16,
    pub(crate) once: bool,
    pub(crate) cooldown_ms: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) logic: Option<ChoiceLogic>,
}

// The editor accepts objects with named fields, not Serde's alternate positional
// structs or externally tagged unit enums. Check one event at a time.
pub(super) fn read<'de, D: Deserializer<'de>>(
    input: D,
) -> std::result::Result<Option<Vec<ResponseEvent>>, D::Error> {
    struct Events;
    impl<'de> Visitor<'de> for Events {
        type Value = Vec<ResponseEvent>;

        fn expecting(&self, out: &mut std::fmt::Formatter) -> std::fmt::Result {
            out.write_str("an array of response events")
        }

        fn visit_seq<A: SeqAccess<'de>>(
            self,
            mut seq: A,
        ) -> std::result::Result<Self::Value, A::Error> {
            let mut events = Vec::new();
            let mut total = 0;
            while let Some(row) = seq.next_element::<Value>()? {
                let Some(variants) = row["variants"].as_array() else {
                    return Err(A::Error::custom("Expected response variants"));
                };
                total += variants.len();
                if events.len() >= MAX_EVENTS || variants.len() > PER_EVENT || total > MAX_VARIANTS
                {
                    return Err(A::Error::custom("Too many response events or variants"));
                }
                if !row["policy"].is_string() || !variants.iter().all(named_variant) {
                    return Err(A::Error::custom("Invalid response fields"));
                }
                events.push(serde_json::from_value(row).map_err(A::Error::custom)?);
            }
            Ok(events)
        }
    }
    input.deserialize_seq(Events).map(Some)
}

fn named_variant(item: &Value) -> bool {
    item.is_object()
        && item.get("logic").is_none_or(|logic| {
            logic["mode"].is_string()
                && ["tests", "effects"].iter().all(|key| {
                    logic[key].as_array().is_some_and(|clauses| {
                        clauses.iter().all(|clause| clause["op"].is_string())
                    })
                })
        })
}

impl Project {
    pub(super) fn validate_responses(&self, variables: &Variables) -> Result<()> {
        let Some(events) = self.responses.as_deref() else {
            return Ok(());
        };
        // A sparse edit can append to a previously valid bank. Enforce the
        // combined limits here as well as when decoding a complete payload.
        if events.len() > MAX_EVENTS
            || events.iter().any(|event| event.variants.len() > PER_EVENT)
            || events
                .iter()
                .map(|event| event.variants.len())
                .sum::<usize>()
                > MAX_VARIANTS
        {
            return Err(Invalid("Too many response events or variants"));
        }
        let mut event_ids = HashSet::new();
        let mut keys = HashSet::new();
        let mut variant_ids = HashSet::new();
        for event in events {
            check_id(&mut event_ids, &event.id)?;
            if event.key.len() > 96
                || !event
                    .key
                    .as_bytes()
                    .first()
                    .is_some_and(u8::is_ascii_alphabetic)
                || !event
                    .key
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
                || !keys.insert(event.key.to_ascii_lowercase())
            {
                return Err(Invalid("Invalid or duplicate response event key"));
            }
            if event.description.len() > 4096
                || event
                    .description
                    .contains(|c: char| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
                || event.cooldown_ms > MAX_COOLDOWN
            {
                return Err(Invalid("Invalid response description or cooldown"));
            }
            for variant in &event.variants {
                check_id(&mut variant_ids, &variant.id)?;
                if variant.priority > 999
                    || variant.cooldown_ms > MAX_COOLDOWN
                    || !(1..=16).contains(&variant.line_ids.len())
                {
                    return Err(Invalid("Invalid response priority, cooldown or line count"));
                }
                let mut lines = HashSet::new();
                for id in &variant.line_ids {
                    check_id(&mut lines, id)?;
                }
                if let Some(logic) = &variant.logic {
                    logic.validate(variables)?;
                }
            }
        }
        Ok(())
    }
}
