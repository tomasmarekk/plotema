use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

fn leaf(id: &str) -> Value {
    json!({"type":"scene","id":id})
}

fn group(id: &str, children: Vec<Value>) -> Value {
    json!({"type":"group","id":id,"children":children})
}

fn order() -> Value {
    json!([
        leaf("d"),
        group("a", vec![group("inner", vec![leaf("c"), leaf("a")])]),
        group("last", vec![leaf("b")])
    ])
}

fn scene(id: &str) -> Value {
    json!({"id":id,"title":id,"heading":"","notes":"","synopsis":"","status":"final",
        "blocks":[],"choices":[]})
}

fn project() -> Value {
    // Namespace overlap is intentional. Placement must include the item type.
    json!({"id":"film","title":"Harbor","revision":0,"updatedAt":0,"characters":[],
        "scenes":[scene("a"),scene("b"),scene("c"),scene("d")],
        "outline":[
            {"type":"group","id":"a","kind":"act","title":"First","summary":"One","children":[
                leaf("a"),
                {"type":"group","id":"inner","kind":"sequence","title":"Arrival","summary":"Two",
                    "children":[leaf("b")]}
            ]},
            leaf("c"),
            {"type":"group","id":"last","kind":"quest","title":"Final","summary":"Three",
                "children":[leaf("d")]}
        ]
    })
}

fn apply(revision: i64, placement: Value) -> Value {
    json!({"id":"film","revision":revision,"order":placement})
}

fn save(name: &str, shared: bool) -> Value {
    json!({"id":"film","revision":1,"order":order(),"name":name,"shared":shared})
}

fn id() -> Value {
    json!({"id":"film"})
}

fn get(plan: &Value) -> Value {
    json!({"id":"film","planId":plan["planId"]})
}

fn remove(plan: &Value) -> Value {
    json!({"id":"film","planId":plan["planId"],"version":plan["version"]})
}

fn update(plan: &Value, name: &str, shared: bool) -> Value {
    let mut next = save(name, shared);
    next["planId"] = plan["planId"].clone();
    next["version"] = plan["version"].clone();
    next
}

fn setup() -> (Store, Value) {
    let mut store = Store::open(":memory:").unwrap();
    let first = store.call("save", json!({"project":project()})).unwrap();
    (store, first)
}

#[test]
fn multi_scene_move_keeps_story_links_audio_numbers_and_playback_entry_in_one_revision() {
    let mut db = Store::open(":memory:").unwrap();
    let mut doc = project();
    let mut media = db
        .call(
            "putAsset",
            json!({"mime":"audio/wav","base64":"UklGRgAAAABXQVZF"}),
        )
        .unwrap();
    media["id"] = json!("clip");
    media["name"] = json!("Guide");
    media["description"] = json!("");
    doc["assets"] = json!([media]);
    doc["characters"] = json!([{"id":"pilot","name":"Oak","description":"","color":"#101010"}]);
    doc["locations"] = json!([{"id":"bay","name":"The bay","description":""}]);
    doc["storylines"] = json!([{"id":"route","title":"Return","color":"#202020","summary":"",
        "status":"draft","beats":[{"id":"land","title":"Land","description":"","sceneId":"a","status":"final"}]}]);
    let first = &mut doc["scenes"][0];
    first["productionNumber"] = json!("007b");
    first["pageBreakBefore"] = json!(true);
    first["locationId"] = json!("bay");
    first["castIds"] = json!(["pilot"]);
    first["storylineIds"] = json!(["route"]);
    first["assetIds"] = json!(["clip"]);
    first["choices"] =
        json!([{"id":"exit","label":"Ship out","target":"b","condition":"","effect":"sailed"}]);
    first["blocks"] = json!([{"id":"line","kind":"dialogue","text":"Welcome","speaker":"pilot",
        "meta":{"voice":"recorded","translations":{"fr":{"status":"final","text":"Bienvenue"}}},
        "timing":{"audioId":"clip","offsetMs":200,"durationMs":500}}]);
    doc["scenes"][3]["productionNumber"] = json!("012");
    doc["scenes"][3]["omitted"] = json!(true);
    let original = db.call("save", json!({"project":doc})).unwrap();
    let next = db.call("cardApply", apply(1, order())).unwrap();
    assert_eq!(next["revision"], 2);
    assert_eq!(next["startSceneId"], "a");
    let mut expected = original.clone();
    for (i, (was, section)) in [
        (3, None),
        (2, Some("Arrival")),
        (0, Some("Arrival")),
        (1, Some("Final")),
    ]
    .into_iter()
    .enumerate()
    {
        expected["scenes"][i] = original["scenes"][was].clone();
        if let Some(title) = section {
            expected["scenes"][i]["section"] = json!(title);
        }
    }
    let mut left = original["outline"][0].clone();
    let mut inner = left["children"][1].clone();
    inner["children"] = json!([leaf("c"), leaf("a")]);
    left["children"] = json!([inner]);
    let mut right = original["outline"][2].clone();
    right["children"] = json!([leaf("b")]);
    expected["outline"] = json!([leaf("d"), left, right]);
    expected["startSceneId"] = json!("a");
    expected["updatedAt"] = next["updatedAt"].clone();
    expected["revision"] = json!(2);
    assert_eq!(next, expected);
    assert_eq!(
        db.call("get", json!({"id":"film","revision":1})).unwrap(),
        original
    );
    let frame = db
        .call("play", json!({"project":next,"path":["exit"]}))
        .unwrap();
    assert_eq!(frame["trail"], json!(["a", "b"]));
    assert_eq!(frame["flags"], json!(["sailed"]));
    assert_eq!(db.call("cardApply", apply(2, order())).unwrap(), next);
    assert_eq!(
        db.call("history", id()).unwrap().as_array().unwrap().len(),
        2
    );
    let history = db
        .call(
            "lineHistory",
            json!({"id":"film","lineId":"line","revision":2}),
        )
        .unwrap();
    assert_eq!(history["entries"].as_array().unwrap().len(), 1);
}

#[test]
fn legacy_section_runs_have_stable_separate_groups_and_allow_empty_results() {
    let mut db = Store::open(":memory:").unwrap();
    let mut doc = project();
    doc.as_object_mut().unwrap().remove("outline");
    doc["startSceneId"] = json!("c");
    for i in [0, 1, 3] {
        doc["scenes"][i]["section"] = json!(" Sections ");
    }
    let original = db.call("save", json!({"project":doc})).unwrap();
    let same = json!([
        group("section-0", vec![leaf("a"), leaf("b")]),
        leaf("c"),
        group("section-3", vec![leaf("d")])
    ]);
    assert_eq!(db.call("cardApply", apply(1, same)).unwrap(), original);
    let proposal = json!([
        group("section-0", vec![]),
        leaf("d"),
        leaf("a"),
        group("section-3", vec![leaf("c"), leaf("b")])
    ]);
    let next = db.call("cardApply", apply(1, proposal)).unwrap();
    assert_eq!(next["outline"][0]["kind"], "chapter");
    assert_eq!(next["outline"][0]["title"], "Sections");
    assert_eq!(next["outline"][0]["children"], json!([]));
    assert!(next["scenes"][0].get("section").is_none());
    assert_eq!(next["scenes"][2]["section"], "Sections");
    assert_eq!(next["startSceneId"], "c");
}

#[test]
fn invalid_orders_cannot_edit_or_remove_entities_or_save_plans() {
    let (mut db, head) = setup();
    let mut lookalike = order();
    lookalike[0]["title"] = json!("Spoof");
    let mut rename = order();
    rename[1]["title"] = json!("Spoof");
    let mut repeated = order();
    repeated[0]["id"] = json!("b");
    let mut swapped = order();
    swapped.as_array_mut().unwrap().swap(1, 2);
    let mut missing = order();
    missing.as_array_mut().unwrap().remove(0);
    let mut extra = order();
    extra.as_array_mut().unwrap().push(group("extra", vec![]));
    let mut unknown = order();
    unknown[0]["id"] = json!("unknown");
    let reparented = json!([
        leaf("d"),
        group("a", vec![]),
        group("inner", vec![leaf("c"), leaf("a")]),
        group("last", vec![leaf("b")])
    ]);
    for bad in [
        lookalike,
        rename,
        repeated,
        swapped,
        missing,
        extra,
        unknown,
        reparented,
        json!([]),
        json!(false),
    ] {
        let mut input = save("Proposal", false);
        input["order"] = bad.clone();
        assert_eq!(
            db.call("cardPlanSave", input).unwrap_err().code(),
            "invalid"
        );
        assert_eq!(
            db.call("cardApply", apply(1, bad)).unwrap_err().code(),
            "invalid"
        );
    }
    let mut spoof = apply(1, order());
    spoof["project"] = head.clone();
    assert_eq!(db.call("cardApply", spoof).unwrap_err().code(), "invalid");
    assert_eq!(db.call("cardPlanList", id()).unwrap(), json!([]));
    assert_eq!(db.call("get", id()).unwrap(), head);
}

#[test]
fn plan_changes_survive_reopen_and_remain_independent_of_revisions() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("plans.db");
    let mut db = Store::open(&path).unwrap();
    let mut other = Store::open(&path).unwrap();
    let first = db.call("save", json!({"project":project()})).unwrap();
    let plan = db.call("cardPlanSave", save("  Route B ", false)).unwrap();
    assert_eq!(plan["name"], "Route B");
    assert_eq!(plan["author"], "Desktop");
    assert_eq!(plan["owned"], true);
    assert_eq!(plan["revision"], 1);
    assert_eq!(plan["version"], 1);
    assert_eq!(plan["order"], order());
    assert_eq!(other.call("cardPlanGet", get(&plan)).unwrap(), plan);
    let alt = other
        .call("cardPlanSave", save("Alternative", true))
        .unwrap();
    let list = other.call("cardPlanList", id()).unwrap();
    assert_eq!(list[0]["planId"], alt["planId"]);
    assert_eq!(list[1]["planId"], plan["planId"]);
    assert!(list[1].get("order").is_none());
    let updated = db
        .call("cardPlanSave", update(&plan, "Route C", true))
        .unwrap();
    assert_eq!(updated["planId"], plan["planId"]);
    assert_eq!(updated["version"], 2);
    for (action, payload) in [
        ("cardPlanSave", update(&plan, "Late", false)),
        ("cardPlanDelete", remove(&plan)),
    ] {
        assert_eq!(other.call(action, payload).unwrap_err().code(), "conflict");
    }
    assert_eq!(db.call("get", id()).unwrap(), first);
    assert_eq!(
        db.call("history", id()).unwrap().as_array().unwrap().len(),
        1
    );
    let mut changed = first.clone();
    changed["scenes"].as_array_mut().unwrap().push(scene("e"));
    changed["outline"].as_array_mut().unwrap().push(leaf("e"));
    let second = db.call("save", json!({"project":changed})).unwrap();
    drop(db);
    drop(other);
    let mut db = Store::open(&path).unwrap();
    assert_eq!(db.call("cardPlanGet", get(&plan)).unwrap(), updated);
    for (action, payload) in [
        ("cardPlanSave", update(&updated, "Stale", true)),
        ("cardApply", apply(1, order())),
        ("cardStats", json!({"id":"film","revision":1})),
    ] {
        assert_eq!(db.call(action, payload).unwrap_err().code(), "conflict");
    }
    assert_eq!(
        db.call("cardApply", apply(2, order())).unwrap_err().code(),
        "invalid"
    );
    assert_eq!(db.call("get", id()).unwrap(), second);
    let archived = db
        .call("archive", json!({"id":"film","revision":2}))
        .unwrap();
    assert_eq!(
        db.call("cardPlanList", id()).unwrap_err().code(),
        "not_found"
    );
    assert_eq!(
        db.call("cardPlanDelete", remove(&updated))
            .unwrap_err()
            .code(),
        "not_found"
    );
    db.call(
        "unarchive",
        json!({"id":"film","revision":archived["revision"]}),
    )
    .unwrap();
    let restored = db
        .call(
            "restore",
            json!({"id":"film","revision":4,"fromRevision":1}),
        )
        .unwrap();
    assert_eq!(db.call("cardPlanGet", get(&plan)).unwrap(), updated);
    let mut next = update(&updated, "New", false);
    next["revision"] = restored["revision"].clone();
    let next = db.call("cardPlanSave", next).unwrap();
    assert_eq!(next["revision"], 5);
    assert_eq!(next["version"], 3);
    assert_eq!(
        db.call("cardPlanDelete", remove(&next)).unwrap(),
        Value::Null
    );
    assert_eq!(
        db.call("cardPlanGet", get(&next)).unwrap_err().code(),
        "not_found"
    );
    assert_eq!(
        db.call("cardPlanDelete", remove(&next)).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(
        db.call("history", id()).unwrap().as_array().unwrap().len(),
        5
    );
}

#[test]
fn plans_reject_duplicate_owner_names_incomplete_updates_and_identity_spoofing() {
    let (mut db, _) = setup();
    for name in ["  ", "a\nb", &"🌿".repeat(65)] {
        assert_eq!(
            db.call("cardPlanSave", save(name, false))
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    let plan = db.call("cardPlanSave", save("Été", false)).unwrap();
    assert_eq!(
        db.call("cardPlanSave", save("  été ", true))
            .unwrap_err()
            .code(),
        "invalid"
    );
    let mut patch = save("Expanded", false);
    for (key, value) in [
        ("planId", plan["planId"].clone()),
        ("version", json!(1)),
        ("author", json!("Fred")),
        ("owned", json!(true)),
        ("owner", json!("desktop")),
    ] {
        patch[key] = value;
        assert_eq!(
            db.call("cardPlanSave", patch.clone()).unwrap_err().code(),
            "invalid"
        );
        patch.as_object_mut().unwrap().remove(key);
    }
    let max = "🌿".repeat(64);
    let renamed = db.call("cardPlanSave", update(&plan, &max, false)).unwrap();
    assert_eq!(renamed["name"], max);
}

fn accounts() -> [Account; 5] {
    [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("second", Role::Editor),
        ("limited", Role::Editor),
        ("reader", Role::Reviewer),
    ]
    .map(|(username, role)| Account {
        username: username.into(),
        role,
        display_name: format!("User {username}"),
    })
}

const ACTIONS: [&str; 7] = [
    "cardPlanList",
    "cardPlanGet",
    "cardPlanSave",
    "cardPlanDelete",
    "cardStats",
    "cardReport",
    "cardApply",
];

#[test]
fn personal_orders_are_private_and_shared_orders_remain_owner_edited() {
    let (mut db, first) = setup();
    let users = accounts();
    let writer = Some(&users[1]);
    let peer = Some(&users[2]);
    db.call("cardPlanSave", save("Desktop only", false))
        .unwrap();
    let private = db
        .workspace_call(writer, "cardPlanSave", save("Writer only", false))
        .unwrap();
    for principal in [None, peer] {
        assert_eq!(
            db.workspace_call(principal, "cardPlanList", id()).unwrap(),
            json!([])
        );
        assert_eq!(
            db.workspace_call(principal, "cardPlanGet", get(&private))
                .unwrap_err()
                .code(),
            "not_found"
        );
        assert_eq!(
            db.workspace_call(principal, "cardPlanDelete", remove(&private))
                .unwrap_err()
                .code(),
            "conflict"
        );
    }
    let shared = db
        .workspace_call(writer, "cardPlanSave", save("Writer shares", true))
        .unwrap();
    assert_eq!(shared["author"], "User writer");
    let mut visible = shared.clone();
    visible["owned"] = json!(false);
    for principal in [None, peer] {
        assert_eq!(
            db.workspace_call(principal, "cardPlanGet", get(&shared))
                .unwrap(),
            visible
        );
        assert_eq!(
            db.workspace_call(principal, "cardPlanDelete", remove(&shared))
                .unwrap_err()
                .code(),
            "forbidden"
        );
        assert_eq!(
            db.workspace_call(principal, "cardPlanSave", update(&shared, "Other", false))
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    for action in ACTIONS {
        assert_eq!(
            db.workspace_call(Some(&users[4]), action, id())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    let password = db
        .workspace_call(None, "cardPlanSave", save("Writer only", false))
        .unwrap();
    assert_eq!(password["author"], "Shared workspace");
    let export = db
        .call("export", json!({"project":first,"format":"json"}))
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(export.as_str().unwrap()).unwrap(),
        first
    );
    let mut copy = project();
    copy["id"] = json!("copy");
    db.call("save", json!({"project":copy})).unwrap();
    assert_eq!(
        db.call("cardPlanList", json!({"id":"copy"})).unwrap(),
        json!([])
    );
    assert_eq!(
        db.call(
            "cardPlanGet",
            json!({"id":"copy","planId":shared["planId"]})
        )
        .unwrap_err()
        .code(),
        "not_found"
    );
}

#[test]
fn managed_project_roles_gate_every_card_route_and_revocation_takes_effect_immediately() {
    let (mut db, _) = setup();
    let users = accounts();
    let [admin, writer, second, limited, reader] = &users;
    let legacy = db
        .workspace_call(Some(writer), "cardPlanSave", save("Private", false))
        .unwrap();
    db.enable_project_access().unwrap();
    let grant = |version, permission| {
        json!({"id":"film","version":version,"owner":"writer","members":[
        {"username":"second","access":permission},{"username":"limited","access":"reviewer"},{"username":"reader","access":"reviewer"}]})
    };
    db.managed_call(admin, &users, "updateProjectAccess", grant(0, "editor"))
        .unwrap();
    assert_eq!(
        db.managed_call(writer, &users, "cardPlanGet", get(&legacy))
            .unwrap_err()
            .code(),
        "not_found"
    );
    let plan = db
        .managed_call(second, &users, "cardPlanSave", save("Team", true))
        .unwrap();
    assert_eq!(
        db.managed_call(writer, &users, "cardPlanGet", get(&plan))
            .unwrap()["owned"],
        false
    );
    let reordered = db
        .managed_call(second, &users, "cardApply", apply(1, plan["order"].clone()))
        .unwrap();
    assert_eq!(reordered["revision"], 2);
    db.managed_call(admin, &users, "updateProjectAccess", grant(1, "reviewer"))
        .unwrap();
    for action in ACTIONS {
        assert_eq!(db.call(action, id()).unwrap_err().code(), "forbidden");
        for user in [limited, reader, second] {
            assert_eq!(
                db.managed_call(user, &users, action, id())
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
    }
    assert_eq!(
        db.managed_call(admin, &users, "cardPlanDelete", remove(&plan))
            .unwrap_err()
            .code(),
        "forbidden"
    );
}

#[test]
fn concurrently_applied_orders_can_only_advance_the_reviewed_head_once() {
    use std::{
        sync::{Arc, Barrier},
        thread,
    };
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("concurrent.db");
    let mut db = Store::open(&path).unwrap();
    db.call("save", json!({"project":project()})).unwrap();
    let gate = Arc::new(Barrier::new(2));
    let mut other = order();
    other[1]["children"][0]["children"] = json!([leaf("a"), leaf("c")]);
    let writers = [order(), other].map(|placement| {
        let mut writer = Store::open(&path).unwrap();
        let gate = gate.clone();
        thread::spawn(move || {
            gate.wait();
            writer.call("cardApply", apply(1, placement))
        })
    });
    let results = writers.map(|w| w.join().unwrap());
    let ([Ok(winner), Err(loser)] | [Err(loser), Ok(winner)]) = results else {
        panic!("Expected exactly one successful card order");
    };
    assert_eq!(loser.code(), "conflict");
    assert_eq!(winner["revision"], 2);
    assert_eq!(db.call("get", id()).unwrap(), winner);
    assert_eq!(
        db.call("history", id()).unwrap().as_array().unwrap().len(),
        2
    );
}

#[test]
fn reordered_head_accepts_an_independent_merged_scene_edit_by_id() {
    let (mut db, mut local) = setup();
    local["scenes"][1]["synopsis"] = json!("Rewritten while the order changed.");
    let applied = db.call("cardApply", apply(1, order())).unwrap();
    let payload = json!({"project":local,"latestRevision":2});
    let preview = db.call("mergePreview", payload.clone()).unwrap();
    assert_eq!(preview["conflicts"], json!([]));
    assert!(preview["problem"].is_null());
    let merged = db.call("mergeApply", payload).unwrap();
    assert_eq!(merged["outline"], applied["outline"]);
    assert_eq!(merged["startSceneId"], "a");
    assert_eq!(merged["scenes"][3]["id"], "b");
    assert_eq!(
        merged["scenes"][3]["synopsis"],
        local["scenes"][1]["synopsis"]
    );
}

#[test]
fn expanding_a_long_section_over_ten_thousand_scenes_is_rejected_atomically() {
    let mut db = Store::open(":memory:").unwrap();
    let scenes: Vec<_> = (0..10_000).map(|i| scene(&i.to_string())).collect();
    let mut outline: Vec<_> = (0..10_000).map(|i| leaf(&i.to_string())).collect();
    let proposal = json!([group("wide", outline.clone())]);
    outline.push(json!({"type":"group","id":"wide","title":"X".repeat(1024),"kind":"act","summary":"","children":[]}));
    let mut doc = project();
    doc["scenes"] = Value::Array(scenes);
    doc["outline"] = Value::Array(outline);
    db.call("save", json!({"project":doc})).unwrap();
    assert_eq!(
        db.call("cardApply", apply(1, proposal)).unwrap_err().code(),
        "invalid"
    );
    assert_eq!(
        db.call("history", id()).unwrap().as_array().unwrap().len(),
        1
    );
}

const BOARD: &str = "scriptCards";
const EDIT: &str = "saveScriptCards";
fn board(revision: i64) -> Value {
    json!({"id":"film","revision":revision,"offset":0})
}

#[test]
fn paged_trial_keeps_scene_contents_history_and_the_original_start_across_storage_changes() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][0]["blocks"] = json!([{"kind":"dialogue","text":"Hello","id":"first","speaker":"",
        "meta":{"translations":{"fr":{"status":"final","text":"Salut"}},"voice":"recorded"}}]);
    p["scenes"][0]["choices"] = json!([{"id":"branch","target":"b","label":"A","condition":"","effect":"",
        "translations":{"fr":{"text":"Choisir","status":"final"}}}]);
    let original = db.call("save", json!({"project":p})).unwrap();
    let saved = db.call("cardPlanSave", save("Rescue", false)).unwrap();
    db.call(
        "expandScript",
        json!({"id":"film","revision":1,"project":original}),
    )
    .unwrap();
    let before = db.call(BOARD, board(2)).unwrap();
    assert!(!before.to_string().contains("Salut"));
    assert!(!before.to_string().contains("Choisir"));
    let plan = db.call("cardPlanGet", get(&saved)).unwrap();
    let mut copy = save("Team", true);
    copy["revision"] = json!(2);
    let second = db.call("cardPlanSave", copy).unwrap();
    assert_eq!(second["order"], plan["order"]);
    let mut change = apply(2, plan["order"].clone());
    assert!(db.call("cardApply", change.clone()).is_err());
    change["requestId"] = json!("d2b37d27-f720-4375-b623-23c1abfad32e");
    let result = db.call(EDIT, change.clone()).unwrap();
    assert_eq!(result["revision"], 3);
    assert_eq!(db.call(EDIT, change.clone()).unwrap(), result);
    assert_eq!(db.call(EDIT, apply(3, order())).unwrap(), result);
    let current = db.call(BOARD, board(3)).unwrap();
    assert_eq!(current["rows"][0]["scene"]["id"], "d");
    assert_eq!(current["catalog"]["startSceneId"], "a");
    assert_eq!(current["rows"][2]["scene"]["section"], "Arrival");
    let restored = db
        .call("compactScript", json!({"id":"film","revision":3}))
        .unwrap();
    let mut expected = original["scenes"][0].clone();
    expected["section"] = json!("Arrival");
    assert_eq!(restored["scenes"][2], expected);
    assert_eq!(db.call("cardPlanGet", get(&second)).unwrap(), second);
    assert!(db.call(EDIT, change).is_err());
    assert_eq!(
        db.call(
            "lineHistory",
            json!({"id":"film","revision":4,"lineId":"first"})
        )
        .unwrap()["entries"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn card_batch_places_a_loose_beat_and_updates_only_selected_content() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["storylines"] = json!([{"id":"route","title":"Return","color":"#202020","summary":"",
        "status":"draft","beats":[{"id":"land","title":"Land","description":"","status":"draft"}]}]);
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let mut outline = p["outline"].clone();
    outline[0]["children"]
        .as_array_mut()
        .unwrap()
        .push(leaf("e"));
    let change = json!({"id":"film","revision":1,"outline":outline,
        "edits":[{"id":"e","newLineId":"e1","title":"Crossing","storylineIds":["route"]},
            {"id":"a","status":"review","synopsis":"New information"}],
        "placements":[{"storyId":"route","beatId":"land","sceneId":"e"}]});
    for (field, val) in [
        ("/edits/0/newLineId", json!("invalid id")),
        ("/edits/1/id", json!("missing")),
        ("/edits/0/id", json!("a")),
        ("/edits/1/status", json!("bogus")),
        ("/placements/0/sceneId", json!("a")),
        ("/outline/1/id", json!("a")),
    ] {
        let mut bad = change.clone();
        *bad.pointer_mut(field).unwrap() = val;
        assert!(db.call(EDIT, bad).is_err(), "{field}");
    }
    for extra in [
        json!({"blocks":[]}),
        json!({"choices":[]}),
        json!({"notes":"overwrite"}),
    ] {
        let mut bad = change.clone();
        bad["edits"][1]
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        assert!(db.call(EDIT, bad).is_err());
    }
    assert_eq!(db.call(EDIT, change.clone()).unwrap()["revision"], 2);
    assert_eq!(db.call(EDIT, change).unwrap_err().code(), "conflict");
    let doc = db
        .call("compactScript", json!({"id":"film","revision":2}))
        .unwrap();
    assert_eq!(doc["outline"], outline);
    assert_eq!(doc["scenes"][0]["status"], "review");
    assert_eq!(doc["scenes"][1]["status"], "final");
    assert_eq!(doc["scenes"][2]["blocks"][0]["id"], "e1");
    assert_eq!(doc["scenes"][2]["section"], "First");
    assert_eq!(doc["storylines"][0]["beats"][0]["sceneId"], "e");
}

#[test]
fn card_writes_recheck_membership_and_content_reservations_before_commit() {
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":project()}))
        .unwrap();
    db.enable_project_access().unwrap();
    let users = accounts();
    let [admin, writer, second, _, reader] = &users;
    let grant = |version, permission| {
        json!({"id":"film","version":version,"owner":"writer","members":[
        {"username":"second","access":permission},{"username":"reader","access":"reviewer"}]})
    };
    db.managed_call(admin, &users, "updateProjectAccess", grant(0, "editor"))
        .unwrap();
    db.managed_call(
        writer,
        &users,
        "updateSceneReservation",
        json!({"id":"film","sceneId":"a","edit":{"kind":"reserve","revision":1}}),
    )
    .unwrap();
    let mut edit = json!({"id":"film","revision":1,"edits":[{"id":"b","synopsis":"Board"},{"id":"a","title":"Collision"}]});
    let notes =
        json!({"id":"film","revision":1,"notes":[{"id":"a","before":"","after":"Reserved"}]});
    for input in [apply(1, order()), edit.clone(), notes] {
        assert_eq!(
            db.managed_call(second, &users, EDIT, input)
                .unwrap_err()
                .code(),
            "sceneReserved"
        );
    }
    assert_eq!(
        db.managed_call(second, &users, BOARD, board(1)).unwrap()["rows"][1]["scene"]["synopsis"],
        ""
    );
    edit["edits"].as_array_mut().unwrap().pop();
    edit["requestId"] = json!("3851326b-377b-49fb-8638-13b1533c2dfb");
    db.managed_call(second, &users, EDIT, edit.clone()).unwrap();
    db.managed_call(admin, &users, "updateProjectAccess", grant(1, "reviewer"))
        .unwrap();
    for user in [reader, second] {
        for (action, payload) in [
            (BOARD, board(2)),
            (EDIT, edit.clone()),
            (SEARCH, filter_text(2, "line")),
        ] {
            assert_eq!(
                db.managed_call(user, &users, action, payload)
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
    }
}

#[test]
#[ignore = "large mixed-language script"]
fn card_board_above_full_limits_reorders_and_restores_without_losing_translation_tails() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = db.call("save", json!({"project":project()})).unwrap();
    p.as_object_mut().unwrap().remove("outline");
    let n = 10037;
    for i in 4..n {
        let mut s = scene(&format!("card{i}"));
        s["blocks"] = json!([{"id":format!("voice{i}"),"kind":"dialogue","speaker":"","text":format!("Voice {i} / {:x} {}",i*7951,"岸辺, teatro, محطة. ".repeat(i%31)),"meta":{"translations":{"fr":{"text":format!("Essai {i}"),"status":"final"}}}}]);
        p["scenes"].as_array_mut().unwrap().push(s);
    }
    db.call(
        "expandScript",
        json!({"id":"film","revision":1,"project":p}),
    )
    .unwrap();
    let after = db
        .call(BOARD, json!({"id":"film","revision":2,"offset":9984}))
        .unwrap();
    assert_eq!(after["total"], n);
    let late = db.call(SEARCH, filter_text(2, "Voice 10036 /")).unwrap();
    assert_eq!(late["total"], n);
    assert_eq!(late["ids"], json!(["card10036"]));
    let warm = db.call(SEARCH, filter_text(2, "voice 1003")).unwrap();
    assert_eq!(warm["ids"].as_array().unwrap().len(), 8);
    assert_eq!(
        db.call(SEARCH, filter_text(2, "Essai 10036")).unwrap()["ids"],
        json!([])
    );
    assert_eq!(after["rows"].as_array().unwrap().len(), 53);
    assert!(after.get("catalog").is_none());
    let mut order: Vec<_> = p["scenes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| leaf(s["id"].as_str().unwrap()))
        .collect();
    order.rotate_right(1);
    let mut change = apply(2, json!(order));
    change["name"] = json!("Last scene first");
    change["shared"] = json!(false);
    let plan = db.call("cardPlanSave", change).unwrap();
    db.call(EDIT, apply(2, plan["order"].clone())).unwrap();
    assert_eq!(
        db.call(SEARCH, filter_text(2, "voice")).unwrap_err().code(),
        "conflict"
    );
    let moved = db.call(SEARCH, filter_text(3, "Voice 1003")).unwrap();
    assert_eq!(moved["ids"][0], "card10036");
    let update = json!({"id":"film","revision":3,"edits":[{"id":"card10036","synopsis":"Flashback"},{"id":"b","status":"draft"}]});
    db.call(EDIT, update).unwrap();
    let read = |db: &mut Store, revision, position| {
        db.call(
            "scriptScene",
            json!({"id":"film","revision":revision,"sceneId":"card10036","position":position}),
        )
        .unwrap()["scene"]
            .clone()
    };
    let mut expected = p["scenes"][10036].clone();
    expected["synopsis"] = json!("Flashback");
    assert_eq!(read(&mut db, 4, 0), expected);
    db.call(
        "restoreScriptRevision",
        json!({"id":"film","revision":4,"fromRevision":2}),
    )
    .unwrap();
    assert_eq!(read(&mut db, 5, 10036), p["scenes"][10036]);
}

#[test]
fn nested_structure_checks_the_entire_batch_and_preserves_choice_and_line_translations() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][0]["notes"] = json!("Lighting cue");
    p["scenes"][0]["blocks"] = json!([
        {"id":"l1","kind":"dialogue","text":"Night-fall. 灯台","speaker":"",
            "meta":{"translations":{"fr":{"status":"final","text":"Le phare"}}}},
        {"id":"l2","kind":"action","text":"one","speaker":""},
        {"id":"l3","kind":"action","text":"two","speaker":""},
        {"id":"l4","kind":"dialogue","text":"three four\u{feff}five\u{85}six","speaker":""}
    ]);
    p["scenes"][0]["choices"] = json!([{"id":"stay","target":"b","label":"Stay","condition":"","effect":"",
        "translations":{"fr":{"text":"Rester","status":"final"}}}]);
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let cards = db.call(BOARD, board(1)).unwrap();
    assert!(!cards.to_string().contains("Lighting cue"));
    let mut request = board(1);
    request["structure"] = json!(true);
    let structure = db.call(BOARD, request).unwrap();
    let row = &structure["rows"][0];
    assert_eq!(row["scene"]["notes"], "Lighting cue");
    assert_eq!(row["scene"]["blocks"].as_array().unwrap().len(), 3);
    assert_eq!(row["stats"]["words"], 7);
    assert_eq!(row["stats"]["lines"], 2);
    let mut tree = p["outline"].clone();
    tree[0]["children"][1]["children"] = json!([leaf("b"), leaf("e")]);
    tree[0]["children"][1]["title"] = json!("Signals");
    let change = json!({"id":"film","revision":1,"outline":tree,"startSceneId":"e",
        "edits":[{"id":"e","newLineId":"e1","title":"Return"},{"id":"a","synopsis":"Beacon"}],
        "notes":[{"id":"a","before":"Lighting cue","after":""},{"id":"e","before":"","after":"Dusk"}],
        "continuations":[{"source":"b","id":"continue","target":"e"}]});
    for (field, val) in [
        ("/startSceneId", json!("missing")),
        ("/notes/0/before", json!("stale")),
        ("/notes/1/id", json!("a")),
        ("/continuations/0/source", json!("a")),
        ("/continuations/0/source", json!("e")),
        ("/continuations/0/target", json!("d")),
        ("/continuations/0/id", json!("stay")),
    ] {
        let mut bad = change.clone();
        *bad.pointer_mut(field).unwrap() = val;
        assert!(db.call(EDIT, bad).is_err(), "{field}");
    }
    for key in ["notes", "startSceneId", "continuations"] {
        let mut trial = apply(1, order());
        trial[key] = change[key].clone();
        assert!(db.call(EDIT, trial).is_err(), "{key}");
    }
    assert_eq!(db.call(EDIT, change).unwrap()["revision"], 2);
    let saved = db
        .call("compactScript", json!({"id":"film","revision":2}))
        .unwrap();
    assert_eq!(saved["startSceneId"], "e");
    assert_eq!(saved["outline"], tree);
    let scenes = &saved["scenes"];
    assert_eq!(scenes[0]["blocks"], p["scenes"][0]["blocks"]);
    assert_eq!(scenes[0]["choices"], p["scenes"][0]["choices"]);
    assert_eq!(scenes[0]["notes"], "");
    assert_eq!(scenes[1]["choices"][0]["target"], "e");
    assert_eq!(scenes[1]["choices"][0]["id"], "continue");
    assert_eq!(scenes[2]["notes"], "Dusk");
    assert_eq!(scenes[2]["section"], "Signals");
}

const SEARCH: &str = "scriptStructureSearch";
fn filter_text(revision: i64, query: &str) -> Value {
    json!({"id":"film","revision":revision,"query":query,"on":"Enabled","off":"Disabled"})
}

#[test]
fn structure_filter_searches_saved_fields_without_exposing_matching_passages() {
    let mut p = project();
    let mut db = Store::open(":memory:").unwrap();
    p["scenes"][0]["blocks"] = json!([
        {"id":"start","kind":"action","speaker":"","text":"Regular sentence."},
        {"id":"direction","kind":"action","speaker":"","text":"Stage left."},
        {"id":"second","kind":"transition","speaker":"","text":"CUT TO:"},
        {"id":"late-cue","kind":"dialogue","speaker":"","text":"The ΩΣ sign at Café Aurora. 灯台",
        "meta":{"tags":"Unit 92","assignee":"River West","direction":"Very quietly.","translations":{"fr":{"status":"draft","text":"Translated secret"}}}}
    ]);
    p["scenes"][0]["notes"] = json!("Local-only header");
    p["scenes"][1]["productionNumber"] = json!("17");
    p["scenes"][1]["omitted"] = json!(true);
    p["scenes"][1]["blocks"] =
        json!([{"id":"omitted","kind":"action","speaker":"","text":"Last light at the quay."}]);
    p["world"] = json!({
        "templates":[{"id":"item","name":"Possession","color":"#11AAee","fields":[
            {"id":"year","name":"Vintage","kind":"number"},
            {"id":"owner","name":"Owned","kind":"switch"},
            {"id":"place","name":"Origin","kind":"list","options":[{"id":"unknown-id","name":"Unset"},{"id":"coast-id","name":"Coastline"}]}
        ]}],
        "entries":[{"id":"compass","name":"Compass","templateId":"item","aliases":"Needle","description":"An heirloom","tags":"found",
          "status":"draft","values":{"place":"coast-id","year":1862,"owner":false},
          "links":[{"kind":"scene","target":"c","label":"appears here"}],"assetIds":[]}]
    });
    p["events"] = json!([{"id":"crossing","title":"Lantern festival","description":"Line of boats","color":"#11AAee","status":"draft",
        "start":12,"duration":2,"sceneId":"d","characterIds":[],"storylineIds":[],"branch":"River West","after":[]}]);
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let matches = |db: &mut Store, q: &str| db.call(SEARCH, filter_text(1, q)).unwrap();
    for q in [
        "CAFE\u{301}",
        "ως",
        "ΩΣ",
        "灯台",
        "LATE-CUE",
        "unit 92",
        "very QUIETLY",
    ] {
        assert_eq!(
            matches(&mut db, q),
            json!({"id":"film","revision":1,"total":4,"ids":["a"]}),
            "{q}"
        );
    }
    assert_eq!(matches(&mut db, "quay")["ids"], json!(["b"]));
    assert_eq!(matches(&mut db, "river west")["ids"], json!(["a", "d"]));
    for q in [
        "needle",
        "possessION",
        "coastline",
        "disabled",
        "owned",
        "1862",
        "appears here",
        "heirloom",
    ] {
        assert_eq!(matches(&mut db, q)["ids"], json!(["c"]), "{q}");
    }
    for q in ["festival", "boats"] {
        assert_eq!(matches(&mut db, q)["ids"], json!(["d"]));
    }
    // Local headers come from the current draft. Do not mix in their old values.
    for q in [
        "Local-only header",
        "coast-id",
        "Unset",
        "Translated secret",
    ] {
        assert_eq!(matches(&mut db, q)["ids"], json!([]), "{q}");
    }
    for invalid in [
        filter_text(1, ""),
        filter_text(2, "quay"),
        json!({"id":"film","revision":1,"query":"a","on":"Yes","off":"No","extra":true}),
    ] {
        assert!(db.call(SEARCH, invalid).is_err());
    }
}

const STORY: &str = "saveScriptStoryline";

#[test]
fn storyline_receipts_replay_generated_ids_but_never_claim_a_later_revision() {
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":project()}))
        .unwrap();
    let mut write = |rev: i64, story: Value, change: Value| {
        let request = json!({"id":"film","revision":rev,"storylineId":story,
            "requestId":uuid::Uuid::new_v4().to_string(),"change":change});
        let receipt = db.call(STORY, request.clone()).unwrap();
        assert_eq!(db.call(STORY, request.clone()).unwrap(), receipt);
        assert_eq!(receipt["revision"], rev + 1);
        let mut collision = request.clone();
        collision["change"]["title"] = json!("Rewritten");
        assert_eq!(db.call(STORY, collision).unwrap_err().code(), "conflict");
        (request, receipt)
    };
    let (old, created) = write(
        1,
        Value::Null,
        json!({"kind":"storyline","title":"Flight","summary":"","color":"#33BB55","status":"draft"}),
    );
    let story = &created["storylineId"];
    let (_, pasted) = write(
        2,
        story.clone(),
        json!({"kind":"outline","cards":[{"title":"Arrival","description":""},{"title":"Arrival","description":""}]}),
    );
    let (_, inserted) = write(
        3,
        story.clone(),
        json!({"kind":"beat","title":"Arrival","description":"First","status":"draft","index":0}),
    );
    assert_ne!(pasted["beatId"], inserted["beatId"]);
    let (_, last) = write(
        4,
        story.clone(),
        json!({"kind":"beat","title":"Arrival","description":"Last","status":"draft"}),
    );
    let (_, moved) = write(
        5,
        story.clone(),
        json!({"kind":"moveBeat","beatId":last["beatId"],"index":1}),
    );
    assert_eq!(last["beatId"], moved["beatId"]);
    write(
        6,
        story.clone(),
        json!({"kind":"beat","beatId":last["beatId"],"title":"Return","description":"Last","status":"final"}),
    );
    write(
        7,
        story.clone(),
        json!({"kind":"removeBeat","beatId":inserted["beatId"]}),
    );
    let (_, empty) = write(
        8,
        Value::Null,
        json!({"kind":"storyline","title":"Empty","summary":"","color":"#33BB55","status":"draft"}),
    );
    let (_, removed) = write(
        9,
        empty["storylineId"].clone(),
        json!({"kind":"removeStoryline"}),
    );
    assert!(removed["storylineId"].is_null());
    assert_eq!(db.call(STORY, old).unwrap_err().code(), "conflict");
    let view = db
        .call(
            "scriptStorylines",
            json!({"id":"film","revision":10,"sceneId":"a"}),
        )
        .unwrap();
    assert_eq!(view["matches"], 3);
    assert_eq!(view["beats"][0]["beat"]["id"], last["beatId"]);
    assert_eq!(view["beats"][1]["beat"]["id"], pasted["beatId"]);
    for (beat, index) in [(last["beatId"].clone(), 3), (json!("missing"), 0)] {
        assert!(
            db.call(
                STORY,
                json!({"id":"film","revision":10,"storylineId":story,
            "change":{"kind":"moveBeat","beatId":beat,"index":index}})
            )
            .is_err()
        );
    }
}

#[test]
fn shared_anchored_beats_move_independently_of_reserved_cards_and_replay_order() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][0]["choices"] =
        json!([{"id":"exit","label":"Ship out","target":"b","condition":"","effect":""}]);
    p["scenes"][1]["blocks"] =
        json!([{"id":"sail","kind":"action","speaker":"","text":"Leave harbour."}]);
    p["storylines"] = json!([
        {"id":"route","title":"Route","summary":"","color":"#33BB55","status":"draft","beats":[
         {"id":"start","title":"Start","description":"","sceneId":"a","anchor":{"kind":"choice","id":"exit"},"status":"final"},
         {"id":"depart","title":"Depart","description":"","sceneId":"b","anchor":{"kind":"line","id":"sail"},"status":"draft"}]},
        {"id":"night","title":"Night","summary":"","color":"#6677AA","status":"draft","beats":[
         {"id":"second","title":"Second","description":"","sceneId":"b","status":"draft"}]}]);
    db.call("createPagedScript", json!({"project":p})).unwrap();
    db.enable_project_access().unwrap();
    let users = accounts();
    let [admin, writer, second, _, reader] = &users;
    db.managed_call(
        admin,
        &users,
        "updateProjectAccess",
        json!({"id":"film","version":0,"owner":"writer","members":[
        {"username":"second","access":"editor"},{"username":"reader","access":"reviewer"}]}),
    )
    .unwrap();
    db.managed_call(
        writer,
        &users,
        "updateSceneReservation",
        json!({"id":"film","sceneId":"a","edit":{"kind":"reserve","revision":1}}),
    )
    .unwrap();
    let step = json!({"id":"film","revision":1,"storylineId":"route","requestId":uuid::Uuid::new_v4().to_string(),
        "change":{"kind":"moveBeat","beatId":"depart","index":0}});
    let receipt = db
        .managed_call(second, &users, STORY, step.clone())
        .unwrap();
    assert_eq!(
        db.managed_call(second, &users, STORY, step.clone())
            .unwrap(),
        receipt
    );
    assert_eq!(
        db.managed_call(reader, &users, STORY, step.clone())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    assert_eq!(
        db.managed_call(writer, &users, STORY, step)
            .unwrap_err()
            .code(),
        "conflict"
    );
    assert_eq!(
        db.managed_call(second, &users, EDIT, apply(2, order()))
            .unwrap_err()
            .code(),
        "sceneReserved"
    );
    let read = |rev, story: &str, view: &str| json!({"id":"film","sceneId":"b","revision":rev,"storylineId":story,"view":view});
    for (story, view, first) in [
        ("route", "beats", "depart"),
        ("route", "script", "start"),
        ("night", "beats", "second"),
    ] {
        let rows = db
            .managed_call(second, &users, "scriptStorylines", read(2, story, view))
            .unwrap();
        assert_eq!(rows["beats"][0]["beat"]["id"], first);
    }
    let undone = db
        .managed_call(
            second,
            &users,
            "restoreScriptRevision",
            json!({"id":"film","revision":2,"fromRevision":1}),
        )
        .unwrap();
    assert_eq!(undone["revision"], 3);
    let restored = db
        .managed_call(
            second,
            &users,
            "scriptStorylines",
            read(3, "route", "beats"),
        )
        .unwrap();
    assert_eq!(restored["beats"][0]["beat"]["anchor"]["id"], "exit");
    assert_eq!(restored["beats"][1]["beat"]["anchor"]["id"], "sail");
}
