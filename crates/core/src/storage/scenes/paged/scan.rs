//! Decode immutable scenes on bounded workers. Only the caller touches
//! the input, applies aggregate limits and emits records in manifest order.
//! Each lane can start a second scene while the caller consumes its first
//! result. An early error drops both queues before joining the workers.
use super::{Checked, SCENE, strip_translations};
use crate::{
    Error::Corrupt,
    Result,
    model::{Scene, SceneData, TranslationData},
    storage::scenes::{Key, Manifest, decode_scene},
};
use serde::{Deserialize, Serialize};
use std::{borrow::Cow, collections::BTreeMap, sync::mpsc, thread};

// Translation strings dominate large localized scripts. Only escaped text
// needs to be copied. A canonical language tag is always unescaped ASCII.
#[derive(Serialize, Deserialize)]
#[serde(transparent)]
struct Text<'a>(#[serde(borrow)] Cow<'a, str>);

impl AsRef<str> for Text<'_> {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

fn canonical<'a, T: Deserialize<'a> + Serialize>(
    data: &'a [u8],
    buffer: &mut Vec<u8>,
) -> Result<T> {
    let scene: T = serde_json::from_slice(data).map_err(|_| Corrupt)?;
    serde_json::to_writer(&mut *buffer, &scene).map_err(|_| Corrupt)?;
    if buffer != data {
        return Err(Corrupt);
    }
    Ok(scene)
}

fn source_scene(data: &[u8]) -> Result<(Scene, usize)> {
    let mut buffer = Vec::with_capacity(data.len());
    // A canonical source-only record is already the desired projection.
    // Both paths check the exact encoding, including field names and order.
    const FIELD: &[u8] = br#""translations":"#;
    if !data.windows(FIELD.len()).any(|w| w == FIELD) {
        return Ok((canonical(data, &mut buffer)?, data.len()));
    }
    type Targets<'a> = BTreeMap<&'a str, TranslationData<Text<'a>>>;
    let mut scene: SceneData<Targets<'_>> = canonical(data, &mut buffer)?;
    strip_translations(&mut scene).map_err(|_| Corrupt)?;
    // Reuse the canonical buffer for the exact source budget. Only this
    // much smaller record needs to become an owned editor model.
    buffer.clear();
    serde_json::to_writer(&mut buffer, &scene).map_err(|_| Corrupt)?;
    drop(scene);
    let source = serde_json::from_slice(&buffer).map_err(|_| Corrupt)?;
    Ok((source, buffer.len()))
}

struct Record {
    scene: Scene,
    source: usize,
    data: Vec<u8>,
}

impl Record {
    fn verify(key: &Key, compressed: &[u8]) -> Result<Self> {
        let data = decode_scene(compressed, key, SCENE)?;
        let (scene, source) = source_scene(&data)?;
        Ok(Self {
            scene,
            source,
            data,
        })
    }
}

pub(super) fn read(
    manifest: &Manifest,
    count: usize,
    mut fetch: impl FnMut(&Key) -> Result<Vec<u8>>,
    checked: &mut Checked,
    mut emit: impl FnMut(&[u8]) -> Result<()>,
) -> Result<()> {
    let offset = checked.project.scenes.len();
    // The final worker drain must never wait on a record we did not submit.
    if count > manifest.count.checked_sub(offset).ok_or(Corrupt)? {
        return Err(Corrupt);
    }
    let mut consume = |record: Record| {
        checked
            .push(record.scene, record.data.len(), record.source)
            .map_err(|_| Corrupt)?;
        emit(&record.data)
    };
    let workers = if count < super::PARALLEL_SCENES {
        0
    } else {
        thread::available_parallelism().map_or(0, |n| n.get().saturating_sub(1).min(12))
    };
    thread::scope(|scope| {
        let mut lanes = Vec::new();
        for _ in 0..workers {
            let (input, jobs) = mpsc::sync_channel::<(Key, Vec<u8>)>(1);
            let (output, results) = mpsc::sync_channel(1);
            let worker = thread::Builder::new().spawn_scoped(scope, move || {
                while let Ok((key, bytes)) = jobs.recv() {
                    if output.send(Record::verify(&key, &bytes)).is_err() {
                        break;
                    }
                }
            });
            if worker.is_err() {
                break;
            }
            lanes.push((input, results));
        }

        // Allow one result to wait for its turn without leaving that lane
        // idle. Bound both compressed inputs and decoded scenes, even when
        // the first scene is much slower to verify than the rest.
        let window = lanes.len() * 2;
        for (i, key) in manifest.keys().skip(offset).take(count).enumerate() {
            if lanes.is_empty() {
                consume(Record::verify(key, &fetch(key)?)?)?;
                continue;
            }
            let (input, results) = &lanes[i % lanes.len()];
            if i >= window {
                consume(results.recv().map_err(|_| Corrupt)??)?;
            }
            let bytes = fetch(key)?;
            input.send((*key, bytes)).map_err(|_| Corrupt)?;
        }
        // The final partial turn starts at the next worker, not always zero.
        for i in count.saturating_sub(window)..count {
            let (_, results) = &lanes[i % lanes.len()];
            consume(results.recv().map_err(|_| Corrupt)??)?;
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn scene() -> Value {
        json!({
            "id":"s", "title":"Pier", "heading":"", "synopsis":"", "notes":"", "status":"draft",
            "blocks":[{"id":"line","kind":"dialogue","speaker":"ren","text":"Wait here."}],
            "choices":[{"id":"leave","target":"t","label":"Go","condition":"","effect":""}]
        })
    }

    fn encode(value: &Value) -> Vec<u8> {
        let owned: Scene = serde_json::from_value(value.clone()).unwrap();
        serde_json::to_vec(&owned).unwrap()
    }

    #[test]
    fn translation_text_borrows_utf8_and_decodes_json_escapes() {
        let plain: Text<'_> = serde_json::from_str(r#""海が見える""#).unwrap();
        assert!(matches!(plain.0, Cow::Borrowed("海が見える")));
        let escaped: Text<'_> = serde_json::from_str(r#""\"Espera.\"\n""#).unwrap();
        assert_eq!(escaped.as_ref(), "\"Espera.\"\n");
    }

    #[test]
    fn projection_matches_owned_source_and_exact_byte_budget() {
        let mut value = scene();
        let check = |value: &Value| {
            let bytes = encode(value);
            let (source, size) = source_scene(&bytes).unwrap();
            let mut owned: Scene = serde_json::from_slice(&bytes).unwrap();
            let expected = super::super::without_translations(&mut owned).unwrap();
            assert_eq!(size, expected);
            assert_eq!(
                serde_json::to_vec(&source).unwrap(),
                serde_json::to_vec(&owned).unwrap()
            );
        };
        check(&value);
        value["blocks"][0]["meta"] = json!({
            "direction":"Through the glass",
            "values":{"translations":"Notes"},
            "translations":{
                "es":{"text":"\"Espera.\"\nAquí.","status":"review"},
                "ja":{"text":"海が見える","status":"final"},
                "pt-BR":{"text":"é".repeat(32_768),"status":"draft"}
            }
        });
        check(&value);
        value["choices"][0]["translations"] = json!({"zh-Hant":{"text":"離開","status":"review"}});
        check(&value);
        value["blocks"][0]["meta"] = json!({"translations":{}});
        check(&value);
        value["blocks"][0].as_object_mut().unwrap().remove("meta");
        check(&value);
    }

    #[test]
    fn canonical_bytes_and_language_rules_apply_before_stripping() {
        let target = json!({"text":"Go","status":"review"});
        let mut value = scene();
        let bytes = String::from_utf8(encode(&value)).unwrap();
        assert!(matches!(
            source_scene(format!(" {bytes}").as_bytes()),
            Err(Corrupt)
        ));
        value["choices"][0]["translations"] = json!({"fr":target});
        let bytes = String::from_utf8(encode(&value)).unwrap();
        let item = r#""fr":{"text":"Go","status":"review"}"#;
        assert!(bytes.contains(item));
        for broken in [
            bytes.replace(item, &format!("{item},{item}")),
            bytes.replace(r#""fr""#, r#""\u0066r""#),
            bytes.replace("translations", r#"\u0074ranslations"#),
            bytes.replace(item, r#""fr":{"status":"review","text":"Go"}"#),
            bytes.replace(item, r#""fr":{"text":"Go","status":"review","extra":true}"#),
        ] {
            assert!(matches!(source_scene(broken.as_bytes()), Err(Corrupt)));
        }
        let mut many = json!({});
        for i in 0..129 {
            many[format!("en-{i}")] = target.clone();
        }
        for invalid in [
            json!({"de-DE":target,"de-de":target}),
            json!({"EN-us":target,"en-US":target}),
            json!({"bad_locale":target}),
            json!({"de":{"text":"é".repeat(32_769),"status":"review"}}),
            many,
        ] {
            for line in [false, true] {
                let mut value = scene();
                if line {
                    value["blocks"][0]["meta"] = json!({"translations":invalid});
                } else {
                    value["choices"][0]["translations"] = invalid.clone();
                }
                assert!(matches!(source_scene(&encode(&value)), Err(Corrupt)));
            }
        }
    }
}
