//! Byte-exact updates between two complete, validated story exports.
//! Checksums identify bytes. Distribute updates through a trusted channel.
use crate::{Error, Error::Invalid, MAX_BYTES, Result, Story, fingerprint, package};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const FORMAT: &str = "plotema-update-1";
const PARTS: usize = 100_000;
const SEED: usize = 32;
const STRIDE: usize = 64;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Update {
    format: String,
    project_id: String,
    from_revision: i64,
    to_revision: i64,
    base_sha256: String,
    sha256: String,
    bytes: usize,
    #[serde(deserialize_with = "package::bounded::<_, _, PARTS>")]
    parts: Vec<Part>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Part {
    Copy([usize; 2]),
    Insert(String),
}

// Index sparse anchors in the old export and scan the new one at character
// boundaries. First occurrence wins, even for highly repetitive scripts.
// Extend backward only through the pending literal, never across an emitted
// range. Copy endpoints must not split a multibyte character.
fn changes(base: &str, next: &str) -> Option<Vec<Part>> {
    let (a, b) = (base.as_bytes(), next.as_bytes());
    let mut index = HashMap::with_capacity(a.len() / STRIDE);
    for at in (0..a.len()).step_by(STRIDE) {
        let start = base.ceil_char_boundary(at);
        if let Some(key) = a.get(start..start + SEED) {
            index.entry(key).or_insert(start);
        }
    }
    let mut parts = Vec::new();
    let mut pending = 0;
    let mut pos = 0;
    while let Some(key) = b.get(pos..pos + SEED) {
        let Some(&start) = index.get(key) else {
            pos = next.ceil_char_boundary(pos + 1);
            continue;
        };
        let mut left = 0;
        while pos - left > pending && start > left && a[start - left - 1] == b[pos - left - 1] {
            left += 1;
        }
        let offset = base.ceil_char_boundary(start - left);
        let first = pos - (start - offset);
        if pending < first {
            parts.push(Part::Insert(next[pending..first].to_owned()));
        }
        let extra = a[start + SEED..]
            .iter()
            .zip(&b[pos + SEED..])
            .take_while(|(x, y)| x == y)
            .count();
        let end = base.floor_char_boundary(start + SEED + extra);
        parts.push(Part::Copy([offset, end - offset]));
        if parts.len() > PARTS {
            return None;
        }
        pos += end - start;
        pending = pos;
    }
    if pending < next.len() {
        parts.push(Part::Insert(next[pending..].to_owned()));
    }
    (parts.len() <= PARTS).then_some(parts)
}

/// Validate both exports. Returns None when the update would exceed the
/// wire limits. A caller may prefer the full export even for smaller updates.
pub fn create(base: &[u8], target: &[u8]) -> Result<Option<Vec<u8>>> {
    let before = Story::from_json(base)?;
    let after = Story::from_json(target)?;
    if before.project_id() != after.project_id() {
        return Err(Error::WrongPackage);
    }
    if before.revision() >= after.revision() {
        return Err(Invalid("Expected a later story revision"));
    }
    let Some(parts) = changes(utf8(base)?, utf8(target)?) else {
        return Ok(None);
    };
    let data = serde_json::to_vec(&Update {
        format: FORMAT.into(),
        project_id: before.project_id().into(),
        from_revision: before.revision(),
        to_revision: after.revision(),
        base_sha256: before.fingerprint().into(),
        sha256: after.fingerprint().into(),
        bytes: target.len(),
        parts,
    })?;
    Ok((data.len() <= MAX_BYTES).then_some(data))
}

fn utf8(data: &[u8]) -> Result<&str> {
    std::str::from_utf8(data).map_err(|_| Invalid("Expected UTF-8 story data"))
}

/// Return the exact bytes of the new export and its validated story. The
/// caller must also migrate any active player before replacing live state.
pub fn apply(base: &[u8], data: &[u8]) -> Result<(Vec<u8>, Story)> {
    if data.len() > MAX_BYTES {
        return Err(Invalid("Update exceeds 16 MiB"));
    }
    let update: Update = package::object(data)?;
    if update.format != FORMAT
        || !(1..=MAX_BYTES).contains(&update.bytes)
        || update.from_revision >= update.to_revision
    {
        return Err(Invalid("Invalid update header"));
    }
    let before = Story::from_json(base)?;
    if before.fingerprint() != update.base_sha256
        || before.project_id() != update.project_id
        || before.revision() != update.from_revision
    {
        return Err(Error::WrongPackage);
    }
    drop(before);
    let text = utf8(base)?;
    let mut bytes = Vec::with_capacity(update.bytes);
    for part in &update.parts {
        let chunk = match part {
            Part::Copy([at, len]) => at
                .checked_add(*len)
                .and_then(|end| text.get(*at..end))
                .ok_or(Invalid("Invalid update range"))?,
            Part::Insert(value) => value,
        };
        if chunk.is_empty() || chunk.len() > update.bytes - bytes.len() {
            return Err(Invalid("Invalid update part length"));
        }
        bytes.extend_from_slice(chunk.as_bytes());
    }
    if bytes.len() != update.bytes || fingerprint(&bytes) != update.sha256 {
        return Err(Invalid("Update failed integrity check"));
    }
    let story = Story::from_json(&bytes)?;
    if story.project_id() != update.project_id || story.revision() != update.to_revision {
        return Err(Error::WrongPackage);
    }
    Ok((bytes, story))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    const SOURCE: &[u8] = include_bytes!("../examples/ferry.json");

    #[test]
    fn reconstructs_exact_bytes_at_arbitrary_unicode_boundaries() {
        let text = "🚢終電 Éclair 🗺️".repeat(30);
        let base = std::str::from_utf8(SOURCE)
            .unwrap()
            .replace("The Last Ferry", &text);
        for (at, _) in text.char_indices().step_by(3) {
            let mut line = text.clone();
            line.insert_str(at, "🚣 Z");
            let next = base
                .replace(&text, &line)
                .replace("\"revision\": 4", "\"revision\": 5")
                + "\r\n";
            let patch = create(base.as_bytes(), next.as_bytes()).unwrap().unwrap();
            assert!(patch.len() < next.len());
            assert_eq!(
                patch,
                create(base.as_bytes(), next.as_bytes()).unwrap().unwrap()
            );
            let (bytes, story) = apply(base.as_bytes(), &patch).unwrap();
            assert_eq!(bytes, next.as_bytes());
            assert_eq!(story.revision(), 5);
        }
    }

    #[test]
    fn rejects_wrong_versions_ranges_and_forged_targets() {
        let next = std::str::from_utf8(SOURCE)
            .unwrap()
            .replace("\"revision\": 4", "\"revision\": 5");
        assert!(create(SOURCE, SOURCE).is_err());
        assert!(create(next.as_bytes(), SOURCE).is_err());
        assert!(create(SOURCE, next.replace("ferry", "other").as_bytes()).is_err());
        let patch = create(SOURCE, next.as_bytes()).unwrap().unwrap();
        let mut different = SOURCE.to_vec();
        different.push(b' ');
        assert!(apply(&different, &patch).is_err());
        assert!(apply(next.as_bytes(), &patch).is_err());
        assert!(apply(SOURCE, &patch[..patch.len() - 1]).is_err());
        let valid: Value = serde_json::from_slice(&patch).unwrap();
        let accent = std::str::from_utf8(SOURCE).unwrap().find('à').unwrap();
        for (field, bad) in [
            ("format", json!("unknown")),
            ("extra", json!(1)),
            ("projectId", json!("x")),
            ("fromRevision", json!(3)),
            ("toRevision", json!(4)),
            ("toRevision", json!(6)),
            ("sha256", json!("f".repeat(64))),
            ("bytes", json!(MAX_BYTES + 1)),
            ("bytes", json!(1)),
            ("parts", json!([{"copy":[1,usize::MAX]}])),
            ("parts", json!([{"copy":[accent,1]}])),
            ("parts", json!([{"copy":[0,0]}])),
            ("parts", json!([{"insert":"a","copy":[0,1]}])),
            ("parts", json!(vec![json!({"insert":"a"}); PARTS + 1])),
        ] {
            let mut bad_patch = valid.clone();
            bad_patch[field] = bad;
            assert!(
                apply(SOURCE, &serde_json::to_vec(&bad_patch).unwrap()).is_err(),
                "{field}"
            );
        }
        for content in [
            next.replace("quay", "west"),
            next.replace("ferry", "unrelated"),
        ] {
            let mut forged = valid.clone();
            forged["parts"] = json!([{"insert":content}]);
            forged["bytes"] = json!(content.len());
            forged["sha256"] = json!(fingerprint(content.as_bytes()));
            assert!(apply(SOURCE, &serde_json::to_vec(&forged).unwrap()).is_err());
        }
    }
}
