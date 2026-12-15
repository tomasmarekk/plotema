//! Character development belongs to the project, independent of dialogue or casting credits.
use crate::{
    Error::Invalid,
    Result,
    bible::optional_ref,
    model::{Project, check_id},
};
use serde::{
    Deserialize, Deserializer, Serialize,
    de::{MapAccess, Visitor, value::MapAccessDeserializer},
};
use std::{collections::HashSet, marker::PhantomData};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CharacterArc {
    pub id: String,
    pub character_id: String,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub storyline_id: Option<String>,
    pub title: String,
    pub description: String,
    pub low: String,
    pub high: String,
    pub initial: i8,
    #[serde(deserialize_with = "records")]
    pub points: Vec<ArcPoint>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ArcPoint {
    pub id: String,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub scene_id: Option<String>,
    pub title: String,
    pub motivation: String,
    pub action: String,
    pub outcome: String,
    pub value: i8,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub expected: Option<i8>,
}

// The editor expects named fields and distinguishes missing from null. Avoid
// materializing another JSON tree for a script with tens of thousands of points.
fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    input: D,
) -> std::result::Result<Option<T>, D::Error> {
    T::deserialize(input).map(Some)
}

fn records<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    input: D,
) -> std::result::Result<Vec<T>, D::Error> {
    struct Record<T>(T);
    struct Named<T>(PhantomData<T>);
    impl<'de, T: Deserialize<'de>> Visitor<'de> for Named<T> {
        type Value = Record<T>;
        fn expecting(&self, out: &mut std::fmt::Formatter) -> std::fmt::Result {
            out.write_str("a character arc or point object")
        }
        fn visit_map<M: MapAccess<'de>>(self, map: M) -> std::result::Result<Record<T>, M::Error> {
            T::deserialize(MapAccessDeserializer::new(map)).map(Record)
        }
    }
    impl<'de, T: Deserialize<'de>> Deserialize<'de> for Record<T> {
        fn deserialize<D: Deserializer<'de>>(input: D) -> std::result::Result<Self, D::Error> {
            input.deserialize_map(Named(PhantomData))
        }
    }
    Ok(Vec::<Record<T>>::deserialize(input)?
        .into_iter()
        .map(|row| row.0)
        .collect())
}

pub(super) fn read<'de, D: Deserializer<'de>>(
    input: D,
) -> std::result::Result<Option<Vec<CharacterArc>>, D::Error> {
    records(input).map(Some)
}

fn single_line(text: &str, limit: usize) -> bool {
    text.len() <= limit
        && !text.contains(char::is_control)
        && !text.contains(['\u{2028}', '\u{2029}'])
}

fn title(text: &str) -> Result<()> {
    if !single_line(text, 512)
        || text
            .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
            .is_empty()
    {
        return Err(Invalid(
            "Character arc and point titles need 1–512 UTF-8 bytes on one line",
        ));
    }
    Ok(())
}

fn prose(text: &str, limit: usize) -> bool {
    text.len() <= limit
        && !text.contains(|c: char| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
}

fn score(value: i8) -> Result<()> {
    if !(-5..=5).contains(&value) {
        return Err(Invalid(
            "Character arc scores must be integers from -5 to 5",
        ));
    }
    Ok(())
}

impl Project {
    pub(super) fn validate_character_arcs(
        &self,
        cast: &HashSet<&str>,
        scenes: &HashSet<&str>,
        storylines: &HashSet<&str>,
    ) -> Result<()> {
        let arcs = self.character_arcs.as_deref().unwrap_or_default();
        if arcs.len() > 2_000 {
            return Err(Invalid("A project supports at most 2,000 character arcs"));
        }
        if arcs.iter().map(|arc| arc.points.len()).sum::<usize>() > 50_000 {
            return Err(Invalid(
                "A project supports at most 50,000 character arc points",
            ));
        }
        let mut ids = HashSet::new();
        for arc in arcs {
            check_id(&mut ids, &arc.id)?;
            if !cast.contains(arc.character_id.as_str()) {
                return Err(Invalid("Unknown character for this arc"));
            }
            optional_ref(
                arc.storyline_id.as_deref(),
                storylines,
                "Unknown character arc storyline",
            )?;
            title(&arc.title)?;
            if !single_line(&arc.low, 128) || !single_line(&arc.high, 128) {
                return Err(Invalid(
                    "Character arc scale labels allow 128 UTF-8 bytes on one line",
                ));
            }
            if !prose(&arc.description, 16_384) {
                return Err(Invalid(
                    "Use up to 16,384 UTF-8 bytes of plain text for a character arc description",
                ));
            }
            score(arc.initial)?;
            if arc.points.len() > 10_000 {
                return Err(Invalid("A character arc supports at most 10,000 points"));
            }
            let mut point_ids = HashSet::new();
            let mut placed = HashSet::new();
            for point in &arc.points {
                check_id(&mut point_ids, &point.id)?;
                title(&point.title)?;
                for text in [&point.motivation, &point.action, &point.outcome] {
                    if !prose(text, 4_096) {
                        return Err(Invalid(
                            "Use up to 4,096 UTF-8 bytes of plain text for each character arc point field",
                        ));
                    }
                }
                score(point.value)?;
                if let Some(expected) = point.expected {
                    score(expected)?;
                }
                optional_ref(
                    point.scene_id.as_deref(),
                    scenes,
                    "Unknown character arc scene",
                )?;
                if let Some(scene) = point.scene_id.as_deref().filter(|s| !s.is_empty())
                    && !placed.insert(scene)
                {
                    return Err(Invalid("A character arc can have only one point per scene"));
                }
            }
        }
        Ok(())
    }
}
