//! Repeated wording within one voice, optionally compared with another cast
//! member. Each source paragraph is a separate sequence, even across a dual cue.
use crate::{
    Budget,
    Error::{Conflict, Invalid},
    Result,
    model::{Kind, MAX_BYTES, MAX_SCENES, Project},
    parse,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;

const PAGE: usize = 50;
const MAX_PATTERNS: usize = 500_000;
const MAX_PHRASE: usize = 256 * 1024;
const MAX_RANGES: usize = 100_000;
const LIMIT: crate::Error = Invalid("Too many dialogue patterns");

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Phrase,
    Start,
    End,
    Line,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Sort {
    Repeat,
    Shared,
    Unique,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    character_id: String,
    compare_id: String,
    scene_ids: Vec<String>,
    listener_id: String,
    mode: Mode,
    width: usize,
    sort: Sort,
    offset: usize,
    query: String,
    phrase: Option<String>,
}

impl Request {
    fn scope(&self, project: &Project) -> Result<HashSet<&str>> {
        if self.revision != project.revision {
            return Err(Conflict);
        }
        let known = |id: &str| project.characters.iter().any(|c| c.id == id);
        if project.id != self.id
            || !known(&self.character_id)
            || self.compare_id == self.character_id
            || (!self.compare_id.is_empty() && !known(&self.compare_id))
            || (!self.listener_id.is_empty() && !known(&self.listener_id))
            || !(1..=5).contains(&self.width)
            || self.query.len() > 512
            || self.phrase.as_ref().is_some_and(|s| s.len() > MAX_PHRASE)
        {
            return Err(Invalid("Invalid dialogue pattern request"));
        }
        let ids: HashSet<_> = self.scene_ids.iter().map(String::as_str).collect();
        if ids.len() != self.scene_ids.len()
            || project
                .scenes
                .iter()
                .filter(|s| ids.contains(s.id.as_str()))
                .count()
                != ids.len()
        {
            return Err(Invalid("Expected distinct existing scene IDs"));
        }
        Ok(ids)
    }
}

#[derive(Default, Serialize)]
struct Totals {
    lines: usize,
    words: usize,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Counts {
    count: u32,
    lines: u32,
    other_count: u32,
    other_lines: u32,
    #[serde(skip)]
    last_line: usize,
}

impl Counts {
    fn rank(&self, sort: Sort) -> Option<(u32, u32)> {
        match sort {
            Sort::Repeat if self.count >= 2 => Some((self.count, 0)),
            Sort::Shared if self.other_count > 0 => Some((
                self.count.min(self.other_count),
                self.count + self.other_count,
            )),
            Sort::Unique if self.count >= 2 && self.other_count == 0 => Some((self.count, 0)),
            _ => None,
        }
    }
}

#[derive(Serialize)]
struct Row<'a> {
    phrase: &'a str,
    #[serde(flatten)]
    counts: &'a Counts,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Hit<'a> {
    #[serde(skip)]
    position: usize,
    line_id: &'a str,
    ranges: Vec<[usize; 2]>,
}

#[derive(Serialize)]
struct Report<'a> {
    main: Totals,
    other: Totals,
    total: usize,
    rows: Vec<Row<'a>>,
    hits: Vec<Hit<'a>>,
}

fn append(text: &mut String, word: &str) -> Result<()> {
    if word.len() > MAX_PHRASE {
        return Err(LIMIT);
    }
    if !text.is_empty() {
        text.push(' ');
    }
    if word.is_ascii() {
        let start = text.len();
        text.push_str(word);
        text[start..].make_ascii_lowercase();
    } else {
        text.extend(word.nfc().flat_map(char::to_lowercase).nfc());
    }
    Ok(())
}

fn normalized(s: &str) -> Result<String> {
    let mut text = String::new();
    for word in s.unicode_words() {
        append(&mut text, word)?;
    }
    Ok(text)
}

// Keep only the last five starts. The normalized word stream and the original
// UTF-16 offsets advance together, including for overlapping phrase matches.
fn visit(
    text: &str,
    mode: Mode,
    width: usize,
    spans: bool,
    mut emit: impl FnMut(&str, [usize; 2]) -> Result<()>,
) -> Result<usize> {
    let mut words = text.unicode_word_indices().peekable();
    let mut starts = [(0, 0); 5];
    let mut line = String::new();
    let (mut bytes, mut units, mut count) = (0, 0, 0);
    while let Some((at, word)) = words.next() {
        if mode == Mode::Start && count == width {
            return Ok(count + 1 + words.count());
        }
        if spans {
            units += text[bytes..at].encode_utf16().count();
            bytes = at + word.len();
        }
        if count == 0 || mode != Mode::Line {
            starts[count % width] = (line.len() + usize::from(!line.is_empty()), units);
        }
        if spans {
            units += word.encode_utf16().count();
        }
        count += 1;
        append(&mut line, word)?;
        let start = match mode {
            Mode::Line if words.peek().is_none() => starts[0],
            Mode::Line => continue,
            _ if count < width => continue,
            Mode::End if words.peek().is_some() => continue,
            _ => starts[count % width],
        };
        let phrase = &line[start.0..];
        if phrase.len() > MAX_PHRASE {
            return Err(LIMIT);
        }
        emit(phrase, [start.1, units])?;
    }
    Ok(count)
}

pub(super) fn phrases(
    text: &str,
    width: usize,
    emit: impl FnMut(&str, [usize; 2]) -> Result<()>,
) -> Result<usize> {
    let mode = if width == 0 { Mode::Line } else { Mode::Phrase };
    visit(text, mode, width.max(1), true, emit)
}

pub(crate) fn analyze(project: &Project, payload: Value) -> Result<Value> {
    if !payload.is_object()
        || payload["sceneIds"]
            .as_array()
            .is_none_or(|ids| ids.len() > MAX_SCENES)
        || payload.get("phrase").is_some_and(|p| !p.is_string())
    {
        return Err(Invalid("Invalid dialogue pattern request"));
    }
    let req: Request = parse(payload)?;
    let scenes = req.scope(project)?;
    let query = normalized(&req.query)?;
    let exact = req.phrase.as_deref().map(normalized).transpose()?;
    let mut main = Totals::default();
    let mut other = Totals::default();
    let mut patterns = HashMap::<Box<str>, Counts>::new();
    let mut hits = Vec::new();
    let mut remaining = MAX_RANGES;
    let mut budget = 32 * 1024 * 1024usize;

    // Collect only the main speaker's vocabulary. Comparison lines can update
    // existing entries but never allocate a second vocabulary for the cast.
    for primary in [true, false] {
        let totals = if primary { &mut main } else { &mut other };
        for (index, block) in project
            .scenes
            .iter()
            .filter(|s| scenes.contains(s.id.as_str()))
            .flat_map(|s| &s.blocks)
            .enumerate()
        {
            if block.kind != Kind::Dialogue
                || block.speaker.is_empty()
                || (block.speaker == req.character_id) != primary
                || (!primary && !req.compare_id.is_empty() && block.speaker != req.compare_id)
                || (!req.listener_id.is_empty()
                    && block.meta.as_ref().and_then(|m| m.listener.as_ref())
                        != Some(&req.listener_id))
                || block.text.trim().is_empty()
            {
                continue;
            }
            totals.lines += 1;
            let mut ranges = Vec::new();
            totals.words += visit(
                &block.text,
                req.mode,
                req.width,
                req.phrase.is_some(),
                |phrase, span| {
                    if exact.as_deref() == Some(phrase) {
                        remaining = remaining.checked_sub(1).ok_or(LIMIT)?;
                        ranges.push(span);
                    }
                    if !query.is_empty() && !phrase.contains(&query) {
                        return Ok(());
                    }
                    let entry = if let Some(entry) = patterns.get_mut(phrase) {
                        entry
                    } else if primary {
                        if patterns.len() >= MAX_PATTERNS {
                            return Err(LIMIT);
                        }
                        budget = budget.checked_sub(phrase.len()).ok_or(LIMIT)?;
                        patterns.entry(phrase.into()).or_default()
                    } else {
                        return Ok(());
                    };
                    let fresh = u32::from(entry.last_line != index + 1);
                    entry.last_line = index + 1;
                    if primary {
                        entry.count += 1;
                        entry.lines += fresh;
                    } else {
                        entry.other_count += 1;
                        entry.other_lines += fresh;
                    }
                    Ok(())
                },
            )?;
            if !ranges.is_empty() {
                hits.push(Hit {
                    position: index,
                    line_id: &block.id,
                    ranges,
                });
            }
        }
    }
    hits.sort_unstable_by_key(|h| h.position);
    let mut ranked: Vec<_> = patterns
        .iter()
        .filter_map(|(phrase, counts)| {
            counts
                .rank(req.sort)
                .map(|rank| (rank, Row { phrase, counts }))
        })
        .collect();
    ranked.sort_unstable_by(|(a, x), (b, y)| b.cmp(a).then_with(|| x.phrase.cmp(y.phrase)));
    let total = ranked.len();
    let rows = ranked
        .into_iter()
        .skip(req.offset)
        .take(PAGE)
        .map(|(_, row)| row)
        .collect();
    let report = Report {
        main,
        other,
        total,
        rows,
        hits,
    };
    serde_json::to_writer(Budget(MAX_BYTES), &report).map_err(|_| LIMIT)?;
    serde_json::to_value(report).map_err(|_| LIMIT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn project(dialogue: &[(&str, &str)]) -> Project {
        let blocks: Vec<_> = dialogue.iter().enumerate().map(|(i, (speaker, text))| {
            json!({"id":format!("b{i}"),"kind":"dialogue","speaker":speaker,"text":text})
        }).collect();
        let cast: Vec<_> = ["a", "b", "c"]
            .iter()
            .map(|name| {
                json!({
                    "id":name,"name":name,"description":"","color":"#17314f"
                })
            })
            .collect();
        parse(json!({
            "id":"p","revision":4,"updatedAt":0,"title":"Test","characters":cast,
            "scenes":[{"id":"s","title":"One","heading":"","synopsis":"","notes":"",
                "status":"draft","blocks":blocks,"choices":[]},
                {"id":"t","title":"Two","heading":"","synopsis":"","notes":"",
                "status":"draft","blocks":[],"choices":[]}]
        }))
        .unwrap()
    }

    fn request() -> Value {
        json!({"id":"p","revision":4,"characterId":"a","compareId":"","sceneIds":["s"],
               "listenerId":"","mode":"phrase","width":2,"sort":"repeat","offset":0,"query":""})
    }

    fn report(p: &Project, overrides: Value) -> Value {
        let mut req = request();
        req.as_object_mut()
            .unwrap()
            .extend(overrides.as_object().unwrap().clone());
        analyze(p, req).unwrap()
    }

    #[test]
    fn overlaps_count_separately_and_use_original_utf16_offsets() {
        let p = project(&[
            ("b", "É… É"),
            ("a", "🎥 E\u{301}, é É!"),
            ("a", "É é"),
            ("c", "É"),
        ]);
        let result = report(&p, json!({"phrase":"é é", "query":"E\u{301} — É"}));
        assert_eq!(
            result,
            json!({
                "main":{"lines":2,"words":5},"other":{"lines":2,"words":3},
                "total":1,
                "rows":[{"phrase":"é é","count":3,"lines":2,"otherCount":1,"otherLines":1}],
                "hits":[{"lineId":"b0","ranges":[[0,4]]},{"lineId":"b1","ranges":[[3,8],[7,10]]},
                    {"lineId":"b2","ranges":[[0,3]]}]
            })
        );
    }

    #[test]
    fn exact_width_at_both_ends_and_whole_lines_never_cross_blocks() {
        let p = project(&[
            ("a", "Take my hand, please."),
            ("a", "take my coat, please."),
            ("a", "TAKE, my hand — please!"),
            ("a", "Please!"),
        ]);
        for (mode, width, phrase, count) in [
            ("start", 2, "take my", 3),
            ("end", 2, "hand please", 2),
            ("line", 5, "take my hand please", 2),
            ("phrase", 3, "my hand please", 2),
            ("end", 1, "please", 4),
        ] {
            let result = report(&p, json!({"mode":mode,"width":width,"phrase":phrase}));
            assert_eq!(result["main"], json!({"lines":4,"words":13}));
            let row = result["rows"]
                .as_array()
                .unwrap()
                .iter()
                .find(|r| r["phrase"] == phrase)
                .unwrap();
            assert_eq!(row["count"], count);
            assert_eq!(result["hits"].as_array().unwrap().len(), count);
        }
        let result = report(&p, json!({"mode":"end","width":2,"phrase":"hand please"}));
        assert_eq!(result["hits"][0]["ranges"], json!([[8, 20]]));
        assert_eq!(result["total"], 1);
        assert_eq!(report(&p, json!({"query":"please take"}))["total"], 0);
        assert_eq!(report(&p, json!({"mode":"start","width":5}))["total"], 0);
    }

    #[test]
    fn comparison_ranks_by_common_frequency_then_sum_then_spelling() {
        let p = project(&[
            ("a", "oak oak oak ash elm fig ivy ivy"),
            ("b", "elm ash fig fig oak"),
            ("c", "oak ash unrelated unrelated"),
        ]);
        let names = |sort: &str, compare: &str| {
            let values = report(&p, json!({"width":1,"sort":sort,"compareId":compare}));
            values["rows"]
                .as_array()
                .unwrap()
                .iter()
                .map(|r| r["phrase"].clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(names("shared", ""), ["oak", "ash", "fig", "elm"]);
        assert_eq!(names("shared", "b"), ["oak", "fig", "ash", "elm"]);
        assert_eq!(names("repeat", ""), ["oak", "ivy"]);
        assert_eq!(names("unique", ""), ["ivy"]);
        let result = report(
            &p,
            json!({"width":1,"sort":"shared","compareId":"b","phrase":"OAK"}),
        );
        assert_eq!(result["other"], json!({"lines":1,"words":5}));
        assert_eq!(result["hits"].as_array().unwrap().len(), 2);
        assert_eq!(result["rows"][0]["otherCount"], 1);
    }

    #[test]
    fn scene_listener_and_speaker_filters_cover_only_nonblank_source_dialogue() {
        let mut p = project(&[
            ("a", "Wait wait"),
            ("b", "Wait"),
            ("a", "Wait wait"),
            ("", "Wait"),
            ("a", "  "),
            ("a", "Wait"),
            ("c", "🎬 …"),
            ("a", "Wait wait"),
        ]);
        for (i, b) in p.scenes[0].blocks.iter_mut().enumerate() {
            if i != 2 {
                b.meta=Some(parse(json!({"listener":"b","translations":{"de":{"text":"Wait wait","status":"final"}}})).unwrap());
            }
        }
        p.scenes[0].blocks[5].kind = Kind::Action;
        let block = p.scenes[0].blocks.pop().unwrap();
        p.scenes[1].blocks.push(block);
        p.scenes[1].omitted = true;
        let mut opts = json!({"listenerId":"b","width":1,"phrase":"wait"});
        let result = report(&p, opts.clone());
        assert_eq!(result["main"], json!({"lines":1,"words":2}));
        assert_eq!(result["other"], json!({"lines":2,"words":1}));
        assert_eq!(result["hits"].as_array().unwrap().len(), 2);
        opts["sceneIds"] = json!(["t", "s"]);
        let result = report(&p, opts.clone());
        assert_eq!(result["rows"][0]["count"], 4);
        assert_eq!(result["hits"][2]["lineId"], "b7");
        opts["sceneIds"] = json!([]);
        let empty = report(&p, opts);
        assert_eq!(
            empty,
            json!({"main":{"lines":0,"words":0},"other":{"lines":0,"words":0},"total":0,"rows":[],"hits":[]})
        );
    }

    #[test]
    fn normalized_substring_paging_is_stable_and_does_not_crop_examples() {
        let text = (0..60)
            .rev()
            .map(|n| format!("Port{n:02} Port{n:02}"))
            .collect::<Vec<_>>()
            .join(" ");
        let p = project(&[("a", &text)]);
        let page = report(&p, json!({"width":1,"query":"ORT","phrase":"port59"}));
        assert_eq!(page["total"], 60);
        assert_eq!(page["rows"].as_array().unwrap().len(), 50);
        assert_eq!(page["rows"][0]["phrase"], "port00");
        assert_eq!(page["rows"][49]["phrase"], "port49");
        assert_eq!(page["hits"][0]["ranges"], json!([[0, 6], [7, 13]]));
        let end = report(&p, json!({"width":1,"query":"ORT","offset":50}));
        assert_eq!(end["total"], 60);
        assert_eq!(end["rows"][0]["phrase"], "port50");
        assert_eq!(end["hits"], json!([]));
        assert_eq!(report(&p, json!({"width":1,"query":"rt5"}))["total"], 10);
    }

    #[test]
    fn full_width_windows_retain_long_phrases_and_partial_word_query_matches() {
        let word = "Z".repeat(4_096);
        let text = format!("... {word}, hold the wheel now!");
        let p = project(&[("a", &text), ("a", &text)]);
        let phrase = format!("{} hold the wheel now", word.to_lowercase());
        let query = format!("{} HOLD", "Z".repeat(507));
        let result = report(&p, json!({"width":5,"query":query,"phrase":phrase}));
        assert_eq!(result["total"], 1);
        assert_eq!(result["rows"][0]["phrase"], phrase);
        assert_eq!(result["hits"][0]["ranges"], json!([[4, text.len() - 1]]));
    }

    #[test]
    fn unspaced_words_keep_source_punctuation_inside_the_span() {
        let p = project(&[("a", "風雪。風、雪！"), ("b", "風 雪")]);
        let result = report(&p, json!({"phrase":"風 雪"}));
        assert_eq!(
            result["rows"],
            json!([
                {"phrase":"風 雪","count":2,"lines":1,"otherCount":1,"otherLines":1}
            ])
        );
        assert_eq!(result["hits"][0]["ranges"], json!([[0, 2], [3, 6]]));
    }

    #[test]
    fn refuses_ambiguous_scopes_unknown_options_and_stale_heads() {
        let p = project(&[("a", "Yes yes")]);
        for (key, bad) in [
            ("id", json!("different")),
            ("sceneIds", json!(["s", "s"])),
            ("sceneIds", json!(["none"])),
            ("mode", json!("any")),
            ("width", json!(0)),
            ("width", json!(6)),
            ("sort", json!("all")),
            ("offset", json!(-1)),
            ("compareId", json!("a")),
            ("compareId", json!("unknown")),
            ("listenerId", json!("unknown")),
            ("characterId", json!("unknown")),
            ("project", json!({})),
            ("query", json!("é".repeat(257))),
            ("phrase", Value::Null),
        ] {
            let mut req = request();
            req[key] = bad;
            assert!(matches!(analyze(&p, req), Err(Invalid(_))), "{key}");
        }
        let mut req = request();
        req["revision"] = json!(3);
        assert!(matches!(analyze(&p, req), Err(Conflict)));
    }

    #[test]
    fn excessive_phrase_lengths_and_hit_counts_never_silently_truncate() {
        let p = project(&[("a", &"a ".repeat(MAX_RANGES + 1))]);
        assert_eq!(
            report(&p, json!({"width":1}))["rows"][0]["count"],
            MAX_RANGES + 1
        );
        let mut req = request();
        req["width"] = json!(1);
        req["phrase"] = json!("a");
        assert!(matches!(
            analyze(&p, req),
            Err(Invalid("Too many dialogue patterns"))
        ));
        let p = project(&[("a", &"a ".repeat(MAX_PHRASE / 2 + 1))]);
        let mut req = request();
        req["mode"] = json!("line");
        assert!(matches!(
            analyze(&p, req),
            Err(Invalid("Too many dialogue patterns"))
        ));
    }
}
