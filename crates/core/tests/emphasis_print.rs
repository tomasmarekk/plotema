use base64::{Engine as _, engine::general_purpose::STANDARD};
use miniz_oxide::inflate::decompress_to_vec_zlib;
use plotema_core::Store;
use serde_json::{Value, json};

fn script(blocks: Value) -> Value {
    json!({
        "id":"script","title":"The signal","revision":0,"updatedAt":0,
        "characters":[
            {"id":"a","name":"Rain","color":"#012345","description":""},
            {"id":"b","name":"Snow","color":"#123456","description":""}
        ],
        "scenes":[{"id":"scene","title":"Dusk","heading":"INT. BOOTH","status":"draft",
                   "notes":"","synopsis":"","choices":[],"blocks":blocks}]
    })
}

fn request(project: &Value) -> Value {
    json!({"paper":"letter","project":project,"includeTitle":false,"showNumbers":false})
}

fn rows(layout: &Value) -> impl Iterator<Item = &Value> {
    layout["pages"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|p| p["lines"].as_array().unwrap())
}

fn print(project: &Value) -> Value {
    Store::open(":memory:")
        .unwrap()
        .call("paginate", request(project))
        .unwrap()
}

fn words(layout: &Value, kind: &str) -> Vec<Value> {
    rows(layout)
        .filter(|v| v["kind"] == kind)
        .map(|v| json!([v["text"], v["emphasis"]]))
        .collect()
}

fn same_geometry(project: &Value, proof: &Value) {
    let mut plain = project.clone();
    for block in plain["scenes"][0]["blocks"].as_array_mut().unwrap() {
        block.as_object_mut().unwrap().remove("emphasis");
    }
    let mut unmarked = proof.clone();
    for page in unmarked["pages"].as_array_mut().unwrap() {
        for line in page["lines"].as_array_mut().unwrap() {
            line.as_object_mut().unwrap().remove("emphasis");
        }
    }
    assert_eq!(print(&plain), unmarked);
}

#[test]
fn print_offsets_follow_trims_normalization_uppercase_and_tabs() {
    // The base and its combining accent carry different styles. The printed
    // NFC glyph is one selectable character, bearing both attributes.
    let project = script(json!([
        {"id":"line","kind":"action","speaker":"","text":"  \tCafe\u{301}  東\tred\r\n \r\n   blue\u{2028}gamma  ",
         "emphasis":[{"start":6,"end":7,"italic":true},{"start":7,"end":8,"underline":true},
                     {"start":10,"end":33,"bold":true}]},
        {"id":"transition","kind":"transition","speaker":"","text":"  weiß auf groß",
         "emphasis":[{"start":5,"end":6,"bold":true},{"start":11,"end":15,"italic":true}]}
    ]));
    let proof = print(&project);
    same_geometry(&project, &proof);
    assert_eq!(
        words(&proof, "action"),
        [
            json!(["Café  東    red",[{"start":3,"end":4,"italic":true,"underline":true},
                            {"start":6,"end":14,"bold":true}]]),
            json!(["blue",[{"start":0,"end":4,"bold":true}]]),
            json!(["gamma",[{"start":0,"end":5,"bold":true}]])
        ]
    );
    assert_eq!(
        words(&proof, "transition"),
        [
            json!(["WEISS AUF GROSS",[{"start":3,"end":5,"bold":true},{"start":10,"end":15,"italic":true}]])
        ]
    );
}

#[test]
fn authored_parentheses_keep_style_but_inserted_delimiters_and_character_cues_do_not() {
    let project = script(json!([
        {"id":"soft","kind":"parenthetical","speaker":"","text":"  quiet  ",
         "emphasis":[{"start":0,"end":9,"italic":true}]},
        {"id":"left","kind":"dialogue","speaker":"a","text":"I hear the rain.",
         "emphasis":[{"start":2,"end":6,"underline":true}]},
        {"id":"loud","kind":"parenthetical","speaker":"b","text":" (loud) ",
         "emphasis":[{"start":1,"end":7,"bold":true}]},
        {"id":"right","kind":"dialogue","speaker":"b","dualWith":"left","text":"Do you?",
         "emphasis":[{"start":0,"end":7,"bold":true,"italic":true}]}
    ]));
    let proof = print(&project);
    same_geometry(&project, &proof);
    assert_eq!(
        words(&proof, "parenthetical"),
        [
            json!(["(quiet)",[{"start":1,"end":6,"italic":true}]]),
            json!(["(loud)",[{"start":0,"end":6,"bold":true}]])
        ]
    );
    assert_eq!(
        words(&proof, "character"),
        [json!(["RAIN", null]), json!(["SNOW", null])]
    );
    assert_eq!(
        words(&proof, "dialogue"),
        [
            json!(["I hear the rain.",[{"start":2,"end":6,"underline":true}]]),
            json!(["Do you?",[{"start":0,"end":7,"bold":true,"italic":true}]])
        ]
    );
    let positions = rows(&proof)
        .filter(|v| v["kind"] == "dialogue")
        .collect::<Vec<_>>();
    assert_eq!(positions[0]["y"], positions[1]["y"]);
    assert_ne!(positions[0]["x"], positions[1]["x"]);
}

#[test]
fn wrap_slices_repeated_words_by_utf16_position_and_drops_only_unprinted_spaces() {
    let start = "🌊".repeat(29);
    let text = format!("{start}   wave wave wave {}", "x".repeat(65));
    let project = script(json!([
        {"id":"line","kind":"action","text":text,"speaker":"",
         "emphasis":[{"start":56,"end":63,"italic":true},
                     {"start":66,"end":70,"bold":true},
                     {"start":75,"end":140,"underline":true}]}
    ]));
    let proof = print(&project);
    same_geometry(&project, &proof);
    assert_eq!(
        words(&proof, "action"),
        [
            json!([start,[{"start":56,"end":58,"italic":true}]]),
            json!(["wave wave wave",[{"start":0,"end":2,"italic":true},{"start":5,"end":9,"bold":true}]]),
            json!(["x".repeat(60),[{"start":0,"end":60,"underline":true}]]),
            json!(["x".repeat(5),[{"start":0,"end":4,"underline":true}]])
        ]
    );
}

fn stream(pdf: &Value) -> String {
    let data = STANDARD.decode(pdf.as_str().unwrap()).unwrap();
    let start = data.windows(8).position(|w| w == b"\nstream\n").unwrap() + 8;
    let end = data[start..]
        .windows(10)
        .position(|w| w == b"\nendstream")
        .unwrap()
        + start;
    String::from_utf8(decompress_to_vec_zlib(&data[start..end]).unwrap()).unwrap()
}

#[test]
fn pdf_advances_on_one_baseline_and_strokes_one_selectable_cjk_run() {
    let project = script(json!([
        {"id":"line","kind":"action","text":"Tea black 風.","speaker":"",
         "emphasis":[{"start":4,"end":9,"bold":true,"italic":true,"underline":true},
                     {"start":10,"end":11,"bold":true,"underline":true}]}
    ]));
    let pdf = Store::open(":memory:")
        .unwrap()
        .call("screenplayPdf", request(&project))
        .unwrap();
    let commands = stream(&pdf);
    assert!(commands.contains("/F0 12 Tf 108.00 687.00 Td"));
    assert!(commands.contains("/F1 12 Tf 1 0 0.20 1 136.80 687.00 Tm"));
    assert!(commands.contains("136.80 684.90 m 172.80 684.90 l S"));
    assert!(commands.contains("2 Tr /F2 12 Tf 180.00 687.00 Td"));
    assert_eq!(commands.matches("/F2 ").count(), 1);
    assert!(commands.contains("180.00 684.90 m 194.40 684.90 l S"));
    assert!(commands.contains("/F0 12 Tf 194.40 687.00 Td"));
}

fn issue(revision: i64, latest: usize) -> Value {
    json!({"id":"script","revision":revision,"latest":latest,
           "base":(latest!=0).then_some(latest),"name":"Studio","color":"white",
           "date":"2026-03-12","paper":"letter","includeTitle":false,"showNumbers":true})
}

#[test]
fn a_style_only_edit_on_a_continued_dual_page_changes_just_one_locked_row() {
    let count = 120;
    let speech = |name: &str| {
        (1..=count)
            .map(|i| format!("{name} {i:03}."))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let right = speech("Right");
    let start = right.find("Right 073.").unwrap();
    let mut db = Store::open(":memory:").unwrap();
    let first = script(json!([
        {"id":"left","kind":"dialogue","speaker":"a","text":speech("Left")},
        {"id":"right","kind":"dialogue","speaker":"b","dualWith":"left","text":right}
    ]));
    let mut project = db.call("save", json!({"project":first})).unwrap();
    let old = db.call("editionCreate", issue(1, 0)).unwrap();
    let old_pdf = db
        .call("editionPdf", json!({"id":"script","seq":1}))
        .unwrap();
    assert_eq!(old["layout"]["pages"].as_array().unwrap().len(), 3);
    project["scenes"][0]["blocks"][1]["emphasis"] =
        json!([{"start":start,"end":start+5,"italic":true}]);
    project = db.call("save", json!({"project":project})).unwrap();
    let revised = db.call("editionCreate", issue(2, 1)).unwrap();
    assert_eq!(revised["summary"]["changed"], 1);
    assert_eq!(
        revised["changes"][1],
        json!({"number":2,"kind":"revised","marks":1,"issued":2})
    );
    for i in [0, 2] {
        assert_eq!(old["layout"]["pages"][i], revised["layout"]["pages"][i]);
    }
    let changed: Vec<_> = rows(&revised["layout"])
        .filter(|l| l.get("emphasis").is_some())
        .collect();
    assert_eq!(changed.len(), 1);
    assert_eq!(changed[0]["text"], "Right 073.");
    assert_eq!(
        changed[0]["emphasis"],
        json!([{"start":0,"end":5,"italic":true}])
    );
    assert_eq!(
        changed[0]["y"],
        rows(&revised["layout"])
            .find(|l| l["kind"] == "mark")
            .unwrap()["y"]
    );
    let pdf = db
        .call("editionPdf", json!({"id":"script","seq":2,"pages":[2]}))
        .unwrap();
    assert_eq!(stream(&pdf).matches("1 0 0.20 1").count(), 1);
    assert_eq!(
        db.call("editionRead", json!({"id":"script","seq":2}))
            .unwrap(),
        revised
    );
    assert_eq!(
        db.call("editionPdf", json!({"id":"script","seq":1}))
            .unwrap(),
        old_pdf
    );

    // Highlighting only an excluded line separator must not reissue the page.
    project["scenes"][0]["blocks"][1]["emphasis"][0]["start"] = json!(start - 1);
    db.call("save", json!({"project":project})).unwrap();
    let unchanged = db.call("editionPlan", issue(3, 2)).unwrap();
    assert_eq!(unchanged["layout"], revised["layout"]);
    assert_eq!(unchanged["summary"]["changed"], 0);
}
