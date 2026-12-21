use plotema_core::{Account, Role, Store, build_responses};
use plotema_runtime::responses::Bank;
use serde_json::{Value, json};
use std::process::Command;

fn project() -> Value {
    json!({"id":"p","revision":0,"updatedAt":0,"title":"Hidden production",
    "characters":[{"id":"ann","name":"Ann","description":"Hidden bio","color":"#12ccee"},
    {"id":"lee","name":"Lee","description":"","color":"#11ffee"}],
    "scenes":[{"id":"s","title":"Hidden scene","heading":"","synopsis":"","notes":"Hidden note","status":"final",
        "blocks":[
            {"id":"a","kind":"dialogue","speaker":"ann","text":"I hear it.","meta":{"direction":"Hidden direction","translations":{"fr":{"status":"final","text":"Je l'entends."}}}},
            {"id":"b","kind":"dialogue","speaker":"lee","text":"All aboard.","meta":{"translations":{"fr":{"status":"draft","text":"En voiture."}}}},
            {"id":"c","kind":"dialogue","speaker":"ann","text":"Hidden dialogue"},
            {"id":"d","kind":"action","speaker":"","text":"Hidden action"}
        ],"choices":[]}],
    "variables":[
        {"id":"wait","name":"Minutes","kind":"number","description":"Hidden variable","min":0,"max":60,"initial":0},
        {"id":"other","name":"Hidden domain","kind":"switch","description":"","initial":0}],
    "responses":[{"id":"bell","key":"train.arrival","policy":"rotate","description":"Hidden explanation","cooldownMs":1000,
        "variants":[
            {"id":"double","lineIds":["b","a"],"once":true,"priority":10,"cooldownMs":0,
            "logic":{"mode":"all","tests":[{"variable":"wait","op":"ge","value":10}],"effects":[{"variable":"wait","op":"set","value":0}]}},
            {"id":"plain","lineIds":["a"],"priority":0,"once":false,"cooldownMs":0}]},
        {"id":"other","key":"HiddenEvent","policy":"ordered","description":"","cooldownMs":0,"variants":[]}
    ]})
}
fn options() -> Value {
    json!({"eventIds":["bell"],"locale":"","requireFinal":true,"allowFallback":false})
}
fn build(p: &Value, op: &Value) -> Value {
    build_responses(json!({"project":p,"options":op,"emit":true})).unwrap()
}
fn save() -> (Store, Value) {
    let mut store = Store::open(":memory:").unwrap();
    let saved = store.call("save", json!({"project":project()})).unwrap();
    (store, saved)
}
fn request() -> Value {
    json!({"id":"p","revision":1,"options":options(),"emit":true})
}
fn rehearsal() -> Value {
    json!({"id":"p","revision":1,"eventId":"bell","seed":12,"steps":[
     {"atMs":0,"values":{}},{"atMs":500,"values":{}},{"atMs":1000,"values":{"wait":12}}]})
}

fn trace_request(steps: Value) -> Value {
    json!({"id":"p","revision":1,"trace":json!({"seed":0,"steps":steps}).to_string()})
}

#[test]
fn mixed_event_trace_matches_the_exported_bank_and_keeps_host_edits_on_silence() {
    let mut source = project();
    let events = source["responses"].as_array_mut().unwrap();
    events.push(json!({"id":"update","key":"Train.Delayed","policy":"shuffle","description":"","cooldownMs":0,
        "variants":[{"id":"late","lineIds":["a"],"once":false,"priority":0,"cooldownMs":0,
        "logic":{"mode":"all","tests":[],"effects":[{"variable":"wait","op":"set","value":15}]}},
        {"id":"later","lineIds":["b"],"once":false,"priority":0,"cooldownMs":0,
        "logic":{"mode":"all","tests":[],"effects":[{"variable":"wait","op":"set","value":25}]}}]}));
    let mut store = Store::open(":memory:").unwrap();
    let saved = store.call("save", json!({"project":source})).unwrap();
    let mut opts = options();
    opts["eventIds"] = json!(["bell", "update"]);
    let bank = build(&saved, &opts);
    let runtime = Bank::from_json(bank["content"].as_str().unwrap().as_bytes()).unwrap();
    let q = trace_request(json!([
       {"key":"TRAIN.delayed","atMs":0,"values":{}},
       {"key":"train.arrival","atMs":0,"values":{}},
       {"key":"train.arrival","atMs":999,"values":{"wait":20}},
       {"key":"train.arrival","atMs":1000,"values":{}},
       {"key":"train.delayed","atMs":2000,"values":{}}
    ]));
    let out = store.call("responseTrace", q.clone()).unwrap();
    let raw = q["trace"].as_str().unwrap().as_bytes();
    let cli: Value = serde_json::from_slice(&runtime.trace_json(raw).unwrap()).unwrap();
    assert_eq!(out["trace"], serde_json::from_slice::<Value>(raw).unwrap());
    assert_eq!(out["values"], cli["values"]);
    let rows = out["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 5);
    for (row, decision) in rows.iter().zip(cli["decisions"].as_array().unwrap()) {
        assert_eq!(&row["decision"], decision);
    }
    assert_ne!(
        rows[0]["decision"]["selected"],
        rows[4]["decision"]["selected"]
    );
    assert_eq!(rows[1]["decision"]["selected"], "double");
    assert_eq!(rows[1]["effects"], json!({"wait":0}));
    assert_eq!(rows[2]["decision"]["selected"], Value::Null);
    assert_eq!(rows[2]["decision"]["candidates"][0]["remainingMs"], 1);
    assert_eq!(rows[2]["effects"], json!({}));
    assert_eq!(rows[3]["decision"]["candidates"][0]["reason"], "once");
    assert_eq!(rows[3]["decision"]["selected"], "plain");
    let mut partial = out["trace"]["steps"].clone();
    partial.as_array_mut().unwrap().truncate(4);
    let partial = store.call("responseTrace", trace_request(partial)).unwrap();
    assert_eq!(partial["values"]["wait"], 20);
    assert_eq!(store.call("get", json!({"id":"p"})).unwrap(), saved);
}

#[test]
fn invalid_or_incomplete_traces_never_return_a_partial_run() {
    let (mut db, _) = save();
    for (bad, code) in [
        (json!({"key":"unknown","atMs":1,"values":{}}), "rtUnknown"),
        (
            json!({"key":"HiddenEvent","atMs":1,"values":{}}),
            "rsMissing",
        ),
        (
            json!({"key":"train.arrival","atMs":0,"values":{}}),
            "rtTime",
        ),
        (
            json!({"key":"train.arrival","atMs":9_007_199_254_740_992u64,"values":{}}),
            "rtTime",
        ),
        (
            json!({"key":"train.arrival","atMs":1,"values":{"wait":61}}),
            "rtValues",
        ),
        (
            json!({"key":"train.arrival","atMs":1,"values":{"other":1}}),
            "rtValues",
        ),
    ] {
        let q = trace_request(json!([{"key":"train.arrival","atMs":1,"values":{}},bad]));
        let out = db.call("responseTrace", q).unwrap();
        assert_eq!(out["issue"], code);
        assert_eq!(out["step"], 1);
        assert!(out.get("rows").is_none());
    }
    let mut q = trace_request(json!([]));
    assert_eq!(
        db.call("responseTrace", q.clone()).unwrap()["issue"],
        "rtFormat"
    );
    q["trace"] = json!(
        r#"{"seed":1,"steps":[{"key":"train.arrival","atMs":0,"values":{"wait":1,"wait":2}}]}"#
    );
    assert_eq!(
        db.call("responseTrace", q.clone()).unwrap()["issue"],
        "rtFormat"
    );
    q["trace"] = json!(" ".repeat(2 * 1024 * 1024 + 1));
    assert_eq!(db.call("responseTrace", q).unwrap()["issue"], "rtLimit");
}

#[test]
fn export_is_explicit_minimal_and_replays_identically_without_the_workspace() {
    let (mut store, p) = save();
    let result = store.call("responseBuild", request()).unwrap();
    assert_eq!(result, build(&p, &options()));
    let data = result["content"].as_str().unwrap();
    assert!(!data.contains("Hidden"));
    let bank = Bank::from_json(data.as_bytes()).unwrap();
    assert_eq!(bank.fingerprint(), result["report"]["sha256"]);
    assert_eq!(result["report"]["lines"], 2);
    assert_eq!(bank.line("a").unwrap().name, "Ann");
    assert_eq!(bank.variant("double").unwrap().line_ids, ["b", "a"]);
    let mut session = bank.start(12);
    let mut steps = rehearsal();
    let exact = store.call("responseRehearse", steps.clone()).unwrap();
    assert_eq!(exact["history"][0]["selected"], "plain");
    assert_eq!(exact["history"][1]["selected"], Value::Null);
    assert_eq!(exact["before"]["wait"], 12);
    assert_eq!(exact["values"]["wait"], 0);
    for (i, step) in steps["steps"].as_array().unwrap().iter().enumerate() {
        let d = session
            .fire(
                "train.arrival",
                step["atMs"].as_u64().unwrap(),
                &serde_json::from_value(step["values"].clone()).unwrap(),
            )
            .unwrap();
        assert_eq!(json!(d.selected), exact["history"][i]["selected"]);
        if i == 2 {
            assert_eq!(json!(d), exact["decision"])
        }
    }
    steps["steps"]
        .as_array_mut()
        .unwrap()
        .push(json!({"atMs":2500,"values":{"wait":12}}));
    let again = store.call("responseRehearse", steps).unwrap();
    assert_eq!(again["decision"]["selected"], "plain");
    assert_eq!(again["decision"]["candidates"][0]["reason"], "once");
    assert_eq!(store.call("get", json!({"id":"p"})).unwrap(), p);
}

#[test]
fn localization_approval_fallback_and_excluded_events_are_explicit() {
    let mut op = options();
    op["locale"] = json!("FR");
    let mut p = project();
    let blocked = build(&p, &op);
    assert_eq!(
        blocked["report"]["issues"][0]["code"],
        "rsUnapprovedTranslation"
    );
    assert!(blocked.get("content").is_none());
    op["allowFallback"] = json!(true);
    let result = build(&p, &op);
    assert_eq!(result["report"]["fallback"], 1);
    let doc = result["content"].as_str().unwrap();
    assert!(
        doc.contains("All aboard.")
            && doc.contains("Je l'entends.")
            && !doc.contains("En voiture.")
    );
    p["scenes"][0]["blocks"][1]["meta"]["status"] = json!("draft");
    assert!(build(&p, &op).get("content").is_none());
    op["requireFinal"] = json!(false);
    assert!(
        build(&p, &op)["content"]
            .as_str()
            .unwrap()
            .contains("En voiture.")
    );
    op["eventIds"] = json!(["bell", "other"]);
    assert_eq!(
        build(&p, &op)["report"]["issues"][0]["code"],
        "rsIncomplete"
    );
    for ids in [json!([]), json!(["bell", "bell"]), json!(["unknown"])] {
        op["eventIds"] = ids;
        assert!(build_responses(json!({"project":p,"options":op,"emit":true})).is_err());
    }
}

#[test]
fn broken_references_block_export_and_preview_without_disclosing_a_different_line() {
    for (id, code) in [
        ("gone", "rsGone"),
        ("d", "rsNotDialogue"),
        ("omitted", "rsOmitted"),
        ("blank", "rsBlank"),
        ("nameless", "rsNoSpeaker"),
    ] {
        let mut p = project();
        match id {
            "omitted" => {
                p["scenes"][0]["productionNumber"] = json!("2");
                p["scenes"][0]["omitted"] = json!(true);
            }
            "blank" => p["scenes"][0]["blocks"][0]["text"] = json!("  "),
            "nameless" => p["scenes"][0]["blocks"][0]["speaker"] = json!(""),
            _ => p["responses"][0]["variants"][0]["lineIds"][0] = json!(id),
        }
        let result = build(&p, &options());
        assert_eq!(result["report"]["issues"][0]["code"], code);
        assert!(result.get("content").is_none());
        let mut db = Store::open(":memory:").unwrap();
        db.call("save", json!({"project":p})).unwrap();
        let rehearsal = db.call("responseRehearse", rehearsal()).unwrap();
        assert!(rehearsal.get("decision").is_none());
        assert_eq!(rehearsal["report"]["blocked"], true);
    }
}

#[test]
fn access_control_revision_and_clock_checked_before_export_and_simulation() {
    let (mut db, p) = save();
    for steps in [
        json!([]),
        json!([{"atMs":2,"values":{}},{"atMs":1,"values":{}}]),
        json!([{"atMs":1,"values":{"other":1}}]),
        json!([{"atMs":1,"values":{"wait":-1}}]),
        json!(vec![json!({"atMs":1,"values":{}}); 201]),
    ] {
        let mut bad = rehearsal();
        bad["steps"] = steps;
        assert!(db.call("responseRehearse", bad).is_err());
    }
    let users = [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Editor),
        ("outside", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let [admin, writer, reader, outside] = &users;
    db.enable_project_access().unwrap();
    db.managed_call(admin,&users,"updateProjectAccess",json!({"id":"p","version":0,"owner":"admin","members":[{"username":"writer","access":"editor"},{"username":"reader","access":"reviewer"}]})).unwrap();
    for (action, mut payload) in [
        ("responseBuild", request()),
        ("responseRehearse", rehearsal()),
        (
            "responseCapture",
            json!({"id":"p","revision":1,"trace":"invalid"}),
        ),
        ("responseTestList", json!({"id":"p","revision":1})),
        ("responseTestSave", response_check()),
        (
            "responseTrace",
            trace_request(json!([{"key":"train.arrival","atMs":0,"values":{}}])),
        ),
    ] {
        db.managed_call(writer, &users, action, payload.clone())
            .unwrap();
        for denied in [reader, outside] {
            assert_eq!(
                db.managed_call(denied, &users, action, payload.clone())
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
        payload["revision"] = json!(0);
        assert_eq!(
            db.managed_call(writer, &users, action, payload)
                .unwrap_err()
                .code(),
            "conflict"
        );
    }
    assert_eq!(
        db.managed_call(writer, &users, "get", json!({"id":"p"}))
            .unwrap(),
        p
    );
}

#[test]
fn compiler_requires_a_selection_and_never_overwrites_an_existing_package() {
    let root = tempfile::tempdir().unwrap();
    let input = root.path().join("source.json");
    let opts = root.path().join("settings.json");
    let package = root.path().join("bank.json");
    std::fs::write(&input, project().to_string()).unwrap();
    std::fs::write(&opts, options().to_string()).unwrap();
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_plotema-build"));
    cmd.arg(input).arg("--responses");
    assert_eq!(cmd.output().unwrap().status.code(), Some(2));
    cmd.arg("--options").arg(opts).arg("--output").arg(&package);
    let result = cmd.output().unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert_eq!(
        std::fs::read_to_string(&package).unwrap(),
        build(&project(), &options())["content"]
    );
    assert_eq!(cmd.output().unwrap().status.code(), Some(2));
}

#[test]
fn blockers_are_visible_after_hundreds_of_allowed_translation_fallbacks() {
    let mut p = project();
    let mut op = options();
    op["locale"] = json!("pt");
    op["allowFallback"] = json!(true);
    let mut blocks = Vec::new();
    let mut variants = Vec::new();
    for i in 0..251 {
        let lines = [format!("a{i}"), format!("b{i}")];
        for id in &lines {
            blocks.push(json!({"id":id,"kind":"dialogue","text":"Welcome","speaker":"ann"}));
        }
        variants.push(
            json!({"id":format!("v{i}"),"lineIds":lines,"cooldownMs":0,"priority":0,"once":false}),
        );
    }
    blocks[501]["meta"] = json!({"status":"draft"});
    p["scenes"][0]["blocks"] = json!(blocks);
    p["responses"][0]["variants"] = json!(variants);
    let result = build(&p, &op);
    assert_eq!(result["report"]["issueCount"], 503);
    assert_eq!(result["report"]["issues"].as_array().unwrap().len(), 500);
    assert_eq!(result["report"]["issues"][0]["code"], "rsUnapproved");
    assert_eq!(result["report"]["issues"][0]["lineId"], "b250");
    assert!(result.get("content").is_none());
}

fn response_check() -> Value {
    let mut q = trace_request(json!([
        {"key":"train.arrival","atMs":0,"values":{"wait":12}},
        {"key":"train.arrival","atMs":999,"values":{}},
        {"key":"train.arrival","atMs":1000,"values":{}}
    ]));
    q["name"] = json!("  Last train  ");
    q
}

#[test]
fn dialogue_tests_reopen_compare_prior_text_and_effects_and_require_explicit_acceptance() {
    use plotema_runtime::responses::regression::Suite;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("studio.db");
    let mut db = Store::open(&path).unwrap();
    let mut draft = db.call("save", json!({"project":project()})).unwrap();
    let test = db.call("responseTestSave", response_check()).unwrap();
    assert_eq!(test["name"], "Last train");
    assert_eq!(test["calls"], 3);
    assert_eq!(test["revision"], 1);
    let key = json!({"testId":test["testId"],"version":1});
    let run = |revision| json!({"id":"p","revision":revision,"test":key});
    let export = |revision| json!({"id":"p","revision":revision,"tests":[key]});
    let original = db.call("responseTestExport", export(1)).unwrap();
    assert!(!original.to_string().contains("Desktop"));
    assert!(!original.to_string().contains("Hidden"));
    assert!(!original.to_string().contains("I hear it."));
    drop(db);
    let mut db = Store::open(&path).unwrap();
    assert_eq!(
        db.call("responseTestList", json!({"id":"p","revision":1}))
            .unwrap(),
        json!([test])
    );
    assert_eq!(
        db.call("responseTestRun", run(1)).unwrap(),
        json!({"changes":[],"initial":null})
    );
    draft["scenes"][0]["blocks"][0]["text"] = json!("I can hear the train.");
    draft["responses"][0]["cooldownMs"] = json!(800);
    draft["responses"][0]["variants"][0]["logic"]["effects"][0]["value"] = json!(3);
    draft["variables"][0]["initial"] = json!(2);
    let updated = db.call("save", json!({"project":draft})).unwrap();
    assert_eq!(
        db.call("responseTestRun", run(1)).unwrap_err().code(),
        "conflict"
    );
    let result = db.call("responseTestRun", run(2)).unwrap();
    assert_eq!(result["initial"]["before"][0]["value"], 0);
    assert_eq!(result["initial"]["after"][0]["value"], 2);
    assert_eq!(
        result["changes"][0],
        json!({"key":"train.arrival","step":0,"atMs":0,"selection":false,"dialogue":true,"effects":true})
    );
    assert_eq!(result["changes"][1]["selection"], true);
    assert_eq!(result["changes"][2]["selection"], true);
    let mut detail = run(2);
    detail["step"] = json!(0);
    let comparison = db.call("responseTestRun", detail.clone()).unwrap();
    assert_eq!(comparison["before"]["lines"][1]["text"], "I hear it.");
    assert_eq!(
        comparison["after"]["lines"][1]["text"],
        "I can hear the train."
    );
    assert_eq!(comparison["before"]["effects"][0]["value"], 0);
    assert_eq!(comparison["after"]["effects"][0]["value"], 3);
    assert!(!comparison.to_string().contains("Hidden"));
    detail["step"] = json!(1);
    let comparison = db.call("responseTestRun", detail).unwrap();
    assert_eq!(comparison["before"]["lines"], json!([]));
    assert_eq!(comparison["after"]["response"], "plain");
    let mut cmd = json!({"id":"p","revision":2,"testId":test["testId"],"version":1});
    let recording = db.call("responseTestRead", cmd.clone()).unwrap();
    assert_eq!(recording["winners"], json!(["double", null, "plain"]));
    assert_eq!(db.call("responseTestExport", export(2)).unwrap(), original);
    let suite = Suite::from_json(original["content"].as_str().unwrap().as_bytes()).unwrap();
    let built = build(&updated, &options());
    let bank = Bank::from_json(built["content"].as_str().unwrap().as_bytes()).unwrap();
    let report = suite.run(&bank).unwrap();
    assert!(!report.passed);
    let diff = report.tests[0].comparison.as_ref().unwrap();
    assert_eq!(diff.changes.len(), 3);
    assert!(diff.initial_changed && diff.changes[0].dialogue && diff.changes[0].effects);
    let accepted = db.call("responseTestAccept", cmd.clone()).unwrap();
    assert_eq!(accepted["version"], 2);
    assert_eq!(accepted["revision"], 2);
    for action in [
        "responseTestAccept",
        "responseTestRead",
        "responseTestDelete",
    ] {
        assert_eq!(db.call(action, cmd.clone()).unwrap_err().code(), "conflict");
    }
    assert_eq!(
        db.call("responseTestExport", export(2)).unwrap_err().code(),
        "conflict"
    );
    let mut check = run(2);
    check["test"]["version"] = json!(2);
    assert_eq!(
        db.call("responseTestRun", check.clone()).unwrap(),
        json!({"changes":[],"initial":null})
    );
    check["name"] = json!("Updated train");
    let renamed = db.call("responseTestRename", check).unwrap();
    assert_eq!(renamed["revision"], 2);
    assert_eq!(renamed["version"], 3);
    cmd["version"] = json!(3);
    db.call("responseTestDelete", cmd).unwrap();
    assert_eq!(
        db.call("responseTestList", json!({"id":"p","revision":2}))
            .unwrap(),
        json!([])
    );
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), updated);
}

#[test]
fn invalid_or_blocked_dialogue_tests_never_replace_saved_expectations() {
    let (mut db, mut p) = save();
    let mut request = response_check();
    request["expected"] = json!({});
    assert!(db.call("responseTestSave", request).is_err());
    for name in [" ", "two\nlines", &"n".repeat(121)] {
        let mut q = response_check();
        q["name"] = json!(name);
        assert!(db.call("responseTestSave", q).is_err());
    }
    let mut q = response_check();
    q["trace"] = json!(
        r#"{"seed":1,"steps":[{"key":"train.arrival","atMs":0,"values":{"wait":4,"wait":1}}]}"#
    );
    assert!(db.call("responseTestSave", q).is_err());
    let mut invalid =
        trace_request(json!([{"key":"train.arrival","atMs":0,"values":{"wait":101}}]));
    invalid["name"] = json!("Invalid");
    assert_eq!(
        db.call("responseTestSave", invalid).unwrap()["issue"],
        "rtValues"
    );
    assert_eq!(
        db.call("responseTestList", json!({"id":"p","revision":1}))
            .unwrap(),
        json!([])
    );
    let test = db.call("responseTestSave", response_check()).unwrap();
    p["responses"][0]["key"] = json!("renamed");
    db.call("save", json!({"project":p})).unwrap();
    let key = json!({"testId":test["testId"],"version":1});
    let cmd = json!({"id":"p","revision":2,"testId":test["testId"],"version":1});
    let blocked = db
        .call("responseTestRun", json!({"id":"p","revision":2,"test":key}))
        .unwrap();
    assert_eq!(
        blocked,
        json!({"issue":"rtUnknown","step":0,"key":"train.arrival"})
    );
    assert_eq!(
        db.call("responseTestAccept", cmd.clone()).unwrap()["issue"],
        "rtUnknown"
    );
    assert_eq!(
        db.call("responseTestRead", cmd).unwrap()["trace"]["steps"][0]["key"],
        "train.arrival"
    );
    assert!(
        db.call(
            "responseTestExport",
            json!({"id":"p","revision":2,"tests":[key,key]})
        )
        .is_err()
    );
    assert_eq!(
        db.call("responseTestList", json!({"id":"p","revision":2}))
            .unwrap(),
        json!([test])
    );
}

#[test]
fn migrate_pre_dialogue_backups_and_preserve_captured_expectations_on_restore() {
    use plotema_core::backup;
    let dir = tempfile::tempdir().unwrap();
    let path = |file: &str| dir.path().join(file);
    let mut db = Store::open(path("workspace")).unwrap();
    let saved = db.call("save", json!({"project":project()})).unwrap();
    drop(db);
    rusqlite::Connection::open(path("workspace"))
        .unwrap()
        .execute_batch(
            "DROP TABLE scene_reviews; DROP TABLE assignment_history; DROP TABLE scene_assignments; DROP TABLE draft_reviews; DROP TABLE response_tests",
        )
        .unwrap();
    let snapshot = |source, archive, destination| {
        let report = backup::create(&path(source), &path(archive)).unwrap();
        assert_eq!(backup::verify(&path(archive)).unwrap(), report);
        backup::restore(
            &path(archive),
            &path(destination),
            Some(&report.sha256),
            false,
        )
        .unwrap();
        Store::open(path(destination)).unwrap()
    };
    let mut migrated = snapshot("workspace", "old.backup", "migrated");
    let reference = json!({"id":"p","revision":1});
    assert_eq!(
        migrated
            .call("responseTestList", reference.clone())
            .unwrap(),
        json!([])
    );
    let test = migrated.call("responseTestSave", response_check()).unwrap();
    let suite = json!({"id":"p","revision":1,"tests":[{"testId":test["testId"],"version":1}]});
    let expected = migrated.call("responseTestExport", suite.clone()).unwrap();
    drop(migrated);
    let mut copy = snapshot("migrated", "current.backup", "current");
    assert_eq!(copy.call("get", json!({"id":"p"})).unwrap(), saved);
    assert_eq!(
        copy.call("responseTestList", reference).unwrap(),
        json!([test])
    );
    assert_eq!(copy.call("responseTestExport", suite).unwrap(), expected);
    drop(copy);
    rusqlite::Connection::open(path("current"))
        .unwrap()
        .execute("DROP TABLE writing_targets", [])
        .unwrap();
    assert_eq!(
        backup::create(&path("current"), &path("incomplete.backup"))
            .unwrap_err()
            .code(),
        "backupInvalid"
    );
}

fn recorded_play(locale: &str) -> String {
    let mut config = options();
    config["locale"] = json!(locale);
    config["requireFinal"] = json!(false);
    let mut p = project();
    p["revision"] = json!(1);
    let data = build(&p, &config);
    let bank = Bank::from_json(data["content"].as_str().unwrap().as_bytes()).unwrap();
    let path = std::env::temp_dir().join(format!(
        "plotema-comparison-{}-{}.plotema-live",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let calls = concat!(
        "{\"key\":\"train.arrival\",\"atMs\":0,\"values\":{\"wait\":12}}\n",
        "{\"key\":\"train.arrival\",\"atMs\":200,\"values\":{}}\n",
        "{\"key\":\"train.arrival\",\"atMs\":1200,\"values\":{}}\n"
    );
    plotema_runtime::responses::live::serve(
        &bank,
        7,
        calls.as_bytes(),
        std::io::sink(),
        Some(&path),
    )
    .unwrap();
    let log = std::fs::read_to_string(&path).unwrap();
    std::fs::remove_file(path).unwrap();
    log
}

#[test]
fn capture_compares_live_prefixes_and_revised_scripts_without_writing() {
    let (mut db, mut project) = save();
    let log = recorded_play("");
    let localized = recorded_play("fr");
    let call = |revision: i32, trace: &str| json!({"id":"p","revision":revision,"trace":trace});
    let run = |db: &mut Store, revision, text: &str| {
        db.call("responseCapture", call(revision, text)).unwrap()
    };
    let prefix = log.split_inclusive('\n').take(1).collect::<String>();
    assert_eq!(run(&mut db, 1, &prefix)["trace"]["steps"], json!([]));
    let partial = log.split_inclusive('\n').take(3).collect::<String>() + "{\"step\":";
    let out = run(&mut db, 1, &partial);
    assert_eq!(
        out["recorded"],
        json!([{"response":"double","effects":{"wait":0}},{"response":"","effects":{}}])
    );
    assert_eq!(out["recorded"], out["current"]);
    assert!(out["stop"].is_null());
    assert_eq!(out["changes"], json!([]));
    assert_eq!(run(&mut db, 1, &log)["stop"], "finished");
    assert_eq!(run(&mut db, 1, &localized)["changes"], json!([]));
    assert_eq!(
        run(
            &mut db,
            1,
            &log.replace("\"projectId\":\"p\"", "\"projectId\":\"other\"")
        )["issue"],
        "glProject"
    );
    assert_eq!(run(&mut db, 1, "{}\n")["issue"], "glInvalid");
    project["scenes"][0]["blocks"][1]["text"] = json!("Final call.");
    project["responses"][0]["variants"][0]["logic"]["effects"][0]["value"] = json!(2);
    project["responses"][0]["cooldownMs"] = json!(0);
    let mut saved = db.call("save", json!({"project":project})).unwrap();
    let out = run(&mut db, 2, &log);
    assert_eq!(
        out["changes"],
        json!([
            {"step":0,"selection":false,"dialogue":true,"effects":true},
            {"step":1,"selection":true,"dialogue":true,"effects":false}
        ])
    );
    assert_eq!(out["current"][0]["effects"]["wait"], 2);
    assert_eq!(out["previous"]["steps"], json!({"0":0}));
    assert_eq!(out["previous"]["lines"][0][0]["text"], "All aboard.");
    let mut altered: Value = serde_json::from_str(log.lines().nth(1).unwrap()).unwrap();
    let digest = altered["outcome"]["dialogue"].take();
    let mismatch = log.replace(digest.as_str().unwrap(), &"0".repeat(64));
    assert_eq!(run(&mut db, 2, &mismatch)["previous"]["lines"], json!([]));
    assert!(!out.to_string().contains("Final call."));
    assert_eq!(run(&mut db, 2, &localized)["changes"][0]["dialogue"], false);
    saved["responses"][0]["key"] = json!("Train.Stop");
    db.call("save", json!({"project":saved})).unwrap();
    let blocked = run(&mut db, 3, &log);
    assert_eq!(blocked["blocked"]["issue"], "rtUnknown");
    assert_eq!(blocked["recorded"], out["recorded"]);
    assert!(blocked.get("current").is_none());
}

#[test]
fn growing_in_place_retains_response_banks_tests_and_revision_bound_edits() {
    let (mut db, mut p) = save();
    let test = db.call("responseTestSave", response_check()).unwrap();
    let original = db.call("responseRehearse", rehearsal()).unwrap();
    for n in 0..520 {
        p["scenes"].as_array_mut().unwrap().push(json!({
        "id":format!("extra{n}"),"title":format!("Platform {n}"),"heading":"","synopsis":"",
        "notes":format!("Westbound service {n} via North Station. ").repeat(480),"status":"final",
        "productionNumber":format!("A{n}"),"omitted":n==518,"choices":[],
        "blocks":[{"id":format!("cue{n}"),"kind":"dialogue","speaker":"ann","text":format!("Cafe\u{301} at dawn {n}.")}]
    }));
    }
    assert!(p.to_string().len() > 8 * 1024 * 1024);
    db.call("expandScript", json!({"id":"p","revision":1,"project":p}))
        .unwrap();
    let at = |mut q: Value| {
        q["revision"] = json!(2);
        q
    };
    let header = at(json!({"id":"p"}));
    let config = db.call("scriptResponses", header.clone()).unwrap();
    assert_eq!(config["responses"], p["responses"]);
    assert_eq!(config["variables"], p["variables"]);
    assert!(config.get("scenes").is_none() && config.get("characters").is_none());
    let linked = db
        .call("scriptResponses", at(json!({"id":"p","linked":true})))
        .unwrap();
    assert_eq!(linked["total"], 2);
    let with_selection = db
        .call(
            "scriptResponses",
            at(json!({"id":"p","linked":true,"lineIds":["a","cue519"]})),
        )
        .unwrap();
    assert_eq!(with_selection["total"], 3);
    assert_eq!(with_selection["rows"][2]["block"]["id"], "cue519");
    assert_eq!(
        linked["rows"][0]["block"]["meta"]["translations"]["fr"]["text"],
        "Je l'entends."
    );
    assert!(!linked.to_string().contains("Hidden direction"));
    let search = |q: &str, offset: usize| at(json!({"id":"p","query":q,"offset":offset}));
    let page = db.call("scriptResponses", search("ANN", 0)).unwrap();
    assert_eq!(page["total"], 521);
    assert_eq!(page["rows"].as_array().unwrap().len(), 24);
    assert_eq!(
        db.call("scriptResponses", search("Café", 518)).unwrap()["rows"][0]["block"]["id"],
        "cue519"
    );
    assert_eq!(
        db.call("scriptResponses", search("platform 519", 0))
            .unwrap()["rows"][0]["block"]["text"],
        "Cafe\u{301} at dawn 519."
    );
    assert_eq!(
        db.call("scriptResponses", search("cue518", 0)).unwrap()["total"],
        0
    );
    assert_eq!(
        db.call("responseRehearse", at(rehearsal())).unwrap(),
        original
    );
    let mut small = project();
    small["revision"] = json!(2);
    for locale in ["", "fr"] {
        let mut q = at(request());
        q["options"]["locale"] = json!(locale);
        q["options"]["allowFallback"] = json!(true);
        assert_eq!(
            db.call("responseBuild", q.clone()).unwrap(),
            build(&small, &q["options"])
        );
        let out = db
            .call(
                "responseCapture",
                at(json!({"id":"p","trace":recorded_play(locale)})),
            )
            .unwrap();
        assert_eq!(out["recorded"], out["current"]);
    }
    let run = |revision| json!({"id":"p","revision":revision,"test":{"testId":test["testId"],"version":1}});
    assert_eq!(
        db.call("responseTestRun", run(2)).unwrap(),
        json!({"changes":[],"initial":null})
    );
    let mut event = config["responses"][0].clone();
    event["variants"][0]["lineIds"] = json!(["cue519", "a"]);
    event["variants"][1]["logic"] =
        json!({"mode":"all","tests":[],"effects":[{"variable":"signal","op":"set","value":1}]});
    let signal =
        json!({"id":"signal","name":"Signal","kind":"switch","initial":0,"description":""});
    let mut edit = json!({"id":"p","revision":2,"templates":[],"entries":[],"removeTemplates":[],"removeEntries":[],"assets":[],
    "responses":{"changed":[event],"removed":["other"],"variables":{"changed":[],"removed":[],"entries":[]}}});
    edit["responses"]["variables"]["changed"] = json!([signal]);
    let mut bad = edit.clone();
    bad["responses"]["variables"]["removed"] = json!(["wait"]);
    assert!(db.call("saveScriptWorld", bad).is_err());
    let mut duplicate = edit.clone();
    duplicate["responses"]["changed"][0]["variants"][0]["id"] = json!("plain");
    assert!(db.call("saveScriptWorld", duplicate).is_err());
    edit["requestId"] = json!(uuid::Uuid::new_v4().to_string());
    let receipt = db.call("saveScriptWorld", edit.clone()).unwrap();
    assert_eq!(receipt["revision"], 3);
    assert_eq!(db.call("saveScriptWorld", edit.clone()).unwrap(), receipt);
    edit["requestId"] = json!(uuid::Uuid::new_v4().to_string());
    assert_eq!(
        db.call("saveScriptWorld", edit).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(
        db.call("scriptResponses", header).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(
        db.call("scriptResponses", json!({"id":"p","revision":3}))
            .unwrap()["responses"],
        json!([event])
    );
    let mut retype = json!({"id":"p","revision":3,"templates":[],"entries":[],"removeTemplates":[],"removeEntries":[],"assets":[],
    "variables":{"changed":[signal],"removed":[],"entries":[]}});
    retype["variables"]["changed"][0] = json!({"id":"signal","name":"Signal","kind":"number","initial":0,"min":0,"max":1,"description":""});
    assert_eq!(
        db.call("saveScriptWorld", retype).unwrap_err().to_string(),
        "A referenced variable cannot change type"
    );
    let changed = db.call("responseTestRun", run(3)).unwrap();
    assert!(!changed["changes"].as_array().unwrap().is_empty());
    let mut detail = run(3);
    detail["step"] = json!(0);
    let comparison = db.call("responseTestRun", detail).unwrap();
    assert_eq!(comparison["before"]["lines"][0]["text"], "All aboard.");
    assert_eq!(
        comparison["after"]["lines"][0]["text"],
        "Cafe\u{301} at dawn 519."
    );
}

#[test]
fn paged_links_include_repairable_anchors_without_leaking_them_into_the_picker() {
    let (mut db, mut p) = save();
    let mut variants = Vec::new();
    for n in 0..203 {
        let line = format!("reply{n}");
        p["scenes"][0]["blocks"]
            .as_array_mut()
            .unwrap()
            .push(json!({
                "id":line, "kind":"dialogue","speaker":"lee","text":format!("At platform {n}.")
            }));
        variants.push(
            json!({"id":format!("v{n}"),"lineIds":[line],"priority":1,"once":false,"cooldownMs":0}),
        );
    }
    p["scenes"].as_array_mut().unwrap().push(json!({
        "id":"removed","title":"Lost platform","heading":"","synopsis":"","notes":"",
        "productionNumber":"1A","omitted":true,"status":"final","choices":[],
        "blocks":[{"id":"cut","kind":"dialogue","speaker":"lee","text":"Never called."}]
    }));
    variants.push(json!({"id":"repair","lineIds":["cut","d","missing"],"priority":0,"once":false,"cooldownMs":0}));
    p["responses"][1]["variants"] = json!(variants);
    db.call("expandScript", json!({"id":"p","revision":1,"project":p}))
        .unwrap();
    let linked = |offset| json!({"id":"p","revision":2,"linked":true,"offset":offset});
    let head = db.call("scriptResponses", linked(0)).unwrap();
    assert_eq!(head["total"], 207);
    assert_eq!(head["rows"].as_array().unwrap().len(), 200);
    assert_eq!(head["rows"][2]["block"]["kind"], "action");
    let tail = db.call("scriptResponses", linked(200)).unwrap();
    assert_eq!(tail["rows"].as_array().unwrap().len(), 7);
    assert_eq!(tail["rows"][6]["scene"]["omitted"], true);
    assert_eq!(
        db.call(
            "scriptResponses",
            json!({"id":"p","revision":2,"query":"Never called."})
        )
        .unwrap()["total"],
        0
    );
    let mut q = request();
    q["revision"] = json!(2);
    q["options"]["eventIds"] = json!(["other"]);
    let blocked = db.call("responseBuild", q).unwrap();
    assert!(blocked.get("content").is_none());
    let codes: Vec<_> = blocked["report"]["issues"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["code"].as_str().unwrap())
        .collect();
    assert_eq!(codes, ["rsOmitted", "rsNotDialogue", "rsGone"]);
}
