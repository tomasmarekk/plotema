use base64::{Engine as _, engine::general_purpose::STANDARD};
use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

const ACTION: &str = "atlasHandoff";

fn scene(id: &str, title: &str) -> Value {
    json!({"id":id,"title":title,"heading":"Private heading","notes":"Private note",
        "synopsis":"Private synopsis","status":"draft","locationId":"north-point",
        "blocks":[{"id":format!("line-{id}"),"kind":"action","speaker":"","text":"Private action"}],
        "choices":[]})
}

fn choice(id: &str, target: &str) -> Value {
    json!({"id":id,"label":"Private choice","target":target,"condition":"","effect":"privateFlag"})
}

fn mark(id: &str, kind: &str, target: &str) -> Value {
    json!({"id":id,"kind":"spot","locationId":"north-point","label":"Door","notes":"Private mark",
        "color":"#1100AA","points":[{"x":0.2,"y":1}],"link":{"kind":kind,"target":target}})
}

fn project() -> Value {
    let mut entry = scene("first", "Arrival");
    entry["pin"] = json!({"x":1,"y":0});
    entry["choices"] = json!([
        choice("leave", "second"),
        choice("another", "second"),
        choice("locked", "second"),
        choice("cut", "cut-scene"),
        choice("unused", "off-list")
    ]);
    entry["choices"][2]["once"] = json!(true);
    let mut loft = scene("second", "Upstairs");
    loft["productionNumber"] = json!("007B");
    loft["floorId"] = json!("tower");
    loft["choices"] = json!([choice("back", "first"), choice("wait", "second")]);
    loft["choices"][0]["condition"] = json!("privateFlag");
    let mut omitted = scene("cut-scene", "Private omitted scene");
    omitted["productionNumber"] = json!("007C");
    omitted["omitted"] = json!(true);
    let mut away = scene("away", "Private other scene");
    away["locationId"] = json!("remote");
    let mut path = mark("path", "character", "off-list");
    path["kind"] = json!("path");
    path["points"] = json!([{"x":0,"y":0},{"x":0.75,"y":0.5}]);
    path["floorId"] = json!("tower");
    let mut zone = mark("zone", "entry", "off-list");
    zone["kind"] = json!("zone");
    zone["points"] = json!([{"x":0,"y":0},{"x":1,"y":1},{"x":1,"y":0}]);
    zone["floorId"] = json!("tower");
    let mut another = mark("remote-mark", "scene", "first");
    another["locationId"] = json!("remote");
    json!({"id":"story","revision":0,"updatedAt":0,"title":"Private project",
        "characters":[{"id":"off-list","name":"Marin","color":"#000000","description":"Private details"}],
        "scenes":[entry,loft,omitted,scene("off-list","Private unselected"),away,scene("exit","Exit")],
        "locations":[{"id":"north-point","name":"Lighthouse","description":"Private address"},
                     {"id":"remote","name":"Private town","description":""}],
        "world":{"templates":[{"id":"props","name":"Props","color":"#112233","fields":[]}],
            "entries":[{"id":"off-list","templateId":"props","name":"Key","aliases":"","description":"",
                "tags":"","values":{},"assetIds":[],"links":[],"status":"draft"}]},
        "floors":[{"id":"tower","locationId":"north-point","name":"Upper room"},
                  {"id":"empty","locationId":"north-point","name":"Deck"},
                  {"id":"garage","locationId":"remote","name":"Private annex"}],
        "mapMarks":[mark("spot","scene","second"),path,zone,another,
                    mark("unselected","scene","off-list"),mark("omitted","scene","cut-scene"),
                    mark("abroad","location","remote"),mark("here","location","north-point")]})
}

fn request() -> Value {
    json!({"id":"story","revision":1,"locationId":"north-point","floorIds":["tower","","empty"],
        "markIds":["zone","spot","path"],"sceneIds":["exit","first","second"],
        "artwork":true,"choices":true,"links":true,"notes":false})
}

fn save(db: &mut Store, project: Value) -> Value {
    db.call("save", json!({"project":project})).unwrap()
}

fn reject(db: &mut Store, payload: Value, code: &str) {
    assert_eq!(db.call(ACTION, payload).unwrap_err().code(), code);
}

#[test]
fn packet_order_local_numbers_geometry_and_typed_labels_are_an_explicit_allowlist() {
    let mut db = Store::open(":memory:").unwrap();
    let saved = save(&mut db, project());
    let got = db.call(ACTION, request()).unwrap();
    assert_eq!(
        got,
        json!({"revision":1,"location":"Lighthouse","floors":[
        {"name":"Upper room","scenes":[{"key":1,"number":"#007B","title":"Upstairs"}],
          "marks":[{"key":2,"kind":"path","points":[{"x":0,"y":0},{"x":0.75,"y":0.5}],
                    "label":"Door","color":"#1100AA","link":{"kind":"character","name":"Marin"}},
                   {"key":3,"kind":"zone","points":[{"x":0,"y":0},{"x":1,"y":1},{"x":1,"y":0}],
                    "label":"Door","color":"#1100AA","link":{"kind":"entry","name":"Key"}}]},
        {"name":"","artwork":{"kind":"sample"},
         "scenes":[{"key":4,"number":"01","title":"Arrival","pin":{"x":1,"y":0}},
                   {"key":5,"number":"06","title":"Exit"}],
         "marks":[{"key":6,"kind":"spot","points":[{"x":0.2,"y":1}],"label":"Door",
                   "color":"#1100AA","link":{"kind":"scene","name":"Upstairs"}}]},
        {"name":"Deck","scenes":[],"marks":[]}],
        "choices":[{"from":1,"to":4,"conditional":true},{"from":1,"to":1,"conditional":false},
                   {"from":4,"to":1,"conditional":false},{"from":4,"to":1,"conditional":true}]})
    );
    assert_eq!(db.call("get", json!({"id":"story"})).unwrap(), saved);
    assert_eq!(db.call(ACTION, request()).unwrap(), got);
}

#[test]
fn selected_notes_and_links_never_expand_other_selections() {
    let mut db = Store::open(":memory:").unwrap();
    save(&mut db, project());
    let mut req = request();
    req["markIds"] = json!(["unselected", "abroad", "here", "omitted", "spot"]);
    req["sceneIds"] = json!([]);
    req["notes"] = json!(true);
    let got = db.call(ACTION, req.clone()).unwrap();
    let marks = got["floors"][1]["marks"].as_array().unwrap();
    assert_eq!(marks.len(), 5);
    assert!(marks.iter().all(|m| m["notes"] == "Private mark"));
    assert!(marks[..4].iter().all(|m| m.get("link").is_none()));
    assert_eq!(
        marks[4]["link"],
        json!({"kind":"location","name":"Lighthouse"})
    );
    assert_eq!(got["choices"], json!([]));
    req = request();
    for key in ["artwork", "links", "choices"] {
        req[key] = json!(false);
    }
    let got = db.call(ACTION, req).unwrap();
    for forbidden in [
        "Private",
        "notes",
        "link",
        "artwork",
        "privateFlag",
        "off-list",
    ] {
        assert!(!got.to_string().contains(forbidden), "{forbidden}");
    }
    assert_eq!(got["choices"], json!([]));
}

#[test]
fn selectors_are_required_distinct_typed_and_scoped_to_the_active_saved_head() {
    let mut db = Store::open(":memory:").unwrap();
    let mut saved = save(&mut db, project());
    for (field, bad) in [
        ("floorIds", json!([])),
        ("floorIds", json!(["", ""])),
        ("floorIds", json!(["", "tower", "garage"])),
        ("floorIds", json!(["", "missing"])),
        ("floorIds", json!([""])),
        ("sceneIds", json!(["first", "first"])),
        ("markIds", json!(["spot", "spot"])),
        ("sceneIds", json!(["cut-scene"])),
        ("sceneIds", json!(["away"])),
        ("sceneIds", json!(["missing"])),
        ("markIds", json!(["remote-mark"])),
        ("markIds", json!(["missing"])),
        ("markIds", json!([null])),
        ("locationId", json!("absent")),
        ("choices", json!("true")),
        ("project", saved.clone()),
        ("extra", json!(null)),
    ] {
        let mut req = request();
        req[field] = bad;
        reject(&mut db, req, "invalid");
    }
    for field in request().as_object().unwrap().keys() {
        let mut req = request();
        req.as_object_mut().unwrap().remove(field);
        reject(&mut db, req, "invalid");
    }
    reject(
        &mut db,
        json!([
            "story",
            1,
            "north-point",
            [""],
            [],
            [],
            true,
            true,
            true,
            true
        ]),
        "invalid",
    );
    saved["title"] = json!("Changed");
    assert_eq!(save(&mut db, saved)["revision"], 2);
    reject(&mut db, request(), "conflict");
    db.call("archive", json!({"id":"story","revision":2}))
        .unwrap();
    reject(&mut db, request(), "not_found");
}

#[test]
fn access_follows_current_editor_grants_and_cannot_use_another_project() {
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    let users = [
        ("owner", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Editor),
        ("guest", Role::Reviewer),
        ("other", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let [host, writer, reader, guest, other] = &users;
    let mut api = |user: &Account, action: &str, payload: Value| {
        db.managed_call(user, &users, action, payload)
    };
    api(host, "save", json!({"project":project()})).unwrap();
    let grant = |version, rights| {
        json!({"id":"story","version":version,"owner":"owner","members":[
        {"username":"writer","access":rights},{"username":"reader","access":"reviewer"},
        {"username":"guest","access":"reviewer"}]})
    };
    api(host, "updateProjectAccess", grant(1, "editor")).unwrap();
    let projection = api(host, ACTION, request()).unwrap();
    assert_eq!(api(writer, ACTION, request()).unwrap(), projection);
    for denied in [reader, guest, other] {
        assert_eq!(
            api(denied, ACTION, request()).unwrap_err().code(),
            "forbidden"
        );
    }
    let mut wrong = request();
    wrong["id"] = json!("other");
    wrong["project"] = json!({"id":"story"});
    assert_eq!(api(writer, ACTION, wrong).unwrap_err().code(), "forbidden");
    api(host, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    assert_eq!(
        api(writer, ACTION, request()).unwrap_err().code(),
        "forbidden"
    );
    api(host, "archive", json!({"id":"story","revision":1})).unwrap();
    assert_eq!(
        api(host, ACTION, request()).unwrap_err().code(),
        "forbidden"
    );
}

#[test]
fn conditional_connections_expose_only_availability_not_rules_or_effects() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["variables"] =
        json!([{"id":"private","name":"Secret","kind":"switch","initial":0,"description":""}]);
    let mut edges = json!([
        choice("trigger", "first"),
        choice("require", "second"),
        choice("reward", "exit")
    ]);
    edges[0]["prior"] = json!({"mode":"any","tests":[{"choice":"wait","taken":false}]});
    edges[1]["logic"] =
        json!({"mode":"all","tests":[{"variable":"private","op":"eq","value":1}],"effects":[]});
    edges[2]["logic"] =
        json!({"mode":"all","tests":[],"effects":[{"variable":"private","op":"set","value":0}]});
    p["scenes"][5]["choices"] = edges;
    save(&mut db, p);
    let report = db.call(ACTION, request()).unwrap();
    assert_eq!(
        &report["choices"].as_array().unwrap()[4..],
        &[
            json!({"from":5,"to":4,"conditional":true}),
            json!({"from":5,"to":1,"conditional":true}),
            json!({"from":5,"to":5,"conditional":false})
        ]
    );
    for key in ["private", "Secret", "trigger", "wait", "reward"] {
        assert!(!report.to_string().contains(key));
    }
}

fn upload(db: &mut Store, size: usize) -> Value {
    let mut image=STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=").unwrap();
    image.resize(size.max(image.len()), 0);
    let mut asset = db
        .call(
            "putAsset",
            json!({"mime":"image/png","base64":STANDARD.encode(image)}),
        )
        .unwrap();
    asset["id"] = json!("secret-img");
    asset["name"] = json!("Private.png");
    asset["description"] = json!("Private credit");
    asset
}

#[test]
fn custom_images_override_samples_and_only_requested_artwork_is_verified() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("workspace.db");
    let mut db = Store::open(&path).unwrap();
    let mut p = project();
    let img = upload(&mut db, 0);
    p["assets"] = json!([img]);
    p["locations"][0]["mapId"] = img["id"].clone();
    p["floors"][0]["assetId"] = img["id"].clone();
    save(&mut db, p);
    let packet = db.call(ACTION, request()).unwrap();
    let art = json!({"kind":"asset","hash":img["hash"],"bytes":img["bytes"],"mime":"image/png"});
    assert_eq!(packet["floors"][0]["artwork"], art);
    assert_eq!(packet["floors"][1]["artwork"], art);
    assert!(packet["floors"][2].get("artwork").is_none());
    assert!(!packet.to_string().contains("Private"));
    let raw = rusqlite::Connection::open(path).unwrap();
    assert_eq!(
        raw.execute("UPDATE media SET data = zeroblob(length(data))", [])
            .unwrap(),
        1
    );
    reject(&mut db, request(), "storage");
    let mut empty = request();
    empty["floorIds"] = json!(["empty"]);
    empty["sceneIds"] = json!([]);
    empty["markIds"] = json!([]);
    assert_eq!(
        db.call(ACTION, empty).unwrap()["floors"],
        json!([{"name":"Deck","marks":[],"scenes":[]}])
    );
    let mut plain = request();
    plain["artwork"] = json!(false);
    let stripped = db.call(ACTION, plain).unwrap();
    assert!(!stripped.to_string().contains(img["hash"].as_str().unwrap()));
}

#[test]
fn artwork_budget_counts_placements_even_when_the_bytes_are_shared() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["assets"] = json!([upload(&mut db, 1024 * 1024)]);
    let mut ids = Vec::new();
    for i in 0..49 {
        let id = format!("room-{i}");
        p["floors"].as_array_mut().unwrap().push(json!({
            "id":id,"name":id,"locationId":"north-point","assetId":"secret-img"
        }));
        ids.push(id);
    }
    save(&mut db, p);
    let mut r = request();
    r["sceneIds"] = json!([]);
    r["markIds"] = json!([]);
    r["floorIds"] = json!(&ids[..48]);
    assert_eq!(
        db.call(ACTION, r.clone()).unwrap()["floors"]
            .as_array()
            .unwrap()
            .len(),
        48
    );
    r["floorIds"] = json!(ids);
    let error = db.call(ACTION, r.clone()).unwrap_err();
    assert_eq!(error.code(), "invalid");
    assert!(error.to_string().contains("48 MiB"));
    r["artwork"] = json!(false);
    assert_eq!(
        db.call(ACTION, r).unwrap()["floors"]
            .as_array()
            .unwrap()
            .len(),
        49
    );
}

#[test]
fn limits_count_both_unplaced_scenes_and_marks_without_truncating_the_output() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let mut floor_ids = Vec::new();
    let mut mark_ids = Vec::new();
    for floor in 0..8 {
        let id = format!("floor-{floor}");
        p["floors"].as_array_mut().unwrap().push(json!({
            "id":id,"name":id,"locationId":"north-point"
        }));
        for i in 0..250 {
            let key = format!("marker-{floor}-{i}");
            let mut item = mark(&key, "scene", "first");
            item["floorId"] = json!(id);
            p["mapMarks"].as_array_mut().unwrap().push(item);
            mark_ids.push(key);
        }
        floor_ids.push(id);
    }
    p["scenes"][5]["floorId"] = json!(floor_ids[0]);
    save(&mut db, p);
    let mut r = request();
    r["floorIds"] = json!(floor_ids);
    r["sceneIds"] = json!([]);
    r["markIds"] = json!(mark_ids);
    let report = db.call(ACTION, r.clone()).unwrap();
    assert_eq!(report["floors"][7]["marks"][249]["key"], 2000);
    r["sceneIds"] = json!(["exit"]);
    assert!(
        db.call(ACTION, r.clone())
            .unwrap_err()
            .to_string()
            .contains("2000")
    );
    r["markIds"] = json!(&mark_ids[..250]);
    assert!(
        db.call(ACTION, r.clone())
            .unwrap_err()
            .to_string()
            .contains("250")
    );
    r["markIds"] = json!(&mark_ids[..249]);
    let report = db.call(ACTION, r).unwrap();
    assert_eq!(report["floors"][0]["scenes"][0]["title"], "Exit");
    assert_eq!(report["floors"][0]["marks"][248]["key"], 250);
}

#[test]
fn edge_limit_is_applied_after_selection_and_deduplication() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let ids: Vec<_> = (0..251).map(|i| format!("s-{i}")).collect();
    for (from, id) in ids.iter().enumerate() {
        let mut row = scene(id, "Page");
        if from < 20 {
            let mut choices = Vec::new();
            for (to, target) in ids[..250].iter().enumerate() {
                choices.push(choice(&format!("edge-{from}-{to}"), target));
            }
            row["choices"] = json!(choices);
        } else if from == 250 {
            row["floorId"] = json!("tower");
            row["choices"] = json!([choice("outside", &ids[1])]);
        }
        if from == 0 {
            row["choices"]
                .as_array_mut()
                .unwrap()
                .push(choice("parallel", &ids[0]));
        }
        p["scenes"].as_array_mut().unwrap().push(row);
    }
    save(&mut db, p);
    let mut r = request();
    r["floorIds"] = json!(["", "tower"]);
    r["sceneIds"] = json!(ids);
    r["markIds"] = json!([]);
    assert!(
        db.call(ACTION, r.clone())
            .unwrap_err()
            .to_string()
            .contains("5000")
    );
    r["choices"] = json!(false);
    assert_eq!(db.call(ACTION, r.clone()).unwrap()["choices"], json!([]));
    r["choices"] = json!(true);
    // Drop the extra source on the second floor. Its outgoing choice and the
    // parallel choice on the main floor should not count toward the limit.
    r["sceneIds"] = json!(&ids[..250]);
    let edges = db.call(ACTION, r).unwrap();
    assert_eq!(edges["choices"].as_array().unwrap().len(), 5000);
}
