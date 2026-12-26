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
fn rewriting_a_draft_counts_each_recorded_translation_before_apply() {
    let mut db = Store::open(":memory:").unwrap();
    let mut base = draft(&mut db, START);
    base["scenes"][0]["blocks"][0]["meta"] = json!({
        "voice":"pending",
        "translations":{"de":{"status":"final","text":"Los!"},"fr":{"status":"final","text":"Allez !"}},
        "voiceTracks":{"de":{"voice":"recorded"},"fr":{"voice":"recorded"}}
    });
    let head = save(&mut db, &base);
    base["scenes"][0]["blocks"][0]["text"] = json!("Come on.");
    let mut plan = req(&head, &base);
    plan["picks"] = json!([{"incoming":0,"base":0}]);
    assert_eq!(report(&mut db, &plan)["pickups"], 2);
    let result = db.call("draftApply", plan).unwrap();
    let meta = &result["scenes"][0]["blocks"][0]["meta"];
    assert_eq!(meta["voice"], "pending");
    for locale in ["de", "fr"] {
        assert_eq!(meta["voiceTracks"][locale]["voice"], "pickup");
    }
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
    for action in ["draftSource", "draftPreview", "draftApply"] {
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

fn additions() -> (Store, Value, Value) {
    let mut db = Store::open(":memory:").unwrap();
    let head = save(
        &mut db,
        &json!({"id":"p","revision":0,"updatedAt":0,"title":"Outbound",
        "characters":[{"id":"a","name":"Ada","description":"Night shift","color":"#0099ff"}],
        "outline":[{"type":"group","id":"act","title":"Departure","kind":"act","summary":"","children":[{"type":"scene","id":"dock"},{"type":"scene","id":"hill"}]}],
        "scenes":[
          {"id":"dock","title":"Dock","heading":"","notes":"","synopsis":"","status":"final","productionNumber":"2",
          "blocks":[{"id":"l","kind":"action","text":"Rain.","speaker":""},
          {"id":"r","kind":"dialogue","speaker":"a","text":"Ready?","meta":{"voice":"recorded","translations":{"fr":{"text":"Prête ?","status":"final"}}}}],
          "choices":[{"id":"bus","target":"hill","condition":"!late","effect":"paid","once":true,"label":"Bus","translations":{"fr":{"status":"final","text":"Bus"}}},
          {"id":"walk","target":"hill","label":"Walk","condition":"","effect":""}]},
          {"id":"hill","title":"Hill","heading":"","notes":"","synopsis":"","status":"draft","blocks":[],"choices":[]}
        ]}),
    );
    let mut incoming = head.clone();
    incoming["characters"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"v","name":"Visitor","description":"Private profile","color":"#334455"}));
    let dock = incoming["scenes"][0]["blocks"].as_array_mut().unwrap();
    dock.insert(1,json!({"id":"a1","kind":"dialogue","speaker":"v","text":"Wait!","meta":{"voice":"recorded","status":"final","assignee":"Production"}}));
    dock.insert(
        2,
        json!({"id":"a2","kind":"parenthetical","speaker":"a","text":"quietly"}),
    );
    incoming["scenes"].as_array_mut().unwrap().insert(1,json!({
      "id":"hall","title":"Ticket hall","heading":"INT. HALL","synopsis":"At the counter","notes":"Check the sign","status":"final",
      "blocks":[{"id":"b1","kind":"dialogue","speaker":"v","text":"One seat."}],
      "choices":[{"id":"unused","target":"dock","condition":"","effect":"paid","label":"New route"}]
    }));
    incoming["outline"][0]["children"]
        .as_array_mut()
        .unwrap()
        .insert(1, json!({"type":"scene","id":"hall"}));
    let mut request = req(&head, &incoming);
    request["insertions"] = json!([
      {"mode":"scene","source":1,"destination":"dock","before":false,"number":"2A","path":"bus"},
      {"mode":"blocks","source":0,"start":2,"end":3,"destination":"dock","at":1},
      {"mode":"blocks","source":0,"start":1,"end":2,"destination":"dock","at":1}
    ]);
    request["cast"] = json!([{"source":"v","name":"Passenger"},{"source":"a","existing":"a"}]);
    (db, head, request)
}

#[test]
fn new_paragraphs_and_routed_scenes_join_one_revision_with_context_and_cast() {
    let (mut db, head, mut request) = additions();
    let preview = report(&mut db, &request);
    assert_eq!(preview["affected"], 2);
    assert_eq!(preview["reviews"], 1);
    assert_eq!(preview["pickups"], 1);
    assert_eq!(preview["translations"], 2);
    assert_eq!(preview["additions"]["blocks"], 3);
    assert_eq!(preview["additions"]["characters"], 1);
    assert_eq!(preview["additions"]["cues"], json!(["r"]));
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), head);
    denied(&mut db, &request);
    request["stamp"] = preview["additions"]["stamp"].clone();
    let saved = db.call("draftApply", request.clone()).unwrap();
    assert_eq!(saved["revision"], 2);
    let cast = &saved["characters"][1];
    assert_eq!(cast["name"], "Passenger");
    assert_eq!(cast["description"], "");
    assert_eq!(saved["characters"][0], head["characters"][0]);
    let dock = &saved["scenes"][0];
    assert_eq!(dock["blocks"][1]["speaker"], cast["id"]);
    assert_eq!(dock["blocks"][1]["meta"], json!({"status":"draft"}));
    assert_eq!(dock["blocks"][2]["text"], "quietly");
    assert_eq!(dock["blocks"][3]["id"], "r");
    assert_eq!(dock["blocks"][3]["meta"]["voice"], "pickup");
    assert_eq!(
        dock["blocks"][3]["meta"]["translations"]["fr"]["status"],
        "review"
    );
    let mut path = head["scenes"][0]["choices"][0].clone();
    path["translations"]["fr"]["status"] = json!("review");
    path["target"] = json!("hall");
    assert_eq!(dock["choices"][0], path);
    assert_eq!(dock["choices"][1], head["scenes"][0]["choices"][1]);
    let scene = &saved["scenes"][1];
    assert_eq!(scene["blocks"][0]["speaker"], cast["id"]);
    assert_eq!(scene["productionNumber"], "2A");
    assert_eq!(scene["status"], "draft");
    assert_eq!(scene["choices"][0]["target"], "hill");
    assert_eq!(scene["choices"][0]["effect"], "");
    assert_eq!(saved["outline"][0]["children"][1]["id"], "hall");
    assert_eq!(saved["scenes"][2], head["scenes"][1]);
    denied(&mut db, &request);
}

#[test]
fn review_binds_the_placement_and_saved_route_tests_to_the_preview() {
    let (mut db, head, mut request) = additions();
    request["stamp"] = report(&mut db, &request)["additions"]["stamp"].clone();
    let mut changed = request.clone();
    changed["insertions"][0]["path"] = json!("walk");
    denied(&mut db, &changed);
    db.call("storyTestSave",json!({"id":"p","revision":1,"name":"Ride","notes":"","route":{"start":"","initial":[],"initialValues":{},"path":["bus"]}})).unwrap();
    assert_eq!(
        db.call("draftApply", request.clone()).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), head);
    let latest = report(&mut db, &request);
    assert_eq!(latest["additions"]["tests"][0]["counts"], json!({"bus":1}));
    request["stamp"] = latest["additions"]["stamp"].clone();
    assert_eq!(db.call("draftApply", request).unwrap()["revision"], 2);
}

#[test]
fn rejecting_duplicate_or_unmatched_additions_never_leaves_a_partial_cast() {
    let (mut db, head, request) = additions();
    for key in [
        "duplicate",
        "old",
        "empty",
        "gap",
        "number",
        "speaker",
        "name",
        "route",
        "omitted",
        "scene",
        "extra",
    ] {
        let mut invalid = request.clone();
        match key {
            "duplicate" => invalid["insertions"]
                .as_array_mut()
                .unwrap()
                .push(request["insertions"][1].clone()),
            "old" => invalid["insertions"][2]["start"] = json!(0),
            "empty" => invalid["insertions"][1]["end"] = json!(2),
            "gap" => invalid["insertions"][2]["at"] = json!(99),
            "number" => invalid["insertions"][0]["number"] = json!("2"),
            "speaker" => invalid["cast"][1]["existing"] = json!("missing"),
            "name" => invalid["cast"][0]["name"] = json!(" ADA "),
            "route" => invalid["insertions"][0]["path"] = json!("gone"),
            "omitted" => {
                invalid["draft"]["scenes"][1]["omitted"] = json!(true);
                invalid["draft"]["scenes"][1]["productionNumber"] = json!("3");
            }
            "scene" => invalid["insertions"][0]["source"] = json!(2),
            _ => invalid["insertions"][1]["extra"] = json!(42),
        }
        assert!(db.call("draftPreview", invalid.clone()).is_err(), "{key}");
        denied(&mut db, &invalid);
    }
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), head);
}

#[test]
fn ordered_insertions_keep_the_opening_and_do_not_count_a_rewritten_cue_twice() {
    let (mut db, _, mut request) = additions();
    request["draft"]["scenes"][0]["blocks"][3]["text"] = json!("Are you ready?");
    request["picks"] = json!([{"incoming":3,"base":1}]);
    request["insertions"][0] =
        json!({"mode":"scene","source":1,"destination":"dock","before":true});
    let preview = report(&mut db, &request);
    assert_eq!(preview["affected"], 1);
    assert_eq!(preview["pickups"], 1);
    assert_eq!(preview["translations"], 1);
    request["stamp"] = preview["additions"]["stamp"].clone();
    let saved = db.call("draftApply", request).unwrap();
    assert_eq!(saved["startSceneId"], "dock");
    assert_eq!(saved["scenes"][0]["choices"], json!([]));
    assert_eq!(saved["scenes"][1]["blocks"][3]["text"], "Are you ready?");
    assert_eq!(saved["scenes"][1]["choices"][0]["target"], "hill");
}

#[test]
fn new_scene_chains_preserve_source_order_even_for_reversed_selections() {
    let (mut db, _, mut request) = additions();
    request["draft"]["scenes"].as_array_mut().unwrap().push(json!({
      "id":"bench","title":"Bench","heading":"","notes":"","synopsis":"","status":"draft","blocks":[],"choices":[]
    }));
    request["draft"]["outline"][0]["children"]
        .as_array_mut()
        .unwrap()
        .push(json!({"type":"scene","id":"bench"}));
    request["insertions"].as_array_mut().unwrap().insert(
        0,
        json!({
          "mode":"scene","source":3,"destination":"dock","before":false,"path":"bus"
        }),
    );
    let impact = report(&mut db, &request);
    assert_eq!(impact["additions"]["paths"], 1);
    assert_eq!(impact["additions"]["scenes"], 2);
    request["stamp"] = impact["additions"]["stamp"].clone();
    let project = db.call("draftApply", request).unwrap();
    let scenes = &project["scenes"];
    for (i, target) in ["hall", "bench", "hill"].into_iter().enumerate() {
        assert_eq!(scenes[i]["choices"][0]["target"], target);
        assert_eq!(scenes[i + 1]["id"], target);
    }
}

fn handoff(head: &Value) -> Value {
    let mut incoming = head.clone();
    incoming["scenes"][0]["blocks"][0]["text"] = json!("We should go.");
    incoming["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id":"rain","kind":"action","speaker":"","text":"It starts to rain."
        }));
    let mut request = req(head, &incoming);
    request["picks"] = json!([{"incoming":0,"base":0,"text":"Time to leave."}]);
    request["insertions"] = json!([{"mode":"blocks","source":0,"destination":head["scenes"][0]["id"],"at":2,"start":2,"end":3}]);
    json!({"id":head["id"],"name":"Night pass","notes":"Check the new direction.",
        "content":{"comparison":request,"earlier":[[0,"Time to leave."]],"cursor":2}})
}
fn version(row: &Value) -> Value {
    json!({"key":row["key"],"version":row["version"]})
}

#[test]
fn editorial_handoff_survives_restart_and_only_the_latest_saved_review_can_be_applied() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("workspace");
    let mut db = Store::open(&path).unwrap();
    let a = draft(&mut db, START);
    let original = save(&mut db, &a);
    let mut input = handoff(&original);
    let id = json!({"id":original["id"]});
    let saved = db.call("draftReviewSave", input.clone()).unwrap();
    assert_eq!(saved["selected"], 2);
    assert_eq!(saved["author"], "Desktop");
    assert_eq!(saved["version"], 1);
    assert_eq!(db.call("get", id.clone()).unwrap(), original);
    assert_eq!(
        db.call("history", id.clone())
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    drop(db);
    let mut db = Store::open(&path).unwrap();
    assert_eq!(
        db.call("draftReviewList", id.clone()).unwrap(),
        json!([saved])
    );
    let mut other = Store::open(&path).unwrap();
    let mut lookup = json!({"id":original["id"],"review":version(&saved)});
    let content = other.call("draftReviewGet", lookup.clone()).unwrap();
    assert_eq!(content["cursor"], 2);
    assert_eq!(content["earlier"], input["content"]["earlier"]);
    let mut plan = content["comparison"].clone();
    plan["review"] = version(&saved);
    let preview = report(&mut other, &plan);
    plan["stamp"] = preview["additions"]["stamp"].clone();
    input["review"] = version(&saved);
    input["name"] = json!("Morning pass");
    let next = db.call("draftReviewSave", input.clone()).unwrap();
    assert_eq!(next["version"], 2);
    assert_eq!(next["key"], saved["key"]);
    for (action, data) in [
        ("draftReviewGet", lookup.clone()),
        ("draftReviewDelete", lookup.clone()),
        ("draftReviewSave", input.clone()),
        ("draftPreview", plan.clone()),
        ("draftApply", plan.clone()),
    ] {
        assert_eq!(
            other.call(action, data).unwrap_err().code(),
            "draftReviewConflict"
        );
    }
    assert_eq!(other.call("get", id.clone()).unwrap(), original);
    // A copy is independent of the version another editor just saved.
    input.as_object_mut().unwrap().remove("review");
    let copy = other.call("draftReviewSave", input.clone()).unwrap();
    assert_ne!(copy["key"], saved["key"]);
    plan["review"] = version(&next);
    denied(&mut db, &plan);
    plan["stamp"] = report(&mut db, &plan)["additions"]["stamp"].clone();
    let result = db.call("draftApply", plan).unwrap();
    assert_eq!(result["revision"], 2);
    assert_eq!(result["scenes"][0]["blocks"][0]["text"], "Time to leave.");
    assert_eq!(result["scenes"][0]["blocks"][2]["id"], "rain");
    lookup["review"] = version(&next);
    other.call("draftReviewDelete", lookup.clone()).unwrap();
    input["review"] = version(&next);
    assert_eq!(
        db.call("draftReviewSave", input).unwrap_err().code(),
        "draftReviewConflict"
    );
    assert_eq!(db.call("draftReviewList", id).unwrap(), json!([copy]));
}

#[test]
fn handoff_validates_against_the_reviewed_revision_without_changing_the_newer_script() {
    let mut db = Store::open(":memory:").unwrap();
    let a = draft(&mut db, START);
    let head = save(&mut db, &a);
    let input = handoff(&head);
    let mut other = head.clone();
    other["scenes"][0]["blocks"][0]["text"] = json!("Leave tomorrow.");
    let latest = save(&mut db, &other);
    let summary = db.call("draftReviewSave", input.clone()).unwrap();
    assert_eq!(summary["revision"], 1);
    let id = json!({"id":head["id"]});
    denied(&mut db, &input["content"]["comparison"]);
    for (key, value) in [
        ("/content/comparison/id", json!("unrelated")),
        ("/content/comparison/fromRevision", json!(2)),
        ("/content/comparison/insertions/0/at", json!(21)),
        ("/content/comparison/picks/0/base", json!(1)),
        ("/content/cursor", json!(1000)),
        ("/content/earlier", json!([[0, "a"], [0, "b"]])),
        ("/content/earlier", json!([[87, "a"]])),
        ("/name", json!("  ")),
        ("/notes", json!("a".repeat(8193))),
    ] {
        let mut bad = input.clone();
        *bad.pointer_mut(key).unwrap() = value;
        assert!(db.call("draftReviewSave", bad).is_err(), "{key}");
    }
    assert_eq!(
        db.call("draftReviewList", id.clone()).unwrap(),
        json!([summary])
    );
    assert_eq!(db.call("get", id).unwrap(), latest);
}

#[test]
fn only_project_editors_can_share_comparisons_and_attribution_comes_from_the_workspace() {
    let mut db = Store::open(":memory:").unwrap();
    let project = draft(&mut db, START);
    let users = [
        ("owner", Role::Editor),
        ("writer", Role::Editor),
        ("reader", Role::Editor),
        ("unrelated", Role::Editor),
        ("guest", Role::Reviewer),
        ("admin", Role::Admin),
    ]
    .map(|(username, role)| Account {
        username: username.into(),
        display_name: username.into(),
        role,
    });
    db.enable_project_access().unwrap();
    let mut managed =
        |i: usize, action: &str, data: Value| db.managed_call(&users[i], &users, action, data);
    let head = managed(0, "save", json!({"project":project})).unwrap();
    let id = json!({"id":head["id"]});
    let mut acl = json!({"id":head["id"],"version":1,"owner":"owner","members":[
        {"username":"reader","access":"reviewer"},{"username":"writer","access":"editor"}
    ]});
    managed(0, "updateProjectAccess", acl.clone()).unwrap();
    let input = handoff(&head);
    let saved = managed(1, "draftReviewSave", input.clone()).unwrap();
    assert_eq!(saved["author"], "writer");
    let lookup = json!({"id":head["id"],"review":version(&saved)});
    for i in 2..5 {
        for (action, payload) in [
            ("draftReviewList", &id),
            ("draftReviewGet", &lookup),
            ("draftReviewSave", &input),
            ("draftReviewDelete", &lookup),
        ] {
            assert_eq!(
                managed(i, action, payload.clone()).unwrap_err().code(),
                "forbidden"
            );
        }
    }
    assert_eq!(
        managed(0, "draftReviewGet", lookup.clone()).unwrap()["cursor"],
        2
    );
    acl["members"] = json!([]);
    acl["version"] = json!(2);
    managed(0, "updateProjectAccess", acl).unwrap();
    assert_eq!(
        managed(1, "draftReviewGet", lookup).unwrap_err().code(),
        "forbidden"
    );
}

#[test]
fn backup_restores_comparison_content_and_upgrades_workspaces_that_predate_it() {
    use plotema_core::backup;
    let dir = tempfile::tempdir().unwrap();
    let file = |name: &str| dir.path().join(name);
    let mut db = Store::open(file("workspace")).unwrap();
    let project = draft(&mut db, START);
    let head = save(&mut db, &project);
    let saved = db.call("draftReviewSave", handoff(&head)).unwrap();
    let lookup = json!({"id":head["id"],"review":version(&saved)});
    let expected = db.call("draftReviewGet", lookup.clone()).unwrap();
    drop(db);
    let recover = |name: &str| {
        let pack = file(&format!("{name}.backup"));
        let meta = backup::create(&file("workspace"), &pack).unwrap();
        backup::restore(&pack, &file(name), Some(&meta.sha256), false).unwrap();
        Store::open(file(name)).unwrap()
    };
    assert_eq!(
        recover("current").call("draftReviewGet", lookup).unwrap(),
        expected
    );
    rusqlite::Connection::open(file("workspace"))
        .unwrap()
        .execute_batch(
            "DROP TABLE scene_reviews; DROP TABLE assignment_history; DROP TABLE scene_assignments; DROP TABLE draft_reviews",
        )
        .unwrap();
    let mut legacy = recover("legacy");
    assert_eq!(
        legacy
            .call("draftReviewList", json!({"id":head["id"]}))
            .unwrap(),
        json!([])
    );
    legacy.call("draftReviewSave", handoff(&head)).unwrap();
    rusqlite::Connection::open(file("legacy"))
        .unwrap()
        .execute("DROP TABLE response_tests", [])
        .unwrap();
    assert!(backup::create(&file("legacy"), &file("broken.backup")).is_err());
}

#[test]
fn paged_review_stages_localized_placements_once_and_survives_compaction() {
    let (mut db, head, mut plan) = additions();
    let projection = |db: &mut Store, revision: i64, source: i64| {
        db.call(
            "draftSource",
            json!({"id":"p","revision":revision,"sourceRevision":source}),
        )
        .unwrap()
    };
    let full = projection(&mut db, 1, 1);
    assert_eq!(full["count"], 2);
    assert!(full["scenes"][0].get("notes").is_none());
    assert!(!full.to_string().contains("Prête"));
    assert!(!full.to_string().contains("Night shift"));
    db.call("expandScript", json!({"id":"p","revision":1}))
        .unwrap();
    let before = projection(&mut db, 2, 2);
    assert_eq!(before["scenes"], full["scenes"]);
    assert_eq!(before["paged"], true);
    assert!(
        db.call("draftSource", json!({"id":"p","revision":1}))
            .is_err()
    );
    plan["revision"] = json!(2);
    plan["draft"]["scenes"][0]["blocks"][0]["text"] = json!("Thunder.");
    plan["picks"] = json!([{"incoming":0,"base":0}]);
    let impact = report(&mut db, &plan);
    assert_eq!(impact["translations"], 2);
    assert_eq!(impact["affected"], 3);
    assert_eq!(impact["pickups"], 1);
    assert_eq!(impact["reviews"], 2);
    assert_eq!(projection(&mut db, 2, 2), before);
    denied(&mut db, &plan);
    plan["stamp"] = impact["additions"]["stamp"].clone();
    plan["requestId"] = json!("52891c8d-abfa-49e1-9e4f-2ea45bdada12");
    let result = db.call("draftApply", plan.clone()).unwrap();
    assert_eq!(result["revision"], 3);
    assert_eq!(db.call("draftApply", plan.clone()).unwrap(), result);
    assert!(result.get("scenes").is_none());
    let mut other = plan.clone();
    other["picks"][0]["text"] = json!("Other.");
    denied(&mut db, &other);
    let after = projection(&mut db, 3, 3);
    assert_eq!(after["count"], 3);
    assert_eq!(after["scenes"][2], before["scenes"][1]);
    assert_ne!(
        after["scenes"][0]["blocks"][3]["reviewKey"],
        before["scenes"][0]["blocks"][1]["reviewKey"]
    );
    let saved = db
        .call("compactScript", json!({"id":"p","revision":3}))
        .unwrap();
    assert_eq!(saved["revision"], 4);
    denied(&mut db, &plan);
    assert_eq!(projection(&mut db, 4, 2)["scenes"], full["scenes"]);
    assert_eq!(projection(&mut db, 4, 4)["scenes"], after["scenes"]);
    let dock = &saved["scenes"][0];
    assert_eq!(dock["blocks"][0]["text"], "Thunder.");
    assert_eq!(dock["blocks"][3]["meta"]["voice"], "pickup");
    assert_eq!(
        dock["blocks"][3]["meta"]["translations"]["fr"],
        json!({"text":"Prête ?","status":"review"})
    );
    assert_eq!(dock["choices"][0]["translations"]["fr"]["status"], "review");
    assert_eq!(dock["choices"][0]["target"], saved["scenes"][1]["id"]);
    assert_eq!(saved["scenes"][1]["choices"][0]["target"], "hill");
    assert_eq!(saved["scenes"][2], head["scenes"][1]);
    let mut follow = req(&saved, &saved);
    follow["fromRevision"] = json!(3);
    follow["draft"]["scenes"][0]["blocks"][0]["text"] = json!("Silence.");
    follow["picks"] = json!([{"incoming":0,"base":0}]);
    follow["requestId"] = json!("61e94c82-3a0c-4c15-9620-c7193bdb66ea");
    let full = db.call("draftApply", follow.clone()).unwrap();
    assert_eq!(full["scenes"][0]["blocks"][0]["text"], "Silence.");
    assert_eq!(db.call("draftApply", follow).unwrap(), full);
}

#[test]
fn paged_review_respects_other_writers_and_rolls_back_an_earlier_scene() {
    let mut db = Store::open(":memory:").unwrap();
    let mut incoming = draft(&mut db, START);
    let id = incoming["id"].clone();
    let gate = incoming["scenes"][1]["id"].clone();
    db.call("createPagedScript", json!({"project":incoming}))
        .unwrap();
    let writer = Account {
        username: "writer".into(),
        display_name: "Writer".into(),
        role: Role::Editor,
    };
    let other = Account {
        username: "editor".into(),
        display_name: "Editor".into(),
        role: Role::Editor,
    };
    db.workspace_call(
        Some(&writer),
        "updateSceneReservation",
        json!({"id":id,"sceneId":gate,"edit":{"kind":"reserve","revision":1}}),
    )
    .unwrap();
    let mut edit = |action: &str, payload: Value| db.workspace_call(Some(&other), action, payload);
    let before = edit("draftSource", json!({"id":id,"revision":1})).unwrap();
    incoming["scenes"][0]["blocks"][0]["text"] = json!("Wait for me.");
    incoming["scenes"][1]["blocks"][0]["text"] = json!("A busy street.");
    let mut plan = json!({"id":id,"revision":1,"fromRevision":1,"draft":incoming,
        "picks":[{"incoming":0,"base":0},{"incoming":3,"base":3}]});
    assert_eq!(
        edit("draftApply", plan.clone()).unwrap_err().code(),
        "sceneReserved"
    );
    assert_eq!(
        edit("draftSource", json!({"id":id,"revision":1})).unwrap(),
        before
    );
    plan["picks"].as_array_mut().unwrap().pop();
    assert_eq!(edit("draftApply", plan).unwrap()["revision"], 2);
    let after = edit("draftSource", json!({"id":id,"revision":2})).unwrap();
    assert_eq!(after["scenes"][0]["blocks"][0]["text"], "Wait for me.");
    assert_eq!(after["scenes"][1], before["scenes"][1]);
}

#[test]
#[ignore = "quarter-million spoken lines with variable multilingual source"]
fn paged_comparison_keeps_the_last_line_addressable_in_a_partial_return() {
    use std::io::Write;
    let mut db = Store::open(":memory:").unwrap();
    let mut project = json!({"id":"feature","revision":0,"updatedAt":0,"title":"Signals","scenes":[],
        "characters":[{"id":"pilot","name":"Pilot","description":"","color":"#10acc8"}]});
    let mut input = Vec::new();
    writeln!(
        input,
        "{}",
        json!({"format":"plotema-script/1","sceneCount":500,"project":project})
    )
    .unwrap();
    for scene in 0..500 {
        let blocks = (0..500)
            .map(|offset| {
                let i = scene * 500 + offset;
                let seed = (i as u32).wrapping_mul(2654435761);
                let line = format!(
                    "#{} {{gate}} · {:08x} {}",
                    i,
                    seed,
                    "港 · محطة · 🚆 ".repeat((seed % 9) as usize)
                );
                json!({"id":format!("l{i}"),"kind":"dialogue","text":line,"speaker":"pilot"})
            })
            .collect::<Vec<_>>();
        let mut row = json!({"id":format!("s{scene}"),"title":format!("Platform {scene}"),"status":"draft",
            "heading":"","notes":"","synopsis":"","blocks":blocks,"choices":[]});
        writeln!(input, "{row}").unwrap();
        if scene == 499 {
            let mut last = row["blocks"].as_array_mut().unwrap().pop().unwrap();
            last["text"] = json!("Ready for departure.");
            row["blocks"] = json!([last]);
            project["scenes"] = json!([row]);
        }
    }
    assert!(input.len() > 8 * 1024 * 1024);
    db.import_paged(std::io::Cursor::new(input)).unwrap();
    let mut request = json!({"id":"feature","revision":1,"fromRevision":1,"draft":project});
    let plan = report(&mut db, &request);
    assert_eq!(plan["rows"].as_array().unwrap().len(), 1);
    assert_eq!(plan["rows"][0]["base"], 249_999);
    assert_eq!(plan["removed"].as_array().unwrap().len(), 249_999);
    assert_eq!(plan["removed"][249_998], 249_998);
    request["picks"] = json!([{"incoming":0,"base":249999}]);
    assert_eq!(db.call("draftApply", request).unwrap()["revision"], 2);
    let end = db
        .call(
            "draftSource",
            json!({"id":"feature","revision":2,"offset":499}),
        )
        .unwrap();
    assert_eq!(
        end["scenes"][0]["blocks"][499]["text"],
        "Ready for departure."
    );
    assert_eq!(end["scenes"][0]["blocks"][498]["id"], "l249998");
}
