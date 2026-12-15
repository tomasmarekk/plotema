use crate::{Error::Invalid, Logic, Prior, Result, Variable};
use serde::de::{Error as _, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::BTreeMap;
use std::marker::PhantomData;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Package {
    pub format: String,
    pub project_id: String,
    pub revision: i64,
    pub title: String,
    pub start_scene_id: String,
    #[serde(deserialize_with = "bounded::<_, _, 1000>")]
    pub variables: Vec<Variable>,
    pub characters: Vec<Character>,
    #[serde(deserialize_with = "bounded::<_, _, 10000>")]
    pub scenes: Vec<Scene>,
    pub strings: Unique<String>,
    pub translations: Unique<Unique<String>>,
    #[serde(default, deserialize_with = "bounded::<_, _, 1000>")]
    pub objectives: Vec<crate::Objective>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Character {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Scene {
    pub id: String,
    pub title: String,
    pub lines: Vec<Line>,
    pub choices: Vec<Choice>,
}

#[derive(Debug, Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LineKind {
    Action,
    Dialogue,
    Parenthetical,
    Transition,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Line {
    pub id: String,
    pub kind: LineKind,
    pub speaker: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub listener: Option<String>,
    pub start_ms: i64,
    pub duration_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio: Option<Audio>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Audio {
    pub hash: String,
    pub mime: String,
    pub offset_ms: i64,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Choice {
    pub id: String,
    pub target: String,
    pub condition: String,
    pub effect: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub once: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prior: Option<Prior>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub logic: Option<Logic>,
}

impl Line {
    pub(super) fn check_time(&self, previous: i64) -> Result<()> {
        const HOUR: i64 = 3_600_000;
        if !(previous..=720_000_000_000).contains(&self.start_ms)
            || !(100..=HOUR).contains(&self.duration_ms)
        {
            return Err(Invalid("Invalid line timing or out-of-order start"));
        }
        if let Some(audio) = &self.audio
            && (audio.hash.len() != 64
                || !audio
                    .hash
                    .bytes()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
                || !matches!(
                    audio.mime.as_str(),
                    "audio/wav" | "audio/mpeg" | "audio/ogg"
                )
                || !(0..=HOUR).contains(&audio.offset_ms))
        {
            return Err(Invalid("Invalid audio reference"));
        }
        Ok(())
    }
}

pub(super) fn check_id(id: &str) -> Result<()> {
    if !(1..=128).contains(&id.len())
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    {
        return Err(Invalid("Invalid ID"));
    }
    Ok(())
}

pub(super) fn check_name(name: &str) -> Result<()> {
    if name.trim().is_empty() || name.len() > 1024 || name.contains(char::is_control) {
        return Err(Invalid(
            "Expected a nonempty single-line name up to 1024 bytes",
        ));
    }
    Ok(())
}

pub(super) fn valid_locale(locale: &str) -> bool {
    let mut parts = locale.split('-');
    let language = parts.next().unwrap();
    locale.len() <= 64
        && (2..=8).contains(&language.len())
        && language.bytes().all(|c| c.is_ascii_alphabetic())
        && parts.all(|part| {
            (1..=8).contains(&part.len()) && part.bytes().all(|c| c.is_ascii_alphanumeric())
        })
}

// Stop at the first excess element, before a compact array of empty strings
// can grow into millions of allocated slots.
pub(super) fn bounded<'de, D, T, const LIMIT: usize>(source: D) -> Result<Vec<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    struct Array<T, const N: usize>(PhantomData<T>);
    impl<'de, T: Deserialize<'de>, const N: usize> Visitor<'de> for Array<T, N> {
        type Value = Vec<T>;

        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            write!(f, "an array of at most {N} items")
        }

        fn visit_seq<A: SeqAccess<'de>>(self, mut entries: A) -> Result<Self::Value, A::Error> {
            let mut out = Vec::new();
            while let Some(value) = entries.next_element()? {
                if out.len() == N {
                    return Err(A::Error::invalid_length(N + 1, &self));
                }
                out.push(value);
            }
            Ok(out)
        }
    }
    source.deserialize_seq(Array::<T, LIMIT>(PhantomData))
}

// Serde structs also accept positional arrays. Package and save formats
// require a named JSON object even if the field ordering would happen to fit.
pub(super) fn object<T: serde::de::DeserializeOwned>(input: &[u8]) -> Result<T> {
    if input.trim_ascii_start().first() != Some(&b'{') {
        return Err(Invalid("Expected a JSON object"));
    }
    Ok(serde_json::from_slice(input)?)
}

// Structs accept positional arrays by default. Require field names for rows
// in object collections while retaining the streaming element limit.
pub(super) struct Named<T>(pub T);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Named<T> {
    fn deserialize<D: Deserializer<'de>>(data: D) -> Result<Self, D::Error> {
        struct Object<T>(PhantomData<T>);
        impl<'de, T: Deserialize<'de>> Visitor<'de> for Object<T> {
            type Value = Named<T>;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a named object")
            }
            fn visit_map<A: MapAccess<'de>>(self, entries: A) -> Result<Self::Value, A::Error> {
                T::deserialize(serde::de::value::MapAccessDeserializer::new(entries)).map(Named)
            }
        }
        data.deserialize_map(Object(PhantomData))
    }
}

pub(super) fn objects<'de, D, T, const LIMIT: usize>(data: D) -> Result<Vec<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Ok(bounded::<_, Named<T>, LIMIT>(data)?
        .into_iter()
        .map(|n| n.0)
        .collect())
}

// Wire enums are strings. Serde also accepts {"value": null} by default.
pub(super) fn tag<'de, D: Deserializer<'de>, T: serde::de::DeserializeOwned>(
    data: D,
) -> Result<T, D::Error> {
    T::deserialize(serde::de::value::StringDeserializer::new(
        String::deserialize(data)?,
    ))
}

// Normal map deserialization silently keeps the last value for a repeated key.
// Duplicate string IDs and duplicate variable assignments must be rejected.
#[derive(Debug)]
pub(super) struct Unique<T>(pub BTreeMap<String, T>);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Unique<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Object<T>(PhantomData<T>);
        impl<'de, T: Deserialize<'de>> Visitor<'de> for Object<T> {
            type Value = Unique<T>;

            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("an object with unique keys")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut entries: A) -> Result<Self::Value, A::Error> {
                let mut out = BTreeMap::new();
                while let Some((id, value)) = entries.next_entry()? {
                    if out.len() >= 100_000 || out.insert(id, value).is_some() {
                        return Err(A::Error::custom("Repeated key or too many keys"));
                    }
                }
                Ok(Unique(out))
            }
        }
        deserializer.deserialize_map(Object(PhantomData))
    }
}
