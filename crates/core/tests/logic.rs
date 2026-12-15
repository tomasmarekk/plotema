use plotema_core::Store;
use serde_json::{Value, json};

fn rule(variable: &str, op: &str, value: i32) -> Value {
    json!({"variable":variable,"op":op,"value":value})
}

fn project() -> Value {
    json!({
        "id":"a","revision":0,"title":"The ferry","updatedAt":0,"characters":[],
        "variables":[
            {"id":"n","name":"Trust","description":"An earlier promise","kind":"number","initial":0,"min":-2,"max":3},
            {"id":"b","name":"Bell","description":"","kind":"switch","initial":0},
            {"id":"r","name":"Route","description":"","kind":"enum","options":["Road","Ferry"],"initial":0}
        ],
        "scenes":[
            {"id":"dock","title":"The dock","heading":"","synopsis":"","notes":"","status":"draft",
             "blocks":[{"id":"a1","kind":"action","speaker":"","text":"Wait."}],
             "choices":[
                 {"id":"ring","target":"dock","label":"Ring","condition":"","effect":"key",
                  "logic":{"mode":"any","tests":[],"effects":[rule("n","add",1),rule("b","toggle",0),rule("r","set",1)]}},
                 {"id":"board","target":"boat","label":"Board","condition":"key","effect":"!key",
                  "logic":{"mode":"all","tests":[rule("n","ge",2),rule("b","eq",0),rule("r","ne",0)],"effects":[rule("n","add",-1)]}}
             ]},
            {"id":"boat","title":"The boat","heading":"","synopsis":"","notes":"","status":"draft",
             "blocks":[{"id":"a2","kind":"action","speaker":"","text":"Leave."}],"choices":[]}
        ]
    })
}

fn run(store: &mut Store, doc: &Value, path: &[&str]) -> Value {
    store
        .call("play", json!({"project":doc,"path":path}))
        .unwrap()
}

fn analyze(store: &mut Store, doc: &Value) -> Value {
    store.call("analyze", json!({"project":doc})).unwrap()
}

fn issue(report: &Value, code: &str) -> bool {
    report["issues"]
        .as_array()
        .unwrap()
        .iter()
        .any(|issue| issue["code"] == code)
}

fn finding<'a>(report: &'a Value, code: &str, scene: &str) -> &'a Value {
    report["issues"]
        .as_array()
        .unwrap()
        .iter()
        .find(|issue| issue["code"] == code && issue["sceneId"] == scene)
        .unwrap()
}

fn witness<'a>(report: &'a Value, code: &str, scene: &str) -> Vec<&'a str> {
    let routes = report["routes"].as_array().unwrap();
    assert!(routes[0].is_null());
    let mut slot = finding(report, code, scene)["witness"].as_u64().unwrap() as usize;
    let mut path = vec![];
    while slot != 0 {
        let step = &routes[slot];
        path.push(step["choice"].as_str().unwrap());
        let parent = step["parent"].as_u64().unwrap() as usize;
        assert!(parent < slot);
        slot = parent;
    }
    path.reverse();
    path
}

#[test]
fn witnesses_replay_the_problem_state_even_when_the_entry_to_that_scene_was_safe() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = project();
    let choices = &mut doc["scenes"][0]["choices"];
    choices[0]["logic"]["tests"] = json!([rule("b", "eq", 0)]);
    choices[1]["condition"] = json!("");
    choices[1]["logic"]["tests"] = json!([rule("b", "eq", 0)]);
    // Both loops reach the same guarded state. The first path also changes
    // write-only values, which must be restored by normal playback.
    choices.as_array_mut().unwrap().push(json!({
        "id":"other","label":"Other","target":"dock","condition":"","effect":"otherFlag",
        "logic":{"mode":"all","tests":[rule("b","eq",0)],"effects":[rule("b","set",1)]}
    }));
    let good = run(&mut store, &doc, &[]);
    assert_eq!(good["available"], json!(["ring", "board", "other"]));
    let report = analyze(&mut store, &doc);
    let path = witness(&report, "blocked", "dock");
    assert_eq!(path, ["ring"]);
    let blocked = run(&mut store, &doc, &path);
    assert_eq!(blocked["available"], json!([]));
    assert_eq!(blocked["flags"], json!(["key"]));
    assert_eq!(blocked["values"], json!({"n":1,"b":1,"r":1}));
    assert_eq!(report["routes"], json!([null,{"parent":0,"choice":"ring"}]));
    assert!(!issue(&report, "noExit"));

    // With no route back to Bell = off, the loop remains playable but cannot finish.
    doc["scenes"][0]["choices"][0]["logic"]["tests"] = json!([]);
    doc["scenes"][0]["choices"][0]["logic"]["effects"][1] = rule("b", "set", 1);
    let report = analyze(&mut store, &doc);
    let path = witness(&report, "noExit", "dock");
    assert_eq!(path, ["ring"]);
    let trapped = run(&mut store, &doc, &path);
    assert_eq!(trapped["sceneId"], "dock");
    assert_eq!(trapped["available"], json!(["ring"]));
    assert_eq!(trapped["flags"], blocked["flags"]);
    assert_eq!(trapped["values"], blocked["values"]);
    assert!(!issue(&report, "blocked"));
}

#[test]
fn never_available_lists_only_globally_impossible_choices_and_accepts_a_zero_witness() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = project();
    let choices = doc["scenes"][0]["choices"].as_array_mut().unwrap();
    choices.push(
        json!({"id":"locked","label":"Locked","target":"boat","condition":"missing","effect":""}),
    );
    choices.push(json!({
        "id":"absent","label":"Absent","target":"boat","condition":"","effect":"",
        "logic":{"mode":"all","tests":[rule("n","lt",0)],"effects":[]}
    }));
    let report = analyze(&mut store, &doc);
    let never = finding(&report, "neverAvailable", "dock");
    assert_eq!(never["choiceIds"], json!(["locked", "absent"]));
    assert_eq!(never["witness"], 0);
    assert_eq!(report["routes"], json!([null]));
    let path = witness(&report, "neverAvailable", "dock");
    assert!(path.is_empty());
    assert_eq!(
        run(&mut store, &doc, &path)["blocked"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_eq!(
        run(&mut store, &doc, &["ring", "ring"])["available"],
        json!(["ring", "board"])
    );
}

#[test]
fn shortest_path_wins_over_the_first_authored_branch_from_a_custom_start() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = project();
    doc["startSceneId"] = json!("boat");
    doc["scenes"][1]["choices"] = json!([
        {"id":"via","label":"Via","target":"bay","condition":"","effect":""},
        {"id":"direct","label":"Direct","target":"dock","condition":"","effect":"fast"}
    ]);
    doc["scenes"].as_array_mut().unwrap().push(json!({
        "id":"bay","title":"Bay","heading":"","synopsis":"","notes":"","status":"draft",
        "blocks":[{"id":"a3","kind":"action","speaker":"","text":"Drift."}],
        "choices":[{"id":"detour","label":"Detour","target":"dock","condition":"","effect":"slow"}]
    }));
    doc["scenes"][0]["choices"] = json!([
        {"id":"exit","label":"Exit","target":"boat","condition":"absent","effect":""}
    ]);
    let report = analyze(&mut store, &doc);
    let path = witness(&report, "blocked", "dock");
    assert_eq!(path, ["direct"]);
    assert_eq!(path, witness(&report, "neverAvailable", "dock"));
    let frame = run(&mut store, &doc, &path);
    assert_eq!(frame["trail"], json!(["boat", "dock"]));
    assert_eq!(frame["flags"], json!(["fast"]));
    assert_eq!(frame["available"], json!([]));
    assert!(witness(&report, "noExit", "boat").is_empty());
    assert_eq!(witness(&report, "noExit", "bay"), ["via"]);
}

#[test]
fn cutoff_retains_proven_dead_ends_and_omits_unneeded_search_branches() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = project();
    doc["variables"][0]["max"] = json!(1_000_000);
    doc["scenes"][0]["choices"][1]["logic"]["tests"] = json!([rule("n", "ge", 0)]);
    doc["scenes"][1]["choices"] =
        json!([{"id":"shore","label":"Shore","target":"dock","condition":"missing","effect":""}]);
    let report = analyze(&mut store, &doc);
    assert_eq!(report["complete"], false);
    assert_eq!(report["issues"].as_array().unwrap().len(), 2);
    assert!(issue(&report, "capacity"));
    assert_eq!(report["routes"].as_array().unwrap().len(), 3);
    let path = witness(&report, "blocked", "boat");
    assert_eq!(path, ["ring", "board"]);
    let frame = run(&mut store, &doc, &path);
    assert_eq!(frame["sceneId"], "boat");
    assert_eq!(frame["values"], json!({"n":0,"b":1,"r":1}));
    assert_eq!(frame["available"], json!([]));
}

#[test]
fn longest_witness_with_maximum_length_ids_fits_the_response_and_replays() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = project();
    let id = "x".repeat(128);
    doc["variables"][0]["max"] = json!(49_999);
    doc["scenes"][0]["choices"] = json!([{
        "id":id,"label":"Advance","target":"dock","condition":"","effect":"seen",
        "logic":{"mode":"all","tests":[rule("n","lt",49_999)],"effects":[rule("n","add",1)]}
    }]);
    let report = analyze(&mut store, &doc);
    assert_eq!(report["complete"], true);
    assert!(
        finding(&report, "unreachable", "boat")
            .get("witness")
            .is_none()
    );
    assert_eq!(report["routes"].as_array().unwrap().len(), 50_000);
    assert!(serde_json::to_vec(&report).unwrap().len() < 8 * 1024 * 1024);
    let path = witness(&report, "blocked", "dock");
    assert_eq!(path.len(), 49_999);
    assert!(path.iter().all(|&step| step == id));
    let request = json!({"action":"play","payload":{"project":doc,"path":path}});
    assert!(serde_json::to_vec(&request).unwrap().len() < 16 * 1024 * 1024);
    let frame = run(&mut store, &doc, &path);
    assert_eq!(frame["values"]["n"], 49_999);
    assert_eq!(frame["flags"], json!(["seen"]));
    assert_eq!(frame["available"], json!([]));
}

#[test]
fn variable_and_clause_counts_accept_the_exact_limits() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = project();
    doc["variables"][0]["min"] = json!(-1_000_000);
    doc["variables"][0]["max"] = json!(1_000_000);
    doc["variables"][2]["options"] = json!((0..64).map(|i| i.to_string()).collect::<Vec<_>>());
    doc["variables"][2]["initial"] = json!(63);
    let switch = |i: usize| json!({"id":format!("x{i}"),"name":format!("Switch {i}"),"kind":"switch","initial":1,"description":""});
    doc["variables"]
        .as_array_mut()
        .unwrap()
        .extend((0..997).map(switch));
    let tests = (0..32)
        .map(|i| rule(&format!("x{i}"), "ne", 0))
        .collect::<Vec<_>>();
    let effects = (0..32)
        .map(|i| rule(&format!("x{i}"), "toggle", 0))
        .collect::<Vec<_>>();
    doc["scenes"][0]["choices"][0]["logic"] = json!({"mode":"all","tests":tests,"effects":effects});
    let frame = run(&mut store, &doc, &["ring"]);
    assert_eq!(frame["values"].as_object().unwrap().len(), 1000);
    assert_eq!(frame["lastChanges"].as_array().unwrap().len(), 32);
    assert_eq!(frame["values"]["x31"], 0);
    assert_eq!(frame["values"]["x32"], 1);
    for (field, extra) in [
        ("tests", rule("x32", "ne", 0)),
        ("effects", rule("x32", "toggle", 0)),
    ] {
        let mut bad = doc.clone();
        bad["scenes"][0]["choices"][0]["logic"][field]
            .as_array_mut()
            .unwrap()
            .push(extra);
        assert!(store.call("validate", json!({"project":bad})).is_err());
    }
    doc["variables"].as_array_mut().unwrap().push(switch(997));
    assert!(store.call("validate", json!({"project":doc})).is_err());
}

#[test]
fn analysis_tracks_alternate_loop_states_and_reports_an_inescapable_branch() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = project();
    // The ending is available only after a second visit back to the dock.
    let report = analyze(&mut store, &doc);
    assert_eq!(
        report,
        json!({"issues":[],"complete":true,"reachable":2,"endings":1,"words":2})
    );
    doc["scenes"][0]["choices"][0]["logic"]["effects"][0] = rule("n", "set", 1);
    let trapped = analyze(&mut store, &doc);
    assert_eq!(trapped["complete"], true);
    assert_eq!(trapped["reachable"], 1);
    assert_eq!(trapped["endings"], 0);
    for code in ["neverAvailable", "noExit", "unreachable"] {
        assert!(issue(&trapped, code));
    }
    doc["scenes"][0]["choices"][0]["logic"]["tests"] = json!([rule("b", "eq", 0)]);
    let blocked = analyze(&mut store, &doc);
    assert!(issue(&blocked, "blocked"));
    // Another path to the same scene has a real exit. The blocked state must
    // still be reported, and the two state keys must remain independent.
    doc["scenes"][0]["choices"][1]["condition"] = json!("");
    doc["scenes"][0]["choices"][1]["logic"]["tests"] = json!([rule("b", "eq", 0)]);
    let mixed = analyze(&mut store, &doc);
    assert!(issue(&mixed, "blocked"));
    assert!(!issue(&mixed, "neverAvailable"));
    assert_eq!(mixed["endings"], 1);
    assert_eq!(mixed["reachable"], 2);
}

#[test]
fn analysis_prunes_write_only_values_and_reports_no_false_absences_on_cutoff() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = project();
    doc["variables"][0]["max"] = json!(1_000_000);
    doc["scenes"][0]["choices"][1]["logic"]["tests"] = json!([rule("n", "ge", 100_000)]);
    let limited = analyze(&mut store, &doc);
    assert_eq!(limited["complete"], false);
    assert_eq!(limited["issues"].as_array().unwrap().len(), 1);
    assert!(issue(&limited, "capacity"));
    doc["scenes"][0]["choices"][1]["logic"]["tests"] = json!([rule("r", "eq", 1)]);
    let pruned = analyze(&mut store, &doc);
    assert_eq!(pruned["complete"], true);
    assert_eq!(pruned["issues"], json!([]));
    assert_eq!(pruned["endings"], 1);
    assert_eq!(
        run(&mut store, &doc, &["ring", "ring", "ring"])["values"]["n"],
        3
    );
}

#[test]
fn json_and_sqlite_preserve_variable_ids_and_choice_rules_across_rename_and_restore() {
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("db");
    let mut store = Store::open(&file).unwrap();
    let doc = project();
    let saved = store.call("save", json!({"project":doc})).unwrap();
    let mut renamed = saved.clone();
    renamed["variables"][0]["name"] = json!("Eli’s trust");
    let renamed = store.call("save", json!({"project":renamed})).unwrap();
    assert_eq!(
        run(&mut store, &renamed, &["ring"]),
        run(&mut store, &saved, &["ring"])
    );
    let text = store
        .call("export", json!({"project":renamed,"format":"json"}))
        .unwrap();
    let imported = store
        .call("import", json!({"format":"json","text":text}))
        .unwrap();
    assert_ne!(imported["id"], saved["id"]);
    assert_eq!(imported["variables"], renamed["variables"]);
    assert_eq!(imported["scenes"], doc["scenes"]);
    assert_eq!(
        run(&mut store, &imported, &["ring", "ring", "board"])["sceneId"],
        "boat"
    );
    drop(store);
    let mut store = Store::open(&file).unwrap();
    assert_eq!(store.call("get", json!({"id":"a"})).unwrap(), renamed);
    let restored = store
        .call("restore", json!({"id":"a","revision":2,"fromRevision":1}))
        .unwrap();
    assert_eq!(restored["revision"], 3);
    assert_eq!(restored["variables"], doc["variables"]);
    assert_eq!(restored["scenes"], doc["scenes"]);
}

#[test]
fn production_exports_resolve_names_and_keep_rules_on_unlabelled_continuations() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = project();
    doc["scenes"][0]["choices"][1]["label"] = json!("");
    doc["scenes"][0]["choices"][1]["logic"]["mode"] = json!("any");
    let export = |store: &mut Store, format: &str| {
        store
            .call("export", json!({"format":format,"project":doc}))
            .unwrap()
            .as_str()
            .unwrap()
            .to_owned()
    };
    for format in ["csv", "fountain", "fdx"] {
        let text = export(&mut store, format);
        let decoded = text.replace("&gt;", ">");
        assert!(
            decoded.contains("key AND (Trust >= 2 OR Bell = off OR Route != Road)"),
            "{format}"
        );
        assert!(
            decoded.contains("key, Trust += 1, toggle Bell, Route = Ferry"),
            "{format}"
        );
        assert!(decoded.contains("!key, Trust -= 1"), "{format}");
        assert!(!decoded.contains("An earlier promise"));
        if format == "csv" {
            assert!(text.contains("\"board\",\"dock\""));
        } else {
            let imported = store
                .call("import", json!({"format":format,"text":text}))
                .unwrap();
            assert!(imported.get("variables").is_none());
            assert!(imported["scenes"][0]["choices"][0].get("logic").is_none());
        }
    }
    let filtered = store
        .call("export", json!({"format":"csv","project":doc,"lineIds":[]}))
        .unwrap();
    assert_eq!(filtered.as_str().unwrap().lines().count(), 1);
}

#[test]
fn playback_combines_flags_and_tests_then_reports_only_changes_from_the_last_choice() {
    let mut store = Store::open(":memory:").unwrap();
    let doc = project();
    let frame = run(&mut store, &doc, &[]);
    assert_eq!(frame["values"], json!({"n":0,"b":0,"r":0}));
    assert_eq!(frame["lastChanges"], json!([]));
    assert_eq!(frame["available"], json!(["ring"]));
    assert_eq!(
        frame["blocked"],
        json!([{"id":"board","condition":"key","flagBlocked":true,"failed":[0,2]}])
    );
    let once = run(&mut store, &doc, &["ring"]);
    assert_eq!(once["values"], json!({"n":1,"b":1,"r":1}));
    assert_eq!(once["flags"], json!(["key"]));
    assert_eq!(
        once["lastChanges"],
        json!([
            {"variable":"n","before":0,"after":1},
            {"variable":"b","before":0,"after":1},
            {"variable":"r","before":0,"after":1}
        ])
    );
    assert_eq!(
        once["blocked"],
        json!([{"id":"board","condition":"key","flagBlocked":false,"failed":[0,1]}])
    );
    let twice = run(&mut store, &doc, &["ring", "ring"]);
    assert_eq!(twice["available"], json!(["ring", "board"]));
    assert_eq!(
        twice["lastChanges"],
        json!([
            {"variable":"n","before":1,"after":2},
            {"variable":"b","before":1,"after":0}
        ])
    );
    let end = run(&mut store, &doc, &["ring", "ring", "board"]);
    assert_eq!(end["trail"], json!(["dock", "dock", "dock", "boat"]));
    assert_eq!(end["values"], json!({"n":1,"b":0,"r":1}));
    assert_eq!(
        end["lastChanges"],
        json!([{"variable":"n","before":2,"after":1}])
    );
    assert_eq!(end["flags"], json!([]));
    assert_eq!(run(&mut store, &doc, &["ring"]), once);
    assert_eq!(run(&mut store, &doc, &[]), frame);
}

#[test]
fn overrides_and_failed_paths_are_isolated_and_any_mode_still_requires_the_flag() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = project();
    doc["scenes"][0]["choices"][1]["logic"]["mode"] = json!("any");
    let saved = store.call("save", json!({"project":doc})).unwrap();
    let no_key = run(&mut store, &saved, &[]);
    assert_eq!(no_key["blocked"][0]["flagBlocked"], true);
    // The OR group passes, so only the flag should be reported as blocking.
    assert_eq!(no_key["blocked"][0]["failed"], json!([]));
    let start = store
        .call(
            "play",
            json!({"project":saved,"initial":["key"],"initialValues":{"b":1}}),
        )
        .unwrap();
    assert_eq!(start["blocked"][0]["failed"], json!([0, 1, 2]));
    assert_eq!(start["values"], json!({"n":0,"b":1,"r":0}));
    assert_eq!(start["lastChanges"], json!([]));
    let end = store.call("play",json!({"project":saved,"initial":["key"],"initialValues":{"b":1,"r":1},"path":["board"]})).unwrap();
    assert_eq!(end["values"], json!({"n":-1,"b":1,"r":1}));
    assert_eq!(end["sceneId"], "boat");
    for path in [
        json!(["board"]),
        json!(["ring", "board", "ring"]),
        json!(["ring", "missing"]),
    ] {
        assert_eq!(
            store
                .call("play", json!({"project":saved,"path":path}))
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    for bad in [
        json!({"n":-3}),
        json!({"n":4}),
        json!({"b":2}),
        json!({"b":true}),
        json!({"r":2}),
        json!({"r":-1}),
        json!({"n":1.5}),
        json!({"n":"1"}),
        json!({"Trust":1}),
        json!({"missing":0}),
        json!([]),
    ] {
        assert_eq!(
            store
                .call("play", json!({"project":saved,"initialValues":bad}))
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    assert_eq!(run(&mut store, &saved, &[]), no_key);
    assert_eq!(store.call("get", json!({"id":"a"})).unwrap(), saved);
}

#[test]
fn integer_comparisons_and_saturation_work_at_both_ends() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = project();
    let choices = &mut doc["scenes"][0]["choices"];
    *choices = Value::Array(
        ["eq", "ne", "gt", "ge", "lt", "le"]
            .into_iter()
            .map(|op| {
                json!({"id":op,"target":"dock","label":op,"condition":"","effect":"",
            "logic":{"mode":"all","tests":[rule("n",op,0)],"effects":[]}})
            })
            .collect(),
    );
    for (n, expected) in [
        (-2, json!(["ne", "lt", "le"])),
        (0, json!(["eq", "ge", "le"])),
        (3, json!(["ne", "gt", "ge"])),
    ] {
        let frame = store
            .call("play", json!({"project":doc,"initialValues":{"n":n}}))
            .unwrap();
        assert_eq!(frame["available"], expected);
    }
    for (by, expected) in [(-1_000_000, -2), (1_000_000, 3)] {
        doc["scenes"][0]["choices"][0]["logic"] =
            json!({"mode":"all","tests":[],"effects":[rule("n","add",by)]});
        let first = run(&mut store, &doc, &["eq"]);
        assert_eq!(first["values"]["n"], expected);
        assert_eq!(first["lastChanges"][0]["after"], expected);
        let again = run(&mut store, &doc, &["eq", "eq"]);
        assert_eq!(again["values"]["n"], expected);
        assert_eq!(again["lastChanges"], json!([]));
    }
}

#[test]
fn variable_declarations_are_finite_unambiguous_and_well_formed() {
    let mut store = Store::open(":memory:").unwrap();
    for (index, field, bad) in [
        (0, "kind", json!("expression")),
        (0, "name", json!("  ")),
        (0, "name", json!("a\nb")),
        (0, "name", json!("x".repeat(1025))),
        (0, "min", Value::Null),
        (0, "max", Value::Null),
        (0, "min", json!(-1_000_001)),
        (0, "max", json!(1_000_001)),
        (0, "min", json!(3)),
        (0, "max", json!(-3)),
        (0, "initial", json!(4)),
        (0, "min", json!(-1.5)),
        (0, "options", json!([])),
        (1, "id", json!("n")),
        (1, "id", json!("invalid space")),
        (1, "min", json!(0)),
        (1, "max", json!(1)),
        (1, "options", json!(["yes", "no"])),
        (1, "name", json!("  TRUST ")),
        (1, "initial", json!(-1)),
        (1, "initial", json!(true)),
        (2, "options", json!(["a"])),
        (2, "options", json!(["A", "a "])),
        (2, "options", json!(["a", "\t"])),
        (2, "options", json!(["a", ""])),
        (
            2,
            "options",
            json!((0..65).map(|i| i.to_string()).collect::<Vec<_>>()),
        ),
        (2, "options", Value::Null),
        (2, "initial", json!(2)),
        (2, "initial", json!(-1)),
        (2, "initial", json!("Ferry")),
        (2, "max", json!(1)),
        (2, "extra", Value::Null),
    ] {
        let mut doc = project();
        doc["variables"][index][field] = bad.clone();
        assert_eq!(
            store
                .call("save", json!({"project":doc}))
                .unwrap_err()
                .code(),
            "invalid",
            "variable {index}, {field} = {bad}"
        );
    }
    assert_eq!(store.call("list", json!({})).unwrap(), json!([]));
}

#[test]
fn invalid_rules_are_rejected_on_import_save_and_playback() {
    let mut store = Store::open(":memory:").unwrap();
    let saved = store.call("save", json!({"project":project()})).unwrap();
    for (field, bad) in [
        ("mode", json!("script")),
        ("tests", json!([rule("b", "gt", 0)])),
        ("tests", json!([rule("r", "le", 1)])),
        ("tests", json!([rule("n", "gt", -3)])),
        ("tests", json!([rule("n", "eq", 4)])),
        ("tests", json!([rule("b", "ne", 2)])),
        ("tests", json!([rule("r", "eq", -1)])),
        ("tests", json!([rule("x", "eq", 0)])),
        ("tests", json!([rule("n", "exec", 1)])),
        ("tests", json!([{"variable":"n","op":"eq","value":1.5}])),
        (
            "tests",
            json!([{"variable":"n","op":"eq","value":0,"script":"ignored"}]),
        ),
        ("effects", json!([rule("x", "set", 0)])),
        ("effects", json!([rule("n", "set", -3)])),
        ("effects", json!([rule("b", "set", 2)])),
        ("effects", json!([rule("r", "set", 2)])),
        ("effects", json!([rule("b", "toggle", 1)])),
        ("effects", json!([rule("r", "toggle", 0)])),
        ("effects", json!([rule("n", "toggle", 0)])),
        ("effects", json!([rule("r", "add", 0)])),
        ("effects", json!([rule("b", "add", 1)])),
        ("effects", json!([rule("n", "add", 1_000_001)])),
        ("effects", json!([rule("n", "add", -1_000_001)])),
        ("effects", json!([rule("n", "add", i32::MIN)])),
        ("effects", json!([rule("n", "add", 1), rule("n", "set", 0)])),
        ("effects", json!([{"variable":"b","op":"toggle"}])),
        ("expression", json!("Trust > 0")),
    ] {
        let mut invalid = saved.clone();
        invalid["scenes"][0]["choices"][0]["logic"][field] = bad.clone();
        for action in ["save", "play", "analyze"] {
            assert_eq!(
                store
                    .call(action, json!({"project":invalid}))
                    .unwrap_err()
                    .code(),
                "invalid",
                "{action} {field} {bad}"
            );
        }
        assert_eq!(
            store
                .call(
                    "import",
                    json!({"format":"json","text":invalid.to_string()})
                )
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    let mut deleted = saved.clone();
    deleted["variables"].as_array_mut().unwrap().remove(0);
    assert!(store.call("save", json!({"project":deleted})).is_err());
    assert_eq!(store.call("get", json!({"id":"a"})).unwrap(), saved);
    assert_eq!(
        store
            .call("history", json!({"id":"a"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}
