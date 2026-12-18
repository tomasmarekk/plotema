use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};
use std::collections::BTreeSet;

fn id() -> Value {
    json!({"id":"film"})
}

fn project() -> Value {
    json!({
    "id":"film","title":"Harbor","updatedAt":0,"revision":0,
    "characters":[{"id":"a","name":"Oak","color":"#121212","description":""}],
    "scenes":[
        {"id":"port","title":"Port","heading":"","synopsis":"","notes":"","status":"final",
         "blocks":[
            {"id":"intro","kind":"action","speaker":"","text":"Fog."},
            {"id":"cue","kind":"parenthetical","speaker":"","text":"softly"},
            {"id":"words","kind":"dialogue","speaker":"a","text":"We're late.",
             "timing":{"durationMs":1520},"meta":{"voice":"recorded","assignee":"Writer","translations":{
                "fr":{"status":"final","text":"En retard."},"de":{"status":"draft","text":"Spät."}}}},
            {"id":"fade","kind":"transition","speaker":"","text":"CUT TO:"}],
         "choices":[{"id":"go","label":"Sail","target":"sea","condition":"wind","effect":"departed",
            "translations":{"fr":{"status":"final","text":"Partir"}}}]},
        {"id":"sea","title":"Sea","heading":"","synopsis":"","notes":"","status":"draft","blocks":[],"choices":[]}
    ]})
}

fn setup() -> Store {
    let mut store = Store::open(":memory:").unwrap();
    store.call("save", json!({"project":project()})).unwrap();
    store
}

fn input(line: &str, text: &str, shared: bool) -> Value {
    json!({"id":"film","lineId":line,"text":text,"note":"Private context","shared":shared,"revision":1})
}

fn update(item: &Value, text: &str, shared: bool) -> Value {
    let mut request = input(item["lineId"].as_str().unwrap(), text, shared);
    request["altId"] = item["altId"].clone();
    request["version"] = item["version"].clone();
    request
}

fn notice(item: &Value) -> Value {
    json!({"id":"film","altId":item["altId"],"version":item["version"]})
}

fn pin(item: &Value) -> Value {
    let mut request = notice(item);
    request["lineId"] = item["lineId"].clone();
    request
}

fn batch(revision: i64, items: &[&Value]) -> Value {
    let picks: Vec<_> = items
        .iter()
        .map(|item| json!({"altId":item["altId"],"version":item["version"]}))
        .collect();
    json!({"id":"film","revision":revision,"picks":picks})
}

fn create(store: &mut Store, line: &str, text: &str) -> Value {
    store
        .call("alternateSave", input(line, text, false))
        .unwrap()
}

fn page(store: &mut Store, line: &str) -> Value {
    store
        .call("alternatePage", json!({"id":"film","lineId":line}))
        .unwrap()["items"]
        .clone()
}

fn check(store: &mut Store, action: &str, request: Value, code: &str) {
    assert_eq!(
        store.call(action, request).unwrap_err().code(),
        code,
        "{action}"
    );
}

#[test]
fn legacy_alternates_and_retained_wording_round_trip_styles_after_reopen() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("alternates.sqlite");
    let mut store = Store::open(&path).unwrap();
    let mut p = project();
    let spans = json!([{"start":6,"end":10,"bold":true,"underline":true}]);
    p["scenes"][0]["blocks"][2]["emphasis"] = spans.clone();
    let original = store.call("save", json!({"project":p})).unwrap();
    let same = create(&mut store, "words", "We're late.");
    check(&mut store, "alternateApply", batch(1, &[&same]), "invalid");
    assert_eq!(store.call("get", id()).unwrap(), original);
    store.call("alternateDelete", notice(&same)).unwrap();
    let option = create(&mut store, "words", "We're 🚢.");
    let rewrite = create(&mut store, "words", "No");
    drop(store);
    // Simulate an existing workspace containing proposals before the new table.
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute_batch("DROP TRIGGER clear_alternate_emphasis; DROP TABLE alternate_emphasis;")
        .unwrap();
    let mut store = Store::open(&path).unwrap();
    let edited = store.call("alternateApply", batch(1, &[&option])).unwrap();
    assert_eq!(
        edited["scenes"][0]["blocks"][2]["emphasis"],
        json!([{"start":6,"end":8,"bold":true,"underline":true}])
    );
    let edited = store.call("alternateApply", batch(2, &[&rewrite])).unwrap();
    assert!(edited["scenes"][0]["blocks"][2].get("emphasis").is_none());
    drop(store);
    let mut store = Store::open(&path).unwrap();
    let items = page(&mut store, "words");
    let parked = items
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["text"] == "We're late.")
        .unwrap();
    assert_eq!(parked["emphasis"], spans);
    assert_eq!(parked["shared"], false);
    let restored = store.call("alternateApply", batch(3, &[parked])).unwrap();
    assert_eq!(restored["scenes"][0]["blocks"][2]["emphasis"], spans);
    let unstyled = page(&mut store, "words");
    let plain = unstyled
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["text"] == "No")
        .unwrap();
    assert_eq!(plain["altId"], rewrite["altId"]);
    assert_eq!(plain["emphasis"], json!([]));
    assert_ne!(plain["version"], rewrite["version"]);
    let mut req = update(parked, "Now we're late.", false);
    req["revision"] = json!(4);
    let updated = store.call("alternateSave", req).unwrap();
    assert_eq!(
        updated["emphasis"],
        json!([{"start":10,"end":14,"bold":true,"underline":true}])
    );
    store.call("alternateDelete", notice(&updated)).unwrap();
    let db = rusqlite::Connection::open(&path).unwrap();
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM alternate_emphasis WHERE alt_id=?1",
            [updated["altId"].as_str().unwrap()],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
fn one_revision_for_all_kinds_preserves_other_content_and_the_discarded_wording() {
    let mut store = setup();
    let alternatives: Vec<_> = [
        ("intro", "action", "Rain."),
        ("cue", "parenthetical", "loudly"),
        ("words", "dialogue", "We're early."),
        ("fade", "transition", "DISSOLVE TO:"),
        ("go", "choices", ""),
    ]
    .into_iter()
    .map(|(line, kind, words)| {
        let proposal = create(&mut store, line, words);
        assert_eq!(proposal["author"], json!({"kind":"desktop"}));
        assert_eq!(proposal["kind"], kind);
        assert_eq!(proposal["owned"], true);
        assert_eq!(proposal["version"], 1);
        assert_eq!(proposal["revision"], 1);
        assert!(proposal["updatedAt"].as_i64().unwrap() > 0);
        proposal
    })
    .collect();
    let picks: Vec<_> = alternatives.iter().collect();
    assert_eq!(
        store
            .call("history", id())
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let result = store.call("alternateApply", batch(1, &picks)).unwrap();
    assert_eq!(result["revision"], 2);
    let scene = &result["scenes"][0];
    assert_eq!(scene["status"], "final");
    let row = &scene["blocks"][2];
    assert_eq!(row["text"], "We're early.");
    assert_eq!(row["timing"]["durationMs"], 1520);
    assert_eq!(row["speaker"], "a");
    assert_eq!(row["meta"]["assignee"], "Writer");
    assert_eq!(row["meta"]["status"], "review");
    assert_eq!(row["meta"]["voice"], "pickup");
    assert_eq!(row["meta"]["translations"]["fr"]["status"], "review");
    assert_eq!(row["meta"]["translations"]["de"]["status"], "draft");
    let choice = &scene["choices"][0];
    assert_eq!(choice["label"], "");
    assert_eq!(choice["effect"], "departed");
    assert_eq!(choice["target"], "sea");
    assert_eq!(choice["translations"]["fr"]["status"], "review");
    for item in &alternatives {
        let rows = page(&mut store, item["lineId"].as_str().unwrap());
        let rows = rows.as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows.contains(item));
        assert!(
            rows.iter()
                .any(|r| r["text"] == item["baseText"] && r["shared"] == false && r["note"] == "")
        );
    }
    let history = store
        .call(
            "lineHistory",
            json!({"id":"film","revision":2,"lineId":"go"}),
        )
        .unwrap();
    assert_eq!(history["entries"][0]["line"]["text"], "");
    assert_eq!(history["entries"][1]["line"]["text"], "Sail");
    let exported = store
        .call("export", json!({"project":result,"format":"json"}))
        .unwrap();
    for hidden in ["alternates", "Private context", "We're late."] {
        assert!(!exported.as_str().unwrap().contains(hidden));
    }
    let restored = store
        .call(
            "restore",
            json!({"id":"film","revision":2,"fromRevision":1}),
        )
        .unwrap();
    assert_eq!(restored["scenes"], project()["scenes"]);
    assert_eq!(page(&mut store, "go").as_array().unwrap().len(), 2);
}

#[test]
fn cue_only_rechecks_following_dialogue_and_unchanged_replacement_is_rejected() {
    let mut store = setup();
    let cue = create(&mut store, "cue", "firmly");
    let empty = create(&mut store, "go", "Sail");
    check(
        &mut store,
        "alternateApply",
        batch(1, &[&cue, &empty]),
        "invalid",
    );
    assert_eq!(page(&mut store, "cue"), json!([cue]));
    let result = store.call("alternateApply", batch(1, &[&cue])).unwrap();
    assert_eq!(result["scenes"][0]["blocks"][2]["meta"]["voice"], "pickup");
    assert_eq!(result["scenes"][0]["blocks"][2]["meta"]["status"], "review");
    assert_eq!(
        result["scenes"][0]["blocks"][2]["meta"]["translations"]["fr"]["status"],
        "review"
    );
    assert_eq!(
        result["scenes"][0]["choices"],
        project()["scenes"][0]["choices"]
    );
    check(&mut store, "alternateApply", batch(2, &[&cue]), "invalid");
}

#[test]
fn stable_target_moves_between_scenes_and_keeps_its_original_revision_and_wording() {
    let mut store = setup();
    let proposal = create(&mut store, "words", "Stay.");
    let mut current = store.call("get", id()).unwrap();
    let mut line = current["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .remove(2);
    line["text"] = json!("Wait.");
    current["scenes"][1]["blocks"] = json!([line]);
    store.call("save", json!({"project":current})).unwrap();
    let mut request = update(&proposal, "Leave.", false);
    check(&mut store, "alternateSave", request.clone(), "conflict");
    request["revision"] = json!(2);
    let edited = store.call("alternateSave", request).unwrap();
    assert_eq!(edited["revision"], 1);
    assert_eq!(edited["version"], 2);
    assert_eq!(edited["baseText"], "We're late.");
    check(
        &mut store,
        "alternateApply",
        batch(1, &[&edited]),
        "conflict",
    );
    let saved = store.call("alternateApply", batch(2, &[&edited])).unwrap();
    assert_eq!(saved["scenes"][1]["blocks"][0]["text"], "Leave.");
    assert!(
        page(&mut store, "words")
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["revision"] == 2 && v["text"] == "Wait.")
    );
}

#[test]
fn missing_and_retyped_targets_do_not_cause_partial_writes() {
    for removed in [true, false] {
        let mut store = setup();
        let first = create(&mut store, "intro", "Warm.");
        let other = create(&mut store, "fade", "Cut.");
        let mut project = store.call("get", id()).unwrap();
        if removed {
            project["scenes"][0]["blocks"].as_array_mut().unwrap().pop();
        } else {
            project["scenes"][0]["blocks"][3]["kind"] = json!("action");
        }
        let current = store.call("save", json!({"project":project})).unwrap();
        let before = store.call("alternatePage", id()).unwrap();
        check(
            &mut store,
            "alternateApply",
            batch(2, &[&first, &other]),
            "invalid",
        );
        assert_eq!(store.call("get", id()).unwrap(), current);
        assert_eq!(store.call("alternatePage", id()).unwrap(), before);
        store.call("alternateDelete", notice(&other)).unwrap();
        assert_eq!(page(&mut store, "fade"), json!([]));
    }
}

fn users() -> [Account; 4] {
    [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
        ("editor", Role::Editor),
    ]
    .map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: "André".into(),
    })
}

#[test]
fn visibility_versions_and_personal_preference_never_leak_even_to_other_editors() {
    let mut store = setup();
    let [admin, writer, reader, editor] = &users();
    let mut call = |actor: &Account, action: &str, payload: Value| {
        store.workspace_call(Some(actor), action, payload)
    };
    let own = call(
        writer,
        "alternateSave",
        input("words", "Into the mist", false),
    )
    .unwrap();
    let hidden = call(editor, "alternateIndex", id()).unwrap();
    assert_eq!(hidden, json!({"head":1,"version":0,"lines":[]}));
    assert_eq!(
        call(admin, "alternatePage", id()).unwrap()["items"],
        json!([])
    );
    assert_eq!(
        call(editor, "alternateDelete", notice(&own))
            .unwrap_err()
            .code(),
        "alternateConflict"
    );
    let public = call(writer, "alternateSave", update(&own, "Public", true)).unwrap();
    assert_eq!(
        public["author"],
        json!({"kind":"account","username":"writer","displayName":"André"})
    );
    assert_eq!(
        call(editor, "alternateDelete", notice(&public))
            .unwrap_err()
            .code(),
        "forbidden"
    );
    assert_eq!(
        call(editor, "alternateSave", update(&public, "Other", false))
            .unwrap_err()
            .code(),
        "forbidden"
    );
    let editor_before = call(editor, "alternatePage", id()).unwrap();
    assert_eq!(editor_before["items"][0]["owned"], false);
    call(writer, "alternatePrefer", pin(&public)).unwrap();
    assert_eq!(call(editor, "alternatePage", id()).unwrap(), editor_before);
    call(editor, "alternatePrefer", pin(&public)).unwrap();
    let index = call(editor, "alternateIndex", id()).unwrap();
    assert_eq!(
        index["lines"][0],
        json!({"kind":"dialogue","lineId":"words","count":1,"mine":0,"shared":1,"preferred":public["altId"]})
    );
    let private = call(
        writer,
        "alternateSave",
        update(&public, "Private again", false),
    )
    .unwrap();
    assert_eq!(
        call(editor, "alternateIndex", id()).unwrap()["lines"],
        json!([])
    );
    assert_eq!(
        call(editor, "alternateApply", batch(1, &[&public]))
            .unwrap_err()
            .code(),
        "alternateConflict"
    );
    assert_eq!(
        call(
            editor,
            "alternatePage",
            json!({"id":"film","version":index["version"]})
        )
        .unwrap_err()
        .code(),
        "alternateConflict"
    );
    let again = call(
        writer,
        "alternateSave",
        update(&private, "Shared again", true),
    )
    .unwrap();
    assert_eq!(again["preferred"], true);
    assert_eq!(
        call(editor, "alternatePage", id()).unwrap()["items"][0]["preferred"],
        false
    );
    assert_eq!(
        call(editor, "alternateIndex", id()).unwrap()["lines"][0]["preferred"],
        Value::Null
    );
    call(editor, "alternatePrefer", pin(&again)).unwrap();
    call(writer, "alternateDelete", notice(&again)).unwrap();
    assert_eq!(
        call(editor, "alternateIndex", id()).unwrap()["lines"],
        json!([])
    );
    for action in [
        "alternateIndex",
        "alternatePage",
        "alternateSave",
        "alternateDelete",
        "alternatePrefer",
        "alternateApply",
    ] {
        assert_eq!(call(reader, action, id()).unwrap_err().code(), "forbidden");
    }
}

#[test]
fn managed_editor_applies_without_taking_ownership_and_keeps_old_text_privately() {
    let mut store = Store::open(":memory:").unwrap();
    let users = users();
    let [admin, writer, reader, editor] = &users;
    store.enable_project_access().unwrap();
    let mut call = |actor: &Account, action: &str, payload: Value| {
        store.managed_call(actor, &users, action, payload)
    };
    call(writer, "save", json!({"project":project()})).unwrap();
    let grant = |version, access| {
        json!({"id":"film","version":version,"owner":"writer","members":[
            {"username":"reader","access":"reviewer"},{"username":"editor","access":access}
        ]})
    };
    call(writer, "updateProjectAccess", grant(1, "editor")).unwrap();
    let shared = call(writer, "alternateSave", input("go", "Leave port.", true)).unwrap();
    let saved = call(editor, "alternateApply", batch(1, &[&shared])).unwrap();
    assert_eq!(saved["revision"], 2);
    assert_eq!(saved["scenes"][0]["choices"][0]["label"], "Leave port.");
    let rows = call(editor, "alternatePage", id()).unwrap();
    let old = rows["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["owned"] == true)
        .unwrap();
    assert_eq!(old["author"]["username"], "editor");
    assert_eq!(old["shared"], false);
    assert_eq!(old["text"], "Sail");
    assert_eq!(
        call(writer, "alternatePage", id()).unwrap()["items"],
        json!([shared])
    );
    assert_eq!(
        call(admin, "alternateIndex", id()).unwrap()["lines"][0]["count"],
        1
    );
    let log = call(editor, "history", id()).unwrap();
    assert_eq!(log[0]["author"]["username"], "editor");
    call(writer, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    for actor in [editor, reader] {
        for action in [
            "alternateIndex",
            "alternatePage",
            "alternateSave",
            "alternateDelete",
            "alternatePrefer",
            "alternateApply",
        ] {
            assert_eq!(call(actor, action, id()).unwrap_err().code(), "forbidden");
        }
    }
}

#[test]
fn independent_connections_detect_stale_items_pins_and_heads_then_recover_after_archive() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("studio.sqlite");
    let mut a = Store::open(&path).unwrap();
    a.call("save", json!({"project":project()})).unwrap();
    let old = create(&mut a, "words", "Stay.");
    let mut b = Store::open(&path).unwrap();
    let updated = b.call("alternateSave", update(&old, "Go.", false)).unwrap();
    for (action, request) in [
        ("alternateSave", update(&old, "Wait.", false)),
        ("alternateDelete", notice(&old)),
        ("alternatePrefer", pin(&old)),
        ("alternateApply", batch(1, &[&old])),
    ] {
        check(&mut a, action, request, "alternateConflict");
    }
    a.call("alternatePrefer", pin(&updated)).unwrap();
    let saved = a.call("alternateApply", batch(1, &[&updated])).unwrap();
    check(&mut b, "alternateApply", batch(1, &[&updated]), "conflict");
    let archived = b
        .call("archive", json!({"id":"film","revision":saved["revision"]}))
        .unwrap();
    for action in [
        "alternateIndex",
        "alternatePage",
        "alternateSave",
        "alternateDelete",
        "alternatePrefer",
        "alternateApply",
    ] {
        check(&mut a, action, id(), "not_found");
    }
    b.call(
        "unarchive",
        json!({"id":"film","revision":archived["revision"]}),
    )
    .unwrap();
    assert_eq!(
        a.call("alternateIndex", id()).unwrap()["lines"][0]["preferred"],
        old["altId"]
    );
    a.call(
        "alternatePrefer",
        json!({"id":"film","lineId":"words","altId":null}),
    )
    .unwrap();
    assert_eq!(
        b.call("alternateIndex", id()).unwrap()["lines"][0]["preferred"],
        Value::Null
    );
}

#[test]
fn index_and_pages_search_visible_wording_notes_and_authors_as_unicode_literals() {
    let mut store = setup();
    let actor = &users()[1];
    let mut call =
        |action: &str, request: Value| store.workspace_call(Some(actor), action, request).unwrap();
    let mut request = input("intro", "ÎLE [o]", false);
    request["note"] = json!("To revisit");
    let alt = call("alternateSave", request);
    call("alternateSave", input("intro", "Morning", false));
    call("alternatePrefer", pin(&alt));
    for (query, expected) in [
        ("îLe", 1),
        ("[o]", 1),
        (".*", 0),
        ("FOG.", 0),
        ("VISIT", 1),
        ("ANDRÉ", 2),
        ("writer", 2),
        ("  ", 2),
    ] {
        let input = json!({"id":"film","query":query});
        let index = call("alternateIndex", input.clone());
        let page = call("alternatePage", input);
        assert_eq!(page["items"].as_array().unwrap().len(), expected, "{query}");
        if expected > 0 {
            assert_eq!(index["lines"][0]["count"], expected);
        } else {
            assert_eq!(index["lines"], json!([]));
        }
    }
    let index = call("alternateIndex", json!({"id":"film","query":"morning"}));
    assert!(index["lines"][0]["preferred"].is_null());
}

#[test]
fn malformed_targets_limits_and_exhausted_retention_space_roll_back_the_batch() {
    let mut store = setup();
    let mut malformed = input("go", "Plan", false);
    malformed["owned"] = json!(true);
    check(&mut store, "alternateSave", malformed, "invalid");
    check(
        &mut store,
        "alternateSave",
        input("absent", "Plan", false),
        "invalid",
    );
    check(
        &mut store,
        "alternateSave",
        input("go", "A\0B", false),
        "invalid",
    );
    check(
        &mut store,
        "alternateSave",
        input("intro", &"x".repeat(65_537), false),
        "alternateLimit",
    );
    let mut too_long = input("go", "Try", false);
    too_long["note"] = json!("🪶".repeat(2001));
    check(&mut store, "alternateSave", too_long, "alternateLimit");
    let first = create(&mut store, "intro", "Warm.");
    let pick = create(&mut store, "go", "Leave");
    check(&mut store, "alternateApply", batch(1, &[]), "invalid");
    check(
        &mut store,
        "alternateApply",
        batch(1, &[&pick, &pick]),
        "invalid",
    );
    check(
        &mut store,
        "alternateApply",
        batch(1, &[&pick; 257]),
        "alternateLimit",
    );
    check(
        &mut store,
        "alternatePrefer",
        json!({"id":"film","lineId":"go"}),
        "invalid",
    );
    check(
        &mut store,
        "alternatePrefer",
        json!({"id":"film","lineId":"go","altId":pick["altId"]}),
        "invalid",
    );
    for i in 1..64 {
        create(&mut store, "go", &format!("Choice {i}"));
    }
    check(
        &mut store,
        "alternateSave",
        input("go", "More", false),
        "alternateLimit",
    );
    let before = store.call("alternateIndex", id()).unwrap();
    check(
        &mut store,
        "alternateApply",
        batch(1, &[&first, &pick]),
        "alternateLimit",
    );
    assert_eq!(store.call("alternateIndex", id()).unwrap(), before);
    assert_eq!(store.call("get", id()).unwrap()["revision"], 1);
}

#[test]
fn an_existing_private_copy_with_its_note_and_pin_is_reused() {
    let mut store = setup();
    let old = create(&mut store, "go", "Sail");
    store.call("alternatePrefer", pin(&old)).unwrap();
    let proposal = create(&mut store, "go", "Wait");
    store
        .call("alternateApply", batch(1, &[&proposal]))
        .unwrap();
    let result = page(&mut store, "go");
    let rows = result.as_array().unwrap();
    assert_eq!(rows.len(), 2);
    let retained = rows.iter().find(|r| r["altId"] == old["altId"]).unwrap();
    assert_eq!(retained["preferred"], true);
    assert_eq!(retained["note"], old["note"]);
}

#[test]
fn cursor_and_byte_budget_work_for_multiple_lines_and_page_version_rejects_later_edits() {
    let mut store = setup();
    let mut expected = BTreeSet::new();
    for n in 0..107 {
        let alt = create(
            &mut store,
            if n % 2 == 0 { "intro" } else { "go" },
            &format!("Line {n}"),
        );
        expected.insert(alt["altId"].as_str().unwrap().to_owned());
    }
    let first = store.call("alternatePage", id()).unwrap();
    assert_eq!(first["items"].as_array().unwrap().len(), 100);
    let next = json!({"id":"film","after":first["nextAfter"],"version":first["version"]});
    let last = store.call("alternatePage", next.clone()).unwrap();
    assert!(last.get("nextAfter").is_none());
    let keys = first["items"]
        .as_array()
        .unwrap()
        .iter()
        .chain(last["items"].as_array().unwrap())
        .map(|r| r["altId"].as_str().unwrap().to_owned())
        .collect::<Vec<_>>();
    assert_eq!(keys, expected.into_iter().collect::<Vec<_>>());
    for _ in 0..10 {
        create(&mut store, "words", &"\"".repeat(65_536));
    }
    let limited = store
        .call("alternatePage", json!({"id":"film","lineId":"words"}))
        .unwrap();
    assert!(limited["items"].as_array().unwrap().len() < 10);
    assert!(limited["nextAfter"].is_string());
    assert!(limited.to_string().len() < 1024 * 1024);
    check(&mut store, "alternatePage", next, "alternateConflict");
}

fn scoped(mut request: Value, scene: &str, position: usize) -> Value {
    request["scope"] = json!({"sceneId":scene,"position":position});
    request
}

#[test]
fn scoped_alternates_change_only_the_pinned_scene_and_preserve_the_old_wording() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("writing.sqlite");
    let mut store = Store::open(&file).unwrap();
    let mut p = project();
    p["scenes"][1]["blocks"] = json!([{"id":"other","kind":"action","speaker":"","text":"Dawn."}]);
    p["scenes"][0]["blocks"][2]["emphasis"] = json!([{"start":6,"end":10,"bold":true}]);
    let saved = store
        .call("createPagedScript", json!({"project":p}))
        .unwrap();
    assert_eq!(saved["revision"], 1);
    let at = |request| scoped(request, "port", 0);
    let first = store
        .call("alternateSave", at(input("words", "We're gone.", false)))
        .unwrap();
    let choice = store
        .call("alternateSave", at(input("go", "Leave", true)))
        .unwrap();
    let second = store
        .call(
            "alternateSave",
            scoped(input("other", "Dusk.", false), "sea", 1),
        )
        .unwrap();
    assert_eq!(first["baseText"], "We're late.");
    let before = page(&mut store, "words");
    check(
        &mut store,
        "alternateSave",
        at(input("other", "Wrong.", false)),
        "invalid",
    );
    check(
        &mut store,
        "alternateApply",
        at(batch(1, &[&first, &second])),
        "invalid",
    );
    assert_eq!(page(&mut store, "words"), before);
    check(
        &mut store,
        "alternateApply",
        scoped(batch(1, &[&first]), "port", 1),
        "not_found",
    );
    let mut forged = at(batch(1, &[&first]));
    forged["scope"]["scene"] = p["scenes"][1].clone();
    check(&mut store, "alternateApply", forged, "invalid");
    let changed = store
        .call("alternateApply", at(batch(1, &[&first, &choice])))
        .unwrap();
    assert_eq!(changed["revision"], 2);
    assert_eq!(changed["position"], 0);
    assert!(changed.get("scenes").is_none());
    let line = &changed["scene"]["blocks"][2];
    assert_eq!(line["text"], "We're gone.");
    assert_eq!(line["timing"]["durationMs"], 1520);
    assert_eq!(line["meta"]["voice"], "pickup");
    assert_eq!(line["meta"]["translations"]["fr"]["status"], "review");
    let branch = &changed["scene"]["choices"][0];
    assert_eq!(branch["target"], "sea");
    assert_eq!(branch["label"], "Leave");
    assert_eq!(branch["translations"]["fr"]["status"], "review");
    drop(store);
    let mut store = Store::open(&file).unwrap();
    check(
        &mut store,
        "alternateApply",
        at(batch(1, &[&first])),
        "conflict",
    );
    let old = page(&mut store, "words")
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["text"] == "We're late.")
        .unwrap()
        .clone();
    assert_eq!(old["shared"], false);
    assert_eq!(old["emphasis"], p["scenes"][0]["blocks"][2]["emphasis"]);
    let restored = store.call("alternateApply", at(batch(2, &[&old]))).unwrap();
    assert_eq!(restored["scene"]["blocks"][2]["emphasis"], old["emphasis"]);
    let other = store
        .call(
            "scriptScene",
            json!({"id":"film","revision":3,"sceneId":"sea","position":1}),
        )
        .unwrap();
    assert_eq!(other["scene"], p["scenes"][1]);
    let events = store
        .call(
            "lineHistory",
            json!({"id":"film","revision":3,"lineId":"words"}),
        )
        .unwrap();
    assert_eq!(events["entries"][1]["line"]["text"], "We're gone.");
}

#[test]
fn scoped_adoption_rechecks_visibility_and_membership_and_retains_a_private_copy() {
    let mut store = Store::open(":memory:").unwrap();
    let users = users();
    let [_, writer, reader, editor] = &users;
    store.enable_project_access().unwrap();
    let mut call = |actor: &Account, action: &str, payload: Value| {
        store.managed_call(actor, &users, action, payload)
    };
    call(writer, "createPagedScript", json!({"project":project()})).unwrap();
    let grant = |version, access| {
        json!({"id":"film","version":version,"owner":"writer","members":[
            {"username":"reader","access":"reviewer"},{"username":"editor","access":access}
        ]})
    };
    call(writer, "updateProjectAccess", grant(1, "editor")).unwrap();
    let at = |req| scoped(req, "port", 0);
    let public = call(writer, "alternateSave", at(input("go", "Leave", true))).unwrap();
    let private = call(writer, "alternateSave", input("words", "Not yet.", false)).unwrap();
    let choose = |item: &Value| at(batch(1, &[item]));
    assert!(call(reader, "alternateApply", choose(&public)).is_err());
    assert!(call(editor, "alternateApply", choose(&private)).is_err());
    let updated = call(writer, "alternateSave", update(&public, "Run", true)).unwrap();
    assert!(call(editor, "alternateApply", choose(&public)).is_err());
    let receipt = call(editor, "alternateApply", choose(&updated)).unwrap();
    assert_eq!(receipt["revision"], 2);
    assert_eq!(receipt["scene"]["choices"][0]["label"], "Run");
    let changes = call(editor, "alternatePage", id()).unwrap();
    let old = changes["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["owned"] == true)
        .unwrap();
    assert_eq!(old["author"]["username"], "editor");
    assert_eq!(old["text"], "Sail");
    assert_eq!(old["shared"], false);
    assert_eq!(
        call(writer, "alternatePage", id()).unwrap()["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    call(writer, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    assert!(call(editor, "alternateApply", at(batch(2, &[old]))).is_err());
    assert_eq!(call(writer, "history", id()).unwrap()[0]["revision"], 2);
}

#[test]
fn report_pages_return_only_selected_lines_and_keep_visibility_and_cursor_checks() {
    let mut store = setup();
    let accounts = users();
    let owner = &accounts[1];
    let peer = &accounts[0];
    for (line, text, shared) in [
        ("intro", "Other scene", true),
        ("words", "Private", false),
        ("words", "Hurry!", true),
        ("go", "Hurry aboard", true),
    ] {
        store
            .workspace_call(Some(owner), "alternateSave", input(line, text, shared))
            .unwrap();
    }
    let request = json!({"id":"film","lineIds":["words","go"],"query":"hurry"});
    let visible = store
        .workspace_call(Some(peer), "alternatePage", request.clone())
        .unwrap();
    let rows = visible["items"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    let next = store
        .workspace_call(
            Some(peer),
            "alternatePage",
            json!({
                "id":"film","lineIds":["words","go"],"version":visible["version"],
                "after":rows[0]["altId"]
            }),
        )
        .unwrap();
    assert_eq!(next["items"], json!([rows[1]]));
    let all = store
        .workspace_call(
            Some(peer),
            "alternatePage",
            json!({
                "id":"film","lineIds":["words","go"]
            }),
        )
        .unwrap();
    assert_eq!(visible, all);
    for input in [
        json!({"id":"film","lineIds":[]}),
        json!({"id":"film","lineId":"go","lineIds":["words"]}),
        json!({"id":"film","lineIds":[""]}),
        json!({"id":"film","lineIds":vec!["go";257]}),
    ] {
        check(&mut store, "alternatePage", input, "invalid");
    }
}

#[test]
fn paged_library_follows_moves_and_keeps_removed_wording_out_of_atomic_adoptions() {
    let mut store = setup();
    let words = create(&mut store, "words", "Here we go.");
    let go = create(&mut store, "go", "Wait");
    let fade = create(&mut store, "fade", "End");
    let mut p = store.call("get", id()).unwrap();
    let blocks = p["scenes"][0]["blocks"].as_array_mut().unwrap();
    blocks.pop();
    let mut moved = blocks.pop().unwrap();
    let text = "\u{96ea}".repeat(240) + "Wayfinder";
    moved["text"] = json!(text);
    p["scenes"][1]["blocks"] = json!([moved]);
    store
        .call(
            "expandScript",
            json!({"id":"film","revision":1,"project":p,
        "requestId":uuid::Uuid::new_v4().to_string()}),
        )
        .unwrap();
    let index = store.call("alternateIndex", id()).unwrap();
    let req = json!({"id":"film","revision":2,"version":index["version"],"lineIds":["words","go","fade"]});
    let result = store.call("alternateTargets", req.clone()).unwrap();
    assert_eq!(result["items"].as_array().unwrap().len(), 2);
    assert_eq!(result["items"][0]["kind"], "choices");
    assert_eq!(result["items"][0]["text"], "Sail");
    let target = &result["items"][1];
    assert_eq!(target["scene"]["id"], "sea");
    assert_eq!(target["sceneIndex"], 1);
    assert_eq!(target["position"], 0);
    assert_eq!(target["speaker"], "Oak");
    assert_eq!(target["text"], "\u{96ea}".repeat(200));
    assert_eq!(target["truncated"], true);
    let mut report = req.clone();
    report["full"] = json!(true);
    let exact = store.call("alternateTargets", report).unwrap();
    assert_eq!(exact["items"][1]["text"], text);
    let mut search = req.clone();
    search["query"] = json!("wayFINDER");
    assert_eq!(
        store.call("alternateTargets", search).unwrap()["items"],
        json!(["words"])
    );
    let apply = |items: &[&Value]| {
        let mut r = batch(2, items);
        r["paged"] = json!(true);
        r
    };
    check(
        &mut store,
        "alternateApply",
        apply(&[&go, &fade]),
        "invalid",
    );
    check(
        &mut store,
        "alternateApply",
        scoped(apply(&[&go]), "port", 0),
        "invalid",
    );
    assert_eq!(store.call("alternateIndex", id()).unwrap(), index);
    let receipt = store.call("alternateApply", apply(&[&words, &go])).unwrap();
    assert_eq!(receipt["revision"], 3);
    assert!(receipt.get("scenes").is_none());
    check(&mut store, "alternateTargets", req, "conflict");
    check(&mut store, "alternateApply", apply(&[&words]), "conflict");
    let mut scene = |position, scene: &str| {
        store
            .call(
                "scriptScene",
                json!({
                    "id":"film","revision":3,"position":position,"sceneId":scene
                }),
            )
            .unwrap()["scene"]
            .clone()
    };
    assert_eq!(scene(0, "port")["choices"][0]["label"], "Wait");
    let dialogue = &scene(1, "sea")["blocks"][0];
    assert_eq!(dialogue["text"], "Here we go.");
    assert_eq!(dialogue["meta"]["voice"], "pickup");
    assert!(
        page(&mut store, "words")
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a["text"] == text && a["shared"] == false)
    );
    assert_eq!(page(&mut store, "fade"), json!([fade]));
}

#[test]
fn paged_targets_enforce_visibility_and_reserved_scenes_roll_back_every_pick() {
    let mut store = Store::open(":memory:").unwrap();
    let users = users();
    let [_, writer, reader, editor] = &users;
    let mut p = project();
    p["scenes"][1]["blocks"] = json!([{"id":"other","kind":"action","speaker":"","text":"Dawn."}]);
    store
        .call("createPagedScript", json!({"project":p}))
        .unwrap();
    let mut call = |actor: &Account, action: &str, payload: Value| {
        store.workspace_call(Some(actor), action, payload)
    };
    call(
        writer,
        "alternateSave",
        input("words", "Still here.", false),
    )
    .unwrap();
    let a = call(writer, "alternateSave", input("go", "Leave", true)).unwrap();
    let b = call(writer, "alternateSave", input("other", "Dusk.", true)).unwrap();
    let version = call(editor, "alternateIndex", id()).unwrap()["version"].clone();
    let req = json!({"id":"film","revision":1,"version":version,"lineIds":["words","go","other"]});
    assert!(call(reader, "alternateTargets", req.clone()).is_err());
    let list = call(editor, "alternateTargets", req.clone()).unwrap();
    assert_eq!(list["items"].as_array().unwrap().len(), 2);
    assert!(!list.to_string().contains("late"));
    call(
        writer,
        "updateSceneReservation",
        json!({"id":"film","sceneId":"sea","edit":{"kind":"reserve","revision":1}}),
    )
    .unwrap();
    let mut picks = batch(1, &[&a, &b]);
    picks["paged"] = json!(true);
    assert_eq!(
        call(editor, "alternateApply", picks.clone())
            .unwrap_err()
            .code(),
        "sceneReserved"
    );
    assert_eq!(call(editor, "alternateTargets", req.clone()).unwrap(), list);
    assert_eq!(
        call(editor, "alternatePage", id()).unwrap()["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    call(writer, "alternateSave", update(&a, "Leave", false)).unwrap();
    assert_eq!(
        call(editor, "alternateTargets", req).unwrap_err().code(),
        "alternateConflict"
    );
    assert!(call(editor, "alternateApply", picks).is_err());
}

#[test]
fn unscoped_proposals_resolve_the_current_paged_source_after_reopening_and_editing() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("library.sqlite");
    let mut store = Store::open(&file).unwrap();
    store
        .call("createPagedScript", json!({"project":project()}))
        .unwrap();
    drop(store);
    let mut reader = Store::open(&file).unwrap();
    let first = create(&mut reader, "go", "Stay");
    assert_eq!(first["baseText"], "Sail");
    let second = create(&mut reader, "words", "We can wait.");
    assert_eq!(second["baseText"], "We're late.");
    check(
        &mut reader,
        "alternateSave",
        input("absent", "Mist", false),
        "invalid",
    );

    let mut writer = Store::open(&file).unwrap();
    writer
        .call(
            "alternateApply",
            scoped(batch(1, &[&first, &second]), "port", 0),
        )
        .unwrap();
    for (line, base) in [("go", "Stay"), ("words", "We can wait.")] {
        let mut next = input(line, "A different reading", false);
        next["revision"] = json!(2);
        let saved = reader.call("alternateSave", next).unwrap();
        assert_eq!(saved["baseText"], base);
        assert_eq!(saved["revision"], 2);
    }
}

#[test]
fn retry_after_reopening_replays_only_the_same_writers_exact_current_batch() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("receipts.sqlite");
    let mut store = Store::open(&file).unwrap();
    let accounts = users();
    let [_, writer, reader, peer] = &accounts;
    let mut p = project();
    p["scenes"][1]["blocks"] = json!([{"id":"other","kind":"action","speaker":"","text":"Dawn."}]);
    store
        .call("createPagedScript", json!({"project":p}))
        .unwrap();
    let mut create = |line: &str, text: &str| {
        store
            .workspace_call(Some(writer), "alternateSave", input(line, text, true))
            .unwrap()
    };
    let a = create("go", "Leave");
    let b = create("other", "Dusk.");
    let mut request = batch(1, &[&a, &b]);
    request["paged"] = json!(true);
    request["requestId"] = json!(uuid::Uuid::new_v4().to_string());
    let saved = store
        .workspace_call(Some(writer), "alternateApply", request.clone())
        .unwrap();
    drop(store);
    let mut store = Store::open(&file).unwrap();
    let mut retry =
        |actor: &Account, body: Value| store.workspace_call(Some(actor), "alternateApply", body);
    assert_eq!(retry(writer, request.clone()).unwrap(), saved);
    assert_eq!(retry(peer, request.clone()).unwrap_err().code(), "conflict");
    assert_eq!(
        retry(reader, request.clone()).unwrap_err().code(),
        "forbidden"
    );
    let mut changed = request.clone();
    changed["picks"].as_array_mut().unwrap().pop();
    assert_eq!(retry(writer, changed).unwrap_err().code(), "conflict");
    let all = store
        .workspace_call(Some(writer), "alternatePage", id())
        .unwrap();
    assert_eq!(all["items"].as_array().unwrap().len(), 4);
    let mut next = input("go", "Hold", false);
    next["revision"] = json!(2);
    let fresh = store
        .workspace_call(Some(peer), "alternateSave", next)
        .unwrap();
    let mut apply = batch(2, &[&fresh]);
    apply["paged"] = json!(true);
    store
        .workspace_call(Some(peer), "alternateApply", apply)
        .unwrap();
    assert_eq!(
        store
            .workspace_call(Some(writer), "alternateApply", request)
            .unwrap_err()
            .code(),
        "conflict"
    );
    assert_eq!(store.call("history", id()).unwrap()[0]["revision"], 3);
}
