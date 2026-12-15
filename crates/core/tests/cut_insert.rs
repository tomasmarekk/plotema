use base64::{Engine as _, engine::general_purpose::STANDARD};
use plotema_core::Store;
use serde_json::{Value, json};

const CUT: &str = "7760d982-f2b4-4a51-a593-ee7c1bec350b";
const PREVIEW: &str = "cutInsertPreview";
const APPLY: &str = "cutInsertApply";

fn call(store: &mut Store, action: &str, payload: Value) -> Value {
    store.call(action, payload).unwrap()
}

fn get(db: &mut Store) -> Value {
    call(db, "get", json!({"id":"film"}))
}

fn clip(db: &mut Store, bytes: &[u8]) -> Value {
    let mut asset = call(
        db,
        "putAsset",
        json!({"mime":"audio/wav","base64":STANDARD.encode(bytes)}),
    );
    asset["id"] = json!("voice");
    asset["name"] = json!("Reading");
    asset["description"] = json!("");
    asset
}

fn setup(remove: bool, ids: &[&str]) -> (Store, Value) {
    let mut db = Store::open(":memory:").unwrap();
    let mut project = json!({
        "id":"film","title":"Step into the rain","revision":0,"updatedAt":0,
        "characters":[
            {"id":"a","name":"Alex","description":"","color":"#999999"},
            {"id":"b","name":"Blair","description":"","color":"#777777"},
            {"id":"c","name":"Clara","description":"","color":"#666666"}
        ],
        "lineFields":[
            {"id":"rain","name":"Rain","kind":"switch"},
            {"id":"level","name":"Level","kind":"list","options":[{"id":"high","name":"High"},{"id":"low","name":"Low"}]},
            {"id":"area","name":"Area","kind":"list","options":[{"id":"open","name":"Open"},{"id":"close","name":"Closed"}]},
            {"id":"cost","name":"Cost","kind":"number"}
        ],
        "scenes":[
            {"id":"start","title":"Depart","heading":"","synopsis":"","notes":"","status":"final",
             "blocks":[
                {"id":"whisper","kind":"parenthetical","text":"(quietly)","speaker":""},
                {"id":"line","kind":"dialogue","text":"Can you hear it?","speaker":"a","pageBreakBefore":true,
                 "emphasis":[{"start":8,"end":12,"italic":true,"underline":true}],
                 "timing":{"durationMs":700,"gapMs":-45,"audioId":"voice","offsetMs":130},
                 "meta":{"direction":"Pause","voice":"recorded","listener":"b","assignee":"Booth",
                         "values":{"rain":false,"level":"high","area":"open","cost":9},
                         "translations":{"de":{"text":"Hörst du es?","status":"final"},"fr":{"text":"Tu entends ?","status":"review"}}}},
                {"id":"end","kind":"action","text":"Rain.","speaker":""}
             ],
             "shots":[{"id":"shot","title":"","framing":"","movement":"","lens":"","setup":"",
               "minutes":1,"notes":"","castIds":[],"panels":[{"id":"frame","action":"","durationMs":800,"lineId":"line"}]}],
             "choices":[{"id":"go","label":"Stay","target":"exit","condition":"","effect":""}]},
            {"id":"exit","title":"Exit","heading":"","synopsis":"","notes":"","status":"review",
             "blocks":[{"id":"direction","kind":"parenthetical","text":"(loudly)","speaker":""},
             {"id":"reply","kind":"dialogue","text":"Yes.","speaker":"c",
                "meta":{"status":"final","voice":"recorded","translations":{"de":{"text":"Ja.","status":"final"}}}}],
             "choices":[]}
        ],
        "facts":[{"id":"secret","title":"The signal","notes":"","initial":[],"events":[
            {"id":"heard","kind":"learn","blockId":"line","characterId":"c"}]}],
        "elements":[{"id":"sound","name":"Rain","category":"Sound","owner":"","notes":"","status":"planned"}],
        "breakdown":[{"id":"cue","elementId":"sound","quantity":1,"notes":"","anchor":{"sceneId":"start","blockId":"line","start":0,"quote":"Can"}}]
    });
    project["assets"] = json!([clip(&mut db, b"RIFF0000WAVE1")]);
    let original = call(&mut db, "save", json!({"project":project}));
    call(
        &mut db,
        "cutSave",
        json!({"id":"film","cutId":CUT,"revision":1,"title":"The signal","sceneId":"start","blockIds":ids,"note":"","remove":remove,"acknowledge":true}),
    );
    (db, original)
}

fn restore(revision: i64) -> Value {
    json!({"id":"film","revision":revision,"cutId":CUT,"version":1,"mode":"restore","acknowledge":true})
}

fn copy(revision: i64) -> Value {
    json!({"id":"film","revision":revision,"cutId":CUT,"version":1,"mode":"copy","destination":{"sceneId":"exit","beforeId":"reply"},"acknowledge":true})
}

fn blocked(db: &mut Store, request: Value, issue: &str) {
    let before = get(db);
    let p = call(db, PREVIEW, request.clone());
    assert_eq!(p["canApply"], false);
    assert_eq!(p["restoreIssue"], issue);
    assert_eq!(db.call(APPLY, request).unwrap_err().code(), "invalid");
    assert_eq!(get(db), before);
}

#[test]
fn restores_exact_identity_and_production_records_but_leaves_knowledge_detached() {
    let (mut db, original) = setup(true, &["line"]);
    let after_cut = get(&mut db);
    let check = call(&mut db, PREVIEW, restore(2));
    assert_eq!(check["index"], 1);
    assert_eq!(check["sceneId"], "start");
    assert_eq!(check["canApply"], true);
    assert_eq!(check["requiresConfirmation"], true);
    assert!(check.get("restoreIssue").is_none());
    assert_eq!(check["missing"], json!([]));
    assert_eq!(check["affectedIds"], json!([]));
    assert_eq!(
        check["impact"],
        json!({
            "dialogue":1,"translations":2,"audio":1,"recorded":1,"panels":1,"breakdown":1,
            "knowledge":1,"reviews":0,"pickups":0,"translationReviews":0,"droppedFields":0,
            "droppedAudio":0,"removedListeners":0,"unassigned":0
        })
    );
    assert_eq!(get(&mut db), after_cut);
    let mut unconfirmed = restore(2);
    unconfirmed["acknowledge"] = json!(false);
    assert_eq!(db.call(APPLY, unconfirmed).unwrap_err().code(), "invalid");
    assert_eq!(get(&mut db), after_cut);
    let recovered = call(&mut db, APPLY, restore(2));
    assert_eq!(recovered["revision"], 3);
    assert_eq!(recovered["scenes"], original["scenes"]);
    assert_eq!(recovered["facts"], after_cut["facts"]);
    assert_eq!(recovered["breakdown"], after_cut["breakdown"]);
    blocked(&mut db, restore(3), "inUse");
    assert_eq!(db.call(APPLY, restore(2)).unwrap_err().code(), "conflict");
}

#[test]
fn restoring_requires_both_original_neighbors_including_empty_scene_edges() {
    for ids in [vec!["whisper"], vec!["end"], vec!["whisper", "line", "end"]] {
        let (mut db, mut original) = setup(true, &ids);
        if ids == ["whisper"] {
            // Removing the delivery cue already invalidated the surviving
            // line. Replacing it must not reinstate the old recording approval.
            let m = &mut original["scenes"][0]["blocks"][1]["meta"];
            m["status"] = json!("review");
            m["voice"] = json!("pickup");
            m["translations"]["de"]["status"] = json!("review");
        }
        let r = call(&mut db, APPLY, restore(2));
        assert_eq!(r["scenes"], original["scenes"]);
        let (mut db, _) = setup(true, &ids);
        let mut current = get(&mut db);
        let list = current["scenes"][0]["blocks"].as_array_mut().unwrap();
        let index = if ids == ["end"] { list.len() } else { 0 };
        list.insert(
            index,
            json!({"id":"barrier","kind":"action","speaker":"","text":"Later."}),
        );
        call(&mut db, "save", json!({"project":current}));
        blocked(&mut db, restore(3), "gap");
        let p = call(&mut db, PREVIEW, copy(3));
        assert_eq!(p["canApply"], true);
        assert_eq!(p["restoreIssue"], "gap");
    }
}

#[test]
fn missing_scene_changed_gap_and_id_collisions_never_resurrect_stale_links() {
    for (mutation, issue) in [
        ("left", "gap"),
        ("right", "gap"),
        ("scene", "scene"),
        ("choice", "inUse"),
        ("other", "inUse"),
    ] {
        let (mut db, _) = setup(true, &["line"]);
        let mut current = get(&mut db);
        match mutation {
            "left" => current["scenes"][0]["blocks"][0]["id"] = json!("changed"),
            "right" => current["scenes"][0]["blocks"][1]["id"] = json!("changed"),
            "scene" => {
                current["scenes"].as_array_mut().unwrap().remove(0);
            }
            "choice" => current["scenes"][0]["choices"][0]["id"] = json!("line"),
            _ => current["scenes"][1]["blocks"][1]["id"] = json!("line"),
        }
        call(&mut db, "save", json!({"project":current}));
        blocked(&mut db, restore(3), issue);
        let mut fresh = copy(3);
        fresh["destination"] = json!({"sceneId":"exit"});
        let inserted = call(&mut db, APPLY, fresh);
        let new_id = &inserted["scenes"][1 - usize::from(mutation == "scene")]["blocks"][2]["id"];
        assert_ne!(new_id, "line");
        assert!(new_id.is_string());
    }
}

#[test]
fn independent_copy_starts_as_draft_and_demotes_the_displaced_dialogue() {
    let (mut db, original) = setup(false, &["line"]);
    blocked(&mut db, restore(1), "copy");
    let check = call(&mut db, PREVIEW, copy(1));
    assert_eq!(check["restoreIssue"], "copy");
    assert_eq!(check["affectedIds"], json!(["reply"]));
    for field in ["reviews", "pickups", "translationReviews", "droppedAudio"] {
        assert_eq!(check["impact"][field], 1, "{field}");
    }
    let next = call(&mut db, APPLY, copy(1));
    assert_eq!(next["scenes"][0], original["scenes"][0]);
    assert_eq!(next["facts"], original["facts"]);
    assert_eq!(next["breakdown"], original["breakdown"]);
    let lines = &next["scenes"][1]["blocks"];
    let copied = &lines[1];
    let actual = &copied["meta"];
    assert_ne!(copied["id"], "line");
    assert_eq!(copied["timing"], json!({"durationMs":700,"gapMs":-45}));
    assert_eq!(copied["pageBreakBefore"], true);
    assert_eq!(
        copied["emphasis"],
        json!([{"start":8,"end":12,"italic":true,"underline":true}])
    );
    assert_eq!(actual["status"], "draft");
    assert_eq!(actual["voice"], "pending");
    assert!(actual.get("assignee").is_none());
    assert_eq!(actual["direction"], "Pause");
    assert_eq!(
        actual["values"],
        original["scenes"][0]["blocks"][1]["meta"]["values"]
    );
    for tag in ["de", "fr"] {
        assert_eq!(actual["translations"][tag]["status"], "draft")
    }
    assert_eq!(lines[2]["meta"]["status"], "review");
    assert_eq!(lines[2]["meta"]["voice"], "pickup");
    assert_eq!(lines[2]["meta"]["translations"]["de"]["status"], "review");
}

#[test]
fn absent_people_require_explicit_replacements_and_self_listeners_are_removed() {
    let (mut db, _) = setup(true, &["line"]);
    let mut current = get(&mut db);
    current["characters"].as_array_mut().unwrap().drain(0..2);
    current["characters"][0]["name"] = json!("Alex");
    call(&mut db, "save", json!({"project":current}));
    let mut restore = restore(3);
    for req in [restore.clone(), copy(3)] {
        let p = call(&mut db, PREVIEW, req.clone());
        assert_eq!(
            p["missing"],
            json!([
                {"id":"a","name":"Alex","speakers":1,"listeners":0},
                {"id":"b","name":"Blair","speakers":0,"listeners":1}
            ])
        );
        assert_eq!(p["canApply"], false);
        assert_eq!(db.call(APPLY, req).unwrap_err().code(), "invalid");
    }
    restore["bindings"] = json!([{"sourceId":"a","targetId":"c"}]);
    let partial = call(&mut db, PREVIEW, restore.clone());
    assert_eq!(partial["canApply"], false);
    assert_eq!(
        db.call(APPLY, restore.clone()).unwrap_err().code(),
        "invalid"
    );
    restore["bindings"]
        .as_array_mut()
        .unwrap()
        .push(json!({"sourceId":"b","targetId":"c"}));
    let resolved = call(&mut db, PREVIEW, restore.clone());
    assert_eq!(resolved["missing"].as_array().unwrap().len(), 2);
    assert_eq!(resolved["canApply"], true);
    assert_eq!(resolved["affectedIds"], json!(["line"]));
    for field in [
        "reviews",
        "pickups",
        "translationReviews",
        "droppedAudio",
        "removedListeners",
    ] {
        assert_eq!(resolved["impact"][field], 1, "{field}");
    }
    let result = call(&mut db, APPLY, restore);
    let b = &result["scenes"][0]["blocks"][1];
    assert_eq!(b["speaker"], "c");
    assert_eq!(b["timing"], json!({"durationMs":700,"gapMs":-45}));
    assert!(b["meta"].get("listener").is_none());
    assert_eq!(b["meta"]["voice"], "pickup");
    assert_eq!(b["meta"]["status"], "review");
    assert_eq!(b["meta"]["translations"]["de"]["status"], "review");
}

#[test]
fn explicit_unassignment_is_distinct_from_unresolved_or_invalid_bindings() {
    let (mut db, _) = setup(true, &["line"]);
    let mut current = get(&mut db);
    current["characters"].as_array_mut().unwrap().remove(0);
    call(&mut db, "save", json!({"project":current}));
    for bindings in [
        json!([{"sourceId":"a","targetId":"missing"}]),
        json!([{"sourceId":"b","targetId":"c"}]),
        json!([{"sourceId":"a","targetId":""},{"sourceId":"a","targetId":"c"}]),
        json!([{"sourceId":"a"}]),
        json!([{"sourceId":"a","targetId":"","name":"Spoof"}]),
    ] {
        let mut bad = restore(3);
        bad["bindings"] = bindings;
        assert_eq!(db.call(PREVIEW, bad).unwrap_err().code(), "invalid");
    }
    let mut fresh = copy(3);
    fresh["bindings"] = json!([{"sourceId":"a","targetId":""}]);
    let p = call(&mut db, PREVIEW, fresh.clone());
    assert_eq!(p["impact"]["unassigned"], 1);
    let result = call(&mut db, APPLY, fresh);
    let b = &result["scenes"][1]["blocks"][1];
    assert_eq!(b["speaker"], "");
    assert_eq!(b["meta"]["listener"], "b");
}

#[test]
fn changed_schema_clips_and_new_knowledge_placements_are_handled_independently() {
    let (mut db, _) = setup(true, &["line"]);
    let mut current = get(&mut db);
    current["lineFields"][0]["name"] = json!("Rain today");
    current["lineFields"][1]["options"][0]["id"] = json!("reused");
    current["lineFields"][2] = json!({"id":"area","name":"Area","kind":"text"});
    current["lineFields"].as_array_mut().unwrap().pop();
    current["assets"][0] = clip(&mut db, b"RIFF0000WAVE2");
    current["facts"][0]["events"][0]["blockId"] = json!("reply");
    call(&mut db, "save", json!({"project":current}));
    let check = call(&mut db, PREVIEW, restore(3));
    assert_eq!(check["impact"]["droppedFields"], 3);
    assert_eq!(check["impact"]["knowledge"], 0);
    assert_eq!(check["impact"]["droppedAudio"], 1);
    assert_eq!(check["impact"]["pickups"], 1);
    assert_eq!(check["impact"]["translationReviews"], 0);
    let result = call(&mut db, APPLY, restore(3));
    let line = &result["scenes"][0]["blocks"][1];
    assert_eq!(line["timing"], json!({"durationMs":700,"gapMs":-45}));
    assert_eq!(line["meta"]["values"], json!({"rain":false}));
    assert_eq!(line["meta"]["voice"], "pickup");
    assert_eq!(line["meta"]["translations"]["de"]["status"], "final");
    assert_eq!(result["facts"][0]["events"][0]["blockId"], "reply");
}

#[test]
fn altered_parenthetical_invalidates_the_returning_dialogue_against_its_original_scene_status() {
    let (mut db, _) = setup(true, &["line"]);
    let mut current = get(&mut db);
    current["scenes"][0]["blocks"][0]["text"] = json!("(more urgent)");
    current["scenes"][0]["status"] = json!("draft");
    call(&mut db, "save", json!({"project":current}));
    let p = call(&mut db, PREVIEW, restore(3));
    assert_eq!(p["affectedIds"], json!(["line"]));
    assert_eq!(p["impact"]["reviews"], 1);
    let result = call(&mut db, APPLY, restore(3));
    let line = &result["scenes"][0]["blocks"][1];
    assert_eq!(line["timing"]["audioId"], "voice");
    assert_eq!(line["meta"]["status"], "review");
    assert_eq!(line["meta"]["voice"], "pickup");
    assert_eq!(line["meta"]["translations"]["de"]["status"], "review");
}

#[test]
fn destination_and_capture_version_are_checked_by_the_server() {
    let (mut db, _) = setup(true, &["line"]);
    let mut conflicting = copy(2);
    conflicting["version"] = json!(2);
    assert_eq!(db.call(APPLY, conflicting).unwrap_err().code(), "conflict");
    let mut injected = copy(2);
    injected["blocks"] = json!([]);
    assert_eq!(db.call(PREVIEW, injected).unwrap_err().code(), "invalid");
    let mut other = restore(2);
    other["destination"] = copy(2)["destination"].clone();
    assert_eq!(db.call(APPLY, other).unwrap_err().code(), "invalid");
    let mut invalid = copy(2);
    invalid["destination"]["beforeId"] = json!("whisper");
    assert_eq!(db.call(PREVIEW, invalid).unwrap_err().code(), "invalid");
    assert_eq!(get(&mut db)["revision"], 2);
}
