use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

const PREVIEW: &str = "sceneInsertPreview";
const APPLY: &str = "sceneInsertApply";

fn project() -> Value {
    json!({"id":"p","revision":0,"updatedAt":0,"title":"Flood watch",
    "characters":[{"id":"anna","name":"Anna","description":"","color":"#9ab9fc"}],
    "storylines":[{"id":"river","title":"The river","color":"#9ab9fc","summary":"","status":"draft",
        "beats":[{"id":"storm","title":"Storm warning","description":"The river rises","status":"draft"},
        {"id":"arrival","title":"Arrival","description":"","sceneId":"port","status":"draft"}]}],
    "outline":[{"type":"group","id":"a","kind":"act","title":"Morning","summary":"","children":[{"type":"scene","id":"port"}]},
    {"type":"group","id":"b","kind":"act","title":"Night","summary":"","children":[{"type":"scene","id":"bank"}]}],
    "scenes":[
        {"id":"port","title":"Port","productionNumber":"1","heading":"","synopsis":"","notes":"","status":"final","section":"Morning",
        "blocks":[{"id":"line","kind":"dialogue","text":"Hurry!","speaker":"anna","meta":{"voice":"recorded"}}],
        "choices":[
            {"id":"ferry","target":"bank","label":"By ferry","effect":"paid","condition":"!late","once":true,
            "translations":{"fr":{"status":"final","text":"En ferry"}}},
            {"id":"road","target":"bank","label":"By road","condition":"","effect":"",
            "translations":{"fr":{"status":"final","text":"En voiture"}}}
        ]},
        {"id":"bank","title":"Bank","productionNumber":"2","heading":"","synopsis":"","notes":"","status":"draft","section":"Night","blocks":[],
            "choices":[{"id":"back","target":"port","label":"Return","condition":"","effect":"",
                "prior":{"mode":"all","tests":[{"choice":"ferry","taken":true}]}}]}
    ]})
}

fn setup() -> (Store, Value) {
    let mut db = Store::open(":memory:").unwrap();
    let p = db.call("save", json!({"project":project()})).unwrap();
    (db, p)
}
fn request() -> Value {
    json!({"id":"p","revision":1,"choiceId":"ferry","targetId":"bank"})
}
fn inspect(db: &mut Store, mut req: Value) -> Value {
    let plan = db.call(PREVIEW, req.clone()).unwrap();
    req["insert"] = json!({"stamp":plan["stamp"],"choices":[req["choiceId"]],"beforeTarget":false,"title":"Storm warning",
        "heading":"EXT. RIVER - NIGHT","productionNumber":"1A","speaker":"anna","text":"We have an hour.","beatId":"storm"});
    req
}
fn case(db: &mut Store, name: &str, path: Value) -> Value {
    db.call("storyTestSave",json!({"id":"p","revision":1,"name":name,"notes":"","route":{"start":"","initial":[],"initialValues":{},"path":path}})).unwrap()
}

#[test]
fn one_route_keeps_its_identity_approvals_and_test_history() {
    let (mut db, p) = setup();
    let saved = case(&mut db, "Round trip", json!(["ferry", "back", "road"]));
    let plan = db.call(PREVIEW, request()).unwrap();
    assert_eq!(plan["tests"][0]["counts"], json!({"ferry":1,"road":1}));
    let req = inspect(&mut db, request());
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), p);
    let next = db.call(APPLY, req.clone()).unwrap();
    assert_eq!(next["revision"], 2);
    let s = &next["scenes"][1];
    let mut original = p["scenes"][0].clone();
    original["choices"][0]["target"] = s["id"].clone();
    original["choices"][0]["translations"]["fr"]["status"] = json!("review");
    assert_eq!(next["scenes"][0], original);
    assert_eq!(s["section"], "Morning");
    assert_eq!(s["productionNumber"], "1A");
    assert_eq!(s["blocks"][0]["kind"], "dialogue");
    assert_eq!(s["blocks"][0]["speaker"], "anna");
    assert_eq!(s["blocks"][0]["text"], "We have an hour.");
    assert_eq!(
        s["choices"],
        json!([{"id":s["choices"][0]["id"],"target":"bank","label":"","condition":"","effect":""}])
    );
    assert_eq!(s["storylineIds"], json!(["river"]));
    assert_eq!(s["synopsis"], "The river rises");
    assert_eq!(next["storylines"][0]["beats"][0]["sceneId"], s["id"]);
    assert_eq!(next["scenes"][2], p["scenes"][1]);
    assert_eq!(next["outline"][0]["children"][1]["id"], s["id"]);
    assert_eq!(
        db.call("storyTestList", json!({"id":"p","revision":2}))
            .unwrap(),
        json!([saved])
    );
    let proposal = db
        .call(
            "storyTestReconnectPreview",
            json!({"id":"p","revision":2,"tests":[{"testId":saved["testId"],"version":1}]}),
        )
        .unwrap();
    assert_eq!(
        proposal[0]["links"],
        json!([{"at":1,"before":s["id"],"link":s["choices"][0]["id"]}])
    );
    assert!(proposal[0]["stamp"].is_string());
    assert_eq!(db.call(APPLY, req).unwrap_err().code(), "conflict");
}

#[test]
fn several_paths_can_share_a_scene_in_the_destination_group() {
    let (mut db, _) = setup();
    let mut req = inspect(&mut db, request());
    req["insert"]["beforeTarget"] = json!(true);
    req["insert"]["choices"] = json!(["road", "ferry"]);
    for key in ["speaker", "productionNumber", "beatId"] {
        req["insert"].as_object_mut().unwrap().remove(key);
    }
    let next = db.call(APPLY, req).unwrap();
    let s = &next["scenes"][1];
    assert_eq!(s["section"], "Night");
    assert_eq!(next["outline"][1]["children"][0]["id"], s["id"]);
    assert_eq!(s["blocks"][0]["kind"], "action");
    assert_eq!(s["blocks"][0]["speaker"], "");
    for choice in next["scenes"][0]["choices"].as_array().unwrap() {
        assert_eq!(choice["target"], s["id"]);
        assert_eq!(choice["translations"]["fr"]["status"], "review");
    }
}
#[test]
fn inserting_before_the_opening_does_not_change_the_entry() {
    let (mut db, _) = setup();
    let mut req = inspect(
        &mut db,
        json!({"id":"p","revision":1,"choiceId":"back","targetId":"port"}),
    );
    req["insert"]["beforeTarget"] = json!(true);
    let next = db.call(APPLY, req).unwrap();
    assert_eq!(next["scenes"][0]["choices"][0]["target"], "port");
    assert_eq!(next["startSceneId"], "port");
    assert_eq!(
        next["scenes"][2]["choices"][0]["target"],
        next["scenes"][0]["id"]
    );
}

#[test]
fn invalid_or_stale_previews_cannot_reroute_any_choices() {
    let (mut db, p) = setup();
    let req = inspect(&mut db, request());
    for (field, value) in [
        ("choices", json!([])),
        ("choices", json!(["road"])),
        ("choices", json!(["ferry", "ferry"])),
        ("choices", json!(["ferry", "back"])),
        ("speaker", json!("unknown")),
        ("productionNumber", json!("2")),
        ("beatId", json!("arrival")),
        ("title", json!(" ")),
        ("stamp", json!("x")),
        ("heading", json!("a\nb")),
    ] {
        let mut bad = req.clone();
        bad["insert"][field] = value;
        assert!(db.call(APPLY, bad).is_err(), "{field}");
    }
    assert!(db.call(PREVIEW, req.clone()).is_err());
    assert!(db.call(APPLY, request()).is_err());
    case(&mut db, "New test", json!(["road"]));
    assert_eq!(db.call(APPLY, req).unwrap_err().code(), "conflict");
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), p);
}

#[test]
fn previews_and_changes_respect_project_permissions() {
    let (mut db, _) = setup();
    let req = inspect(&mut db, request());
    let a = [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
        ("other", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    for (action, payload) in [(PREVIEW, request()), (APPLY, req.clone())] {
        assert_eq!(
            db.workspace_call(Some(&a[2]), action, payload)
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.enable_project_access().unwrap();
    db.managed_call(
        &a[0],
        &a,
        "updateProjectAccess",
        json!({"id":"p","owner":null,"version":0,"members":[
        {"username":"writer","access":"editor"},{"username":"reader","access":"reviewer"}]}),
    )
    .unwrap();
    for (action, payload) in [(PREVIEW, request()), (APPLY, req)] {
        for member in &a[2..] {
            assert_eq!(
                db.managed_call(member, &a, action, payload.clone())
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
        db.managed_call(&a[1], &a, action, payload).unwrap();
    }
}
