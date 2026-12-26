use base64::{Engine as _, engine::general_purpose::STANDARD};
use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};
use uuid::Uuid;

const PREVIEW: &str = "rangePreview";
const APPLY: &str = "rangeApply";

fn call(db: &mut Store, action: &str, payload: Value) -> Value {
    db.call(action, payload)
        .unwrap_or_else(|error| panic!("{action}: {error}"))
}

fn script() -> Value {
    json!({"id":"p","revision":0,"title":"Signals","updatedAt":0,
        "characters":[
            {"id":"a","name":"Ari","color":"#012345","description":""},
            {"id":"b","name":"Bo","color":"#123456","description":""}],
        "lineFields":[{"id":"tone","kind":"text","name":"Tone"}],
        "outline":[{"type":"scene","id":"s"},{"type":"scene","id":"t"},{"type":"scene","id":"e"}],
        "scenes":[
            {"id":"s","title":"Departure","heading":"","synopsis":"","notes":"","status":"final",
                "productionNumber":"01","blocks":[
                    {"id":"first","kind":"parenthetical","text":"(quietly)","speaker":""},
                    {"id":"line","kind":"dialogue","text":"Ready?","speaker":"a","pageBreakBefore":true,
                        "meta":{"listener":"b","voice":"recorded","assignee":"Pat","direction":"Short",
                            "tags":"check","values":{"tone":"Eager"},
                            "translations":{"de":{"text":"Bereit?","status":"final"},"es":{"text":"Listo?","status":"review"}}}},
                    {"id":"second","kind":"parenthetical","text":"(shouting)","speaker":""},
                    {"id":"reply","kind":"dialogue","text":"Go!","speaker":"b","meta":{"voice":"pickup"}},
                    {"id":"cut","kind":"transition","text":"FADE OUT","speaker":""}],
                "shots":[{"id":"sh","title":"","framing":"","movement":"","lens":"","setup":"",
                    "minutes":1,"notes":"","castIds":[],"panels":[{"id":"pn","action":"","durationMs":500,"lineId":"line"}]}],
                "choices":[{"id":"go","label":"Depart","condition":"","effect":"","target":"t"}]},
            {"id":"t","title":"Arrival","heading":"","synopsis":"","notes":"","status":"draft","choices":[],
                "blocks":[{"id":"third","kind":"parenthetical","text":"(firmly)","speaker":""},
                    {"id":"end","kind":"dialogue","speaker":"b","text":"Arrived.",
                        "meta":{"voice":"pending","status":"final","translations":{"de":{"text":"Da.","status":"final"}}}}]},
            {"id":"e","title":"Epilogue","heading":"","synopsis":"","notes":"","status":"draft","choices":[],"blocks":[]}],
        "facts":[{"id":"f","title":"Signal","initial":[],"notes":"","events":[
            {"id":"ev","kind":"learn","characterId":"b","blockId":"line"},
            {"id":"confirm","kind":"knows","characterId":"b","blockId":"end"}]}],
        "elements":[{"id":"prop","name":"Helmet","category":"Props","owner":"","notes":"","status":"active"}],
        "breakdown":[{"id":"tag1","elementId":"prop","notes":"","quantity":1,
                "anchor":{"sceneId":"s","blockId":"line","start":0,"quote":"Ready"}},
            {"id":"tag2","elementId":"prop","notes":"","quantity":1,"anchor":{"sceneId":"s"}}]
    })
}

fn setup() -> Store {
    open_script(script())
}

fn open_script(mut project: Value) -> Store {
    let mut db = Store::open(":memory:").unwrap();
    let mut clip = call(
        &mut db,
        "putAsset",
        json!({"mime":"audio/wav","base64":STANDARD.encode(b"RIFF0000WAVE1")}),
    );
    clip["id"] = json!("voice");
    clip["name"] = json!("Guide");
    clip["description"] = json!("");
    project["assets"] = json!([clip]);
    project["scenes"][0]["blocks"][1]["emphasis"] = json!([{"start":0,"end":5,"italic":true}]);
    project["scenes"][0]["blocks"][1]["timing"] =
        json!({"durationMs":800,"gapMs":-12,"audioId":"voice","offsetMs":120});
    call(&mut db, "save", json!({"project":project}));
    db
}

fn edit(action: &str, ids: &[&str], target: Option<&str>, before: Option<&str>) -> Value {
    let mut value = json!({"id":"p","revision":1,"sceneId":"s","blockIds":ids,"action":action});
    if let Some(target) = target {
        value["destination"] = json!({"sceneId":target});
        if let Some(before) = before {
            value["destination"]["beforeId"] = json!(before);
        }
    }
    value
}

fn head(db: &mut Store) -> Value {
    call(db, "get", json!({"id":"p"}))
}

fn confirmed(db: &mut Store, mut req: Value) -> Value {
    let before = head(db);
    assert_eq!(db.call(APPLY, req.clone()).unwrap_err().code(), "invalid");
    assert_eq!(head(db), before);
    req["acknowledge"] = json!(true);
    call(db, APPLY, req)
}

fn ids(project: &Value, index: usize) -> Vec<&str> {
    project["scenes"][index]["blocks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["id"].as_str().unwrap())
        .collect()
}

#[test]
fn move_across_scenes_preserves_ids_and_attachments_and_checks_all_three_edges() {
    let mut db = setup();
    let before = head(&mut db);
    let req = edit("move", &["line", "second"], Some("t"), Some("end"));
    let preview = call(&mut db, PREVIEW, req.clone());
    assert_eq!(
        preview,
        json!({"index":1,"requiresConfirmation":true,
        "affectedIds":["reply","line","end"],
        "impact":{"dialogue":1,"translations":2,"audio":1,"recorded":1,
            "panels":1,"breakdown":1,"knowledge":1,"reviews":3,"pickups":1,"translationReviews":2}})
    );
    let after = confirmed(&mut db, req);
    assert_eq!(after["revision"], 2);
    assert_eq!(ids(&after, 0), ["first", "reply", "cut"]);
    assert_eq!(ids(&after, 1), ["third", "line", "second", "end"]);
    let moved = &after["scenes"][1]["blocks"][1];
    let old = &before["scenes"][0]["blocks"][1];
    for field in [
        "timing",
        "text",
        "emphasis",
        "pageBreakBefore",
        "speaker",
        "kind",
    ] {
        assert_eq!(moved[field], old[field]);
    }
    for field in ["assignee", "tags", "listener", "values", "direction"] {
        assert_eq!(moved["meta"][field], old["meta"][field]);
    }
    assert_eq!(moved["meta"]["voice"], "pickup");
    assert_eq!(moved["meta"]["status"], "review");
    assert_eq!(moved["meta"]["translations"]["de"]["status"], "review");
    assert_eq!(after["scenes"][0]["blocks"][1]["meta"]["status"], "review");
    assert_eq!(
        after["scenes"][1]["blocks"][3]["meta"]["translations"]["de"]["status"],
        "review"
    );
    assert_eq!(after["scenes"][0]["shots"], before["scenes"][0]["shots"]);
    assert_eq!(
        after["scenes"][0]["choices"],
        before["scenes"][0]["choices"]
    );
    assert_eq!(after["facts"], before["facts"]);
    assert_eq!(
        after["breakdown"][0]["anchor"],
        json!({"sceneId":"t","blockId":"line","start":0,"quote":"Ready"})
    );
    assert_eq!(after["breakdown"][1], before["breakdown"][1]);
    let check = call(&mut db, "breakdownCheck", json!({"project":after}));
    assert_eq!(check["rows"][0]["sceneId"], "t");
    assert_eq!(check["rows"][0]["state"], "exact");
    let history = call(
        &mut db,
        "lineHistory",
        json!({"id":"p","lineId":"line","revision":2}),
    );
    assert_eq!(history["entries"][0]["line"]["sceneId"], "t");
    assert!(
        history["entries"][0]["changes"]
            .as_array()
            .unwrap()
            .contains(&json!("moved"))
    );
    assert_eq!(
        call(&mut db, "history", json!({"id":"p"}))
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let restored = call(
        &mut db,
        "restore",
        json!({"id":"p","revision":2,"fromRevision":1}),
    );
    assert_eq!(restored["revision"], 3);
    for field in ["scenes", "outline", "facts", "breakdown", "assets"] {
        assert_eq!(restored[field], before[field]);
    }
}

#[test]
fn copied_dialogue_leaves_every_language_recording_with_its_original_line() {
    let mut project = script();
    let tracks = json!({"de":{"voice":"recorded","audioId":"voice"},"es":{"voice":"pickup"}});
    project["scenes"][0]["blocks"][1]["meta"]["voiceTracks"] = tracks.clone();
    let mut db = open_script(project);
    let request = edit("duplicate", &["first", "line"], Some("e"), None);
    let impact = call(&mut db, PREVIEW, request.clone());
    assert_eq!(impact["impact"]["audio"], 2);
    let saved = call(&mut db, APPLY, request);
    assert_eq!(
        saved["scenes"][0]["blocks"][1]["meta"]["voiceTracks"],
        tracks
    );
    let copy = &saved["scenes"][2]["blocks"][1];
    assert!(copy["meta"].get("voiceTracks").is_none());
    assert!(copy["timing"].get("audioId").is_none());
    assert_eq!(copy["meta"]["translations"]["de"]["status"], "draft");
}

#[test]
fn duplicates_are_independent_drafts_without_takes_assignments_or_external_anchors() {
    let mut db = setup();
    let before = head(&mut db);
    let req = edit("duplicate", &["first", "line"], Some("e"), None);
    let preview = call(&mut db, PREVIEW, req.clone());
    assert_eq!(call(&mut db, PREVIEW, req.clone()), preview);
    assert_eq!(preview["index"], 0);
    assert_eq!(preview["requiresConfirmation"], false);
    assert_eq!(preview["affectedIds"], json!([]));
    assert_eq!(preview["impact"]["panels"], 1);
    assert_eq!(preview["impact"]["audio"], 1);
    let p = call(&mut db, APPLY, req);
    for i in [0, 1] {
        assert_eq!(p["scenes"][i], before["scenes"][i]);
    }
    for field in ["facts", "assets", "breakdown"] {
        assert_eq!(p[field], before[field]);
    }
    let originals = ids(&before, 0);
    let copies = ids(&p, 2);
    assert_eq!(copies.len(), 2);
    assert_ne!(copies[0], copies[1]);
    for id in copies {
        assert!(!originals.contains(&id));
        assert!(!Uuid::parse_str(id).unwrap().is_nil());
    }
    let b = &p["scenes"][2]["blocks"][1];
    assert_eq!(b["text"], "Ready?");
    assert_eq!(b["emphasis"], json!([{"start":0,"end":5,"italic":true}]));
    assert_eq!(b["speaker"], "a");
    assert_eq!(b["pageBreakBefore"], true);
    assert_eq!(b["timing"], json!({"durationMs":800,"gapMs":-12}));
    assert_eq!(
        b["meta"],
        json!({"status":"draft","voice":"pending","direction":"Short",
        "tags":"check","listener":"b","values":{"tone":"Eager"},
        "translations":{"de":{"text":"Bereit?","status":"draft"},"es":{"text":"Listo?","status":"draft"}}})
    );
}

#[test]
fn anchored_beats_follow_moved_passages_and_detach_on_delete_without_following_copies() {
    for action in ["move", "duplicate", "delete"] {
        let mut db = setup();
        let mut p = head(&mut db);
        p["storylines"] = json!([{"id":"arc","title":"Departure","summary":"","status":"draft","color":"#ccaa11","beats":[
            {"id":"gift","title":"Farewell","description":"","status":"draft","sceneId":"s","anchor":{"kind":"line","id":"line"}}
        ]}]);
        let before = call(&mut db, "save", json!({"project":p}));
        let mut req = edit(
            action,
            &["first", "line"],
            (action != "delete").then_some("t"),
            None,
        );
        req["revision"] = before["revision"].clone();
        let preview = call(&mut db, PREVIEW, req.clone());
        assert_eq!(
            preview["impact"]["beats"].as_u64().unwrap_or_default(),
            u64::from(action != "duplicate")
        );
        req["acknowledge"] = json!(true);
        let after = call(&mut db, APPLY, req);
        let beat = &after["storylines"][0]["beats"][0];
        if action == "delete" {
            assert!(beat.get("sceneId").is_none() && beat.get("anchor").is_none());
        } else {
            assert_eq!(beat["sceneId"], if action == "move" { "t" } else { "s" });
            assert_eq!(beat["anchor"]["id"], "line");
        }
    }
}

#[test]
fn deletion_detaches_knowledge_and_keeps_repairable_anchors() {
    let mut db = setup();
    let before = head(&mut db);
    let req = edit(
        "delete",
        &["first", "line", "second", "reply", "cut"],
        None,
        None,
    );
    let preview = call(&mut db, PREVIEW, req.clone());
    assert_eq!(preview["index"], 0);
    assert_eq!(preview["affectedIds"], json!([]));
    assert_eq!(preview["requiresConfirmation"], true);
    let p = confirmed(&mut db, req);
    assert_eq!(p["scenes"][0]["blocks"], json!([]));
    assert_eq!(p["scenes"][0]["shots"], before["scenes"][0]["shots"]);
    assert_eq!(p["scenes"][0]["choices"], before["scenes"][0]["choices"]);
    assert_eq!(p["breakdown"], before["breakdown"]);
    assert_eq!(
        p["facts"][0]["events"][0],
        json!({"id":"ev","kind":"learn","characterId":"b"})
    );
    assert_eq!(p["facts"][0]["events"][1], before["facts"][0]["events"][1]);
    let check = call(&mut db, "breakdownCheck", json!({"project":p}));
    assert_eq!(check["rows"][0]["state"], "missing");
    let restored = call(
        &mut db,
        "restore",
        json!({"id":"p","revision":2,"fromRevision":1}),
    );
    assert_eq!(restored["facts"], before["facts"]);
    assert_eq!(restored["scenes"], before["scenes"]);
}

#[test]
fn applying_moves_in_both_directions_uses_the_index_in_the_result() {
    let mut db = setup();
    let before = head(&mut db);
    for (revision, before_id, index, expected) in [
        (
            1,
            Some("cut"),
            2,
            vec!["second", "reply", "first", "line", "cut"],
        ),
        (2, None, 3, vec!["second", "reply", "cut", "first", "line"]),
        (
            3,
            Some("second"),
            0,
            vec!["first", "line", "second", "reply", "cut"],
        ),
    ] {
        let mut req = edit("move", &["first", "line"], Some("s"), before_id);
        req["revision"] = json!(revision);
        let plan = call(&mut db, PREVIEW, req.clone());
        assert_eq!(plan["index"], index);
        assert_eq!(plan["requiresConfirmation"], false);
        assert_eq!(plan["affectedIds"], json!([]));
        let saved = call(&mut db, APPLY, req);
        assert_eq!(ids(&saved, 0), expected);
        assert_eq!(
            saved["scenes"][0]["blocks"][index + 1],
            before["scenes"][0]["blocks"][1]
        );
    }
}

#[test]
fn empty_destination_retains_inherited_status_and_only_breaking_panels_needs_confirmation() {
    let mut db = setup();
    let before = head(&mut db);
    let req = edit(
        "move",
        &["first", "line", "second", "reply", "cut"],
        Some("e"),
        None,
    );
    let plan = call(&mut db, PREVIEW, req.clone());
    assert_eq!(plan["affectedIds"], json!([]));
    assert_eq!(plan["requiresConfirmation"], true);
    let p = confirmed(&mut db, req);
    assert_eq!(p["scenes"][0]["blocks"], json!([]));
    assert_eq!(ids(&p, 2), ids(&before, 0));
    let line = &p["scenes"][2]["blocks"][1];
    assert_eq!(line["meta"]["status"], "final");
    assert_eq!(line["meta"]["voice"], "recorded");
    assert_eq!(
        line["meta"]["translations"],
        before["scenes"][0]["blocks"][1]["meta"]["translations"]
    );

    let mut input = script();
    input["scenes"][0]["status"] = json!("draft");
    input["scenes"][2]["status"] = json!("final");
    input["scenes"][0]["shots"] = json!([]);
    let mut db = Store::open(":memory:").unwrap();
    call(&mut db, "save", json!({"project":input}));
    let req = edit("move", &["first", "line"], Some("e"), None);
    let p = call(&mut db, APPLY, req);
    assert_eq!(p["scenes"][2]["blocks"][1]["meta"]["status"], "draft");
}

#[test]
fn insertions_inside_the_copy_and_cuts_check_the_final_neighbor_only() {
    let mut db = setup();
    let req = edit("duplicate", &["first", "line"], Some("s"), Some("line"));
    let plan = call(&mut db, PREVIEW, req.clone());
    assert_eq!(plan["index"], 1);
    assert_eq!(plan["affectedIds"], json!(["line"]));
    assert_eq!(plan["requiresConfirmation"], true);
    let p = confirmed(&mut db, req);
    let rows = &p["scenes"][0]["blocks"];
    assert_eq!(rows[2]["meta"]["voice"], "pending");
    assert_eq!(rows[3]["id"], "line");
    assert_eq!(rows[3]["meta"]["voice"], "pickup");

    let mut db = setup();
    let req = edit("delete", &["first"], None, None);
    let plan = call(&mut db, PREVIEW, req.clone());
    assert_eq!(plan["affectedIds"], json!(["line"]));
    let p = confirmed(&mut db, req);
    assert_eq!(p["scenes"][0]["blocks"][0]["meta"]["status"], "review");
    assert_eq!(p["scenes"][0]["blocks"][0]["meta"]["voice"], "pickup");

    let mut db = setup();
    let req = edit("duplicate", &["first"], Some("s"), Some("line"));
    let plan = call(&mut db, PREVIEW, req.clone());
    assert_eq!(plan["affectedIds"], json!([]));
    assert_eq!(plan["requiresConfirmation"], false);
    let p = call(&mut db, APPLY, req);
    assert_eq!(p["scenes"][0]["blocks"][2]["meta"]["voice"], "recorded");
}

#[test]
fn a_changed_cue_is_reported_even_when_no_signoff_is_revoked() {
    for (meta, required) in [
        (json!({}), false),
        (json!({"voice":"recorded"}), true),
        (json!({"status":"final"}), true),
        (
            json!({"translations":{"fr":{"status":"final","text":"Oui"}}}),
            true,
        ),
    ] {
        let mut p = script();
        p["scenes"][1]["blocks"][1]["meta"] = meta;
        let mut db = Store::open(":memory:").unwrap();
        call(&mut db, "save", json!({"project":p}));
        let req = edit("move", &["cut"], Some("t"), Some("end"));
        let preview = call(&mut db, PREVIEW, req.clone());
        assert_eq!(preview["affectedIds"], json!(["end"]));
        assert_eq!(preview["requiresConfirmation"], required);
        if required {
            confirmed(&mut db, req);
        } else {
            call(&mut db, APPLY, req);
        }
    }
}

#[test]
fn moving_or_copying_between_omitted_and_included_scenes_requires_acknowledgement() {
    for action in ["move", "duplicate"] {
        for omitted in [0, 2] {
            let mut p = script();
            p["scenes"][omitted]["omitted"] = json!(true);
            p["scenes"][omitted]["productionNumber"] = json!("09A");
            let mut db = Store::open(":memory:").unwrap();
            call(&mut db, "save", json!({"project":p}));
            let req = edit(action, &["cut"], Some("e"), None);
            let preview = call(&mut db, PREVIEW, req.clone());
            assert_eq!(preview["requiresConfirmation"], true);
            let saved = confirmed(&mut db, req);
            assert_eq!(saved["scenes"][omitted]["omitted"], true);
            assert_eq!(saved["scenes"][2]["blocks"][0]["kind"], "transition");
        }
    }
}

#[test]
fn rejects_fabricated_selections_no_ops_wrong_scenes_and_inconsistent_destinations() {
    let mut db = setup();
    let before = head(&mut db);
    let mut fake = edit("move", &["cut"], Some("e"), None);
    fake["project"] = before.clone();
    let mut bad = edit("move", &["line"], Some("e"), None);
    bad["destination"]["index"] = json!(1);
    let mut wrong = edit("move", &["line"], Some("e"), None);
    wrong["sceneId"] = json!("unknown");
    for req in [
        fake,
        bad,
        wrong,
        edit("move", &["line"], None, None),
        edit("delete", &["line"], Some("t"), None),
        edit("duplicate", &["cut"], None, None),
        edit("duplicate", &["cut"], Some("t"), Some("cut")),
        edit("move", &["line"], Some("unknown"), None),
        edit("move", &["first", "line"], Some("s"), Some("first")),
        edit("move", &["first", "line"], Some("s"), Some("line")),
        edit("move", &["first", "line"], Some("s"), Some("second")),
        edit("move", &["reply", "cut"], Some("s"), None),
        edit("delete", &[], None, None),
        edit("delete", &["go"], None, None),
        edit("delete", &["cut", "third"], None, None),
        edit("delete", &["line", "line"], None, None),
        edit("delete", &["line", "reply"], None, None),
        edit("delete", &["line", "first"], None, None),
    ] {
        for action in [PREVIEW, APPLY] {
            assert_eq!(
                db.call(action, req.clone()).unwrap_err().code(),
                "invalid",
                "{req}"
            );
        }
    }
    assert_eq!(head(&mut db), before);
}

#[test]
fn concurrent_changes_and_archival_reject_stale_operations_without_an_extra_revision() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("editing.db");
    let mut first = Store::open(&path).unwrap();
    let mut second = Store::open(&path).unwrap();
    let mut p = call(&mut first, "save", json!({"project":script()}));
    let mut req = edit("move", &["cut"], Some("e"), None);
    call(&mut first, PREVIEW, req.clone());
    p["scenes"][0]["blocks"][4]["text"] = json!("Other edit");
    let newer = call(&mut second, "save", json!({"project":p}));
    for action in [PREVIEW, APPLY] {
        assert_eq!(
            first.call(action, req.clone()).unwrap_err().code(),
            "conflict"
        );
    }
    assert_eq!(head(&mut first), newer);
    call(&mut second, "archive", json!({"id":"p","revision":2}));
    req["revision"] = json!(3);
    for action in [PREVIEW, APPLY] {
        assert_eq!(
            first.call(action, req.clone()).unwrap_err().code(),
            "not_found"
        );
    }
}

const SPLIT: &str = "sceneSplitPreview";
const PAGED_SPLIT: &str = "scriptSplitPreview";
const APPLY_SPLIT: &str = "applyScriptSplit";

fn boundary(after: &str) -> Value {
    json!({"id":"p","revision":1,"sceneId":"s","after":after})
}

fn split_script() -> Value {
    let mut p = script();
    let s = &mut p["scenes"][0];
    s["blocks"].as_array_mut().unwrap().insert(0, json!({"id":"open","kind":"action","speaker":"","text":"Dawn.","timing":{"durationMs":1000}}));
    s["blocks"][1]["timing"] = json!({"durationMs":400,"gapMs":-150});
    let mut mixed = s["shots"][0].clone();
    mixed["id"] = json!("mixed");
    mixed["panels"] = json!([
        {"id":"a1","action":"","durationMs":10},
        {"id":"a2","action":"","durationMs":10,"lineId":"open"},
        {"id":"a3","action":"","durationMs":10,"lineId":"missing"},
        {"id":"a4","action":"","durationMs":10,"lineId":"reply"},
        {"id":"a5","action":"","durationMs":10}
    ]);
    let mut free = mixed.clone();
    free["id"] = json!("free");
    free["panels"] = json!([{"id":"f1","action":"","durationMs":10}]);
    s["shots"].as_array_mut().unwrap().extend([mixed, free]);
    p["storylines"] = json!([{"id":"arc","title":"Departure","summary":"","status":"draft","color":"#ccaa11","beats":[
         {"id":"opening","title":"Dawn","description":"","status":"draft","sceneId":"s","anchor":{"kind":"line","id":"open"}},
         {"id":"arrival","title":"Line","description":"","status":"draft","sceneId":"s","anchor":{"kind":"line","id":"line"}},
         {"id":"leave","title":"Leave","description":"","status":"draft","sceneId":"s","anchor":{"kind":"choice","id":"go"}}
    ]}]);
    p
}

fn split_routes(db: &mut Store) {
    for (name, start, path) in [("Departure", "", vec!["go"]), ("Other", "t", vec![])] {
        call(
            db,
            "storyTestSave",
            json!({"id":"p","revision":1,"name":name,"notes":"Staff",
            "route":{"start":start,"initial":[],"initialValues":{},"path":path}}),
        );
    }
}

#[test]
fn split_previews_production_links_and_saved_routes_without_rewriting_them() {
    let mut db = Store::open(":memory:").unwrap();
    let saved = call(&mut db, "save", json!({"project":split_script()}));
    split_routes(&mut db);
    let report = call(&mut db, SPLIT, boundary("open"));
    assert_eq!(report["tests"], json!(["Departure"]));
    assert_eq!(report["impact"]["beats"], 2);
    assert_eq!(
        report["first"],
        json!({"durationMs":1000,"estimated":false})
    );
    assert_eq!(report["second"]["estimated"], true);
    assert_eq!(
        report["before"]["durationMs"].as_i64().unwrap(),
        850 + report["second"]["durationMs"].as_i64().unwrap()
    );
    assert_eq!(
        report["shots"],
        json!([
            {"id":"sh","panels":["pn"],"free":false},
            {"id":"mixed","panels":["a4","a5"],"free":false},
            {"id":"free","panels":[],"free":true}
        ])
    );
    for (name, count) in [
        ("dialogue", 2),
        ("breakdown", 1),
        ("translations", 2),
        ("knowledge", 1),
        ("recorded", 1),
    ] {
        assert_eq!(report["impact"][name], count, "{name}");
    }
    assert_eq!(head(&mut db), saved);
    assert!(!report.to_string().contains("Staff"));
}

fn split_request() -> Value {
    json!({"id":"p","revision":1,"sceneId":"s","after":"open","title":"The signal",
        "number":"01A","copyCast":true,"copyAssets":true,"beats":[],"freeShots":[],
        "requestId":Uuid::new_v4().to_string()})
}

fn exported(db: &Store, revision: i64) -> Vec<Value> {
    let mut bytes = Vec::new();
    db.export_paged("p", Some(revision), &mut bytes).unwrap();
    String::from_utf8(bytes)
        .unwrap()
        .lines()
        .map(|s| serde_json::from_str(s).unwrap())
        .collect()
}

#[test]
fn paged_split_matches_full_and_restores_both_sides_with_anchors_and_production_data() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("split.db");
    let mut db = Store::open(&path).unwrap();
    let mut full = Store::open(":memory:").unwrap();
    let mut p = split_script();
    p["scenes"][0]["castIds"] = json!(["a", "b"]);
    p["scenes"][0]["notes"] = json!("Private directions");
    p["scenes"][0]["choices"][0]["translations"] =
        json!({"de":{"text":"Aufbrechen","status":"final"}});
    p["storylines"][0]["beats"].as_array_mut().unwrap().push(
        json!({"id":"manual","title":"The call","sceneId":"s","status":"draft","description":""}),
    );
    p["outline"] = json!([{"type":"group","id":"act","kind":"act","title":"Act 1","summary":"","children":p["outline"]}]);
    call(&mut full, "save", json!({"project":p}));
    call(&mut db, "createPagedScript", json!({"project":p}));
    split_routes(&mut full);
    split_routes(&mut db);
    let before = exported(&db, 1);
    let tests = call(&mut db, "storyTestList", json!({"id":"p","revision":1}));
    let expected = call(&mut full, SPLIT, boundary("open"));
    let view = call(&mut db, PAGED_SPLIT, boundary("open"));
    for (field, value) in expected.as_object().unwrap() {
        assert_eq!(&view[field], value, "{field}");
    }
    assert_eq!(view["position"], 0);
    assert_eq!(view["numbers"], json!(["01", null, null]));
    assert_eq!(view["speakers"], json!({"a":"Ari","b":"Bo"}));
    assert_eq!(view["targets"], json!({"t":"Arrival"}));
    assert_eq!(
        view["beats"],
        json!([{"id":"manual","title":"The call","story":"Departure"}])
    );
    for private in ["Private directions", "Staff", "Aufbrechen", "Bereit?"] {
        assert!(!view.to_string().contains(private));
    }
    assert_eq!(exported(&db, 1), before);

    let mut request = split_request();
    request["beats"] = json!(["manual"]);
    request["freeShots"] = json!(["free"]);
    let receipt = call(&mut db, APPLY_SPLIT, request.clone());
    assert_eq!(receipt["revision"], 2);
    assert_eq!(receipt["blockId"], "first");
    let tail = &receipt["sceneId"];
    drop(db);
    let mut db = Store::open(&path).unwrap();
    assert_eq!(call(&mut db, APPLY_SPLIT, request.clone()), receipt);
    let mut other = request.clone();
    other["title"] = json!("Changed");
    assert_eq!(db.call(APPLY_SPLIT, other).unwrap_err().code(), "conflict");
    let after = exported(&db, 2);
    let old = &before[1];
    let (a, b) = (&after[1], &after[2]);
    assert_eq!(a["blocks"], json!([old["blocks"][0]]));
    assert_eq!(a["notes"], old["notes"]);
    assert_eq!(a["choices"][0]["target"], *tail);
    assert_eq!(b["id"], *tail);
    assert_eq!(b["productionNumber"], "01A");
    assert_eq!(b["notes"], "");
    assert_eq!(b["castIds"], old["castIds"]);
    assert_eq!(b["status"], old["status"]);
    assert_eq!(b["blocks"], json!(&old["blocks"].as_array().unwrap()[1..]));
    assert_eq!(b["choices"], old["choices"]);
    assert_eq!(&after[3..], &before[2..]);
    let mixed = old["shots"][1]["panels"].as_array().unwrap();
    assert_eq!(a["shots"][0]["id"], "mixed");
    assert_eq!(a["shots"][0]["panels"], json!(&mixed[..3]));
    assert_eq!(a["shots"][0]["minutes"], 1);
    assert_eq!(b["shots"][0], old["shots"][0]);
    assert_ne!(b["shots"][1]["id"], "mixed");
    assert_eq!(b["shots"][1]["panels"], json!(&mixed[3..]));
    assert_eq!(b["shots"][1]["minutes"], 0);
    assert_eq!(b["shots"][2], old["shots"][2]);
    let header = &after[0]["project"];
    assert_eq!(header["outline"][0]["children"][1]["id"], *tail);
    assert_eq!(header["facts"], before[0]["project"]["facts"]);
    assert_eq!(header["breakdown"][0]["anchor"]["sceneId"], *tail);
    assert_eq!(header["breakdown"][1]["anchor"]["sceneId"], "s");
    let beats = &header["storylines"][0]["beats"];
    assert_eq!(beats[0]["sceneId"], "s");
    for i in [1, 2, 3] {
        assert_eq!(beats[i]["sceneId"], *tail);
    }
    for line in ["line", "go"] {
        let history = call(
            &mut db,
            "lineHistory",
            json!({"id":"p","revision":2,"lineId":line}),
        );
        let event = &history["entries"][0];
        assert_eq!(event["line"]["sceneId"], *tail);
        assert!(
            event["changes"]
                .as_array()
                .unwrap()
                .contains(&json!("moved"))
        );
    }
    assert_eq!(
        call(&mut db, "storyTestList", json!({"id":"p","revision":2})),
        tests
    );
    for (revision, expected) in [(2, &before), (3, &after)] {
        call(
            &mut db,
            "restoreScriptRevision",
            json!({"id":"p","revision":revision,"fromRevision":revision-1}),
        );
        assert_eq!(&exported(&db, revision + 1), expected);
    }
    assert_eq!(
        db.call(APPLY_SPLIT, request).unwrap_err().code(),
        "conflict"
    );
    let compact = call(&mut db, "compactScript", json!({"id":"p","revision":4}));
    assert_eq!(compact["scenes"], json!(&after[1..]));
    assert_eq!(compact["storylines"], header["storylines"]);
}

#[test]
fn paged_split_refuses_invalid_or_stale_plans_without_touching_the_script() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = split_script();
    let blocks = &mut p["scenes"][0]["blocks"];
    blocks[2].as_object_mut().unwrap().remove("pageBreakBefore");
    blocks[4]["dualWith"] = json!("line");
    call(&mut db, "createPagedScript", json!({"project":p}));
    let original = exported(&db, 1);
    for after in ["line", "first", "second", "cut", "missing"] {
        assert!(db.call(PAGED_SPLIT, boundary(after)).is_err());
        let mut req = split_request();
        req["after"] = json!(after);
        assert_eq!(db.call(APPLY_SPLIT, req).unwrap_err().code(), "invalid");
    }
    call(&mut db, PAGED_SPLIT, boundary("open"));
    for (key, value) in [
        ("beats", json!(["arrival"])),
        ("freeShots", json!(["mixed"])),
        ("freeShots", json!(["free", "free"])),
        ("shots", json!([])),
        ("number", json!("01")),
        ("title", json!("  ")),
    ] {
        let mut req = split_request();
        req[key] = value;
        assert_eq!(
            db.call(APPLY_SPLIT, req).unwrap_err().code(),
            "invalid",
            "{key}"
        );
    }
    assert_eq!(exported(&db, 1), original);
    call(
        &mut db,
        "saveParagraph",
        json!({"id":"p","revision":1,"position":1,
        "sceneId":"t","lineId":"end","text":"Still here."}),
    );
    let changed = exported(&db, 2);
    for (action, data) in [
        (PAGED_SPLIT, boundary("open")),
        (APPLY_SPLIT, split_request()),
    ] {
        assert_eq!(db.call(action, data).unwrap_err().code(), "conflict");
    }
    assert_eq!(exported(&db, 2), changed);
}

#[test]
fn paged_split_rechecks_reservations_and_access_after_preview() {
    let mut db = Store::open(":memory:").unwrap();
    call(
        &mut db,
        "createPagedScript",
        json!({"project":split_script()}),
    );
    db.enable_project_access().unwrap();
    let accounts = [("Admin", Role::Admin), ("Writer", Role::Editor)].map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let [admin, writer] = &accounts;
    let grant = |version: i64, access: &str| {
        json!({"id":"p","owner":null,"version":version,
        "members":[{"username":"Writer","access":access}]})
    };
    db.managed_call(admin, &accounts, "updateProjectAccess", grant(0, "editor"))
        .unwrap();
    db.managed_call(writer, &accounts, PAGED_SPLIT, boundary("open"))
        .unwrap();
    db.managed_call(
        admin,
        &accounts,
        "updateSceneReservation",
        json!({"id":"p","sceneId":"s","edit":{"kind":"reserve","revision":1}}),
    )
    .unwrap();
    let request = split_request();
    assert_eq!(
        db.managed_call(writer, &accounts, APPLY_SPLIT, request.clone())
            .unwrap_err()
            .code(),
        "sceneReserved"
    );
    db.managed_call(
        admin,
        &accounts,
        "updateProjectAccess",
        grant(1, "reviewer"),
    )
    .unwrap();
    for (action, data) in [
        (PAGED_SPLIT, boundary("open")),
        (APPLY_SPLIT, request.clone()),
    ] {
        assert_eq!(
            db.managed_call(writer, &accounts, action, data)
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    let saved = db
        .managed_call(admin, &accounts, APPLY_SPLIT, request.clone())
        .unwrap();
    assert_eq!(saved["revision"], 2);
    assert_eq!(
        db.managed_call(writer, &accounts, APPLY_SPLIT, request)
            .unwrap_err()
            .code(),
        "forbidden"
    );
}

#[test]
fn paged_split_crosses_a_directory_page_above_the_full_scene_limit() {
    use std::fmt::Write;
    let mut db = Store::open(":memory:").unwrap();
    let mut stream = json!({"format":"plotema-script/1","sceneCount":10_001,
        "project":{"id":"p","revision":0,"updatedAt":0,"title":"Signals","characters":[],"scenes":[]}}).to_string();
    let mut empty = script()["scenes"][2].take();
    for i in 0..10_001 {
        if i == 39 {
            let cut = json!({"id":"s","title":"Departure","heading":"","synopsis":"","notes":"",
            "status":"draft","productionNumber":"01","choices":[],"blocks":[
                {"id":"open","kind":"action","speaker":"","text":"Dawn."},
                {"id":"move","kind":"action","speaker":"","text":"A bell rings."}
            ]});
            write!(&mut stream, "\n{cut}").unwrap();
        } else {
            empty["id"] = json!(format!("e{i}"));
            write!(&mut stream, "\n{empty}").unwrap();
        }
    }
    db.import_paged(stream.as_bytes()).unwrap();
    let view = call(&mut db, PAGED_SPLIT, boundary("open"));
    assert_eq!(view["position"], 39);
    assert_eq!(view["numbers"].as_array().unwrap().len(), 10_001);
    assert_eq!(view["targets"], json!({}));
    assert_eq!(view["speakers"], json!({}));
    assert!(!view.to_string().contains("Epilogue"));
    let saved = call(&mut db, APPLY_SPLIT, split_request());
    assert_eq!(saved["blockId"], "move");
    let page = call(&mut db, "scriptPage", json!({"id":"p","offset":40}));
    assert_eq!(page["total"], 10_002);
    assert_eq!(page["rows"][0]["id"], saved["sceneId"]);
    assert_eq!(page["rows"][1]["id"], "e40");
    let added = call(
        &mut db,
        "scriptScene",
        json!({"id":"p","revision":2,
        "sceneId":saved["sceneId"],"position":40}),
    );
    assert_eq!(added["scene"]["blocks"][0]["text"], "A bell rings.");
}

#[test]
fn split_rejects_stale_heads_invalid_boundaries_and_partial_dual_dialogue() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = script();
    let blocks = &mut p["scenes"][0]["blocks"];
    blocks[1].as_object_mut().unwrap().remove("pageBreakBefore");
    blocks[3]["dualWith"] = json!("line");
    call(&mut db, "save", json!({"project":p}));
    for id in ["first", "line", "second", "cut", "missing", "third"] {
        assert!(db.call(SPLIT, boundary(id)).is_err(), "{id}");
    }
    call(&mut db, SPLIT, boundary("reply"));
    let mut stale = boundary("reply");
    stale["revision"] = json!(2);
    assert_eq!(db.call(SPLIT, stale).unwrap_err().code(), "conflict");
    let mut extra = boundary("reply");
    extra["preview"] = json!(false);
    assert!(db.call(SPLIT, extra).is_err());
}

#[test]
fn active_project_editor_access_is_required_for_range_edits_and_scene_splits() {
    let mut db = setup();
    let req = edit("move", &["cut"], Some("e"), None);
    let accounts = [
        ("Admin", Role::Admin),
        ("Editor", Role::Editor),
        ("Viewer", Role::Editor),
        ("Reader", Role::Reviewer),
        ("Outside", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    for action in [PREVIEW, APPLY, SPLIT] {
        assert_eq!(
            db.workspace_call(Some(&accounts[3]), action, req.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.enable_project_access().unwrap();
    let acl = json!({"id":"p","owner":null,"version":0,"members":[
        {"username":"Editor","access":"editor"},{"username":"Viewer","access":"reviewer"},
        {"username":"Reader","access":"reviewer"}]});
    db.managed_call(&accounts[0], &accounts, "updateProjectAccess", acl)
        .unwrap();
    for action in [PREVIEW, APPLY, SPLIT] {
        for actor in &accounts[2..] {
            assert_eq!(
                db.managed_call(actor, &accounts, action, req.clone())
                    .unwrap_err()
                    .code(),
                "forbidden",
                "{action} {}",
                actor.username
            );
        }
    }
    db.managed_call(&accounts[1], &accounts, SPLIT, boundary("reply"))
        .unwrap();
    db.managed_call(&accounts[1], &accounts, PREVIEW, req.clone())
        .unwrap();
    let p = db
        .managed_call(&accounts[1], &accounts, APPLY, req.clone())
        .unwrap();
    assert_eq!(ids(&p, 2), ["cut"]);
    assert_eq!(p["revision"], 2);
    db.managed_call(
        &accounts[0],
        &accounts,
        "archive",
        json!({"id":"p","revision":2}),
    )
    .unwrap();
    for action in [PREVIEW, APPLY, SPLIT] {
        assert_eq!(
            db.managed_call(&accounts[0], &accounts, action, req.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
}

#[test]
fn a_whole_long_scene_can_move_but_an_oversized_duplicate_cannot_be_applied() {
    let mut p = script();
    let source = p["scenes"][0]["blocks"].as_array_mut().unwrap();
    let words = "word ".repeat(80);
    for i in 0..10_000 {
        source.push(json!({"id":format!("extra{i}"),"kind":"action","speaker":"","text":words}));
    }
    let all: Vec<_> = source.iter().map(|b| b["id"].clone()).collect();
    let mut db = Store::open(":memory:").unwrap();
    call(&mut db, "save", json!({"project":p}));
    let mut req = edit("duplicate", &[], Some("e"), None);
    req["blockIds"] = json!(all);
    for action in [PREVIEW, APPLY] {
        let error = db.call(action, req.clone()).unwrap_err();
        assert_eq!(error.code(), "invalid");
        assert!(error.to_string().contains("8 MiB"));
    }
    req["action"] = json!("move");
    let plan = call(&mut db, PREVIEW, req.clone());
    assert_eq!(plan["index"], 0);
    assert_eq!(plan["requiresConfirmation"], true);
    req["acknowledge"] = json!(true);
    let saved = call(&mut db, APPLY, req);
    assert_eq!(saved["revision"], 2);
    assert!(ids(&saved, 0).is_empty());
    assert_eq!(json!(ids(&saved, 2)), json!(all));
}
