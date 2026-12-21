use base64::{Engine, engine::general_purpose::STANDARD};
use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};
use uuid::Uuid;

const KEY: &str = "bc19518e-35a3-4f4a-af0c-ec08959fe7d2";

fn script() -> Value {
    json!({
        "id":"p","revision":0,"updatedAt":0,"title":"PRIVATE PROJECT",
        "titlePage":{"authors":"PRIVATE WRITER","contact":"PRIVATE CONTACT"},
        "characters":[
            {"id":"lead","name":"PRIVATE LEAD","description":"PRIVATE BIOGRAPHY","color":"#9fa0ee"},
            {"id":"reader","name":"PRIVATE PARTNER","description":"","color":"#ffff11"},
        ],
        "scenes":[
            {"id":"hall","title":"PRIVATE SCENE","heading":"INT. PRIVATE HALL","notes":"PRIVATE NOTE",
             "synopsis":"PRIVATE SYNOPSIS","status":"draft","blocks":[
                {"id":"before","kind":"action","speaker":"","text":"PRIVATE BEFORE"},
                {"id":"entrance","kind":"action","speaker":"","text":"A door opens."},
                {"id":"line","kind":"dialogue","speaker":"lead","text":"Are we alone?",
                 "meta":{"direction":"PRIVATE LINE NOTE","translations":{"de":{"text":"PRIVATE TRANSLATION","status":"final"}}}},
                {"id":"answer","kind":"dialogue","speaker":"reader","text":"For the moment."},
                {"id":"after","kind":"dialogue","speaker":"reader","text":"PRIVATE AFTER"},
                {"id":"pause","kind":"action","speaker":"","text":" \n "}
             ],"choices":[{"id":"go","target":"exit","label":"PRIVATE OPTION","condition":"PRIVATE_FLAG","effect":""}]},
            {"id":"exit","title":"PRIVATE EXIT","heading":"","notes":"","synopsis":"","status":"draft",
             "blocks":[{"id":"exit-line","kind":"action","speaker":"","text":"The door closes."}],"choices":[]},
            {"id":"unused","title":"PRIVATE OMITTED","heading":"","notes":"","synopsis":"","omitted":true,"productionNumber":"03",
             "status":"draft","blocks":[{"id":"omitted","kind":"dialogue","speaker":"lead","text":"PRIVATE SPOILER"}],
             "choices":[]}
        ]
    })
}

fn excerpt(scene: &str, first: &str, last: &str) -> Value {
    json!({"sceneId":scene,"firstId":first,"lastId":last,"direction":""})
}

fn plan() -> Value {
    let mut scene = excerpt("hall", "entrance", "answer");
    scene["direction"] = json!("Quiet at first.");
    json!({"characterId":"lead","title":"Cold read","role":"Guest","recipient":"Studio 3",
           "paper":"letter","includeHeadings":false,"revealCast":false,"highlight":true,
           "excerpts":[excerpt("exit","exit-line","exit-line"),scene]})
}

fn render() -> Value {
    json!({"id":"p","revision":1,"plan":plan()})
}

fn draft() -> Value {
    json!({"id":"p","revision":1,"plan":plan(),"key":KEY,"version":0,"name":"  PRIVATE DRAFT  "})
}

fn reference() -> Value {
    json!({"id":"p","key":KEY})
}

fn commands() -> [(&'static str, Value); 11] {
    [
        (
            "sidesCatalog",
            json!({"id":"p","revision":1,"characterId":"lead","offset":0}),
        ),
        ("sidesSearch", json!({"id":"p","revision":1,"query":"door"})),
        (
            "sidesScene",
            json!({"id":"p","revision":1,"sceneId":"hall"}),
        ),
        (
            "sidesCompare",
            json!({"id":"p","revision":1,"sourceRevision":1,"plan":plan()}),
        ),
        ("sidesList", json!({"id":"p"})),
        ("sidesGet", reference()),
        ("sidesSave", draft()),
        ("sidesDelete", json!({"id":"p","key":KEY,"version":1})),
        ("sidesPreview", render()),
        ("sidesPdf", render()),
        ("sidesText", render()),
    ]
}

fn call(store: &mut Store, action: &str, request: Value) -> Value {
    store
        .call(action, request)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn reject(store: &mut Store, action: &str, request: Value, code: &str) {
    assert_eq!(
        store.call(action, request).unwrap_err().code(),
        code,
        "{action}"
    );
}

fn setup() -> Store {
    let mut store = Store::open(":memory:").unwrap();
    call(&mut store, "save", json!({"project":script()}));
    store
}

#[test]
fn preview_text_and_pdf_only_use_approved_words_in_packet_order() {
    let mut store = setup();
    call(&mut store, "sidesSave", draft());
    let preview = call(&mut store, "sidesPreview", render());
    let reading = call(&mut store, "sidesText", render());
    let plain = reading.as_str().unwrap();
    assert!(!plain.to_uppercase().contains("PRIVATE"));
    assert!(plain.contains("GUEST"));
    assert!(plain.contains("READER 1"));
    assert!(plain.contains("Quiet at first."));
    assert!(plain.find("The door closes.").unwrap() < plain.find("Are we alone?").unwrap());
    let text = preview.to_string().to_uppercase();
    assert!(!text.contains("PRIVATE"));
    for expected in [
        "COLD READ",
        "GUEST",
        "STUDIO 3",
        "QUIET AT FIRST.",
        "FOR THE MOMENT.",
    ] {
        assert!(text.contains(expected), "missing {expected}");
    }
    assert!(text.find("THE DOOR CLOSES.").unwrap() < text.find("A DOOR OPENS.").unwrap());
    assert!(text.find("A DOOR OPENS.").unwrap() < text.find("ARE WE ALONE?").unwrap());
    let pdf = call(&mut store, "sidesPdf", render());
    let bytes = STANDARD.decode(pdf.as_str().unwrap()).unwrap();
    assert!(bytes.starts_with(b"%PDF-1.7"));
    assert!(!String::from_utf8_lossy(&bytes).contains("PRIVATE"));

    // A byte comparison also covers hidden PDF objects, font maps and bookmarks.
    let mut store = Store::open(":memory:").unwrap();
    let mut altered: Value =
        serde_json::from_str(&script().to_string().replace("PRIVATE", "CHANGED")).unwrap();
    altered["scenes"][0]["blocks"][0]["text"] = json!("🚀");
    call(&mut store, "save", json!({"project":altered}));
    let mut now = render();
    assert_eq!(call(&mut store, "sidesPreview", now.clone()), preview);
    assert_eq!(call(&mut store, "sidesText", now.clone()), reading);
    assert!(call(&mut store, "sidesPdf", now.clone()) == pdf);
    now["plan"]["includeHeadings"] = json!(true);
    now["plan"]["revealCast"] = json!(true);
    let revealed = call(&mut store, "sidesPreview", now)
        .to_string()
        .to_uppercase();
    assert!(revealed.contains("CHANGED PARTNER"));
    assert!(revealed.contains("INT. CHANGED HALL"));
    assert!(!revealed.contains("CHANGED CONTACT"));
}

#[test]
fn drafts_stay_pinned_across_restarts_until_an_editor_updates_against_the_current_head() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("workspace.sqlite3");
    let mut store = Store::open(&path).unwrap();
    let first = call(&mut store, "save", json!({"project":script()}));
    let created = call(&mut store, "sidesSave", draft());
    let at = created["updatedAt"].as_i64().unwrap();
    assert!(at > 0);
    assert_eq!(
        created,
        json!({"key":KEY,"name":"PRIVATE DRAFT","revision":1,"version":1,"plan":plan(),"updatedAt":at})
    );
    assert_eq!(
        call(&mut store, "sidesList", json!({"id":"p"})),
        json!([{
            "key":KEY,"name":"PRIVATE DRAFT","revision":1,"version":1,"characterId":"lead","count":2,"updatedAt":at
        }])
    );
    assert_eq!(call(&mut store, "get", json!({"id":"p"})), first);
    let mut second = first.clone();
    second["scenes"][0]["blocks"][1]["id"] = json!("new-line");
    call(&mut store, "save", json!({"project":second}));
    drop(store);
    let mut store = Store::open(&path).unwrap();
    assert_eq!(call(&mut store, "sidesGet", reference()), created);
    assert_eq!(
        call(&mut store, "get", json!({"id":"p","revision":1})),
        first
    );
    for action in ["sidesPreview", "sidesPdf", "sidesText"] {
        reject(&mut store, action, render(), "conflict");
        let mut req = render();
        req["revision"] = json!(2);
        reject(&mut store, action, req, "invalid");
    }
    let mut save = draft();
    save["version"] = json!(1);
    reject(&mut store, "sidesSave", save.clone(), "conflict");
    save["revision"] = json!(2);
    reject(&mut store, "sidesSave", save.clone(), "invalid");
    assert_eq!(call(&mut store, "sidesGet", reference()), created);
    save["plan"]["excerpts"][1]["firstId"] = json!("new-line");
    save["name"] = json!("Day two");
    let updated = call(&mut store, "sidesSave", save);
    assert_eq!(updated["revision"], 2);
    assert_eq!(updated["version"], 2);
    assert_eq!(updated["name"], "Day two");
    assert_eq!(call(&mut store, "sidesGet", reference()), updated);
    assert_eq!(
        call(&mut store, "history", json!({"id":"p"}))
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn concurrent_editors_cannot_overwrite_or_resurrect_a_draft() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("workspace.sqlite3");
    let mut first = Store::open(&db).unwrap();
    let mut second = Store::open(&db).unwrap();
    call(&mut first, "save", json!({"project":script()}));
    let created = call(&mut first, "sidesSave", draft());
    assert_eq!(call(&mut second, "sidesGet", reference()), created);
    reject(&mut second, "sidesSave", draft(), "conflict");
    let mut change = draft();
    change["version"] = json!(1);
    change["name"] = json!("Second rehearsal");
    let winner = call(&mut first, "sidesSave", change.clone());
    change["name"] = json!("Other rehearsal");
    reject(&mut second, "sidesSave", change.clone(), "conflict");
    let mut remove = json!({"id":"p","key":KEY,"version":1});
    reject(&mut second, "sidesDelete", remove.clone(), "conflict");
    assert_eq!(call(&mut second, "sidesGet", reference()), winner);
    remove["version"] = json!(2);
    assert_eq!(call(&mut second, "sidesDelete", remove.clone()), json!({}));
    reject(&mut first, "sidesDelete", remove, "conflict");
    reject(&mut first, "sidesSave", change, "conflict");
    reject(&mut first, "sidesSave", draft(), "conflict");
    reject(&mut first, "sidesGet", reference(), "not_found");
    assert_eq!(call(&mut first, "sidesList", json!({"id":"p"})), json!([]));
    let mut another = script();
    another["id"] = json!("q");
    call(&mut first, "save", json!({"project":another}));
    let mut new = draft();
    new["id"] = json!("q");
    assert_eq!(call(&mut first, "sidesSave", new)["version"], 1);
    reject(&mut first, "sidesGet", reference(), "not_found");
}

#[test]
fn malformed_or_overlapping_ranges_never_render_or_reserve_a_draft_key() {
    let mut store = setup();
    let whole = excerpt("hall", "entrance", "answer");
    for ranges in [
        json!([]),
        json!([excerpt("hall", "line", "entrance")]),
        json!([excerpt("hall", "pause", "pause")]),
        json!([excerpt("hall", "line", "exit-line")]),
        json!([excerpt("hall", "missing", "line")]),
        json!([excerpt("exit", "line", "answer")]),
        json!([excerpt("unused", "omitted", "omitted")]),
        json!([whole, whole]),
        json!([whole, excerpt("hall", "line", "line")]),
        json!([excerpt("hall", "answer", "pause"), whole]),
        json!(vec![whole.clone(); 201]),
    ] {
        for (action, mut payload) in [
            ("sidesSave", draft()),
            ("sidesPdf", render()),
            ("sidesPreview", render()),
            ("sidesText", render()),
        ] {
            payload["plan"]["excerpts"] = ranges.clone();
            reject(&mut store, action, payload, "invalid");
        }
    }
    assert_eq!(call(&mut store, "sidesList", json!({"id":"p"})), json!([]));
    // Silent roles and adjacent ranges can be intentional for physical performance.
    let mut silent = draft();
    silent["plan"]["excerpts"] = json!([
        excerpt("hall", "before", "before"),
        excerpt("hall", "entrance", "entrance")
    ]);
    let saved = call(&mut store, "sidesSave", silent);
    let mut request = render();
    request["plan"] = saved["plan"].clone();
    call(&mut store, "sidesPreview", request);
}

#[test]
fn editor_only_managed_workspace_access_is_live_and_old_scripts_remain_retrievable() {
    let mut store = Store::open(":memory:").unwrap();
    let users = [
        ("admin", Role::Admin),
        ("owner", Role::Editor),
        ("crew", Role::Editor),
        ("guest", Role::Editor),
        ("reader", Role::Reviewer),
    ]
    .map(|(username, role)| Account {
        username: username.into(),
        display_name: username.into(),
        role,
    });
    store.enable_project_access().unwrap();
    let mut managed = |i: usize, action: &str, payload: Value| {
        store.managed_call(&users[i], &users, action, payload)
    };
    let mut original = managed(1, "save", json!({"project":script()})).unwrap();
    let mut acl = json!({"id":"p","version":1,"owner":"owner","members":[
        {"username":"reader","access":"reviewer"},{"username":"crew","access":"editor"}
    ]});
    managed(1, "updateProjectAccess", acl.clone()).unwrap();
    let saved = managed(1, "sidesSave", draft()).unwrap();
    for actor in [0, 2] {
        assert_eq!(managed(actor, "sidesGet", reference()).unwrap(), saved);
        managed(actor, "sidesPreview", render()).unwrap();
        managed(actor, "sidesText", render()).unwrap();
    }
    for actor in [3, 4] {
        for (command, payload) in commands() {
            assert_eq!(
                managed(actor, command, payload).unwrap_err().code(),
                "forbidden",
                "{command}"
            );
        }
    }
    let mut newer = draft();
    newer["version"] = json!(1);
    newer["name"] = json!("Studio copy");
    assert_eq!(managed(2, "sidesSave", newer).unwrap()["version"], 2);
    original["title"] = json!("Working draft");
    managed(1, "save", json!({"project":original})).unwrap();
    let get = json!({"id":"p","revision":1});
    assert_eq!(
        managed(2, "get", get.clone()).unwrap()["title"],
        "PRIVATE PROJECT"
    );
    acl["members"][1]["access"] = json!("reviewer");
    acl["version"] = json!(2);
    managed(1, "updateProjectAccess", acl).unwrap();
    for (command, payload) in commands() {
        assert_eq!(
            managed(2, command, payload).unwrap_err().code(),
            "forbidden",
            "{command}"
        );
    }
    assert_eq!(managed(2, "get", get).unwrap_err().code(), "forbidden");
    managed(1, "archive", json!({"id":"p","revision":2})).unwrap();
    for (command, payload) in commands() {
        assert_eq!(
            managed(1, command, payload).unwrap_err().code(),
            "forbidden",
            "{command}"
        );
    }
}

#[test]
fn workspace_reviewers_cannot_access_sides_and_archived_drafts_survive_unarchive() {
    let mut store = setup();
    let reader = Account {
        username: "reader".into(),
        display_name: "Reader".into(),
        role: Role::Reviewer,
    };
    let saved = store.workspace_call(None, "sidesSave", draft()).unwrap();
    assert!(
        !store
            .workspace_call(Some(&reader), "get", json!({"id":"p"}))
            .unwrap()
            .to_string()
            .contains("PRIVATE DRAFT")
    );
    for (command, request) in commands() {
        assert_eq!(
            store
                .workspace_call(Some(&reader), command, request)
                .unwrap_err()
                .code(),
            "forbidden",
            "{command}"
        );
    }
    call(&mut store, "archive", json!({"id":"p","revision":1}));
    for (command, request) in commands() {
        reject(&mut store, command, request, "not_found");
    }
    call(&mut store, "unarchive", json!({"id":"p","revision":2}));
    assert_eq!(call(&mut store, "sidesGet", reference()), saved);
    reject(&mut store, "sidesPreview", render(), "conflict");
}

#[test]
fn requests_never_accept_replacement_scripts_or_unchecked_layouts() {
    let mut store = setup();
    for (command, mut request) in commands() {
        request["project"] = script();
        reject(&mut store, command, request, "invalid");
    }
    for (path, bad) in [
        ("/plan/characterId", json!("missing")),
        ("/plan/paper", json!("legal")),
        ("/plan/title", json!(" ")),
        ("/plan/role", json!("")),
        ("/plan/title", json!("è".repeat(33))),
        ("/plan/role", json!("o".repeat(65))),
        ("/plan/recipient", json!("あ".repeat(33))),
        ("/plan/recipient", json!("First\nSecond")),
        ("/plan/role", json!("Role\u{2028}Other")),
        ("/plan/title", json!("Hidden\u{2029}Title")),
        ("/plan/excerpts/0/direction", json!("a\tb")),
        ("/plan/excerpts/0/direction", json!("é".repeat(201))),
        ("/plan/revealCast", json!(1)),
        ("/plan/highlight", Value::Null),
    ] {
        let mut req = render();
        *req.pointer_mut(path).unwrap() = bad;
        reject(&mut store, "sidesPreview", req, "invalid");
    }
    let mut extra = render();
    extra["plan"]["excerpts"][0]["lines"] = json!([{"text":"Unsafe"}]);
    reject(&mut store, "sidesPdf", extra, "invalid");
    let mut draft = draft();
    for (key, bad) in [
        ("key", json!("")),
        ("key", json!(Uuid::nil().to_string())),
        ("name", json!(" ")),
        ("name", json!("x".repeat(97))),
        ("name", json!("one\nmore")),
        ("version", json!(-1)),
    ] {
        let mut invalid = draft.clone();
        invalid[key] = bad;
        reject(&mut store, "sidesSave", invalid, "invalid");
    }
    draft["plan"]["title"] = json!("á".repeat(32));
    draft["plan"]["role"] = json!("R".repeat(64));
    draft["plan"]["recipient"] = json!("A".repeat(96));
    draft["plan"]["excerpts"][0]["direction"] = json!("é".repeat(200));
    draft["name"] = json!("b".repeat(96));
    call(&mut store, "sidesSave", draft);
}

#[test]
fn at_capacity_existing_drafts_can_still_be_updated_and_deletion_frees_a_slot() {
    let mut store = setup();
    call(&mut store, "sidesSave", draft());
    let mut duplicate_name = draft();
    for _ in 1..256 {
        duplicate_name["key"] = json!(Uuid::new_v4().to_string());
        call(&mut store, "sidesSave", duplicate_name.clone());
    }
    let mut extra = draft();
    extra["key"] = json!(Uuid::new_v4().to_string());
    reject(&mut store, "sidesSave", extra.clone(), "invalid");
    let mut update = draft();
    update["version"] = json!(1);
    assert_eq!(call(&mut store, "sidesSave", update)["version"], 2);
    call(
        &mut store,
        "sidesDelete",
        json!({"id":"p","key":KEY,"version":2}),
    );
    assert_eq!(call(&mut store, "sidesSave", extra)["version"], 1);
    assert_eq!(
        call(&mut store, "sidesList", json!({"id":"p"}))
            .as_array()
            .unwrap()
            .len(),
        256
    );
}

#[test]
fn caps_apply_to_total_paragraphs_and_excerpts_including_disjoint_ranges() {
    let mut script = script();
    script["scenes"][0]["blocks"] = Value::Array(
        (0..20_001)
            .map(|i| json!({"id":format!("b{i}"),"kind":"action","speaker":"","text":"Cue."}))
            .collect(),
    );
    let mut store = Store::open(":memory:").unwrap();
    call(&mut store, "save", json!({"project":script}));
    let mut draft = draft();
    let mut parts: Vec<Value> = (0..200)
        .map(|i| {
            excerpt(
                "hall",
                &format!("b{}", 100 * i),
                &format!("b{}", 100 * i + 99),
            )
        })
        .collect();
    parts.push(excerpt("hall", "b20000", "b20000"));
    draft["plan"]["excerpts"] = json!(parts);
    reject(&mut store, "sidesSave", draft.clone(), "invalid");
    parts.pop();
    parts[199]["lastId"] = json!("b20000");
    draft["plan"]["excerpts"] = json!(parts);
    reject(&mut store, "sidesSave", draft.clone(), "invalid");
    draft["plan"]["excerpts"][199]["lastId"] = json!("b19999");
    assert_eq!(call(&mut store, "sidesSave", draft)["version"], 1);
}

#[test]
fn sides_across_growth_and_return_keep_draft_identity_and_only_load_requested_text() {
    let mut store = setup();
    let first = call(&mut store, "sidesSave", draft());
    let mut large = call(&mut store, "get", json!({"id":"p"}));
    large["scenes"][0]["blocks"].as_array_mut().unwrap().insert(
        2,
        json!({"id":"middle","kind":"action","speaker":"","text":"A pause."}),
    );
    let mut notes = Vec::new();
    for i in 0..525 {
        let id = format!("tail{i}");
        let before = format!("Internal {} {i}", "x".repeat(16500));
        notes.push(json!({"id":id,"before":before,"after":""}));
        large["scenes"].as_array_mut().unwrap().push(json!({
            "id":id,"title":format!("Departure {i}"),"heading":"","synopsis":"","notes":before,"status":"draft",
            "choices":[],"blocks":[{"id":format!("line{i}"),"speaker":"","kind":"action","text":format!("Street {i}."),
                "meta":{"listener":"lead"}}]
        }));
    }
    assert!(large.to_string().len() > 8 * 1024 * 1024);
    call(
        &mut store,
        "expandScript",
        json!({"id":"p","revision":1,"project":large}),
    );
    assert_eq!(call(&mut store, "sidesGet", reference()), first);
    let mut source = json!({"id":"p","revision":2,"characterId":"lead","offset":0,"excerpts":plan()["excerpts"]});
    let catalog = call(&mut store, "sidesCatalog", source.clone());
    assert_eq!(catalog["rows"][0]["speaking"], 1);
    assert_eq!(
        catalog["rows"][0]["spans"],
        json!([{"index":1,"first":1,"last":4,"spoken":1,"nonblank":true}])
    );
    assert_eq!(catalog["rows"][1]["number"], "02");
    assert_eq!(catalog["rows"][2]["number"], "04");
    for token in [
        "A pause.",
        "Are we alone?",
        "PRIVATE OMITTED",
        "PRIVATE NOTE",
        "PRIVATE BIOGRAPHY",
        "PRIVATE TRANSLATION",
        "Internal ",
    ] {
        assert!(!catalog.to_string().contains(token));
    }
    assert!(catalog["next"].as_u64().unwrap() < catalog["total"].as_u64().unwrap());
    source["offset"] = catalog["next"].clone();
    let tail = call(&mut store, "sidesCatalog", source.clone());
    assert_eq!(tail["next"], tail["total"]);
    let last = tail["rows"].as_array().unwrap().last().unwrap();
    assert_eq!(last["number"], "528");
    assert_eq!(last["present"], true);
    assert_eq!(last["speaking"], 0);
    for (word, positions) in [
        ("sTrEEt 524.", json!([527])),
        ("PRIVATE SPOILER", json!([])),
        ("PRIVATE TRANSLATION", json!([])),
        ("alone?", json!([0])),
    ] {
        assert_eq!(
            call(
                &mut store,
                "sidesSearch",
                json!({"id":"p","revision":2,"query":word})
            )["positions"],
            positions
        );
    }
    let scene = json!({"id":"p","revision":2,"sceneId":"hall"});
    let current = call(&mut store, "sidesScene", scene.clone());
    assert!(current.to_string().contains("A pause."));
    for hidden in [
        "PRIVATE TRANSLATION",
        "PRIVATE NOTE",
        "PRIVATE LINE NOTE",
        "PRIVATE OPTION",
        "PRIVATE BIOGRAPHY",
    ] {
        assert!(!current.to_string().contains(hidden));
    }
    let mut earlier = scene.clone();
    earlier["sourceRevision"] = json!(1);
    assert!(
        !call(&mut store, "sidesScene", earlier)
            .to_string()
            .contains("A pause.")
    );
    assert_eq!(
        call(
            &mut store,
            "sidesScene",
            json!({"id":"p","revision":2,"sceneId":"unused"})
        ),
        Value::Null
    );
    let comparison = json!({"id":"p","revision":2,"sourceRevision":1,"plan":plan()});
    assert_eq!(
        call(&mut store, "sidesCompare", comparison.clone())["changed"],
        json!([false, true])
    );
    let mut next = draft();
    next["version"] = json!(1);
    reject(&mut store, "sidesSave", next.clone(), "conflict");
    next["revision"] = json!(2);
    let updated = call(&mut store, "sidesSave", next.clone());
    assert_eq!(updated["key"], KEY);
    assert_eq!(updated["version"], 2);
    reject(&mut store, "sidesSave", next, "conflict");
    let mut render = render();
    render["revision"] = json!(2);
    let plain = call(&mut store, "sidesText", render.clone());
    assert!(plain.as_str().unwrap().contains("A pause."));
    assert!(!plain.as_str().unwrap().contains("PRIVATE"));
    assert!(
        !call(&mut store, "sidesPreview", render.clone())
            .to_string()
            .contains("PRIVATE")
    );
    assert!(
        STANDARD
            .decode(call(&mut store, "sidesPdf", render).as_str().unwrap())
            .unwrap()
            .starts_with(b"%PDF-")
    );
    call(
        &mut store,
        "saveScriptCards",
        json!({"id":"p","revision":2,"notes":notes}),
    );
    reject(&mut store, "sidesCatalog", source, "conflict");
    reject(&mut store, "sidesScene", scene, "conflict");
    reject(&mut store, "sidesCompare", comparison, "conflict");
    call(&mut store, "compactScript", json!({"id":"p","revision":3}));
    assert_eq!(call(&mut store, "sidesGet", reference()), updated);
    let back = json!({"id":"p","revision":4,"sourceRevision":2,"plan":plan()});
    assert_eq!(
        call(&mut store, "sidesCompare", back)["changed"],
        json!([false, false])
    );
    assert_eq!(
        call(
            &mut store,
            "sidesScene",
            json!({"id":"p","revision":4,"sourceRevision":2,"sceneId":"hall"})
        ),
        current
    );
}

#[test]
fn sides_review_only_compares_visible_context_and_flags_disappearing_ranges() {
    let mut store = setup();
    let mut next = call(&mut store, "get", json!({"id":"p"}));
    next["characters"][1]["name"] = json!("New reader");
    next["scenes"][0]["heading"] = json!("EXT. DOOR");
    next["scenes"][0]["blocks"][2]["meta"]["direction"] = json!("Another internal direction");
    next["scenes"][1]["productionNumber"] = json!("2");
    next["scenes"][1]["omitted"] = json!(true);
    call(&mut store, "save", json!({"project":next}));
    for (headings, names, changed) in [
        (false, false, false),
        (true, false, true),
        (false, true, true),
    ] {
        let mut review = plan();
        review["includeHeadings"] = json!(headings);
        review["revealCast"] = json!(names);
        let q = json!({"id":"p","revision":2,"sourceRevision":1,"plan":review});
        assert_eq!(
            call(&mut store, "sidesCompare", q)["changed"],
            json!([true, changed])
        );
    }
}
