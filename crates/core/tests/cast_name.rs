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
