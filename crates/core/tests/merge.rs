use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

fn scene(id: &str) -> Value {
    json!({"id":id,"title":id,"heading":"","notes":"","synopsis":"","status":"draft","blocks":[],"choices":[]})
}

fn line(id: &str) -> Value {
    json!({"id":id,"text":id,"speaker":"a","kind":"dialogue"})
}

fn base() -> Value {
    let mut first = scene("s");
    first["blocks"] = json!([line("hello"), line("name"), line("last")]);
    first["choices"] =
        json!([{"id":"go","label":"Stay","target":"end","condition":"","effect":""}]);
    json!({"id":"p","title":"Rain","revision":0,"updatedAt":0,"scenes":[first,scene("end")],
    "characters":[
        {"id":"a","name":"Ari","color":"#fefefe","description":""},
        {"id":"b","name":"Bo","color":"#acdefa","description":""}
    ]})
}

fn setup(original: Value, mut local: Value, mut latest: Value) -> (Store, Value) {
    let mut store = Store::open(":memory:").unwrap();
    let first = call(&mut store, "save", json!({"project":original}));
    local["revision"] = first["revision"].clone();
    local["updatedAt"] = json!(123);
    latest["revision"] = first["revision"].clone();
    let head = call(&mut store, "save", json!({"project":latest}));
    assert_eq!(head["revision"], 2);
    (store, json!({"project":local,"latestRevision":2}))
}

fn call(store: &mut Store, action: &str, payload: Value) -> Value {
    store
        .call(action, payload)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn reject(store: &mut Store, action: &str, payload: Value, code: &str) {
    assert_eq!(store.call(action, payload).unwrap_err().code(), code);
}

fn preview(store: &mut Store, payload: &Value) -> Value {
    let value = call(store, "mergePreview", payload.clone());
    assert_eq!(value["revision"], 2);
    assert!(value["problem"].is_null(), "{value}");
    value
}

fn decide(payload: &Value, review: &Value, side: &str) -> Value {
    let mut req = payload.clone();
    req["resolutions"] = Value::Array(
        review["conflicts"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| json!({"id":c["id"],"side":side}))
            .collect(),
    );
    req
}

fn no_conflict(original: Value, local: Value, latest: Value) -> Value {
    let (mut store, payload) = setup(original, local, latest);
    let review = preview(&mut store, &payload);
    assert_eq!(review["conflicts"], json!([]));
    let project = call(&mut store, "mergeApply", payload);
    let mut proposed = review["result"].clone();
    proposed["revision"] = project["revision"].clone();
    proposed["updatedAt"] = project["updatedAt"].clone();
    assert_eq!(proposed, project);
    project
}

fn ids(value: &Value) -> Vec<&str> {
    value
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["id"].as_str().unwrap())
        .collect()
}

#[test]
fn competing_text_and_emphasis_are_one_choice_regardless_of_offsets() {
    let mut original = base();
    original["scenes"][0]["blocks"][0]["emphasis"] = json!([{"start":0,"end":5,"bold":true}]);
    let mut local = original.clone();
    let mut latest = original.clone();
    let italic = json!([{"start":2,"end":5,"italic":true}]);
    local["scenes"][0]["blocks"][0]["emphasis"] = italic.clone();
    latest["scenes"][0]["blocks"][0]["text"] = json!("🌊");
    latest["scenes"][0]["blocks"][0]["emphasis"] = json!([]);
    latest["scenes"][0]["blocks"][0]["meta"] = json!({"assignee":"Rowan"});
    let (mut store, payload) = setup(original, local, latest);
    let review = preview(&mut store, &payload);
    let conflicts = review["conflicts"].as_array().unwrap();
    assert_eq!(conflicts.len(), 1);
    assert_eq!(
        conflicts[0]["path"],
        json!(["scenes", "s", "blocks", "hello", "text"])
    );
    assert_eq!(
        conflicts[0]["local"],
        json!({"text":"hello","emphasis":italic})
    );
    assert_eq!(conflicts[0]["latest"], json!({"text":"🌊"}));
    assert_eq!(conflicts[0]["editable"], true);
    let theirs = preview(&mut store, &decide(&payload, &review, "latest"));
    let line = &theirs["result"]["scenes"][0]["blocks"][0];
    assert_eq!(line["text"], "🌊");
    assert!(line.get("emphasis").is_none());
    let mut custom = decide(&payload, &review, "custom");
    custom["resolutions"][0]["text"] = json!("Again");
    let manual = preview(&mut store, &custom);
    assert!(
        manual["result"]["scenes"][0]["blocks"][0]
            .get("emphasis")
            .is_none()
    );
    let mine = call(&mut store, "mergeApply", decide(&payload, &review, "local"));
    let line = &mine["scenes"][0]["blocks"][0];
    assert_eq!(line["text"], "hello");
    assert_eq!(line["emphasis"], italic);
    assert_eq!(line["meta"]["assignee"], "Rowan");
}

#[test]
fn merged_formatting_does_not_change_approvals_and_custom_text_keeps_agreed_spans() {
    let mut original = base();
    original["scenes"][0]["blocks"][0]["meta"] = json!({"voice":"recorded","status":"final",
        "translations":{"de":{"text":"Hallo","status":"final"}}});
    let mut local = original.clone();
    let mut latest = original.clone();
    let spans = json!([{"start":0,"end":5,"underline":true}]);
    local["scenes"][0]["blocks"][0]["emphasis"] = spans.clone();
    latest["scenes"][0]["blocks"][0]["meta"]["assignee"] = json!("Arden");
    let result = no_conflict(original.clone(), local.clone(), latest.clone());
    let line = &result["scenes"][0]["blocks"][0];
    assert_eq!(line["meta"], latest["scenes"][0]["blocks"][0]["meta"]);
    assert_eq!(line["emphasis"], spans);

    local["scenes"][0]["blocks"][0]["text"] = json!("hello?");
    latest["scenes"][0]["blocks"][0]["text"] = json!("hello!");
    latest["scenes"][0]["blocks"][0]["emphasis"] = spans.clone();
    let (mut store, payload) = setup(original, local, latest);
    let review = preview(&mut store, &payload);
    let mut custom = decide(&payload, &review, "custom");
    custom["resolutions"][0]["text"] = json!("hello…");
    let result = call(&mut store, "mergeApply", custom);
    let line = &result["scenes"][0]["blocks"][0];
    assert_eq!(line["text"], "hello…");
    assert_eq!(line["emphasis"], spans);
    assert_eq!(line["meta"]["voice"], "pickup");
}

#[test]
fn independent_edits_and_locale_aliases_combine_at_the_leaf() {
    let mut original = base();
    original["scenes"][0]["blocks"][0]["meta"] =
        json!({"translations":{"pt-BR":{"text":"Base","status":"draft"}}});
    let mut local = original.clone();
    let mut latest = original.clone();
    local["title"] = json!("Rainfall");
    local["scenes"][0]["blocks"][0]["text"] = json!("Sunny.");
    local["scenes"][0]["blocks"][0]["meta"]["translations"] =
        json!({"PT-BR":{"text":"Sol.","status":"draft"}});
    local["characters"][0]["profile"] = json!({"goals":"Travel"});
    latest["characters"][0]["profile"] = json!({"age":"35"});
    latest["scenes"][0]["blocks"][0]["meta"]["assignee"] = json!("Director");
    latest["scenes"][0]["blocks"][0]["meta"]["translations"]["pt-BR"]["status"] = json!("review");
    let result = no_conflict(original, local, latest);
    assert_eq!(result["revision"], 3);
    assert_eq!(result["title"], "Rainfall");
    assert_eq!(
        result["characters"][0]["profile"],
        json!({"age":"35","goals":"Travel"})
    );
    let line = &result["scenes"][0]["blocks"][0];
    assert_eq!(line["text"], "Sunny.");
    assert_eq!(line["meta"]["assignee"], "Director");
    assert_eq!(
        line["meta"]["translations"],
        json!({"pt-BR":{"text":"Sol.","status":"review"}})
    );
}

#[test]
fn custom_text_preserves_independent_assignment_and_rejects_unknown_decisions() {
    let mut local = base();
    let mut latest = base();
    local["scenes"][0]["blocks"][0]["text"] = json!("A");
    latest["scenes"][0]["blocks"][0]["text"] = json!("B");
    latest["scenes"][0]["blocks"][0]["meta"] = json!({"assignee":"Reese"});
    let (mut store, payload) = setup(base(), local, latest);
    let review = preview(&mut store, &payload);
    assert_eq!(review["conflicts"].as_array().unwrap().len(), 1);
    let item = &review["conflicts"][0];
    assert_eq!(
        item["path"],
        json!(["scenes", "s", "blocks", "hello", "text"])
    );
    assert_eq!(item["kind"], "value");
    assert_eq!(item["base"], "hello");
    assert_eq!(item["local"], "A");
    assert_eq!(item["latest"], "B");
    assert_eq!(item["editable"], true);
    assert_eq!(review["result"]["scenes"][0]["blocks"][0]["text"], "B");
    reject(&mut store, "mergeApply", payload.clone(), "invalid");
    let mut req = payload.clone();
    let custom = json!({"id":item["id"],"side":"custom","text":"Combined\nwords"});
    for invalid in [
        json!([custom, custom]),
        json!([{"id":"unknown","side":"latest"}]),
        json!([{"id":item["id"],"side":"custom"}]),
        json!([{"id":item["id"],"side":"latest","text":"forged"}]),
    ] {
        req["resolutions"] = invalid;
        reject(&mut store, "mergeApply", req.clone(), "invalid");
    }
    req["resolutions"] = json!([custom]);
    assert_eq!(preview(&mut store, &req)["conflicts"], review["conflicts"]);
    assert_eq!(
        call(&mut store, "history", json!({"id":"p"}))
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let merged = call(&mut store, "mergeApply", req.clone());
    let line = &merged["scenes"][0]["blocks"][0];
    assert_eq!(line["text"], "Combined\nwords");
    assert_eq!(line["meta"]["assignee"], "Reese");
    assert_eq!(merged["revision"], 3);
    reject(&mut store, "mergeApply", req, "conflict");
}

#[test]
fn split_follows_global_block_and_choice_ids_even_in_a_nested_outline() {
    let mut original = base();
    original["outline"] = json!([{"type":"group","id":"one","title":"Chapter","kind":"chapter","summary":"",
        "children":[{"type":"scene","id":"s"},{"type":"scene","id":"end"}]}]);
    original["startSceneId"] = json!("s");
    let mut split = original.clone();
    let mut edited = original.clone();
    let mut next = scene("second");
    next["blocks"] = Value::Array(
        split["scenes"][0]["blocks"]
            .as_array_mut()
            .unwrap()
            .split_off(1),
    );
    next["choices"] = split["scenes"][0]["choices"].take();
    split["scenes"][0]["choices"] =
        json!([{"id":"continue","label":"","condition":"","effect":"","target":"second"}]);
    split["scenes"].as_array_mut().unwrap().insert(1, next);
    split["outline"][0]["children"]
        .as_array_mut()
        .unwrap()
        .insert(1, json!({"type":"scene","id":"second"}));
    edited["scenes"][0]["blocks"][2]["text"] = json!("New tail");
    edited["scenes"][0]["choices"][0]["label"] = json!("Depart");
    edited["outline"][0]["title"] = json!("Opening");
    edited["startSceneId"] = json!("end");
    for (a, b) in [(&split, &edited), (&edited, &split)] {
        let result = no_conflict(original.clone(), a.clone(), b.clone());
        assert_eq!(ids(&result["scenes"]), ["s", "second", "end"]);
        assert_eq!(result["outline"][0]["title"], "Opening");
        assert_eq!(result["startSceneId"], "end");
        assert_eq!(result["scenes"][1]["blocks"][1]["text"], "New tail");
        assert_eq!(result["scenes"][1]["choices"][0]["label"], "Depart");
        assert_eq!(result["scenes"][0]["choices"][0]["target"], "second");
    }
}

#[test]
fn concurrent_moves_choose_the_scene_independently_of_words() {
    let mut original = base();
    original["scenes"]
        .as_array_mut()
        .unwrap()
        .push(scene("alt"));
    let mut local = original.clone();
    let mut latest = original.clone();
    for (doc, i) in [(&mut local, 1), (&mut latest, 2)] {
        let moved = doc["scenes"][0]["blocks"].as_array_mut().unwrap().remove(0);
        doc["scenes"][i]["blocks"] = json!([moved]);
    }
    latest["scenes"][2]["blocks"][0]["text"] = json!("Rewrite");
    let (mut store, payload) = setup(original, local, latest);
    let review = preview(&mut store, &payload);
    assert_eq!(
        review["conflicts"][0]["path"],
        json!(["scenes", "s", "blocks", "hello", "$scene"])
    );
    assert_eq!(review["conflicts"][0]["editable"], false);
    let result = call(&mut store, "mergeApply", decide(&payload, &review, "local"));
    assert_eq!(result["scenes"][1]["blocks"][0]["text"], "Rewrite");
    assert_eq!(result["scenes"][2]["blocks"], json!([]));
}

#[test]
fn same_gap_insertion_choice_preserves_both_scenes_and_disjoint_insertions_need_no_decision() {
    let mut local = base();
    local["scenes"]
        .as_array_mut()
        .unwrap()
        .insert(1, scene("new"));
    let mut latest = base();
    latest["scenes"]
        .as_array_mut()
        .unwrap()
        .insert(1, scene("extra"));
    let (mut store, payload) = setup(base(), local.clone(), latest);
    let review = preview(&mut store, &payload);
    assert_eq!(review["conflicts"][0]["kind"], "order");
    assert_eq!(review["conflicts"][0]["path"], json!(["scenes", "$order"]));
    assert_eq!(review["conflicts"][0]["base"], json!(["s", "end"]));
    assert_eq!(
        ids(&review["result"]["scenes"]),
        ["s", "extra", "new", "end"]
    );
    let result = call(&mut store, "mergeApply", decide(&payload, &review, "local"));
    assert_eq!(ids(&result["scenes"]), ["s", "new", "extra", "end"]);
    let mut latest = base();
    latest["scenes"]
        .as_array_mut()
        .unwrap()
        .push(scene("outside"));
    let result = no_conflict(base(), local, latest);
    assert_eq!(ids(&result["scenes"]), ["s", "new", "end", "outside"]);
}

#[test]
fn delete_edit_both_added_and_pure_reorder_conflicts_require_explicit_membership() {
    let mut local = base();
    local["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .remove(0);
    let mut latest = base();
    latest["scenes"][0]["blocks"][0]["text"] = json!("");
    local["characters"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"c","name":"A","description":"","color":"#000000"}));
    latest["characters"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"c","name":"B","description":"","color":"#000000"}));
    let (mut store, payload) = setup(base(), local.clone(), latest);
    let review = preview(&mut store, &payload);
    assert_eq!(review["conflicts"].as_array().unwrap().len(), 2);
    assert_eq!(review["conflicts"][0]["kind"], "delete");
    assert!(review["conflicts"][0]["local"].is_null());
    assert_eq!(review["conflicts"][0]["latest"]["text"], "");
    assert_eq!(review["conflicts"][1]["kind"], "add");
    let result = call(&mut store, "mergeApply", decide(&payload, &review, "local"));
    assert_eq!(ids(&result["scenes"][0]["blocks"]), ["name", "last"]);
    assert_eq!(result["characters"][2]["name"], "A");
    let mut latest = base();
    latest["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .swap(0, 1);
    let (mut store, payload) = setup(base(), local, latest);
    let review = preview(&mut store, &payload);
    assert_eq!(review["conflicts"][0]["kind"], "delete");
    assert_eq!(
        ids(&review["result"]["scenes"][0]["blocks"]),
        ["name", "hello", "last"]
    );
}

#[test]
fn deleted_speaker_and_new_reference_are_reviewed_together() {
    let mut local = base();
    local["characters"].as_array_mut().unwrap().pop();
    let mut latest = base();
    latest["scenes"][0]["blocks"][1]["speaker"] = json!("b");
    latest["scenes"][0]["blocks"][1]["text"] = json!("Hello, Bo");
    latest["scenes"][0]["blocks"][2]["meta"] = json!({"listener":"b","tags":"Morning"});
    let (mut store, payload) = setup(base(), local, latest);
    let review = preview(&mut store, &payload);
    assert_eq!(review["conflicts"][0]["kind"], "dependency");
    assert_eq!(
        review["conflicts"][0]["path"],
        json!(["characters", "b", "$references"])
    );
    assert_eq!(review["result"]["scenes"][0]["blocks"][1]["speaker"], "b");
    let result = call(&mut store, "mergeApply", decide(&payload, &review, "local"));
    assert_eq!(ids(&result["characters"]), ["a"]);
    let blocks = &result["scenes"][0]["blocks"];
    assert_eq!(blocks[1]["speaker"], "a");
    assert_eq!(blocks[1]["text"], "Hello, Bo");
    assert_eq!(blocks[2]["meta"], json!({"tags":"Morning"}));
}

#[test]
fn deletion_of_scene_conflicts_with_child_edits_and_preserves_unchanged_siblings() {
    let mut local = base();
    local["scenes"].as_array_mut().unwrap().remove(0);
    let mut latest = base();
    latest["scenes"][0]["blocks"][1]["text"] = json!("Keep the scene");
    let (mut store, payload) = setup(base(), local, latest.clone());
    let review = preview(&mut store, &payload);
    assert_eq!(
        review["conflicts"][0]["path"],
        json!(["scenes", "s", "$references"])
    );
    assert_eq!(review["result"]["scenes"], latest["scenes"]);
    let result = call(&mut store, "mergeApply", decide(&payload, &review, "local"));
    assert_eq!(ids(&result["scenes"]), ["end"]);
}

#[test]
fn redirect_to_a_deleted_destination_keeps_the_label_and_a_valid_target() {
    let mut original = base();
    original["scenes"]
        .as_array_mut()
        .unwrap()
        .push(scene("alt"));
    let mut local = base();
    local["title"] = json!("Retitled");
    let mut latest = original.clone();
    latest["scenes"][0]["choices"][0]["target"] = json!("alt");
    latest["scenes"][0]["choices"][0]["label"] = json!("Alternative");
    let (mut store, payload) = setup(original, local, latest);
    let review = preview(&mut store, &payload);
    assert_eq!(review["conflicts"][0]["kind"], "dependency");
    assert_eq!(review["result"]["scenes"][0]["choices"][0]["target"], "alt");
    let result = call(&mut store, "mergeApply", decide(&payload, &review, "local"));
    assert_eq!(result["scenes"][0]["choices"][0]["target"], "end");
    assert_eq!(result["scenes"][0]["choices"][0]["label"], "Alternative");
}

fn choices() -> Value {
    let mut project = base();
    project["variables"] = json!([{"id":"v","name":"Exit","description":"","kind":"enum","options":["Train","Ferry"],"initial":0}]);
    project["scenes"][0]["choices"][0]["logic"] =
        json!({"mode":"all","tests":[{"variable":"v","op":"eq","value":0}],"effects":[]});
    project
}

#[test]
fn concurrent_rule_changes_cannot_silently_change_the_meaning_of_an_enum_index() {
    let mut domain = choices();
    domain["variables"][0]["options"] = json!(["Ferry", "Train"]);
    domain["scenes"][0]["choices"][0]["label"] = json!("Choose a route");
    let mut rule = choices();
    rule["variables"][0]["description"] = json!("Transport");
    rule["scenes"][0]["choices"][0]["logic"]["tests"][0]["value"] = json!(1);
    for (a, b) in [(&domain, &rule), (&rule, &domain)] {
        let (mut store, payload) = setup(choices(), a.clone(), b.clone());
        let review = preview(&mut store, &payload);
        assert_eq!(review["conflicts"].as_array().unwrap().len(), 1);
        assert_eq!(
            review["conflicts"][0]["path"],
            json!(["variables", "v", "$logic"])
        );
        reject(&mut store, "mergeApply", payload.clone(), "invalid");
        let result = call(&mut store, "mergeApply", decide(&payload, &review, "local"));
        assert_eq!(
            result["variables"][0]["options"],
            a["variables"][0]["options"]
        );
        assert_eq!(result["variables"][0]["description"], "Transport");
        let merged = &result["scenes"][0]["choices"][0];
        assert_eq!(merged["logic"], a["scenes"][0]["choices"][0]["logic"]);
        assert_eq!(merged["label"], "Choose a route");
    }
}

#[test]
fn duplicate_names_and_invalid_structural_mixtures_are_surfaced_without_writing() {
    let mut a = base();
    let mut b = base();
    for (p, id) in [(&mut a, "one"), (&mut b, "two")] {
        p["variables"] =
            json!([{"id":id,"name":"Collision","description":"","kind":"switch","initial":0}]);
    }
    let (mut store, payload) = setup(base(), a, b);
    let report = call(&mut store, "mergePreview", payload.clone());
    assert_eq!(report["problem"], "Duplicate variable name");
    assert_eq!(report["result"], Value::Null);
    reject(&mut store, "mergeApply", payload, "invalid");
    assert_eq!(call(&mut store, "get", json!({"id":"p"}))["revision"], 2);
    let group = |id: &str, children: Value| json!({"id":id,"type":"group","title":id,"summary":"","kind":"chapter","children":children});
    let mut original = base();
    let leaves = json!([{"type":"scene","id":"s"},{"type":"scene","id":"end"}]);
    let x = group("x", json!([]));
    let y = group("y", json!([]));
    original["outline"] = json!([x, y, group("safe", leaves.clone())]);
    let mut a = original.clone();
    let mut b = original.clone();
    a["outline"] = json!([group("x", json!([y])), group("safe", leaves.clone())]);
    b["outline"] = json!([group("y", json!([x])), group("safe", leaves)]);
    let (mut store, payload) = setup(original, a, b);
    let report = call(&mut store, "mergePreview", payload.clone());
    assert!(report["problem"].as_str().unwrap().contains("cycle"));
    assert!(report["result"].is_null());
    reject(&mut store, "mergeApply", payload, "invalid");
}

#[test]
fn preview_requires_an_active_saved_base_and_apply_checks_the_exact_head() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("shared.db");
    let mut a = Store::open(&db).unwrap();
    let mut b = Store::open(&db).unwrap();
    reject(&mut a, "mergePreview", json!({"project":base()}), "invalid");
    let mut latest = call(&mut a, "save", json!({"project":base()}));
    let mut local = latest.clone();
    local["title"] = json!("Unsaved");
    let mut payload = json!({"project":local});
    reject(&mut a, "mergePreview", payload.clone(), "invalid");
    latest["scenes"][0]["title"] = json!("First change");
    let mut head = call(&mut b, "save", json!({"project":latest}));
    let review = preview(&mut a, &payload);
    assert_eq!(review["result"]["title"], "Unsaved");
    reject(&mut a, "mergeApply", payload.clone(), "invalid");
    payload["latestRevision"] = json!(2);
    head["scenes"][0]["notes"] = json!("Second change");
    let after = call(&mut b, "save", json!({"project":head}));
    for action in ["mergePreview", "mergeApply"] {
        reject(&mut a, action, payload.clone(), "conflict");
    }
    assert_eq!(call(&mut a, "get", json!({"id":"p"})), after);
    call(&mut b, "archive", json!({"id":"p","revision":3}));
    reject(&mut a, "mergePreview", payload.clone(), "not_found");
    reject(&mut a, "mergeApply", payload, "not_found");
}

#[test]
fn reviewer_downgrade_and_revocation_between_preview_and_apply_are_authoritative() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("shared.db");
    let mut a = Store::open(&db).unwrap();
    let mut b = Store::open(&db).unwrap();
    a.enable_project_access().unwrap();
    let accounts: Vec<Account> = [
        ("Admin", Role::Admin),
        ("Author", Role::Editor),
        ("Guest", Role::Reviewer),
    ]
    .into_iter()
    .map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: name.into(),
    })
    .collect();
    let mut latest = a
        .managed_call(&accounts[0], &accounts, "save", json!({"project":base()}))
        .unwrap();
    let mut local = latest.clone();
    local["title"] = json!("Merge");
    latest["scenes"][0]["notes"] = json!("Editorial note");
    a.managed_call(&accounts[0], &accounts, "save", json!({"project":latest}))
        .unwrap();
    let payload = json!({"project":local,"latestRevision":2});
    for (version, level) in [(1, "editor"), (2, "reviewer"), (3, ""), (4, "editor")] {
        let mut members = vec![json!({"username":"Guest","access":"reviewer"})];
        if !level.is_empty() {
            members.push(json!({"username":"Author","access":level}));
        }
        a.managed_call(
            &accounts[0],
            &accounts,
            "updateProjectAccess",
            json!({"id":"p","version":version,"owner":"Admin","members":members}),
        )
        .unwrap();
        let wording = json!({"id":"p", "base":"Wait.", "local":"Wait!", "latest":"Stay."});
        let compare = b.managed_call(&accounts[1], &accounts, "mergeWording", wording.clone());
        if level == "editor" {
            assert_eq!(
                compare.unwrap()["parts"],
                json!([
                    {"base":"Wait","local":"Wait","latest":"Stay"},
                    {"base":".","local":"!","latest":"."}
                ])
            );
        } else {
            assert_eq!(compare.unwrap_err().code(), "forbidden");
        }
        assert_eq!(
            b.managed_call(&accounts[2], &accounts, "mergeWording", wording)
                .unwrap_err()
                .code(),
            "forbidden"
        );
        for action in ["mergePreview", "mergeApply"] {
            assert_eq!(
                b.managed_call(&accounts[2], &accounts, action, payload.clone())
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
            if level != "editor" {
                assert_eq!(
                    b.managed_call(&accounts[1], &accounts, action, payload.clone())
                        .unwrap_err()
                        .code(),
                    "forbidden"
                );
            }
        }
        if level == "editor" {
            let review = b
                .managed_call(&accounts[1], &accounts, "mergePreview", payload.clone())
                .unwrap();
            assert_eq!(review["result"]["title"], "Merge");
        }
    }
    let result = b
        .managed_call(&accounts[1], &accounts, "mergeApply", payload)
        .unwrap();
    assert_eq!(result["title"], "Merge");
    assert_eq!(result["revision"], 3);
    assert_eq!(result["scenes"][0]["notes"], "Editorial note");
}

#[test]
fn keep_renamed_scene_or_reordered_lines_restores_the_entire_outline_branch_in_either_direction() {
    let mut original = base();
    original["outline"] = json!([{"id":"chapter","type":"group","kind":"chapter","title":"Opening","summary":"","children":[{"type":"scene","id":"s"}]},{"type":"scene","id":"end"}]);
    let mut removed = original.clone();
    removed["outline"].as_array_mut().unwrap().remove(0);
    removed["scenes"].as_array_mut().unwrap().remove(0);
    for edit in 0..4 {
        let mut changed = original.clone();
        match edit {
            0 => changed["scenes"][0]["title"] = json!("Renamed"),
            1 => changed["scenes"][0]["blocks"]
                .as_array_mut()
                .unwrap()
                .reverse(),
            2 => changed["scenes"][0]["blocks"][1]["text"] = json!("An edit inside the chapter"),
            _ => changed["outline"][0]["title"] = json!("Renamed chapter"),
        };
        for (local, latest, keep, discard) in [
            (&removed, &changed, "latest", "local"),
            (&changed, &removed, "local", "latest"),
        ] {
            let (mut store, payload) = setup(original.clone(), local.clone(), latest.clone());
            let review = preview(&mut store, &payload);
            assert_eq!(review["conflicts"].as_array().unwrap().len(), 1, "{review}");
            let alternative = preview(&mut store, &decide(&payload, &review, discard));
            assert_eq!(alternative["result"]["scenes"], removed["scenes"]);
            let result = call(&mut store, "mergeApply", decide(&payload, &review, keep));
            assert_eq!(result["outline"], changed["outline"]);
            assert_eq!(result["scenes"], changed["scenes"]);
        }
    }
}

#[test]
fn renamed_actor_restores_existing_speakers_and_preserves_unrelated_cast_and_world_links() {
    let mut original = base();
    original["scenes"][0]["castIds"] = json!(["a"]);
    original["world"] = json!({
        "templates":[{"id":"object","name":"Object","color":"#fedcba","fields":[]}],
        "entries":[{"id":"clock","templateId":"object","name":"Clock","description":"","aliases":"","tags":"",
            "status":"draft","values":{},"links":[{"kind":"character","target":"a","label":"Original"}],"assetIds":[]}]
    });
    let mut removed = original.clone();
    removed["characters"].as_array_mut().unwrap().remove(0);
    removed["scenes"][0]["castIds"] = json!(["b"]);
    for line in removed["scenes"][0]["blocks"].as_array_mut().unwrap() {
        line["speaker"] = json!("");
    }
    removed["world"]["entries"][0]["links"] =
        json!([{"kind":"character","target":"b","label":"New"}]);
    let mut changed = original.clone();
    changed["characters"][0]["name"] = json!("Renamed");
    for (local, latest, keep) in [
        (&removed, &changed, "latest"),
        (&changed, &removed, "local"),
    ] {
        let (mut store, payload) = setup(original.clone(), local.clone(), latest.clone());
        let review = preview(&mut store, &payload);
        let result = call(&mut store, "mergeApply", decide(&payload, &review, keep));
        assert_eq!(
            result["scenes"][0]["blocks"],
            changed["scenes"][0]["blocks"]
        );
        let cast = &result["scenes"][0]["castIds"];
        let links = &result["world"]["entries"][0]["links"];
        for id in ["a", "b"] {
            assert!(cast.as_array().unwrap().contains(&json!(id)));
            assert!(
                links
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|link| link["target"] == id)
            );
        }
    }
}

fn storyline() -> Value {
    let mut original = base();
    original["storylines"] = json!([{"id":"arc","title":"Acts","summary":"","status":"draft","color":"#abcdef",
        "beats":[{"id":"A","title":"A","description":"","status":"draft","sceneId":"s"},
                 {"id":"B","title":"B","description":"","status":"draft"},
                 {"id":"C","title":"C","description":"","status":"draft"}]}]);
    original
}

#[test]
fn deleting_a_reordered_beat_is_not_a_silent_delete() {
    let mut removed = storyline();
    removed["storylines"][0]["beats"]
        .as_array_mut()
        .unwrap()
        .remove(0);
    let mut changed = storyline();
    changed["storylines"][0]["beats"]
        .as_array_mut()
        .unwrap()
        .rotate_left(1);
    for (local, latest, keep) in [
        (&removed, &changed, "latest"),
        (&changed, &removed, "local"),
    ] {
        let (mut store, payload) = setup(storyline(), local.clone(), latest.clone());
        let review = preview(&mut store, &payload);
        assert_eq!(review["conflicts"][0]["kind"], "delete");
        assert_eq!(
            review["conflicts"][0]["path"],
            json!(["storylines", "arc", "beats", "A"])
        );
        let result = call(&mut store, "mergeApply", decide(&payload, &review, keep));
        assert_eq!(result["storylines"], changed["storylines"]);
    }
}

#[test]
fn scene_reference_decisions_only_touch_the_matching_beat_and_keep_other_changes() {
    let mut removed = storyline();
    removed["scenes"].as_array_mut().unwrap().remove(0);
    removed["storylines"][0]["beats"][0]
        .as_object_mut()
        .unwrap()
        .remove("sceneId");
    removed["storylines"][0]["beats"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"X","title":"X","description":"","status":"draft"}));
    let mut changed = storyline();
    changed["storylines"][0]["beats"][1]["title"] = json!("Renamed B");
    let merged = no_conflict(storyline(), removed.clone(), changed.clone());
    assert_eq!(ids(&merged["storylines"][0]["beats"]), ["A", "B", "C", "X"]);
    assert_eq!(merged["storylines"][0]["beats"][1]["title"], "Renamed B");
    changed["scenes"][0]["title"] = json!("Keep me");
    changed["storylines"][0]["beats"][0]["description"] = json!("Independent");
    for side in ["latest", "local"] {
        let (mut store, payload) = setup(storyline(), removed.clone(), changed.clone());
        let review = preview(&mut store, &payload);
        let result = call(&mut store, "mergeApply", decide(&payload, &review, side));
        let beats = &result["storylines"][0]["beats"];
        assert_eq!(ids(beats), ["A", "B", "C", "X"]);
        assert_eq!(beats[0]["description"], "Independent");
        assert_eq!(beats[1]["title"], "Renamed B");
        assert_eq!(beats[0]["sceneId"].is_string(), side == "latest");
    }
}

#[test]
fn media_is_rechecked_before_writing_and_unavailable_files_do_not_make_a_revision() {
    let mut local = base();
    local["assets"] = json!([{"id":"map","hash":"0".repeat(64),"bytes":10,"mime":"image/png","name":"Map","description":""}]);
    let mut latest = base();
    latest["title"] = json!("New title");
    let (mut store, payload) = setup(base(), local, latest);
    reject(&mut store, "mergeApply", payload, "invalid");
    assert_eq!(call(&mut store, "get", json!({"id":"p"}))["revision"], 2);
    assert_eq!(
        call(&mut store, "history", json!({"id":"p"}))
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

fn picture(store: &mut Store, suffix: &str) -> Value {
    let bytes = format!(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII{suffix}"
    );
    let mut file = call(
        store,
        "putAsset",
        json!({"base64":bytes,"mime":"image/png"}),
    );
    file["id"] = json!("map");
    file["name"] = json!("Map");
    file["description"] = json!("");
    file
}

#[test]
fn choose_retained_map_versus_removal_along_with_a_new_pin() {
    let mut store = Store::open(":memory:").unwrap();
    let mut original = base();
    let file = picture(&mut store, "=");
    original["assets"] = json!([file]);
    original["locations"] =
        json!([{"id":"station","name":"Station","description":"","mapId":"map"}]);
    original["scenes"][0]["locationId"] = json!("station");
    let mut local = call(&mut store, "save", json!({"project":original}));
    let mut latest = local.clone();
    latest["scenes"][0]["pin"] = json!({"x":0.1,"y":0.4});
    call(&mut store, "save", json!({"project":latest}));
    local["locations"][0]["mapId"] = json!("");
    local["locations"][0]["description"] = json!("An independent note");
    local["assets"] = json!([]);
    let payload = json!({"project":local,"latestRevision":2});
    let review = preview(&mut store, &payload);
    assert_eq!(
        review["conflicts"][0]["path"],
        json!(["locations", "station", "$pins"])
    );
    let removed = preview(&mut store, &decide(&payload, &review, "local"));
    assert!(removed["result"]["scenes"][0]["pin"].is_null());
    let result = call(
        &mut store,
        "mergeApply",
        decide(&payload, &review, "latest"),
    );
    assert_eq!(result["assets"], json!([file]));
    assert_eq!(result["scenes"][0]["pin"], latest["scenes"][0]["pin"]);
    assert_eq!(result["locations"][0]["description"], "An independent note");
}

#[test]
fn concurrent_media_replacements_keep_the_digest_mime_and_size_together() {
    let mut store = Store::open(":memory:").unwrap();
    let mut original = base();
    original["assets"] = json!([picture(&mut store, "=")]);
    let mut local = call(&mut store, "save", json!({"project":original}));
    let mut latest = local.clone();
    local["assets"] = json!([picture(&mut store, "A")]);
    latest["assets"] = json!([picture(&mut store, "AQA==")]);
    latest["assets"][0]["description"] = json!("New description");
    call(&mut store, "save", json!({"project":latest}));
    let payload = json!({"project":local,"latestRevision":2});
    let review = preview(&mut store, &payload);
    assert_eq!(
        review["conflicts"][0]["path"],
        json!(["assets", "map", "$file"])
    );
    let result = call(&mut store, "mergeApply", decide(&payload, &review, "local"));
    assert_eq!(result["assets"][0]["hash"], local["assets"][0]["hash"]);
    assert_eq!(result["assets"][0]["bytes"], local["assets"][0]["bytes"]);
    assert_eq!(result["assets"][0]["description"], "New description");
}

#[test]
fn large_script_preserves_all_lines_when_order_and_text_change_independently() {
    let mut original = base();
    original["scenes"][0]["blocks"] =
        Value::Array((0..5000).map(|id| line(&format!("line-{id}"))).collect());
    let mut local = original.clone();
    let mut latest = original.clone();
    local["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .reverse();
    let mut n = 0;
    for block in latest["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .step_by(5)
    {
        block["text"] = json!(format!("Edit {n}"));
        n += 1;
    }
    let (mut store, payload) = setup(original, local, latest);
    let start = std::time::Instant::now();
    let review = preview(&mut store, &payload);
    let elapsed = start.elapsed();
    assert_eq!(review["conflicts"], json!([]));
    let start = std::time::Instant::now();
    let saved = call(&mut store, "mergeApply", payload);
    eprintln!(
        "5,000 dialogue blocks, reversed order, {n} edits: preview {elapsed:?}, apply {:?}",
        start.elapsed()
    );
    let blocks = saved["scenes"][0]["blocks"].as_array().unwrap();
    assert_eq!(blocks.len(), 5000);
    for (i, block) in blocks.iter().rev().enumerate() {
        assert_eq!(block["id"], format!("line-{i}"));
        if i % 5 == 0 {
            assert_eq!(block["text"], format!("Edit {}", i / 5));
        }
    }
}

#[test]
fn same_id_added_with_different_enum_domains_also_selects_matching_logic() {
    let mut local = choices();
    let mut latest = choices();
    latest["variables"][0]["options"] = json!(["Ferry", "Train"]);
    latest["scenes"][0]["choices"][0]["logic"]["tests"][0]["value"] = json!(1);
    latest["scenes"][0]["choices"][0]["label"] = json!("Choose a ride");
    local["scenes"][0]["choices"][0]["effect"] = json!("departed");
    for (side, expected) in [("local", &local), ("latest", &latest)] {
        let (mut store, payload) = setup(base(), local.clone(), latest.clone());
        let review = preview(&mut store, &payload);
        assert_eq!(review["conflicts"].as_array().unwrap().len(), 1);
        assert_eq!(review["conflicts"][0]["kind"], "add");
        assert_eq!(review["conflicts"][0]["path"], json!(["variables", "v"]));
        let result = call(&mut store, "mergeApply", decide(&payload, &review, side));
        assert_eq!(result["variables"], expected["variables"]);
        let choice = &result["scenes"][0]["choices"][0];
        assert_eq!(
            choice["logic"],
            expected["scenes"][0]["choices"][0]["logic"]
        );
        assert_eq!(choice["label"], "Choose a ride");
        assert_eq!(choice["effect"], "departed");
    }
}

fn object() -> Value {
    let mut doc = base();
    doc["world"] = json!({
        "templates":[{"id":"object","name":"Object","color":"#fedcba","fields":[
            {"id":"year","name":"Year","kind":"number"},
            {"id":"place","name":"Place","kind":"text"}
        ]}],
        "entries":[{"id":"clock","templateId":"object","name":"Clock","description":"","aliases":"","tags":"",
            "status":"draft","values":{"year":2000,"place":"Here"},"links":[],"assetIds":[]}]
    });
    doc
}

#[test]
fn named_world_fields_merge_by_id_but_retyped_or_deleted_fields_keep_matching_values() {
    let mut schema = object();
    let mut edit = object();
    schema["world"]["templates"][0]["fields"][0]["name"] = json!("Production year");
    edit["world"]["entries"][0]["values"]["year"] = json!(2001);
    let combined = no_conflict(object(), schema.clone(), edit.clone());
    assert_eq!(combined["world"]["entries"][0]["values"]["year"], 2001);
    assert_eq!(
        combined["world"]["templates"][0]["fields"][0]["name"],
        "Production year"
    );
    schema["world"]["templates"][0]["fields"][1]["name"] = json!("City");
    edit["world"]["entries"][0]["values"]["place"] = json!("There");
    schema["world"]["templates"][0]["fields"][0]["kind"] = json!("text");
    schema["world"]["entries"][0]["values"]["year"] = json!("Early years");
    for remove in [false, true] {
        if remove {
            schema["world"]["templates"][0]["fields"]
                .as_array_mut()
                .unwrap()
                .remove(0);
            schema["world"]["entries"][0]["values"]
                .as_object_mut()
                .unwrap()
                .remove("year");
        }
        for (side, expected) in [("local", &schema), ("latest", &edit)] {
            let (mut store, payload) = setup(object(), schema.clone(), edit.clone());
            let review = preview(&mut store, &payload);
            assert_eq!(review["conflicts"].as_array().unwrap().len(), 1);
            assert_eq!(
                review["conflicts"][0]["path"],
                json!(["world", "templates", "object", "$values"])
            );
            let result = call(&mut store, "mergeApply", decide(&payload, &review, side));
            let values = &result["world"]["entries"][0]["values"];
            assert_eq!(
                values["year"],
                expected["world"]["entries"][0]["values"]["year"]
            );
            assert_eq!(values["place"], "There");
            let fields = result["world"]["templates"][0]["fields"]
                .as_array()
                .unwrap();
            assert_eq!(
                fields.iter().find(|f| f["id"] == "place").unwrap()["name"],
                "City"
            );
        }
    }
}
