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
