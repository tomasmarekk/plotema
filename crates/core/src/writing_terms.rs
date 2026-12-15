//! Project-local completions and exact suppressions shared by the writing team.
use crate::{
    Error::Invalid,
    Result,
    model::{Project, check_id},
};
use serde::{
    Deserialize, Deserializer, Serialize,
    de::{Error, SeqAccess, Visitor},
};
use serde_json::{Map, Value};
use std::collections::HashSet;

const LIMIT: usize = 2_000;

#[derive(Clone, Copy, Eq, Hash, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Phrase,
    Heading,
    Intro,
    Place,
    Time,
    Transition,
    Parenthetical,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct WritingTerm {
    id: String,
    kind: Kind,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    shortcut: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hidden: Option<bool>,
}

// Check each row's wire shape before decoding it. Serde also accepts
// positional structs and enums represented as objects, unlike the editor.
pub(crate) fn read<'de, D: Deserializer<'de>>(
    input: D,
) -> std::result::Result<Option<Vec<WritingTerm>>, D::Error> {
    struct Terms;
    impl<'de> Visitor<'de> for Terms {
        type Value = Vec<WritingTerm>;

        fn expecting(&self, out: &mut std::fmt::Formatter) -> std::fmt::Result {
            out.write_str("an array of writing terms")
        }

        fn visit_seq<A: SeqAccess<'de>>(
            self,
            mut seq: A,
        ) -> std::result::Result<Self::Value, A::Error> {
            let mut terms = Vec::new();
            while let Some(row) = seq.next_element::<Map<String, Value>>()? {
                if terms.len() == LIMIT {
                    return Err(A::Error::invalid_length(
                        LIMIT + 1,
                        &"at most 2,000 writing terms",
                    ));
                }
                if row.values().any(|v| !v.is_string() && !v.is_boolean()) {
                    return Err(A::Error::custom("Invalid writing term field"));
                }
                terms.push(serde_json::from_value(Value::Object(row)).map_err(A::Error::custom)?);
            }
            Ok(terms)
        }
    }
    input.deserialize_seq(Terms).map(Some)
}

fn valid(value: &str, limit: usize) -> bool {
    !value.is_empty()
        && value.len() <= limit
        && value.trim() == value
        && !value.starts_with('\u{feff}')
        && !value.ends_with('\u{feff}')
        && !value.contains(char::is_control)
        && !value.contains(['\u{2028}', '\u{2029}'])
}

impl Project {
    pub(crate) fn validate_writing_terms(&self) -> Result<()> {
        let terms = self.writing_terms.as_deref().unwrap_or_default();
        if terms.len() > LIMIT {
            return Err(Invalid("A project supports at most 2,000 writing terms"));
        }
        let mut ids = HashSet::new();
        let mut spellings = HashSet::new();
        for term in terms {
            check_id(&mut ids, &term.id)?;
            if !valid(&term.text, 512) {
                return Err(Invalid(
                    "Writing terms need 1–512 trimmed UTF-8 bytes on one line",
                ));
            }
            if !spellings.insert((term.kind, &term.text)) {
                return Err(Invalid("Duplicate writing term for this kind"));
            }
            if let Some(shortcut) = &term.shortcut {
                if term.hidden == Some(true) {
                    return Err(Invalid("Hidden writing terms cannot have shortcuts"));
                }
                if !valid(shortcut, 48) {
                    return Err(Invalid(
                        "Writing shortcuts need 1–48 trimmed UTF-8 bytes on one line",
                    ));
                }
            }
        }
        Ok(())
    }
}
