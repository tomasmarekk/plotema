use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

const PREVIEW: &str = "castMergePreview";
const APPLY: &str = "castMergeApply";

fn call(db: &mut Store, action: &str, payload: Value) -> Value {
    db.call(action, payload)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn who(id: &str, name: &str) -> Value {
    json!({"id":id,"name":name,"color":"#113355","description":""})
}

fn project() -> Value {
    json!({"id":"p","title":"Home","revision":0,"updatedAt":0,
        "characters":[who("x","Max"),who("b","Blue"),who("k","Kai"),who("a","Ames")],
        "scenes":[{"id":"a","title":"Hall","heading":"","synopsis":"","notes":"Blue","status":"final",
            "blocks":[],"choices":[]}]})
}

fn saved(p: Value) -> Store {
    let mut db = Store::open(":memory:").unwrap();
    call(&mut db, "save", json!({"project":p}));
    db
}

fn request() -> Value {
    json!({"id":"p","revision":1,"keepId":"k","removeIds":["a","b"]})
}

fn head(db: &mut Store) -> Value {
    call(db, "get", json!({"id":"p"}))
}

fn invalid(db: &mut Store, req: &Value) {
    assert_eq!(db.call(APPLY, req.clone()).unwrap_err().code(), "invalid");
}

#[test]
fn profile_union_preserves_survivor_identity_portraits_custom_fields_and_paste_aliases() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let mut photo = call(
        &mut db,
        "putAsset",
        json!({"mime":"image/png",
        "base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="}),
    );
    photo["description"] = json!("");
    photo["name"] = json!("Portrait");
    p["assets"] = json!(["f1", "f2", "f3"].map(|id| {
        photo["id"] = json!(id);
        photo.clone()
    }));
    p["characters"][2]["description"] = json!("The keeper");
    p["characters"][2]["profile"] = json!({"role":"Lead","age":" ","portrait":"f1","aliases":"K; Kai, Jané",
        "fields":[{"name":"Height","value":"1.7 m"}]});
    p["characters"][3]["description"] = json!("Other view");
    p["characters"][3]["color"] = json!("#ffffff");
    p["characters"][3]["profile"] = json!({"age":"32","role":"Lead","aliases":" AMES, jane\u{301} 、Pilot",
        "assetIds":["f3","f1"],"portrait":"f2","fields":[{"name":"Height","value":"1.7 m"}]});
    p["characters"][1]["description"] = json!("Other view");
    p["characters"][1]["profile"] = json!({"age":"33","aliases":"pilot\nK，B","goals":"Travel",
        "assetIds":["f3"],"fields":[{"name":"Height","value":"1.8 m"}]});
    let original = call(&mut db, "save", json!({"project":p}));
    let mut req = request();
    let first = call(&mut db, PREVIEW, req.clone());
    assert_eq!(first, call(&mut db, PREVIEW, req.clone()));
    assert_eq!(
        first["conflicts"],
        json!(["description", "age", "portrait"])
    );
    assert_eq!(first["character"]["profile"]["age"], "32");
    assert_eq!(first["character"]["description"], "The keeper");
    invalid(&mut db, &req);
    req["choices"] =
        json!([{"field":"description","characterId":"b"},{"field":"age","characterId":"b"}]);
    invalid(&mut db, &req);
    assert_eq!(head(&mut db), original);
    req["choices"]
        .as_array_mut()
        .unwrap()
        .push(json!({"field":"portrait","characterId":"a"}));
    let preview = call(&mut db, PREVIEW, req.clone());
    assert_eq!(preview["conflicts"], first["conflicts"]);
    assert_eq!(
        preview["character"],
        json!({"id":"k","name":"Kai","color":"#113355","description":"Other view",
        "profile":{"age":"33","role":"Lead","goals":"Travel","portrait":"f2","assetIds":["f1","f3","f2"],
            "aliases":"K, Jané, Ames, Pilot, Blue, B","fields":[
                {"name":"Height","value":"1.7 m"},{"name":"Height","value":"1.8 m"}]}})
    );
    let applied = call(&mut db, APPLY, req);
    assert_eq!(applied["revision"], 2);
    assert_eq!(applied["assets"], original["assets"]);
    assert_eq!(
        applied["characters"],
        json!([original["characters"][0], preview["character"]])
    );
    let cast = call(
        &mut db,
        "pastePreview",
        json!({"id":"p","revision":2,"sceneId":"a","position":"append",
        "format":"plain","text":"Blue: Go.\nPilot: No."}),
    );
    assert!(cast["cast"].as_array().unwrap().len() == 2);
    for cue in cast["cast"].as_array().unwrap() {
        assert_eq!(cue["candidates"], json!(["k"]));
    }
}

fn linked() -> Value {
    let mut p = project();
    p["scenes"][0]["castIds"] = json!(["a", "x", "k", "b"]);
    p["scenes"][0]["shots"] = json!([{"id":"shot","title":"Blue","framing":"","movement":"","lens":"","setup":"",
        "minutes":1,"notes":"","castIds":["missing","a","b","x"],"panels":[{"id":"panel","durationMs":10,"action":"Ames"}]}]);
    p["scenes"][0]["blocks"] = json!([
        {"id":"one","kind":"dialogue","text":"Blue","speaker":"b","timing":{"durationMs":1300},
            "meta":{"listener":"a","voice":"recorded","translations":{
                "DE":{"text":"Blue","status":"final"},"es":{"text":"Blue","status":"draft"}}}},
        {"id":"two","kind":"dialogue","text":"Ames","speaker":"k","meta":{"listener":"b","status":"draft"}},
        {"id":"three","kind":"dialogue","text":"Ames","speaker":"a","meta":{"listener":"k"}},
        {"id":"four","kind":"dialogue","text":"Call","speaker":"x","meta":{"listener":"a","voice":"pending"}},
        {"id":"five","kind":"action","text":"Leave","speaker":"a","meta":{"voice":"recorded","status":"final",
            "translations":{"de":{"text":"Leave","status":"final"}}}},
        {"id":"six","kind":"dialogue","text":"Wait","speaker":"k","meta":{"listener":"k","voice":"recorded"}}
    ]);
    p["events"] = json!([{"id":"e","title":"Hello","description":"","color":"#113355","status":"draft",
        "duration":10,"characterIds":["x","a","b"],"storylineIds":[],"branch":"","after":[]}]);
    p["objectives"] = json!([{"id":"o","title":"Target","notes":"","published":false,"characterId":"b","stages":[]}]);
    p["facts"] = json!([{"id":"f","title":"Secret","notes":"","initial":["x","b","a","k"],"events":[
        {"id":"self","kind":"tell","characterId":"a","recipientId":"b"},
        {"id":"self2","kind":"tell","characterId":"k","recipientId":"a","blockId":"two"},
        {"id":"give","kind":"tell","characterId":"b","recipientId":"x","blockId":"one"},
        {"id":"take","kind":"tell","characterId":"x","recipientId":"a"},
        {"id":"keep","kind":"knows","characterId":"a"}]}]);
    p["relationships"] = json!([
        {"id":"left","from":"a","to":"x","label":"A","description":""},
        {"id":"right","from":"b","to":"x","label":"B","description":""},
        {"id":"middle","from":"a","to":"b","label":"C","description":"",
            "turns":[{"id":"moment","label":"Trust","description":"","sceneId":"a"}]},
        {"id":"other","from":"k","to":"a","label":"D","description":""}
    ]);
    p["world"] = json!({"templates":[{"id":"t","name":"Prop","color":"#113355","fields":[]}],"entries":[
        {"id":"conflict","name":"Box","templateId":"t","status":"draft","description":"","aliases":"","tags":"",
          "assetIds":[],"values":{},"links":[{"kind":"character","target":"b","label":"creator"},
          {"kind":"scene","target":"a","label":"seen"},{"kind":"character","target":"k","label":"owner"},
          {"kind":"character","target":"a","label":"owner"}]},
        {"id":"safe","name":"Apple","templateId":"t","status":"draft","description":"","aliases":"","tags":"",
          "assetIds":[],"values":{},"links":[{"kind":"character","target":"b","label":""},
          {"kind":"character","target":"a","label":"keeper"}]}]});
    p
}

#[test]
fn impact_matches_every_redirect_and_loss_and_single_restore_returns_the_original() {
    let mut db = saved(linked());
    let before = head(&mut db);
    let mut req = request();
    let plan = call(&mut db, PREVIEW, req.clone());
    assert_eq!(plan["conflicts"], json!([]));
    assert_eq!(
        plan["affectedIds"],
        json!(["one", "two", "three", "four", "five"])
    );
    assert_eq!(
        plan["impact"],
        json!({"speakers":3,"listeners":4,"reviews":3,"pickups":1,"translations":2,
        "sceneCasts":1,"shotCasts":1,"events":1,"objectives":1,"initialHolders":2,
        "knowledgeEvents":5,"relationships":4,"characterArcs":0,"worldLinks":4})
    );
    assert_eq!(
        plan["losses"],
        json!({"aliases":[],"relationships":["middle","other"],"turns":["moment"],
        "worldLinks":["conflict"],"tells":["self","self2"],"listeners":["one","two","three"]})
    );
    invalid(&mut db, &req);
    assert_eq!(head(&mut db), before);
    req["acknowledge"] = json!(true);
    let after = call(&mut db, APPLY, req);
    assert_eq!(after["revision"], 2);
    assert_eq!(after["scenes"][0]["castIds"], json!(["x", "k"]));
    assert_eq!(
        after["scenes"][0]["shots"][0]["castIds"],
        json!(["missing", "k", "x"])
    );
    let blocks = &after["scenes"][0]["blocks"];
    assert_eq!(blocks[0]["speaker"], "k");
    assert_eq!(blocks[0]["text"], "Blue");
    assert_eq!(blocks[0]["timing"]["durationMs"], 1300);
    for i in [0, 1, 2] {
        assert!(blocks[i]["meta"].get("listener").is_none());
    }
    assert_eq!(blocks[0]["meta"]["voice"], "pickup");
    assert_eq!(blocks[0]["meta"]["status"], "review");
    assert_eq!(blocks[0]["meta"]["translations"]["DE"]["status"], "review");
    assert_eq!(blocks[0]["meta"]["translations"]["es"]["status"], "draft");
    assert_eq!(blocks[1]["meta"]["status"], "draft");
    assert_eq!(blocks[3]["meta"]["listener"], "k");
    assert_eq!(blocks[4]["meta"]["translations"]["de"]["status"], "review");
    assert_eq!(blocks[4]["meta"]["voice"], "recorded");
    assert_eq!(blocks[4]["meta"]["status"], "final");
    assert_eq!(blocks[5], before["scenes"][0]["blocks"][5]);
    assert_eq!(after["events"][0]["characterIds"], json!(["x", "k"]));
    assert_eq!(after["objectives"][0]["characterId"], "k");
    assert_eq!(after["facts"][0]["initial"], json!(["x", "k"]));
    assert_eq!(
        after["facts"][0]["events"],
        json!([
        {"id":"give","kind":"tell","characterId":"k","recipientId":"x","blockId":"one"},
        {"id":"take","kind":"tell","characterId":"x","recipientId":"k"},
        {"id":"keep","kind":"knows","characterId":"k"}])
    );
    assert_eq!(after["relationships"].as_array().unwrap().len(), 2);
    assert_eq!(after["relationships"][0]["from"], "k");
    assert_eq!(after["relationships"][1]["from"], "k");
    assert_eq!(
        after["world"]["entries"][0]["links"],
        json!([
        {"kind":"scene","target":"a","label":"seen"},{"kind":"character","target":"k","label":"owner"}])
    );
    assert_eq!(
        after["world"]["entries"][1]["links"],
        json!([{"kind":"character","target":"k","label":"keeper"}])
    );
    assert_eq!(call(&mut db, "get", json!({"id":"p","revision":1})), before);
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
    for key in [
        "characters",
        "scenes",
        "relationships",
        "events",
        "facts",
        "objectives",
        "world",
    ] {
        assert_eq!(before[key], restored[key]);
    }
}

#[test]
fn former_names_are_never_split_into_false_identity_matches() {
    let mut p = project();
    p["characters"][1]["name"] = json!("Ward, Eli");
    p["characters"][1]["profile"] = json!({"aliases":"E.W."});
    p["characters"][3]["name"] = json!("Regent | Storm");
    let mut db = saved(p);
    let mut req = request();
    let plan = call(&mut db, PREVIEW, req.clone());
    assert_eq!(plan["losses"]["aliases"], json!(["a", "b"]));
    assert_eq!(plan["character"]["profile"]["aliases"], "E.W.");
    invalid(&mut db, &req);
    req["acknowledge"] = json!(true);
    call(&mut db, APPLY, req);
    let cast = call(
        &mut db,
        "pastePreview",
        json!({"id":"p","revision":2,
        "sceneId":"a","position":"append","format":"plain",
        "text":"Ward: Hello.\nEli: Hello.\nRegent: Hello.\nStorm: Hello."}),
    );
    assert_eq!(cast["cast"].as_array().unwrap().len(), 4);
    for cue in cast["cast"].as_array().unwrap() {
        assert_eq!(cue["candidates"], json!([]));
    }

    let mut p = project();
    p["characters"][2]["name"] = json!("Ward, Eli");
    p["characters"][1]["name"] = json!("Ward, Eli");
    p["characters"][3]["name"] = json!("Alias、Two");
    let mut db = saved(p);
    assert_eq!(
        call(&mut db, PREVIEW, request())["losses"]["aliases"],
        json!(["a"])
    );
}

#[test]
fn invalid_or_fabricated_resolutions_and_selections_never_write() {
    let mut p = project();
    p["characters"][3]["description"] = json!("One");
    p["characters"][1]["description"] = json!("Two");
    let mut db = saved(p);
    let before = head(&mut db);
    let choice = json!({"field":"description","characterId":"a"});
    let mut req = request();
    req["choices"] = json!([choice]);
    req["acknowledge"] = json!(true);
    for (field, invalid) in [
        ("removeIds", json!([])),
        ("removeIds", json!(["a", "a"])),
        ("removeIds", json!(["k", "a"])),
        ("removeIds", json!(["missing"])),
        ("keepId", json!("missing")),
        ("choices", json!([choice, choice])),
        (
            "choices",
            json!([{"field":"description","characterId":"k"}]),
        ),
        (
            "choices",
            json!([{"field":"description","characterId":"x"}]),
        ),
        ("choices", json!([choice,{"field":"age","characterId":"a"}])),
        (
            "choices",
            json!([choice,{"field":"name","characterId":"a"}]),
        ),
        ("character", json!(who("k", "Replacement"))),
        ("project", before.clone()),
    ] {
        let mut bad = req.clone();
        bad[field] = invalid;
        for action in [PREVIEW, APPLY] {
            assert_eq!(
                db.call(action, bad.clone()).unwrap_err().code(),
                "invalid",
                "{field}"
            );
        }
    }
    assert_eq!(head(&mut db), before);
}

#[test]
fn up_to_one_hundred_duplicates_can_share_one_identity_and_existing_self_listener() {
    let mut p = project();
    let mut ids = Vec::new();
    for i in 0..101 {
        let id = format!("d{i}");
        p["characters"]
            .as_array_mut()
            .unwrap()
            .push(who(&id, "KAI"));
        ids.push(id);
    }
    p["scenes"][0]["blocks"] = json!([{"id":"solo","kind":"dialogue","text":"I can do this.",
        "speaker":"d54","meta":{"listener":"d54"}}]);
    let mut db = saved(p);
    let mut req = request();
    req["removeIds"] = json!(ids);
    invalid(&mut db, &req);
    ids.pop();
    req["removeIds"] = json!(ids);
    let merged = call(&mut db, APPLY, req);
    assert_eq!(merged["characters"].as_array().unwrap().len(), 5);
    assert!(merged["characters"][2].get("profile").is_none());
    assert_eq!(merged["characters"][4]["id"], "d100");
    assert_eq!(merged["scenes"][0]["blocks"][0]["speaker"], "k");
    assert_eq!(merged["scenes"][0]["blocks"][0]["meta"]["listener"], "k");
}

#[test]
fn plan_cannot_apply_over_concurrent_edits_or_archived_head() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("workspace.db");
    let mut first = Store::open(&path).unwrap();
    let mut second = Store::open(&path).unwrap();
    let mut p = call(&mut first, "save", json!({"project":project()}));
    let mut req = request();
    call(&mut first, PREVIEW, req.clone());
    p["characters"][3]["name"] = json!("New identity");
    let next = call(&mut second, "save", json!({"project":p}));
    for action in [PREVIEW, APPLY] {
        assert_eq!(
            first.call(action, req.clone()).unwrap_err().code(),
            "conflict"
        );
    }
    assert_eq!(head(&mut first), next);
    req["revision"] = json!(2);
    let fresh = call(&mut first, PREVIEW, req.clone());
    assert_eq!(
        fresh["character"]["profile"]["aliases"],
        "New identity, Blue"
    );
    call(&mut second, "archive", json!({"id":"p","revision":2}));
    req["revision"] = json!(3);
    for action in [PREVIEW, APPLY] {
        assert_eq!(
            first.call(action, req.clone()).unwrap_err().code(),
            "not_found"
        );
    }
}

#[test]
fn active_editor_membership_is_required_for_both_calls() {
    let mut db = saved(project());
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
    for action in [PREVIEW, APPLY] {
        assert_eq!(
            db.workspace_call(Some(&accounts[3]), action, request())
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
    for action in [PREVIEW, APPLY] {
        for actor in &accounts[2..] {
            assert_eq!(
                db.managed_call(actor, &accounts, action, request())
                    .unwrap_err()
                    .code(),
                "forbidden",
                "{action} {}",
                actor.username
            );
        }
    }
    let preview = db
        .managed_call(&accounts[1], &accounts, PREVIEW, request())
        .unwrap();
    let p = db
        .managed_call(&accounts[1], &accounts, APPLY, request())
        .unwrap();
    assert_eq!(p["characters"][1], preview["character"]);
    assert_eq!(p["revision"], 2);
    db.managed_call(
        &accounts[0],
        &accounts,
        "archive",
        json!({"id":"p","revision":2}),
    )
    .unwrap();
    for action in [PREVIEW, APPLY] {
        assert_eq!(
            db.managed_call(&accounts[0], &accounts, action, request())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
}

#[test]
fn issued_recordings_stay_private_and_immutable_and_line_history_tracks_the_new_context() {
    let mut db = saved(linked());
    let session = "67ff1222-92e7-4e31-bd8e-37b4c8ad2744";
    let read = "d4d8e439-01cd-4a95-b3b2-ff17b046da30";
    let issued = call(
        &mut db,
        "recordingIssue",
        json!({"id":"p","revision":1,"sessionId":session,
       "plan":{"alias":"Dialogue","role":"Voice","brief":"","locale":"","fps":24,"picture":"",
            "reads":[{"readId":read,"lineId":"one","cueId":"","direction":"","listener":"Friend",
                "variant":"","sync":"free","inTime":"","outTime":""}]}}),
    );
    let mut req = request();
    req["acknowledge"] = json!(true);
    let after = call(&mut db, APPLY, req);
    assert!(!after.to_string().contains(session));
    let recording = call(
        &mut db,
        "recordingGet",
        json!({"id":"p","sessionId":session}),
    );
    assert_eq!(recording["packet"], issued["packet"]);
    assert_eq!(recording["speaker"], "b");
    let diff = recording["changes"][read].as_array().unwrap();
    assert!(diff.contains(&json!("speaker")));
    assert!(diff.contains(&json!("listener")));
    let lines = call(
        &mut db,
        "lineHistory",
        json!({"id":"p","revision":2,"lineId":"one"}),
    );
    let entries = lines["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0]["line"]["speaker"], "Kai");
    assert_eq!(entries[1]["line"]["speaker"], "Blue");
    assert!(
        entries[0]["changes"]
            .as_array()
            .unwrap()
            .contains(&json!("context"))
    );
}
