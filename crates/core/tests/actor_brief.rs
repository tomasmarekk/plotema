use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

fn project() -> Value {
    json!({"id":"p","revision":0,"updatedAt":0,"title":"Wings","characters":[
        {"id":"a","name":"Rain","description":"Private description","color":"#fefefe","profile":{"notes":"Private profile","actor":"Morgan"}},
        {"id":"b","name":"Rain","description":"","color":"#fefefe"},
        {"id":"c","name":"Silent","description":"","color":"#fefefe"}
    ],"scenes":[
        {"id":"s1","title":"Private place","heading":"","status":"final","synopsis":"","notes":"Private scene","choices":[],
         "castIds":["a","c"],"blocks":[
            {"id":"action","kind":"action","text":"Private action","speaker":""},
            {"id":"original","kind":"dialogue","text":"Signal.","speaker":"a","meta":{
                "listener":"b","tags":"Private tag","direction":"Private direction","translations":{"de":{"text":"Private translation","status":"final"}}}},
            {"id":"reply","kind":"dialogue","text":"Private reply","speaker":"b","meta":{"listener":"a"}},
            {"id":"draft","kind":"dialogue","text":"Draft","speaker":"a","meta":{"status":"draft"}},
            {"id":"blank","kind":"dialogue","text":"   ","speaker":"a"},
            {"id":"repeat","kind":"dialogue","text":"Signal.","speaker":"a"}]},
        {"id":"cut","title":"Cut","heading":"","status":"final","synopsis":"","notes":"","productionNumber":"1A","omitted":true,"choices":[],
         "blocks":[{"id":"cutLine","kind":"dialogue","text":"Private omission","speaker":"a"}]},
        {"id":"s3","title":"Fin","heading":"","status":"review","synopsis":"","notes":"","choices":[],
         "blocks":[{"id":"end","kind":"dialogue","text":"海","speaker":"a","meta":{"status":"final","voice":"pickup"}}]}
    ]})
}

fn page(offset: usize) -> Value {
    json!({"id":"p","revision":1,"characterId":"a","finalOnly":true,"offset":offset,"limit":2})
}

#[test]
fn actor_pages_filter_by_identity_approval_and_omission_before_returning_only_source() {
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":project()}))
        .unwrap();
    let first = db.call("scriptActorBrief", page(0)).unwrap();
    assert_eq!(
        first,
        json!({"revision":1,"characterId":"a","offset":0,"finalOnly":true,"total":3,"spoken":4,"rows":[
    {"scene":0,"block":1,"text":"Signal."},{"scene":0,"block":5,"text":"Signal."}]})
    );
    let tail = db.call("scriptActorBrief", page(2)).unwrap();
    assert_eq!(tail["rows"], json!([{"scene":2,"block":0,"text":"海"}]));
    let mut all = page(0);
    all["finalOnly"] = json!(false);
    all["limit"] = json!(512);
    let active = db.call("scriptActorBrief", all.clone()).unwrap();
    assert_eq!(active["rows"][1]["text"], "Draft");
    assert!(!active.to_string().contains("Private"));
    assert_eq!(active["total"], 4);
    all["characterId"] = json!("c");
    assert_eq!(
        db.call("scriptActorBrief", all.clone()).unwrap()["total"],
        0
    );
    all["characterId"] = json!("missing");
    assert!(db.call("scriptActorBrief", all).is_err());
    for (key, value) in [
        ("offset", json!(3)),
        ("limit", json!(513)),
        ("includeOmitted", json!(true)),
        ("profile", json!(true)),
    ] {
        let mut invalid = page(0);
        invalid[key] = value;
        assert_eq!(
            db.call("scriptActorBrief", invalid).unwrap_err().code(),
            "invalid"
        );
    }
    let table = db
        .call(
            "scriptCastTable",
            json!({"id":"p","revision":1,"offset":0,"breakdown":true}),
        )
        .unwrap();
    assert_eq!(
        table["rows"][0],
        json!({"id":"a","name":"Rain","actor":"Morgan"})
    );
    assert!(!table.to_string().contains("Private"));
    assert!(table.get("assets").is_none());
}

#[test]
fn actor_brief_refreshes_after_status_changes_and_rechecks_project_membership() {
    let accounts = [("owner", Role::Admin), ("writer", Role::Editor)].map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: name.into(),
    });
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    let mut run = |who: usize, action: &str, body: Value| {
        db.managed_call(&accounts[who], &accounts, action, body)
    };
    run(0, "createPagedScript", json!({"project":project()})).unwrap();
    let grant = |version, access: &str| json!({"id":"p","version":version,"owner":"owner","members":[{"username":"writer","access":access}]});
    run(0, "updateProjectAccess", grant(1, "editor")).unwrap();
    let mut req = page(0);
    req["limit"] = json!(0);
    let scope = run(1, "scriptActorBrief", req.clone()).unwrap();
    assert_eq!(scope["total"], 3);
    assert_eq!(scope["rows"], json!([]));
    run(
        0,
        "applyScriptDialogue",
        json!({"id":"p","revision":1,"lineIds":["draft"],"change":{"status":"final"}}),
    )
    .unwrap();
    assert_eq!(
        run(1, "scriptActorBrief", page(2)).unwrap_err().code(),
        "conflict"
    );
    let mut renewed = page(0);
    renewed["revision"] = json!(2);
    assert_eq!(
        run(1, "scriptActorBrief", renewed.clone()).unwrap()["total"],
        4
    );
    run(0, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    for (action, read) in [
        ("scriptActorBrief", renewed),
        ("castWords", json!({"id":"p","groups":[["cue"]]})),
        (
            "scriptCastTable",
            json!({"id":"p","revision":2,"offset":0,"breakdown":true}),
        ),
    ] {
        assert_eq!(run(1, action, read).unwrap_err().code(), "forbidden");
    }
}

#[test]
fn multilingual_draft_word_counts_agree_with_saved_cast_and_brief_chunks() {
    let mut p = project();
    let mut blocks = Vec::new();
    let mut text = Vec::new();
    let words = [
        "Harbor 3, then...",
        "한강 공원",
        "雨が降る。",
        "הים האחרון",
        "¿Quién?",
        "e\u{301}cho",
        "one-two",
        "ประเทศไทย",
        "नमस्ते",
        "🎧",
        "到着！",
        "الميناء",
    ];
    for n in 0..1543_usize {
        let line = format!("{n} {}", words[n % words.len()].repeat(1 + n * 13 % 32));
        text.push(line.clone());
        blocks.push(json!({"id":format!("x{n}"),"kind":"dialogue","text":line,"speaker":"a"}));
    }
    p["scenes"][0]["blocks"] = json!(blocks);
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    text.push("海".to_owned());
    let draft = db
        .call(
            "castWords",
            json!({"id":"p","groups":[text, [], ["!!!",""]]}),
        )
        .unwrap();
    assert_eq!(draft[1], 0);
    assert_eq!(draft[2], 0);
    let saved = db
        .call(
            "scriptCastCounts",
            json!({"id":"p","revision":1,"story":""}),
        )
        .unwrap();
    assert_eq!(draft[0], saved["a"]["words"]);
    assert_eq!(saved["a"]["lines"], text.len());
    assert_eq!(saved["a"]["scenes"], 2);
    assert_eq!(saved["a"]["pickup"], 1);
    assert_eq!(saved["c"]["scenes"], 1);
    let mut received = Vec::new();
    while received.len() < text.len() {
        let mut part = page(received.len());
        part["limit"] = json!(512);
        let response = db.call("scriptActorBrief", part).unwrap();
        assert_eq!(response["total"], text.len());
        let rows = response["rows"].as_array().unwrap();
        assert!(!rows.is_empty() && rows.len() <= 512);
        received.extend(rows.iter().map(|r| r["text"].as_str().unwrap().to_owned()));
    }
    assert_eq!(received, text);
}
