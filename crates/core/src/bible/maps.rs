//! A location's original map is always the base plan. An additional floor
//! has an identity independent of its optional background image.
mod handoff;

use super::{Pin, optional_ref};
use crate::{
    Error::Invalid,
    Result,
    model::{Project, check_color, check_id, check_name},
    world::{Target, World},
    world_tracks::Link,
};
use serde::{
    Deserialize, Deserializer, Serialize,
    de::{DeserializeOwned, Error, SeqAccess, Visitor},
};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    marker::PhantomData,
};
use unicode_normalization::UnicodeNormalization;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Floor {
    pub id: String,
    pub location_id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_id: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Mark {
    pub id: String,
    pub location_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) floor_id: Option<String>,
    kind: Shape,
    points: Vec<Pin>,
    pub label: String,
    pub notes: String,
    color: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<Link>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Shape {
    Spot,
    Path,
    Zone,
}

pub(crate) fn read_floor_id<'de, D: Deserializer<'de>>(
    input: D,
) -> std::result::Result<Option<String>, D::Error> {
    String::deserialize(input).map(Some)
}

// Bound the typed allocations while reading. Check object and enum shapes
// before Serde can reinterpret positional tuples or externally tagged values.
struct Rows<T, const LIMIT: usize>(PhantomData<T>);

impl<'de, T: DeserializeOwned, const LIMIT: usize> Visitor<'de> for Rows<T, LIMIT> {
    type Value = Vec<T>;

    fn expecting(&self, out: &mut std::fmt::Formatter) -> std::fmt::Result {
        out.write_str("an array of map records")
    }

    fn visit_seq<A: SeqAccess<'de>>(
        self,
        mut seq: A,
    ) -> std::result::Result<Self::Value, A::Error> {
        let mut rows = Vec::new();
        let mut total = 0;
        while let Some(row) = seq.next_element::<Value>()? {
            if rows.len() >= LIMIT
                || !row.is_object()
                || row.get("assetId").is_some_and(|id| !id.is_string())
                || row.get("floorId").is_some_and(|id| !id.is_string())
                || row.get("kind").is_some_and(|kind| !kind.is_string())
                || row
                    .get("link")
                    .is_some_and(|link| !link["kind"].is_string())
            {
                return Err(A::Error::custom("Invalid or oversized map collection"));
            }
            if let Some(points) = row["points"].as_array() {
                total += points.len();
                if total > 100_000 || points.len() > 128 || !points.iter().all(Value::is_object) {
                    return Err(A::Error::custom("Invalid or excessive map points"));
                }
            }
            rows.push(serde_json::from_value(row).map_err(A::Error::custom)?);
        }
        Ok(rows)
    }
}

pub(crate) fn read_floors<'de, D: Deserializer<'de>>(
    input: D,
) -> std::result::Result<Option<Vec<Floor>>, D::Error> {
    input
        .deserialize_seq(Rows::<Floor, 2_000>(PhantomData))
        .map(Some)
}

pub(crate) fn read_marks<'de, D: Deserializer<'de>>(
    input: D,
) -> std::result::Result<Option<Vec<Mark>>, D::Error> {
    input
        .deserialize_seq(Rows::<Mark, 20_000>(PhantomData))
        .map(Some)
}

impl Pin {
    pub(super) fn coordinates(&self) -> Result<(f64, f64)> {
        let axis = |value: &serde_json::Number| {
            value
                .as_f64()
                .filter(|n| (0.0..=1.0).contains(n))
                .ok_or(Invalid("Pin coordinates must be between zero and one"))
        };
        Ok((axis(&self.x)?, axis(&self.y)?))
    }
}

impl Mark {
    fn geometry(&self) -> Result<()> {
        let allowed = match self.kind {
            Shape::Spot => 1..=1,
            Shape::Path => 2..=128,
            Shape::Zone => 3..=128,
        };
        if !allowed.contains(&self.points.len()) {
            return Err(Invalid("Invalid number of points for map shape"));
        }
        let mut previous = None;
        let mut distinct = Vec::with_capacity(3);
        for point in &self.points {
            let xy = point.coordinates()?;
            if previous == Some(xy) {
                return Err(Invalid("Consecutive map points must be distinct"));
            }
            previous = Some(xy);
            if distinct.len() < 3 && !distinct.contains(&xy) {
                distinct.push(xy);
            }
        }
        if matches!(self.kind, Shape::Zone) && (distinct.len() < 3 || previous == Some(distinct[0]))
        {
            return Err(Invalid(
                "A zone needs three distinct points and closes automatically",
            ));
        }
        Ok(())
    }
}

fn label(text: &str) -> Result<()> {
    if text.len() > 256 || text.contains(['\u{2028}', '\u{2029}']) {
        return Err(Invalid("Map labels must be single lines up to 256 bytes"));
    }
    check_name(text)
}

impl Project {
    pub(crate) fn validate_maps(
        &self,
        locations: &HashSet<&str>,
        images: &HashSet<&str>,
    ) -> Result<()> {
        let mut ids = HashSet::new();
        if self.floors.as_ref().is_some_and(|f| f.len() > 2000)
            || self.map_marks.as_ref().is_some_and(|m| {
                m.len() > 20_000 || m.iter().map(|m| m.points.len()).sum::<usize>() > 100_000
            })
        {
            return Err(Invalid("Map collection exceeds the project limits"));
        }
        let mut owners = HashMap::new();
        let mut names = HashMap::<&str, HashSet<String>>::new();
        for floor in self.floors.iter().flatten() {
            check_id(&mut ids, &floor.id)?;
            if !locations.contains(floor.location_id.as_str()) {
                return Err(Invalid("Unknown location for floor"));
            }
            label(&floor.name)?;
            let local = names.entry(&floor.location_id).or_default();
            if local.len() >= 64
                || !local.insert(floor.name.trim().nfc().collect::<String>().to_lowercase())
            {
                return Err(Invalid("Use up to 64 distinct floor names per location"));
            }
            optional_ref(floor.asset_id.as_deref(), images, "Invalid floor image")?;
            owners.insert(floor.id.as_str(), floor.location_id.as_str());
        }
        let check_floor = |floor: Option<&str>, location: &str| {
            if floor.is_some_and(|id| !id.is_empty() && owners.get(id).copied() != Some(location)) {
                return Err(Invalid("Floor does not belong to this location"));
            }
            Ok(())
        };
        for scene in &self.scenes {
            check_floor(
                scene.floor_id.as_deref(),
                scene.location_id.as_deref().unwrap_or_default(),
            )?;
        }
        let mut marks = HashSet::new();
        let entries = World::default();
        let mut targets = None;
        for mark in self.map_marks.iter().flatten() {
            check_id(&mut marks, &mark.id)?;
            if !locations.contains(mark.location_id.as_str()) {
                return Err(Invalid("Unknown location for map mark"));
            }
            check_floor(mark.floor_id.as_deref(), &mark.location_id)?;
            label(&mark.label)?;
            check_color(&mark.color)?;
            mark.geometry()?;
            if mark.notes.len() > 4096
                || mark
                    .notes
                    .contains(|ch: char| ch.is_control() && !matches!(ch, '\r' | '\n' | '\t'))
            {
                return Err(Invalid("Invalid map notes or notes exceed 4096 bytes"));
            }
            if let Some(link) = &mark.link {
                let targets = targets
                    .get_or_insert_with(|| self.world.as_ref().unwrap_or(&entries).targets(self));
                if !matches!(
                    link.kind,
                    Target::Character | Target::Location | Target::Entry | Target::Scene
                ) || !targets.contains_key(&(link.kind, link.target.as_str()))
                {
                    return Err(Invalid("Invalid map mark target"));
                }
            }
        }
        Ok(())
    }
}
