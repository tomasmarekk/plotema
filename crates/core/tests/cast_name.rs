use base64::{Engine as _, engine::general_purpose::STANDARD};
use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

const SCAN: &str = "castNameScan";
const PREVIEW: &str = "castNamePreview";
const APPLY: &str = "castNameApply";

fn call(db: &mut Store, action: &str, request: Value) -> Value {
    db.call(action, request)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn project(text: &str) -> Value {
    json!({"id":"p","revision":0,"updatedAt":0,"title":"Sky",
        "characters":[
            {"id":"a","name":"Sky","description":"","color":"#113355"},
            {"id":"b","name":"Lake","description":"","color":"#335577"}
        ],
        "scenes":[{"id":"s","title":"Sky","heading":"","synopsis":"","notes":"","status":"final",
            "castIds":["a","b"],
            "blocks":[{"id":"line","kind":"dialogue","text":text,"speaker":"a",
                "meta":{"listener":"b","voice":"recorded","assignee":"Sky","tags":"Sky"}}],
            "choices":[]}]})
}

fn saved(p: Value) -> Store {
    let mut db = Store::open(":memory:").unwrap();
    call(&mut db, "save", json!({"project":p}));
    db
}

fn head(db: &mut Store) -> Value {
    call(db, "get", json!({"id":"p"}))
}

fn request() -> Value {
    json!({"id":"p","revision":1,"characterId":"a","name":"Ocean","keepAlias":true,
        "sensitive":false,"wholeWords":true,"adaptCase":true,"forms":[{"from":"Sky","to":"Ocean"}]})
}

fn select(mut req: Value, ordinals: &[usize]) -> Value {
    req["ordinals"] = json!(ordinals);
    req
}

#[test]
fn selected_mentions_use_original_utf16_offsets_and_one_attributed_save() {
    let mut p = project("🎭 Sky SKY Sky Ocean");
    p["scenes"][0]["blocks"][0]["emphasis"] = json!([
        {"start":3,"end":6,"bold":true},
        {"start":7,"end":10,"italic":true},
        {"start":11,"end":13,"bold":true,"underline":true},
        {"start":13,"end":14,"bold":true}
    ]);
    let mut db = saved(p);
    let original = head(&mut db);
    let mut req = request();
    req["forms"] = json!([{"from":"Sky","to":"Ocean"},{"from":"Ocean","to":"River"}]);
    let result = call(&mut db, SCAN, req.clone());
    assert_eq!(
        result,
        json!({"collisions":[],"sharedForms":[],"aliasAdded":true,
        "fields":[{"area":"script","field":"text","id":"line","kind":"block","blockKind":"dialogue",
            "sceneId":"s","text":"🎭 Sky SKY Sky Ocean","matches":[
                {"form":0,"start":3,"end":6,"replacement":"Ocean"},
                {"form":0,"start":7,"end":10,"replacement":"OCEAN"},
                {"form":0,"start":11,"end":14,"replacement":"Ocean"},
                {"form":1,"start":15,"end":20,"replacement":"River"}
            ]}]})
    );
    let req = select(req, &[0, 2, 3]);
    let preview = call(&mut db, PREVIEW, req.clone());
    assert_eq!(preview["fields"], json!([]));
    assert_eq!(head(&mut db), original);
    let mut next = preview["project"].clone();
    let line = &next["scenes"][0]["blocks"][0];
    assert_eq!(line["text"], "🎭 Ocean SKY Ocean River");
    assert_eq!(
        line["emphasis"],
        json!([
            {"start":3,"end":8,"bold":true},
            {"start":9,"end":12,"italic":true},
            {"start":13,"end":18,"bold":true}
        ])
    );
    assert_eq!(line["speaker"], "a");
    assert_eq!(
        line["meta"],
        json!({"listener":"b","voice":"pickup","status":"review","assignee":"Sky","tags":"Sky"})
    );
    assert_eq!(next["characters"][0]["profile"], json!({"aliases":"Sky"}));
    assert_eq!(next["characters"][0]["name"], "Ocean");
    let applied = call(&mut db, APPLY, req.clone());
    next["revision"] = json!(2);
    next["updatedAt"] = applied["updatedAt"].clone();
    assert_eq!(applied, next);
    assert_eq!(
        call(&mut db, "get", json!({"id":"p","revision":1})),
        original
    );
    assert_eq!(
        call(&mut db, "history", json!({"id":"p"}))
            .as_array()
            .unwrap()
            .len(),
        2
    );
    for action in [PREVIEW, APPLY] {
        assert_eq!(db.call(action, req.clone()).unwrap_err().code(), "conflict");
    }
}

#[test]
fn only_authorized_prose_fields_are_exposed_and_edited() {
    let mut p = project("Sky");
    p["characters"][0]["profile"] = json!({"actor":"Sky","pronunciation":"Sky","voice":"Sky",
        "role":"Sky","goals":"Sky","notes":"Sky","aliases":"Sky","fields":[{"name":"Sky","value":"Sky"}]});
    p["characters"][1]["description"] = json!("Sky");
    let scene = &mut p["scenes"][0];
    scene["heading"] = json!("INT. SKY");
    scene["notes"] = json!("Sky");
    scene["synopsis"] = json!("Sky");
    scene["blocks"][0]["meta"]["direction"] = json!("Sky");
    scene["choices"] =
        json!([{"id":"c","label":"Sky","target":"s","condition":"Sky","effect":"Sky"}]);
    p["storylines"] = json!([{"id":"story","title":"Sky","color":"#336699","status":"draft","summary":"Sky",
        "beats":[{"id":"beat","title":"Sky","description":"Sky","status":"draft"}]}]);
    p["world"] = json!({"templates":[{"id":"t","name":"Sky","color":"#113355","fields":[]}],
        "entries":[{"id":"e","templateId":"t","name":"Sky","aliases":"Sky","tags":"Sky",
        "description":"Sky","values":{},"assetIds":[],"links":[],"status":"draft"}]});
    let mut db = saved(p);
    let result = call(&mut db, SCAN, request());
    let fields = result["fields"].as_array().unwrap();
    assert_eq!(
        fields
            .iter()
            .map(|f| f["field"].as_str().unwrap())
            .collect::<Vec<_>>(),
        [
            "heading",
            "synopsis",
            "notes",
            "text",
            "direction",
            "label",
            "goals",
            "notes",
            "description",
            "summary",
            "description",
            "description"
        ]
    );
    assert_eq!(fields[10]["parentId"], "story");
    let next = call(
        &mut db,
        APPLY,
        select(request(), &(0..fields.len()).collect::<Vec<_>>()),
    );
    assert_eq!(next["title"], "Sky");
    assert_eq!(next["scenes"][0]["title"], "Sky");
    assert_eq!(next["scenes"][0]["heading"], "INT. OCEAN");
    assert_eq!(
        next["characters"][0]["profile"],
        json!({"actor":"Sky","pronunciation":"Sky","voice":"Sky",
        "role":"Sky","goals":"Ocean","notes":"Ocean","aliases":"Sky","fields":[{"name":"Sky","value":"Sky"}]})
    );
    assert_eq!(next["scenes"][0]["choices"][0]["condition"], "Sky");
    assert_eq!(next["world"]["entries"][0]["aliases"], "Sky");
    assert_eq!(next["world"]["entries"][0]["description"], "Ocean");
    assert_eq!(next["storylines"][0]["beats"][0]["description"], "Ocean");
}

#[test]
fn cue_and_direction_changes_recheck_delivery_but_locales_are_observations_only() {
    let mut p = project("Wait.");
    let scene = &mut p["scenes"][0];
    let translation =
        json!({"pt-BR":{"text":"SKY","status":"final"},"es":{"text":"Wait","status":"draft"}});
    scene["blocks"][0]["meta"]["translations"] = translation.clone();
    scene["blocks"][0]["meta"]["direction"] = json!("To Sky");
    scene["blocks"].as_array_mut().unwrap().insert(
        0,
        json!({
            "id":"cue","kind":"parenthetical","text":"Sky","speaker":""
        }),
    );
    scene["choices"] = json!([{"id":"c","label":"Ask Sky","target":"s","condition":"","effect":"",
        "translations":translation}]);
    let mut db = saved(p);
    let result = call(&mut db, SCAN, request());
    assert_eq!(result["fields"].as_array().unwrap().len(), 5);
    for i in [2, 4] {
        let target = &result["fields"][i];
        assert_eq!(target["locale"], "pt-BR");
        assert_eq!(target["matches"][0]["replacement"], "SKY");
        assert_eq!(
            db.call(APPLY, select(request(), &[0, i]))
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    for i in [0, 1] {
        let proposal = call(&mut db, PREVIEW, select(request(), &[i, 3]));
        let next = &proposal["project"]["scenes"][0];
        let meta = &next["blocks"][1]["meta"];
        assert_eq!(meta["status"], "review");
        assert_eq!(meta["voice"], "pickup");
        for owner in [meta, &next["choices"][0]] {
            assert_eq!(
                owner["translations"],
                json!({"pt-BR":{"text":"SKY","status":"review"},"es":{"text":"Wait","status":"draft"}})
            );
        }
    }
    assert_eq!(head(&mut db)["revision"], 1);
}

#[test]
fn alias_safety_and_shared_form_warnings_follow_cast_matching() {
    let mut p = project("Sky");
    p["characters"][0]["profile"] = json!({"aliases":"Skipper; SKY"});
    p["characters"][1]["profile"] = json!({"aliases":"OCeAN、Cafe\u{301}    Noir"});
    let mut db = saved(p);
    let mut req = request();
    req["forms"] = json!([{"from":"Café Noir","to":"Cloud"},{"from":"Sky","to":"Ocean"},{"from":"lake","to":"Lake"}]);
    let res = call(&mut db, SCAN, req.clone());
    assert_eq!(res["collisions"], json!(["b"]));
    assert_eq!(res["sharedForms"], json!([0, 2]));
    assert_eq!(res["aliasAdded"], false);
    let next = call(&mut db, APPLY, select(req, &[]));
    assert_eq!(next["characters"][0]["profile"]["aliases"], "Skipper; SKY");
    assert_eq!(next["scenes"][0]["blocks"][0]["meta"]["voice"], "recorded");
    for name in ["North | West", "West, North", "North、West", "North;West"] {
        let mut p = project("Sky");
        p["characters"][0]["name"] = json!(name);
        let mut db = saved(p);
        let mut req = request();
        req["forms"] = json!([]);
        assert_eq!(db.call(SCAN, req.clone()).unwrap_err().code(), "invalid");
        req["keepAlias"] = json!(false);
        let res = call(&mut db, APPLY, select(req, &[]));
        assert!(res["characters"][0].get("profile").is_none());
    }
}

#[test]
fn invalid_or_stale_ordinals_never_partially_rename_the_character() {
    let mut db = saved(project("Sky Sky SKY"));
    let original = head(&mut db);
    for invalid in [
        json!([1, 1]),
        json!([0, 3]),
        json!([1, 0]),
        json!([-1]),
        json!([100000]),
        json!(null),
    ] {
        let mut bad = request();
        bad["ordinals"] = invalid;
        for action in [PREVIEW, APPLY] {
            assert_eq!(db.call(action, bad.clone()).unwrap_err().code(), "invalid");
        }
    }
    let mut no_change = request();
    no_change["name"] = json!("Sky");
    no_change["forms"][0]["to"] = json!("Sky");
    assert_eq!(
        call(&mut db, SCAN, no_change.clone())["fields"][0]["matches"][2]["replacement"],
        "SKY"
    );
    for bad in [
        request(),
        select(no_change.clone(), &[]),
        select(no_change, &[2]),
    ] {
        assert_eq!(db.call(APPLY, bad).unwrap_err().code(), "invalid");
    }
    for (field, invalid) in [
        ("name", json!("")),
        ("name", json!("Sky\nRain")),
        ("characterId", json!("missing")),
        ("forms", json!([["Sky", "Ocean"]])),
        ("forms", json!([{"from":"Sky","to":" "} ])),
        ("forms", json!([{"from":"Sky","to":"📝".repeat(65)}])),
        ("forms", json!(vec![json!({"from":"X","to":"Y"}); 25])),
        ("project", json!({"id":"q"})),
        ("ordinals", json!([])),
    ] {
        let mut req = request();
        req[field] = invalid;
        assert_eq!(db.call(SCAN, req).unwrap_err().code(), "invalid");
    }
    assert_eq!(head(&mut db), original);
    let mut only_text = request();
    only_text["name"] = json!("Sky");
    let next = call(&mut db, APPLY, select(only_text, &[2]));
    assert_eq!(next["scenes"][0]["blocks"][0]["text"], "Sky Sky OCEAN");
    assert!(next["characters"][0].get("profile").is_none());
}

#[test]
fn media_and_recording_snapshots_survive_and_quote_drift_stays_visible() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project("Follow Sky.");
    let mut clip = call(
        &mut db,
        "putAsset",
        json!({
            "mime":"audio/wav","base64":STANDARD.encode(b"RIFF0000WAVE!")
        }),
    );
    clip["id"] = json!("wav");
    clip["name"] = json!("Sky");
    clip["description"] = json!("Sky");
    p["assets"] = json!([clip]);
    p["characters"][0]["profile"] = json!({"assetIds":["wav"]});
    p["scenes"][0]["blocks"][0]["timing"] = json!({"audioId":"wav","offsetMs":35,"durationMs":500});
    p["elements"] = json!([{"id":"prop","name":"Sky","category":"Props","owner":"Sky","notes":"Sky","status":"planned"}]);
    p["breakdown"] = json!([{"id":"tag","elementId":"prop","quantity":1,"notes":"Sky",
        "anchor":{"sceneId":"s","blockId":"line","start":7,"quote":"Sky"}}]);
    let original = call(&mut db, "save", json!({"project":p}));
    let session = "67ff1222-92e7-4e31-bd8e-37b4c8ad2744";
    let read = "d4d8e439-01cd-4a95-b3b2-ff17b046da30";
    let issued = call(
        &mut db,
        "recordingIssue",
        json!({
            "id":"p","revision":1,"sessionId":session,
            "plan":{"alias":"Sky","role":"Voice","brief":"","locale":"","fps":24,"picture":"",
                "reads":[{"readId":read,"lineId":"line","cueId":"","direction":"","listener":"",
                  "variant":"","sync":"free","inTime":"","outTime":""}]}
        }),
    );
    let scan = call(&mut db, SCAN, request());
    assert_eq!(scan["fields"].as_array().unwrap().len(), 1);
    let next = call(&mut db, APPLY, select(request(), &[0]));
    for key in ["assets", "breakdown", "elements"] {
        assert_eq!(next[key], original[key]);
    }
    assert_eq!(next["characters"][0]["profile"]["assetIds"], json!(["wav"]));
    assert_eq!(
        next["scenes"][0]["blocks"][0]["timing"],
        original["scenes"][0]["blocks"][0]["timing"]
    );
    assert_eq!(
        call(&mut db, "breakdownCheck", json!({"project":next}))["rows"][0]["state"],
        "changed"
    );
    let recording = call(
        &mut db,
        "recordingGet",
        json!({"id":"p","sessionId":session}),
    );
    assert_eq!(recording["packet"], issued["packet"]);
    assert_eq!(recording["changes"][read], json!(["speaker", "text"]));
    let restored = call(
        &mut db,
        "restore",
        json!({"id":"p","revision":2,"fromRevision":1}),
    );
    assert_eq!(restored["revision"], 3);
    assert_eq!(restored["characters"], original["characters"]);
    assert_eq!(restored["scenes"], original["scenes"]);
}

#[test]
fn rejected_mention_or_concurrent_save_rolls_back_the_whole_rename() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("story.sqlite3");
    let mut db = Store::open(&path).unwrap();
    let mut other = Store::open(&path).unwrap();
    let mut p = project("Sky");
    p["relationships"] = json!([{"id":"r","from":"a","to":"b","label":"Trust","description":"",
        "turns":[{"id":"t","label":format!("{} Sky","A".repeat(236)),"description":""}]}]);
    let mut original = call(&mut db, "save", json!({"project":p}));
    let scan = call(&mut db, SCAN, request());
    assert_eq!(scan["fields"][1]["parentId"], "r");
    // The turn's label is already at its limit. Even though the dialogue
    // could be updated alone, no part of the selection may be saved.
    for action in [PREVIEW, APPLY] {
        assert_eq!(
            db.call(action, select(request(), &[0, 1]))
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    assert_eq!(head(&mut other), original);
    let valid = select(request(), &[0]);
    call(&mut db, PREVIEW, valid.clone());
    original["scenes"][0]["notes"] = json!("Another Sky match ahead of the dialogue");
    let updated = call(&mut other, "save", json!({"project":original}));
    assert_eq!(db.call(APPLY, valid).unwrap_err().code(), "conflict");
    assert_eq!(head(&mut db), updated);
}

#[test]
fn adjacent_forms_with_unchanged_net_text_cannot_reset_delivery_or_formatting() {
    let mut p = project("Sky");
    p["characters"][0]["name"] = json!(" Sky ");
    p["scenes"][0]["blocks"][0]["emphasis"] = json!([{"start":0,"end":2,"bold":true}]);
    let mut db = saved(p);
    let original = head(&mut db);
    let mut req = request();
    req["wholeWords"] = json!(false);
    req["adaptCase"] = json!(false);
    req["forms"] = json!([{"from":"Sk","to":"S"},{"from":"y","to":"ky"}]);
    req["name"] = json!(" Sky ");
    assert_eq!(
        db.call(APPLY, select(req.clone(), &[0, 1]))
            .unwrap_err()
            .code(),
        "invalid"
    );
    req["name"] = json!("Ocean");
    let updated = call(&mut db, APPLY, select(req, &[0, 1]));
    assert_eq!(updated["scenes"], original["scenes"]);
    assert_eq!(updated["characters"][0]["profile"]["aliases"], "Sky");
}

#[test]
fn all_three_actions_require_current_editor_rights_and_an_active_project() {
    let mut db = saved(project("Sky"));
    let accounts = [
        ("owner", Role::Admin),
        ("writer", Role::Editor),
        ("limited", Role::Editor),
        ("reader", Role::Reviewer),
        ("outside", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let calls = [
        (SCAN, request()),
        (PREVIEW, select(request(), &[0])),
        (APPLY, select(request(), &[0])),
    ];
    for (action, req) in &calls {
        assert_eq!(
            db.workspace_call(Some(&accounts[3]), action, req.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.enable_project_access().unwrap();
    db.managed_call(&accounts[0],&accounts,"updateProjectAccess",json!({"id":"p","owner":null,"version":0,
        "members":[{"username":"writer","access":"editor"},{"username":"limited","access":"reviewer"},
                   {"username":"reader","access":"reviewer"}]})).unwrap();
    for (action, req) in &calls {
        for actor in &accounts[2..] {
            assert_eq!(
                db.managed_call(actor, &accounts, action, req.clone())
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
        db.managed_call(&accounts[1], &accounts, action, req.clone())
            .unwrap();
    }
    let history = db
        .managed_call(&accounts[1], &accounts, "history", json!({"id":"p"}))
        .unwrap();
    assert_eq!(history.as_array().unwrap().len(), 2);
    assert_eq!(history[0]["author"]["username"], "writer");
    assert_eq!(history[0]["operation"], "save");
    assert_eq!(
        db.managed_call(&accounts[1], &accounts, SCAN, request())
            .unwrap_err()
            .code(),
        "conflict"
    );
    db.managed_call(
        &accounts[0],
        &accounts,
        "archive",
        json!({"id":"p","revision":2}),
    )
    .unwrap();
    for (action, req) in calls {
        assert_eq!(
            db.managed_call(&accounts[0], &accounts, action, req)
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
}

#[test]
fn count_and_expansion_limits_apply_to_the_entire_scan_even_with_a_short_selection() {
    let mut p = project(&"Sky ".repeat(50_001));
    p["scenes"][0]["synopsis"] = json!("Sky ".repeat(50_000));
    let mut db = saved(p);
    let mut larger = request();
    larger["forms"][0]["to"] = json!("O".repeat(256));
    for (action, req) in [
        (SCAN, request()),
        (PREVIEW, select(request(), &[0])),
        (APPLY, select(request(), &[0])),
        (APPLY, select(larger, &[0])),
    ] {
        assert_eq!(
            db.call(action, req).unwrap_err().to_string(),
            "Too many name matches"
        );
    }
    assert_eq!(head(&mut db)["revision"], 1);
    let mut db = saved(project(&"Sky ".repeat(100_000)));
    let mut ordinals = (0..100_000).collect::<Vec<_>>();
    let result = call(&mut db, PREVIEW, select(request(), &ordinals));
    assert_eq!(
        result["project"]["scenes"][0]["blocks"][0]["text"]
            .as_str()
            .unwrap()
            .len(),
        600_000
    );
    ordinals.push(100_000);
    assert_eq!(
        db.call(APPLY, select(request(), &ordinals))
            .unwrap_err()
            .code(),
        "invalid"
    );
}

const PAGED_SCAN: &str = "scriptNameScan";
const PAGED_PREVIEW: &str = "previewScriptName";
const PAGED_APPLY: &str = "applyScriptName";

fn at(revision: i64) -> Value {
    let mut req = request();
    req["revision"] = json!(revision);
    req
}

#[test]
fn selective_rename_matches_full_ordinals_production_effects_and_undo_across_storage_changes() {
    let mut p = project("🎭 Sky and SKY");
    p["characters"][0]["profile"] = json!({"goals":"Find Sky","actor":"Sky"});
    p["characters"][1]["profile"] = json!({"aliases":"Sky, Ocean"});
    p["scenes"][0]["blocks"][0]["emphasis"] = json!([{"start":3,"end":6,"bold":true}]);
    p["scenes"][0]["blocks"][0]["meta"]["translations"] =
        json!({"fr":{"text":"Sky","status":"final"},"es":{"text":"Cielo","status":"final"}});
    p["scenes"][0]["choices"] = json!([{"id":"jump","label":"Sky","condition":"","effect":"","target":"s",
        "translations":{"fr":{"text":"Sky","status":"final"}}}]);
    p["scenes"].as_array_mut().unwrap().push(json!({"id":"other","title":"Elsewhere","heading":"","synopsis":"","notes":"","status":"final","choices":[],
        "blocks":[{"id":"cue","kind":"dialogue","text":"Here.","speaker":"b","meta":{"listener":"a","voice":"recorded"}}]}));
    p["objectives"] = json!([{"id":"goal","title":"Sky","notes":"","published":false,"characterId":"a","stages":[],
        "translations":{"fr":{"text":"Sky","status":"final"}}}]);
    p["elements"] = json!([{"id":"prop","name":"Ticket","category":"Props","owner":"","notes":"","status":"active"}]);
    p["breakdown"] = json!([{"id":"tag","elementId":"prop","quantity":1,"notes":"","anchor":{"sceneId":"s","blockId":"line","start":3,"quote":"Sky"}}]);
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("cast.db");
    let mut db = Store::open(&path).unwrap();
    let original = call(&mut db, "save", json!({"project":p}));
    let full = call(&mut db, SCAN, request());
    let picks = &[0, 3, 5, 6];
    let expected = call(&mut db, APPLY, select(request(), picks));
    call(
        &mut db,
        "restore",
        json!({"id":"p","revision":2,"fromRevision":1}),
    );
    call(&mut db, "expandScript", json!({"id":"p","revision":3}));
    let mut page = call(&mut db, PAGED_SCAN, at(4));
    assert!(page["next"].is_null());
    assert_eq!(page["fields"][0]["caption"], "#1 · Sky");
    assert_eq!(page["fields"][0]["speakerId"], "a");
    for field in page["fields"].as_array_mut().unwrap() {
        field.as_object_mut().unwrap().remove("caption");
        field.as_object_mut().unwrap().remove("speakerId");
    }
    for key in ["fields", "collisions", "sharedForms", "aliasAdded"] {
        assert_eq!(page[key], full[key], "{key}");
    }
    for bad in [&[0, 2][..], &[4], &[7], &[8], &[1, 0]] {
        assert_eq!(
            db.call(PAGED_APPLY, select(at(4), bad)).unwrap_err().code(),
            "invalid"
        );
    }
    let mut req = select(at(4), picks);
    let review = call(&mut db, PAGED_PREVIEW, req.clone());
    assert_eq!(
        review["impact"],
        json!({"approvals":5,"pickups":1,"tagged":1})
    );
    assert!(review.get("project").is_none());
    assert!(!review.to_string().contains("Cielo"));
    req["requestId"] = json!(uuid::Uuid::new_v4().to_string());
    let receipt = call(&mut db, PAGED_APPLY, req.clone());
    assert_eq!(receipt["character"], expected["characters"][0]);
    assert_eq!(receipt["revision"], 5);
    drop(db);
    let mut db = Store::open(&path).unwrap();
    assert_eq!(call(&mut db, PAGED_APPLY, req.clone()), receipt);
    let mut changed = req.clone();
    changed["ordinals"] = json!([]);
    assert_eq!(
        db.call(PAGED_APPLY, changed).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(db.call(PAGED_SCAN, at(4)).unwrap_err().code(), "conflict");
    for line in ["line", "cue"] {
        let history = call(
            &mut db,
            "lineHistory",
            json!({"id":"p","revision":5,"lineId":line}),
        );
        let first = &history["entries"][0];
        assert_eq!(first["revision"], 5);
        let flags = first["changes"].as_array().unwrap();
        assert!(flags.contains(&json!("context")));
        if line == "cue" {
            assert_eq!(flags.len(), 1);
        } else {
            assert!(flags.contains(&json!("production")) && flags.contains(&json!("translations")));
        }
    }
    let result = call(&mut db, "compactScript", json!({"id":"p","revision":5}));
    call(&mut db, "expandScript", json!({"id":"p","revision":6}));
    call(
        &mut db,
        "restoreScriptRevision",
        json!({"id":"p","revision":7,"fromRevision":4}),
    );
    assert_eq!(db.call(PAGED_APPLY, req).unwrap_err().code(), "conflict");
    let restored = call(&mut db, "compactScript", json!({"id":"p","revision":8}));
    for key in [
        "characters",
        "scenes",
        "objectives",
        "elements",
        "breakdown",
    ] {
        assert_eq!(result[key], expected[key], "{key}");
        assert_eq!(restored[key], original[key], "{key}");
    }
}

#[test]
fn pages_resume_inside_a_late_localized_scene_and_the_header_above_full_size() {
    let mut db = saved(project("Hello."));
    let mut p = head(&mut db);
    let mut seed = 987;
    for i in 1..=520 {
        let notes = (0..1800)
            .map(|_| {
                seed = (seed * 48271_i64) % 2147483647;
                format!("{seed:08x}夜")
            })
            .collect::<String>();
        p["scenes"].as_array_mut().unwrap().push(
            json!({"id":format!("s{i}"),"title":format!("Stop {i}"),"heading":"","synopsis":"",
            "notes":notes,"status":"final","choices":[],"blocks":[]}),
        );
    }
    let last = &mut p["scenes"][520];
    last["omitted"] = json!(true);
    last["productionNumber"] = json!("521");
    last["blocks"]=json!((0..1027).map(|i|json!({"id":format!("b{i}"),"kind":"dialogue","text":format!("Sky arrives {i}."),"speaker":"b",
        "meta":{"translations":{"fr":{"text":format!("Sky 🌒 {i}"),"status":"final"}}}})).collect::<Vec<_>>());
    p["characters"].as_array_mut().unwrap().extend((0..1030).map(|i|json!({"id":format!("cast{i}"),"name":format!("Person {i}"),"description":"Sky","color":"#113355"})));
    assert!(serde_json::to_vec(&p).unwrap().len() > 8 * 1024 * 1024);
    call(
        &mut db,
        "expandScript",
        json!({"id":"p","revision":1,"project":p}),
    );
    let mut req = at(2);
    let mut ids = Vec::new();
    let mut pages = 0;
    loop {
        let page = call(&mut db, PAGED_SCAN, req.clone());
        let fields = page["fields"].as_array().unwrap();
        assert!(fields.len() <= 1024);
        assert!(page["bytes"].as_u64().unwrap() < 1024 * 1024);
        for f in fields {
            ids.push((f["id"].clone(), f["area"].clone()));
        }
        pages += 1;
        if page["next"].is_null() {
            break;
        }
        assert!(pages < 15);
        req["cursor"] = page["next"].clone();
    }
    assert!(pages >= 7);
    assert_eq!(ids.len(), 3084);
    for i in 0..1027 {
        assert_eq!(ids[2 * i], (json!(format!("b{i}")), json!("script")));
        assert_eq!(
            ids[2 * i + 1],
            (json!(format!("b{i}")), json!("translations"))
        );
    }
    for i in 0..1030 {
        assert_eq!(ids[2054 + i].0, format!("cast{i}"));
    }
    assert_eq!(
        db.call(PAGED_APPLY, select(req, &[0])).unwrap_err().code(),
        "invalid"
    );
    let edit = select(at(2), &[2052, 3083]);
    assert_eq!(
        call(&mut db, PAGED_PREVIEW, edit.clone())["impact"]["approvals"],
        2
    );
    call(&mut db, PAGED_APPLY, edit);
    let scene = call(
        &mut db,
        "scriptScene",
        json!({"id":"p","revision":3,"position":520,"sceneId":"s520"}),
    );
    let blocks = &scene["scene"]["blocks"];
    assert_eq!(blocks[1025]["text"], "Sky arrives 1025.");
    assert_eq!(blocks[1026]["text"], "Ocean arrives 1026.");
    assert_eq!(
        blocks[1026]["meta"]["translations"]["fr"],
        json!({"text":"Sky 🌒 1026","status":"review"})
    );
    let last = call(
        &mut db,
        "scriptCharacters",
        json!({"id":"p","revision":3,"view":{"kind":"profile","characterId":"cast1029"}}),
    );
    assert_eq!(last["character"]["description"], "Ocean");
}

#[test]
fn paged_name_changes_recheck_rights_reservations_and_the_issued_script() {
    let mut db = saved(project("Sky"));
    let session = "67ff1222-92e7-4e31-bd8e-37b4c8ad2744";
    let read = "d4d8e439-01cd-4a95-b3b2-ff17b046da30";
    let issued = call(
        &mut db,
        "recordingIssue",
        json!({"id":"p","revision":1,"sessionId":session,
        "plan":{"alias":"Dialogue","role":"Voice","brief":"","locale":"","fps":24,"picture":"",
        "reads":[{"readId":read,"lineId":"line","cueId":"","direction":"","listener":"Lake",
        "variant":"","sync":"free","inTime":"","outTime":""}]}}),
    );
    call(&mut db, "expandScript", json!({"id":"p","revision":1}));
    db.enable_project_access().unwrap();
    let accounts = [
        ("Admin", Role::Admin),
        ("Writer", Role::Editor),
        ("Reader", Role::Reviewer),
        ("Limited", Role::Editor),
        ("Outside", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut run = |who: usize, action: &str, payload: Value| {
        db.managed_call(&accounts[who], &accounts, action, payload)
    };
    run(0,"updateProjectAccess",json!({"id":"p","owner":null,"version":0,"members":[
        {"username":"Writer","access":"editor"},{"username":"Reader","access":"reviewer"},{"username":"Limited","access":"reviewer"}]})).unwrap();
    let acl = run(0, "projectAccess", json!({"id":"p"})).unwrap();
    let req = select(at(2), &[0]);
    for who in 2..5 {
        for action in [PAGED_SCAN, PAGED_PREVIEW, PAGED_APPLY] {
            assert_eq!(
                run(
                    who,
                    action,
                    if action == PAGED_SCAN {
                        at(2)
                    } else {
                        req.clone()
                    }
                )
                .unwrap_err()
                .code(),
                "forbidden"
            );
        }
    }
    run(
        1,
        "updateSceneReservation",
        json!({"id":"p","sceneId":"s","edit":{"kind":"reserve","revision":2}}),
    )
    .unwrap();
    for action in [PAGED_PREVIEW, PAGED_APPLY] {
        assert_eq!(
            run(0, action, req.clone()).unwrap_err().code(),
            "sceneReserved"
        );
    }
    run(1, PAGED_APPLY, req).unwrap();
    let inspect = json!({"id":"p","sessionId":session});
    let rec = run(1, "recordingGet", inspect.clone()).unwrap();
    assert_eq!(rec["packet"], issued["packet"]);
    assert!(!rec["changes"][read].as_array().unwrap().is_empty());
    run(
        1,
        "restoreScriptRevision",
        json!({"id":"p","revision":3,"fromRevision":2}),
    )
    .unwrap();
    let restored = run(1, "recordingGet", inspect).unwrap();
    assert_eq!(restored["packet"], issued["packet"]);
    assert_eq!(restored["changes"], issued["changes"]);
    assert_eq!(run(0, "projectAccess", json!({"id":"p"})).unwrap(), acl);
}

#[test]
fn paged_rename_rejects_late_limits_atomically_and_can_edit_prose_without_renaming() {
    let mut p = project("Sky");
    p["relationships"] = json!([{"id":"r","from":"a","to":"b","label":"Trust","description":"",
        "turns":[{"id":"t","label":format!("{} Sky","A".repeat(236)),"description":""}]}]);
    let mut db = saved(p);
    call(&mut db, "expandScript", json!({"id":"p","revision":1}));
    for action in [PAGED_PREVIEW, PAGED_APPLY] {
        assert_eq!(
            db.call(action, select(at(2), &[0, 1])).unwrap_err().code(),
            "invalid"
        );
    }
    let mut req = select(at(2), &[0]);
    req["name"] = json!("Sky");
    let saved_profile = call(&mut db, PAGED_APPLY, req);
    assert_eq!(saved_profile["revision"], 3);
    assert_eq!(saved_profile["character"]["name"], "Sky");
    let scene = call(
        &mut db,
        "scriptScene",
        json!({"id":"p","revision":3,"position":0,"sceneId":"s"}),
    );
    assert_eq!(scene["scene"]["blocks"][0]["text"], "Ocean");

    let mut p = project(&"Sky ".repeat(50_001));
    p["scenes"][0]["synopsis"] = json!("Sky ".repeat(50_000));
    let mut db = saved(p);
    call(&mut db, "expandScript", json!({"id":"p","revision":1}));
    for action in [PAGED_PREVIEW, PAGED_APPLY] {
        assert_eq!(
            db.call(action, select(at(2), &[0]))
                .unwrap_err()
                .to_string(),
            "Too many name matches"
        );
    }
    let page = call(&mut db, PAGED_SCAN, at(2));
    assert!(page["next"].is_array());
    let mut resume = at(2);
    resume["cursor"] = page["next"].clone();
    assert_eq!(
        db.call(PAGED_SCAN, resume).unwrap_err().to_string(),
        "Too many name matches"
    );
    let mut label = select(at(2), &[]);
    label["forms"] = json!([]);
    assert_eq!(call(&mut db, PAGED_APPLY, label)["revision"], 3);
    let history = call(
        &mut db,
        "lineHistory",
        json!({"id":"p","revision":3,"lineId":"line"}),
    );
    assert_eq!(history["entries"][0]["changes"], json!(["context"]));
}
