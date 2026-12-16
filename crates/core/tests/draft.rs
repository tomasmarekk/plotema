use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

const START: &str =
    ":: Dock [Rain]\nMara: Time to go.\nThe lights dim.\n[[Leave->Gate]]\n:: Gate\nA quiet street.";
fn draft(db: &mut Store, text: &str) -> Value {
    db.call(
        "twineBuild",
        json!({
            "source":{"format":"twee","text":text},"entry":0,"title":"Incoming",
            "cast":[{"name":"Mara","asName":"Mara"}],"threads":[{"name":"Rain","asName":"Storm"}]
        }),
    )
    .unwrap()
}
fn save(db: &mut Store, project: &Value) -> Value {
    db.call("save", json!({"project":project})).unwrap()
}
fn req(head: &Value, draft: &Value) -> Value {
    json!({"id":head["id"],"revision":head["revision"],"fromRevision":1,"draft":draft})
}
fn report(db: &mut Store, request: &Value) -> Value {
    db.call("draftPreview", request.clone()).unwrap()
}
fn denied(db: &mut Store, request: &Value) {
    assert!(db.call("draftApply", request.clone()).is_err());
}
#[test]
fn three_way_rewrite_keeps_live_production_data_and_requires_an_explicit_conflict_decision() {
    let mut db = Store::open(":memory:").unwrap();
    let original = draft(&mut db, START);
    let mut head = save(&mut db, &original);
    head["scenes"][0]["blocks"][0]["text"] = json!("Local wording.");
    head["scenes"][0]["blocks"][0]["meta"] = json!({"voice":"recorded","status":"final","direction":"softly","translations":{"de":{"status":"final","text":"Auf geht's."}}});
    head["scenes"][0]["notes"] = json!("Keep this production note");
    head["scenes"][0]["choices"][0]["once"] = json!(true);
    head["scenes"][0]["choices"][0]["translations"] =
        json!({"ja":{"status":"final","text":"出発"}});
    head["characters"][0]["description"] = json!("Local profile");
    head = save(&mut db, &head);
    let other = draft(
        &mut db,
        ":: Gate\nA quiet street.\n:: Dock [Rain]\nMara: Let's leave.\nThe lights dim.\n[[Take the train->Gate]]",
    );
    let mut plan = req(&head, &other);
    let review = report(&mut db, &plan);
    assert_eq!(review["scenes"], json!([[1, "title"], [0, "title"]]));
    assert_eq!(review["rows"][1]["state"], "conflict");
    assert_eq!(review["rows"][3]["state"], "edit");
    plan["picks"] = json!([{"incoming":1,"base":0}]);
    denied(&mut db, &plan);
    plan["picks"] = json!([{"incoming":1,"base":0,"confirm":true,"text":"Let's leave now."},{"incoming":3,"base":2}]);
    let checked = report(&mut db, &plan);
    assert_eq!(
        checked,
        json!({"affected":2,"reviews":1,"translations":2,"pickups":1})
    );
    let current = db.call("get", json!({"id":head["id"]})).unwrap();
    assert_eq!(current, head);
    let result = db.call("draftApply", plan.clone()).unwrap();
    assert_eq!(result["revision"], 3);
    let mut expected = head.clone();
    let line = &mut expected["scenes"][0]["blocks"][0];
    line["text"] = json!("Let's leave now.");
    line["meta"]["voice"] = json!("pickup");
    line["meta"]["status"] = json!("review");
    line["meta"]["translations"]["de"]["status"] = json!("review");
    let choice = &mut expected["scenes"][0]["choices"][0];
    choice["label"] = json!("Take the train");
    choice["translations"]["ja"]["status"] = json!("review");
    expected["revision"] = json!(3);
    expected["updatedAt"] = result["updatedAt"].clone();
    assert_eq!(result, expected);
    assert_eq!(db.call("draftApply", plan).unwrap_err().code(), "conflict");
}
#[test]
fn duplicate_headings_and_repeated_roles_require_explicit_alignment() {
    let mut db = Store::open(":memory:").unwrap();
    let mut original = draft(&mut db, ":: A [Rain]\nMara: One.\nMara: Two.\n:: B\nEnd.");
    let mut other = draft(
        &mut db,
        ":: A [Rain]\nMara: First.\nMara: Second.\n:: B\nEnd.",
    );
    for script in [&mut original, &mut other] {
        for s in script["scenes"].as_array_mut().unwrap() {
            s["heading"] = json!("EXT. STREET - NIGHT")
        }
    }
    let head = save(&mut db, &original);
    let mut plan = req(&head, &other);
    assert_eq!(report(&mut db, &plan)["scenes"], json!([null, null]));
    plan["scenes"] = json!([[0, 0], [1, 1]]);
    let rows = report(&mut db, &plan)["rows"].clone();
    assert_eq!(rows[0]["state"], "check");
    assert_eq!(rows[1]["method"], "position");
    plan["picks"] = json!([{"incoming":0,"base":0}]);
    denied(&mut db, &plan);
    plan["lines"] = json!([[0, 1], [1, 0]]);
    plan["picks"] = json!([{"incoming":0,"base":1,"confirm":true}]);
    let saved = db.call("draftApply", plan).unwrap();
    assert_eq!(saved["scenes"][0]["blocks"][0]["text"], "One.");
    assert_eq!(saved["scenes"][0]["blocks"][1]["text"], "First.");
}
#[test]
fn stable_id_follows_a_scene_move_and_disallows_removed_omitted_and_recast_lines() {
    let mut db = Store::open(":memory:").unwrap();
    let base = draft(&mut db, START);
    let mut head = save(&mut db, &base);
    let line = head["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .remove(0);
    head["scenes"][1]["blocks"]
        .as_array_mut()
        .unwrap()
        .push(line);
    head["scenes"][0]["blocks"][0]["text"] = json!("Production addition.");
    head = save(&mut db, &head);
    let mut incoming = base.clone();
    incoming["scenes"][0]["blocks"][0]["text"] = json!("Come back.");
    incoming["scenes"][0]["choices"][0]["target"] = incoming["scenes"][0]["id"].clone();
    let mut plan = req(&head, &incoming);
    let rows = report(&mut db, &plan)["rows"].clone();
    assert_eq!(rows[0]["method"], "id");
    assert_eq!(rows[1]["state"], "local");
    assert_eq!(rows[2]["state"], "context");
    plan["picks"] = json!([{"incoming":2,"base":2,"confirm":true}]);
    denied(&mut db, &plan);
    plan["picks"] = json!([{"incoming":0,"base":0}]);
    let updated = db.call("draftApply", plan.clone()).unwrap();
    assert_eq!(updated["scenes"][1]["blocks"][1]["text"], "Come back.");
    assert_eq!(
        updated["scenes"][0]["blocks"][0]["text"],
        "Production addition."
    );
    plan["revision"] = updated["revision"].clone();
    plan["draft"]["scenes"][0]["blocks"][0]["speaker"] = json!("");
    denied(&mut db, &plan);
    plan["draft"] = incoming.clone();
    plan["draft"]["scenes"][0]["omitted"] = json!(true);
    denied(&mut db, &plan);
    plan["draft"] = incoming;
    plan["draft"]["scenes"][0]["blocks"][0]["id"] = json!("replacement");
    denied(&mut db, &plan);
    plan["picks"] = json!([]);
    let rows = report(&mut db, &plan)["rows"].clone();
    assert_eq!(rows[0]["state"], "added");
    assert_eq!(rows[4]["state"], "removed");
}
#[test]
fn changed_cue_and_its_rewritten_dialogue_count_as_one_pickup() {
    let mut db = Store::open(":memory:").unwrap();
    let mut base = draft(&mut db, START);
    let cue = json!({"id":"cue","kind":"parenthetical","speaker":"","text":"softly"});
    base["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .insert(0, cue);
    base["scenes"][0]["blocks"][1]["meta"] = json!({"status":"final","voice":"recorded"});
    let head = save(&mut db, &base);
    base["scenes"][0]["blocks"][0]["text"] = json!("louder");
    base["scenes"][0]["blocks"][1]["text"] = json!("Come on.");
    let mut plan = req(&head, &base);
    plan["picks"] = json!([{"incoming":0,"base":0}]);
    let impact = report(&mut db, &plan);
    assert_eq!(
        impact,
        json!({"affected":2,"reviews":1,"pickups":1,"translations":0})
    );
    plan["picks"] = json!([{"incoming":0,"base":0},{"incoming":1,"base":1}]);
    assert_eq!(report(&mut db, &plan), impact);
    let result = db.call("draftApply", plan).unwrap();
    assert_eq!(result["scenes"][0]["blocks"][1]["meta"]["voice"], "pickup");
}
#[test]
fn insertion_does_not_shift_subsequent_paragraphs_and_production_number_survives_a_rename() {
    let mut db = Store::open(":memory:").unwrap();
    let mut a = draft(&mut db, START);
    let mut z = draft(
        &mut db,
        ":: Platform [Rain]\nNew paragraph.\nMara: Time to go.\nThe lights dim.\n[[Leave->Gate]]\n:: Gate\nA quiet street.",
    );
    a["scenes"][0]["productionNumber"] = json!("12A");
    z["scenes"][0]["productionNumber"] = json!("12A");
    let head = save(&mut db, &a);
    let mut plan = req(&head, &z);
    let result = report(&mut db, &plan);
    assert_eq!(result["scenes"][0], json!([0, "number"]));
    assert_eq!(result["rows"][0]["state"], "added");
    for i in 1..5 {
        assert_eq!(result["rows"][i]["state"], "same");
    }
    plan["draft"]["scenes"][0]["productionNumber"] = json!("12B");
    plan["draft"]["scenes"][0]["title"] = json!("Dock");
    assert!(report(&mut db, &plan)["scenes"][0].is_null());
}
#[test]
fn invalid_selections_never_commit_a_partial_change_and_access_requires_an_editor() {
    let mut db = Store::open(":memory:").unwrap();
    let a = draft(&mut db, START);
    let mut z = a.clone();
    z["scenes"][0]["blocks"][0]["text"] = json!("Incoming.");
    let users = [Role::Editor, Role::Reviewer, Role::Admin].map(|role| Account {
        username: format!("{role:?}"),
        display_name: "Reader".into(),
        role,
    });
    db.enable_project_access().unwrap();
    let write = |db: &mut Store, action: &str, value: Value| {
        db.managed_call(&users[0], &users, action, value)
    };
    let head = write(&mut db, "save", json!({"project":a})).unwrap();
    let mut plan = req(&head, &z);
    let valid = json!({"incoming":0,"base":0});
    for action in ["draftPreview", "draftApply"] {
        assert_eq!(
            db.managed_call(&users[1], &users, action, plan.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    for bad in [
        json!([]),
        json!([valid, valid]),
        json!([valid,{"incoming":5,"base":1}]),
        json!([{"incoming":0,"base":1}]),
        json!([{"incoming":0,"base":0,"text":" "}]),
    ] {
        plan["picks"] = bad;
        assert!(write(&mut db, "draftApply", plan.clone()).is_err())
    }
    plan["picks"] = json!([valid]);
    plan["lines"] = json!([[0, 0], [0, 1]]);
    assert!(write(&mut db, "draftApply", plan.clone()).is_err());
    plan["lines"] = json!([]);
    plan["scenes"] = json!([[0, 0], [1, 0]]);
    assert!(write(&mut db, "draftApply", plan.clone()).is_err());
    plan["scenes"] = json!([]);
    assert_eq!(
        write(&mut db, "get", json!({"id":head["id"]})).unwrap(),
        head
    );
    let new = write(&mut db, "draftApply", plan).unwrap();
    assert_eq!(new["revision"], 2)
}

#[test]
fn deleting_and_adding_a_line_around_an_unchanged_anchor_never_infers_a_rewrite() {
    let mut db = Store::open(":memory:").unwrap();
    let a = draft(&mut db, ":: Start [Rain]\nMara: Removed.\nMara: Anchor.");
    let b = draft(&mut db, ":: Start [Rain]\nMara: Anchor.\nMara: New.");
    let head = save(&mut db, &a);
    let rows = report(&mut db, &req(&head, &b))["rows"].clone();
    assert_eq!(rows[0]["state"], "same");
    assert_eq!(rows[1]["state"], "added");
    assert_eq!(rows[2]["state"], "removed");
}
