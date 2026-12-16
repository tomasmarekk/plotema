use plotema_runtime::{
    Error, MAX_BYTES, Story,
    responses::{Bank, Reason},
};
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs, process::Command};

fn variant(id: &str) -> Value {
    json!({"id":id,"lineIds":["line"],"priority":0,"once":false,"cooldownMs":0})
}

fn data(policy: &str) -> Value {
    json!({
        "format":"plotema-responses-1","projectId":"city","revision":31,"locale":"en-GB",
        "variables":[
            {"id":"open","name":"Open","kind":"switch","initial":0},
            {"id":"visits","name":"Visits","kind":"number","initial":0,"min":0,"max":5},
            {"id":"hour","name":"Hour","kind":"enum","options":["Day","Night"],"initial":0}
        ],
        "lines":[{"id":"line","speaker":"host","name":"Host","text":"Welcome!"}],
        "events":[{"id":"door","key":"Hall.Open","policy":policy,"cooldownMs":0,
            "variants":[variant("a"), variant("b"), variant("c")]}]
    })
}

fn bank(data: &Value) -> Bank {
    Bank::from_json(&serde_json::to_vec(data).unwrap()).unwrap()
}

#[test]
fn selected_sequence_resolves_exact_lines_and_independent_bank_identity() {
    let mut pkg = data("ordered");
    pkg["lines"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"reply","speaker":"guest","name":"Guest","text":"Hello."}));
    pkg["events"][0]["variants"][0]["lineIds"] = json!(["reply", "line"]);
    let bytes = serde_json::to_vec(&pkg).unwrap();
    assert!(Story::from_json(&bytes).is_err());
    let b = bank(&pkg);
    assert_eq!(b.fingerprint().len(), 64);
    assert_eq!(b.project_id(), "city");
    assert_eq!(b.locale(), "en-GB");
    assert_eq!(b.revision(), 31);
    assert_eq!(b.events()[0].key, "Hall.Open");
    let mut s = b.start(42);
    let d = s.fire("HALL.open", 0, &BTreeMap::new()).unwrap();
    let v = b.variant(d.selected.as_deref().unwrap()).unwrap();
    let texts = v
        .line_ids
        .iter()
        .map(|id| b.line(id).unwrap().text.as_str())
        .collect::<Vec<_>>();
    assert_eq!(texts, ["Hello.", "Welcome!"]);
    assert!(b.line("hidden").is_none());
    assert_eq!(
        serde_json::to_value(d).unwrap(),
        json!({
            "selected":"a",
            "candidates":[
                {"id":"a","reason":"selected","remainingMs":0,"uses":1,"failed":[]},
                {"id":"b","reason":"tie","remainingMs":0,"uses":0,"failed":[]},
                {"id":"c","reason":"tie","remainingMs":0,"uses":0,"failed":[]}
            ]
        })
    );
    assert_eq!(
        s.fire("hall.open", 1, &BTreeMap::new())
            .unwrap()
            .selected
            .as_deref(),
        Some("a")
    );
}

#[test]
fn priorities_conditions_and_effects_use_one_pre_selection_state() {
    let mut pkg = data("ordered");
    let rows = &mut pkg["events"][0]["variants"];
    rows[0]["priority"] = json!(999);
    rows[0]["logic"] = json!({"mode":"all","tests":[
        {"variable":"open","op":"eq","value":1},
        {"variable":"visits","op":"ge","value":0},
        {"variable":"hour","op":"eq","value":1}
    ],"effects":[{"variable":"visits","op":"add","value":100},
        {"variable":"open","op":"toggle","value":0}]});
    rows[1]["priority"] = json!(10);
    rows[1]["logic"] = json!({"mode":"any","tests":[
        {"variable":"hour","op":"eq","value":1},
        {"variable":"visits","op":"lt","value":4}
    ],"effects":[{"variable":"hour","op":"set","value":1}]});
    rows[2]["logic"] = json!({"mode":"any","tests":[],"effects":[
        {"variable":"open","op":"set","value":1}]});
    let b = bank(&pkg);
    let mut s = b.start(0);
    let first = s.fire("Hall.Open", 0, &BTreeMap::new()).unwrap();
    assert_eq!(first.candidates[0].reason, Reason::Condition);
    assert_eq!(first.candidates[0].failed, [0, 2]);
    assert_eq!(first.candidates[1].reason, Reason::Selected);
    assert_eq!(first.candidates[1].failed, Vec::<usize>::new());
    assert_eq!(first.candidates[2].reason, Reason::Priority);
    assert_eq!(s.values()["hour"], 1);
    assert_eq!(s.values()["open"], 0);
    let next = s
        .fire("Hall.Open", 0, &BTreeMap::from([("open".into(), 1)]))
        .unwrap();
    assert_eq!(next.selected.as_deref(), Some("a"));
    assert_eq!(s.values()["visits"], 5);
    assert_eq!(s.values()["open"], 0);
    let last = s
        .fire("Hall.Open", 0, &BTreeMap::from([("hour".into(), 0)]))
        .unwrap();
    assert_eq!(last.candidates[1].failed, [0, 1]);
    assert_eq!(last.selected.as_deref(), Some("c"));
    assert_eq!(b.start(0).values()["visits"], 0);
}

#[test]
fn once_and_cooldowns_start_only_on_emission_and_time_cannot_overflow() {
    let mut pkg = data("ordered");
    pkg["events"].as_array_mut().unwrap().push(json!({"id":"phone","key":"Ring","policy":"ordered","cooldownMs":0,"variants":[variant("ring")]}));
    let e = &mut pkg["events"][0];
    e["cooldownMs"] = json!(10);
    e["variants"].as_array_mut().unwrap().pop();
    e["variants"][0]["once"] = json!(true);
    e["variants"][1]["cooldownMs"] = json!(20);
    let b = bank(&pkg);
    let mut s = b.start(0);
    let empty = BTreeMap::new();
    let key = "Hall.Open";
    assert_eq!(
        s.fire(key, 0, &empty).unwrap().selected.as_deref(),
        Some("a")
    );
    let ignored = s
        .fire(key, 9, &BTreeMap::from([("open".into(), 1)]))
        .unwrap();
    assert_eq!(s.values()["open"], 1);
    assert_eq!(ignored.selected, None);
    assert!(
        ignored
            .candidates
            .iter()
            .all(|c| c.reason == Reason::EventCooldown && c.remaining_ms == 1)
    );
    assert_eq!(
        s.fire("ring", 9, &empty).unwrap().selected.as_deref(),
        Some("ring")
    );
    assert_eq!(
        s.fire(key, 10, &empty).unwrap().selected.as_deref(),
        Some("b")
    );
    let waiting = s.fire(key, 20, &empty).unwrap();
    assert_eq!(waiting.candidates[0].reason, Reason::Once);
    assert_eq!(waiting.candidates[1].reason, Reason::Cooldown);
    assert_eq!(waiting.candidates[1].remaining_ms, 10);
    assert_eq!(
        s.fire(key, 30, &empty).unwrap().selected.as_deref(),
        Some("b")
    );
    assert_eq!(
        s.fire(key, u64::MAX - 1, &empty)
            .unwrap()
            .selected
            .as_deref(),
        Some("b")
    );
    let saved = s.save().unwrap();
    assert_eq!(
        b.resume(&saved)
            .unwrap()
            .fire(key, u64::MAX, &empty)
            .unwrap()
            .candidates[1]
            .remaining_ms,
        9
    );
}

#[test]
fn invalid_overrides_keys_and_times_are_atomic_even_mid_shuffle() {
    let b = bank(&data("shuffle"));
    let mut s = b.start(12);
    s.fire("Hall.Open", 100, &BTreeMap::new()).unwrap();
    let saved = s.save().unwrap();
    for (key, t, values) in [
        ("bad", 200, BTreeMap::new()),
        ("Hall.Open", 99, BTreeMap::new()),
        (
            "Hall.Open",
            200,
            BTreeMap::from([("open".into(), 1), ("visits".into(), 6)]),
        ),
        ("Hall.Open", 200, BTreeMap::from([("unknown".into(), 1)])),
    ] {
        assert!(s.fire(key, t, &values).is_err());
        assert_eq!(s.save().unwrap(), saved);
    }
}

#[test]
fn rotate_and_shuffle_balance_ties_and_replay_across_cycle_boundaries() {
    for (policy, expected) in [
        ("rotate", "abcabcabcabcabcabc"),
        ("shuffle", "bacabcacbacbabcbac"),
    ] {
        let b = bank(&data(policy));
        let mut s = b.start(0);
        let mut output = String::new();
        for i in 0..18 {
            if i == 7 {
                s = b.resume(&s.save().unwrap()).unwrap();
            }
            let d = s.fire("hall.open", i, &BTreeMap::new()).unwrap();
            output.push_str(d.selected.as_deref().unwrap());
        }
        assert_eq!(output, expected);
    }
}

#[test]
fn cross_bank_or_tampered_saves_are_rejected() {
    let mut pkg = data("rotate");
    pkg["events"][0]["variants"][0]["once"] = json!(true);
    let b = bank(&pkg);
    let mut s = b.start(23);
    s.fire("Hall.Open", 20, &BTreeMap::new()).unwrap();
    let saved = s.save().unwrap();
    let other = Bank::from_json(&serde_json::to_vec_pretty(&pkg).unwrap()).unwrap();
    assert!(matches!(other.resume(&saved), Err(Error::WrongPackage)));
    for (key, value) in [
        ("/format", json!("plotema-save-1")),
        ("/clock", json!(19)),
        ("/values", json!({})),
        ("/values/hour", json!(2)),
        ("/history", json!([])),
        ("/history/0/last", json!(4)),
        ("/history/0/last", Value::Null),
        ("/history/0/variants", json!([])),
        ("/history/0/variants/0/uses", json!(2)),
        ("/history/0/variants/1/atMs", json!(1)),
    ] {
        let mut bad: Value = serde_json::from_slice(&saved).unwrap();
        *bad.pointer_mut(key).unwrap() = value;
        assert!(
            b.resume(&serde_json::to_vec(&bad).unwrap()).is_err(),
            "{key}"
        );
    }
}

#[test]
fn strict_wire_validation_and_limits() {
    let original = data("rotate");
    let invalid = |pkg: &Value| Bank::from_json(&serde_json::to_vec(pkg).unwrap()).is_err();
    for (path, bad) in [
        ("/format", json!("plotema-runtime-1")),
        ("/projectId", json!("x/y")),
        ("/revision", json!(-1)),
        ("/locale", json!("en_all")),
        ("/lines/0/text", json!(" \t")),
        ("/lines/0/speaker", json!("")),
        ("/lines/0/name", json!("")),
        ("/lines/0", json!(["line", "host", "Host", "Welcome!"])),
        ("/events", json!([])),
        ("/events/0/key", json!("0Door")),
        ("/events/0/key", json!("Door!")),
        ("/events/0/key", json!("x".repeat(97))),
        ("/events/0/policy", json!({"rotate":null})),
        ("/events/0/policy", json!("random")),
        ("/events/0/cooldownMs", json!(86400001)),
        ("/events/0/variants", json!([])),
        ("/events/0/variants", json!(vec![variant("a"); 501])),
        ("/events/0/variants/0/cooldownMs", json!(86400001)),
        ("/events/0/variants/0/priority", json!(1000)),
        ("/events/0/variants/0/lineIds", json!([])),
        ("/events/0/variants/0/lineIds", json!(["line", "line"])),
        ("/events/0/variants/0/lineIds", json!(["gone"])),
        ("/events/0/variants/0/id", json!("b")),
        ("/variables/0/initial", json!(2)),
        ("/variables/2/options", json!(vec!["A"; 65])),
    ] {
        let mut pkg = original.clone();
        *pkg.pointer_mut(path).unwrap() = bad;
        assert!(invalid(&pkg), "{path}");
    }
    for logic in [
        Value::Null,
        json!(["all", [], []]),
        json!({"mode":"all","tests":[["open","eq",0]],"effects":[]}),
        json!({"mode":"all","tests":[{"variable":"open","op":"gt","value":0}],"effects":[]}),
        json!({"mode":"all","tests":[],"effects":[{"variable":"gone","op":"set","value":0}]}),
        json!({"mode":"all","tests":[],"effects":vec![json!({"variable":"open","op":"set","value":1});2]}),
    ] {
        let mut pkg = original.clone();
        pkg["events"][0]["variants"][0]["logic"] = logic;
        assert!(invalid(&pkg));
    }
    let mut pkg = original.clone();
    pkg["events"][0]["notes"] = json!("editor only");
    assert!(invalid(&pkg));
    let mut pkg = original.clone();
    pkg["events"].as_array_mut().unwrap().push(json!({"id":"unique","key":"hall.open","policy":"ordered","cooldownMs":0,"variants":[variant("new")]}));
    assert!(invalid(&pkg));
    pkg["events"][1]["key"] = json!("other");
    assert!(!invalid(&pkg));
    pkg["events"][1]["variants"][0]["id"] = json!("a");
    assert!(invalid(&pkg));
    assert!(Bank::from_json(&vec![0; MAX_BYTES + 1]).is_err());
}

#[test]
fn bounded_trace_and_duplicate_variable_rejection() {
    let b = bank(&data("ordered"));
    assert!(
        b.trace_json(
            br#"{"seed":0,"steps":[{"key":"Hall.Open","atMs":0,"values":{"open":0,"open":1}}]}"#
        )
        .is_err()
    );
    let step = json!({"key":"Hall.Open","atMs":0,"values":{}});
    let trace = |count| serde_json::to_vec(&json!({"seed":0,"steps":vec![&step;count]})).unwrap();
    assert!(b.trace_json(&trace(10001)).is_err());
    let mut pkg = data("ordered");
    pkg["events"][0]["variants"] = json!(
        (0..500)
            .map(|id| variant(&id.to_string()))
            .collect::<Vec<_>>()
    );
    let b = bank(&pkg);
    assert!(
        b.trace_json(&trace(201))
            .unwrap_err()
            .to_string()
            .contains("100,000")
    );
}

#[test]
fn cli_replays_library_and_rejects_bad_later_steps_without_partial_output() {
    let dir = std::env::temp_dir().join(format!(
        "plotema-responses-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir(&dir).unwrap();
    let package = dir.join("bank.json");
    let events = dir.join("trace.json");
    let bytes = serde_json::to_vec(&data("rotate")).unwrap();
    fs::write(&package, &bytes).unwrap();
    let mut trace = json!({"seed":1,"steps":[{"key":"hall.open","atMs":7,"values":{}},{"key":"Hall.Open","atMs":7,"values":{"open":1}}]});
    let call = |data: &Value| {
        fs::write(&events, serde_json::to_vec(data).unwrap()).unwrap();
        Command::new(env!("CARGO_BIN_EXE_plotema-runtime"))
            .arg("responses")
            .arg(&package)
            .arg("--trace")
            .arg(&events)
            .output()
            .unwrap()
    };
    let ok = call(&trace);
    trace["steps"][1]["atMs"] = json!(4);
    let bad = call(&trace);
    fs::remove_file(package).unwrap();
    fs::remove_file(events).unwrap();
    fs::remove_dir(dir).unwrap();
    assert!(
        ok.status.success(),
        "{}",
        String::from_utf8_lossy(&ok.stderr)
    );
    let result: Value = serde_json::from_slice(&ok.stdout).unwrap();
    assert_eq!(
        result["sha256"],
        Bank::from_json(&bytes).unwrap().fingerprint()
    );
    assert_eq!(result["decisions"][1]["selected"], "b");
    assert_eq!(result["values"]["open"], 1);
    assert!(!bad.status.success());
    assert!(bad.stdout.is_empty());
    assert!(serde_json::from_slice::<Value>(&bad.stderr).unwrap()["error"].is_string());
}

fn checked_scenario() -> (Value, Value) {
    use plotema_runtime::responses::{
        Trace,
        regression::{Case, FORMAT, Suite},
    };
    let mut p = data("ordered");
    p["locale"] = json!("");
    p["events"][0]["cooldownMs"] = json!(100);
    p["lines"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"reply","name":"Guest","speaker":"guest","text":"Much obliged."}));
    let v = &mut p["events"][0]["variants"][0];
    v["lineIds"] = json!(["line", "reply"]);
    v["logic"] =
        json!({"mode":"all","tests":[],"effects":[{"variable":"visits","op":"set","value":2}]});
    let trace: Trace = serde_json::from_value(json!({"seed":12,"steps":[
        {"key":"Hall.Open","values":{},"atMs":100},
        {"key":"hall.open","values":{"visits":0},"atMs":160}
    ]}))
    .unwrap();
    let expected = bank(&p).observe(&trace).unwrap();
    let suite = Suite {
        format: FORMAT.to_owned(),
        project_id: "city".into(),
        tests: vec![Case {
            test_id: "arrival".into(),
            revision: 31,
            name: "Greeting".into(),
            trace,
            expected,
        }],
    };
    (p, serde_json::to_value(suite).unwrap())
}

#[test]
fn observe_whole_exchanges_silences_and_effects_overwritten_by_the_host() {
    use plotema_runtime::responses::regression::Suite;
    let (mut p, tests) = checked_scenario();
    let bytes = serde_json::to_vec(&tests).unwrap();
    let raw = std::str::from_utf8(&bytes).unwrap();
    for hidden in ["Guest", "Welcome!", "Much obliged.", "Host"] {
        assert!(!raw.contains(hidden));
    }
    let suite = Suite::from_json(&bytes).unwrap();
    let run = |p: &Value| serde_json::to_value(suite.run(&bank(p)).unwrap()).unwrap();
    p["revision"] = json!(36);
    p["variables"][0]["initial"] = json!(1); // unrelated default
    assert_eq!(run(&p)["passed"], true);
    p["lines"][1]["text"] = json!("Thank you.");
    let diff = run(&p);
    assert_eq!(diff["passed"], false);
    assert_eq!(
        diff["tests"][0]["comparison"]["changes"],
        json!([{"step":0,"selection":false,"dialogue":true,"effects":false}])
    );
    p["lines"][1]["text"] = json!("Much obliged.");
    p["lines"][1]["speaker"] = json!("visitor");
    assert_eq!(run(&p)["passed"], false);
    p["lines"][1]["speaker"] = json!("guest");
    p["events"][0]["variants"][0]["logic"]["effects"][0]["value"] = json!(3);
    assert_eq!(
        run(&p)["tests"][0]["comparison"]["changes"],
        json!([{"step":0,"selection":false,"dialogue":false,"effects":true}])
    );
    p["variables"][1]["initial"] = json!(2);
    p["events"][0]["cooldownMs"] = json!(0);
    let diff = run(&p);
    let diff = &diff["tests"][0]["comparison"];
    assert_eq!(diff["initialChanged"], true);
    assert_eq!(diff["changes"][1]["selection"], true);
    assert_eq!(diff["changes"][1]["step"], 1);
}

#[test]
fn suite_rejects_ambiguous_or_mismatched_input_and_reports_blocked_cases_independently() {
    use plotema_runtime::responses::regression::Suite;
    let (mut p, mut tests) = checked_scenario();
    let parse = |v: &Value| Suite::from_json(&serde_json::to_vec(v).unwrap());
    let raw = tests
        .to_string()
        .replace("\"visits\":0", "\"visits\":1,\"visits\":0");
    assert!(Suite::from_json(raw.as_bytes()).is_err());
    for (field, value) in [
        ("trace", json!({})),
        ("expected", json!({})),
        ("revision", json!(0)),
    ] {
        let mut bad = tests.clone();
        bad["tests"][0][field] = value;
        assert!(parse(&bad).is_err());
    }
    let mut bad = tests.clone();
    bad["tests"][0]["expected"]["rows"][1]["dialogue"] = json!("bogus");
    assert!(parse(&bad).is_err());
    let other = tests["tests"][0].clone();
    tests["tests"].as_array_mut().unwrap().push(other);
    assert!(parse(&tests).is_err());
    tests["tests"][0]["testId"] = json!("missing");
    tests["tests"][0]["trace"]["steps"][1]["key"] = json!("Hall.Gone");
    let suite = parse(&tests).unwrap();
    let b = bank(&p);
    let report = suite.run(&b).unwrap();
    assert!(!report.passed && report.tests[1].passed);
    assert_eq!(report.tests[0].blocked.as_ref().unwrap().step, 1);
    p["locale"] = json!("en");
    assert!(suite.run(&bank(&p)).is_err());
    p["locale"] = json!("");
    p["projectId"] = json!("other");
    assert!(suite.run(&bank(&p)).is_err());
}

#[test]
fn response_tests_cli_reports_changes_on_stdout_and_returns_failure() {
    let (mut p, tests) = checked_scenario();
    let dir = std::env::temp_dir().join(format!(
        "plotema-check-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir(&dir).unwrap();
    let package = dir.join("bank.json");
    let input = dir.join("suite.json");
    fs::write(&input, serde_json::to_vec(&tests).unwrap()).unwrap();
    let run = |p: &Value| {
        fs::write(&package, serde_json::to_vec(p).unwrap()).unwrap();
        Command::new(env!("CARGO_BIN_EXE_plotema-runtime"))
            .arg("responses")
            .arg(&package)
            .arg("--tests")
            .arg(&input)
            .output()
            .unwrap()
    };
    let ok = run(&p);
    p["lines"][0]["text"] = json!("Hello again");
    let changed = run(&p);
    p["events"][0]["key"] = json!("Hall.Exit");
    let missing = run(&p);
    fs::remove_file(&input).unwrap();
    fs::remove_file(&package).unwrap();
    fs::remove_dir(&dir).unwrap();
    assert!(ok.status.success());
    assert!(!changed.status.success() && !missing.status.success());
    let result: Value = serde_json::from_slice(&changed.stdout).unwrap();
    assert_eq!(
        result["tests"][0]["comparison"]["changes"][0]["dialogue"],
        true
    );
    let result: Value = serde_json::from_slice(&missing.stdout).unwrap();
    assert_eq!(
        result["tests"][0]["blocked"],
        json!({"step":0,"issue":"rtUnknown"})
    );
}

#[test]
fn streaming_host_reads_each_reply_before_sending_the_next_event() {
    use plotema_runtime::responses::live::{Capture, Stop};
    use std::io::{BufRead, BufReader, Write};
    use std::process::Stdio;

    let dir = std::env::temp_dir().join(format!(
        "plotema-pipe-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir(&dir).unwrap();
    let file = dir.join("responses.json");
    let log = dir.join("session.plotema-live");
    let mut pkg = data("ordered");
    pkg["events"][0]["cooldownMs"] = json!(10);
    pkg["events"][0]["variants"][0]["once"] = json!(true);
    pkg["events"][0]["variants"][0]["logic"] = json!({"mode":"all","tests":[],"effects":[
        {"variable":"visits","op":"add","value":1}]});
    pkg["lines"][0]["text"] = json!("Welcome!\n旅");
    fs::write(&file, pkg.to_string()).unwrap();
    let mut command = Command::new(env!("CARGO_BIN_EXE_plotema-runtime"));
    command
        .arg("responses")
        .arg(file)
        .args(["--stream", "15", "--capture"])
        .arg(&log);
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    let mut next = || {
        let mut line = String::new();
        assert_ne!(output.read_line(&mut line).unwrap(), 0);
        serde_json::from_str::<Value>(&line).unwrap()
    };
    let hello = next();
    assert_eq!(hello["type"], "ready");
    assert_eq!(hello["bank"]["seed"], 15);
    assert_eq!(hello["bank"]["sha256"], bank(&pkg).fingerprint());
    assert!(
        Capture::parse(&fs::read(&log).unwrap())
            .unwrap()
            .rows
            .is_empty()
    );
    let mut play = |s: &str| {
        writeln!(input, "{s}").unwrap();
        next()
    };
    let first = play(r#"{"key":"Hall.Open","atMs":10,"values":{"visits":2}}"#);
    assert_eq!(first["lines"], pkg["lines"]);
    assert_eq!(first["selected"], "a");
    assert_eq!(first["effects"], json!({"visits":3}));
    let mut partial = fs::read(&log).unwrap();
    partial.extend_from_slice(b"{\"step\":1,");
    let snapshot = Capture::parse(&partial).unwrap();
    assert_eq!(snapshot.rows.len(), 1);
    assert!(snapshot.stop.is_none());
    partial.push(b'\n');
    assert!(Capture::parse(&partial).is_err());
    for (frame, code) in [
        (r#"{"key":"Hall.Open","atMs":9,"values":{}}"#, "time"),
        (
            r#"{"key":"Hall.Open","atMs":9007199254740992,"values":{}}"#,
            "time",
        ),
        (r#"{"key":"Unknown","atMs":99,"values":{}}"#, "event"),
        (
            r#"{"key":"Hall.Open","atMs":99,"values":{"open":3}}"#,
            "values",
        ),
        (
            r#"{"key":"Hall.Open","atMs":99,"values":{"open":1,"open":0}}"#,
            "format",
        ),
        (r#"{"finish":true,"other":false}"#, "format"),
        (&"x".repeat(300_000), "size"),
    ] {
        assert_eq!(
            play(frame),
            json!({"type":"error","code":code,"step":1,"capture":"recording"})
        );
    }
    let silent = play(r#"{"key":"Hall.Open","atMs":11,"values":{}}"#);
    assert_eq!(
        silent,
        json!({"type":"played","step":1,"selected":null,"effects":{},"lines":[],"capture":"recording"})
    );
    let last = play(r#"{"key":"Hall.Open","atMs":20,"values":{}}"#);
    assert_eq!(last["selected"], "b");
    assert_eq!(
        play(r#"{"finish":true}"#),
        json!({"type":"finished","count":3,"capture":"finished"})
    );
    assert!(child.wait().unwrap().success());
    let text = fs::read_to_string(&log).unwrap();
    assert!(!text.contains("Welcome") && !text.contains("Host"));
    let parsed = Capture::parse(text.as_bytes()).unwrap();
    assert_eq!(parsed.stop, Some(Stop::Finished));
    let observed = bank(&pkg).observe(&parsed.trace).unwrap();
    assert_eq!(
        serde_json::to_value(&observed.rows).unwrap(),
        serde_json::to_value(&parsed.rows).unwrap()
    );
    for invalid in [
        text.replace("\"step\":1", "\"step\":0"),
        text.replace("\"end\":3", "\"end\":2"),
        text.replace("\"atMs\":11", "\"atMs\":0"),
        text.replace("\"visits\":2", "\"visits\":2,\"visits\":2"),
        text.replace("\"response\":\"\"", "\"response\":\"a\""),
        format!("{text}{}\n", text.lines().next().unwrap()),
    ] {
        assert!(Capture::parse(invalid.as_bytes()).is_err());
    }
    let duplicate = command.output().unwrap();
    assert!(!duplicate.status.success());
    assert_eq!(fs::read_to_string(&log).unwrap(), text);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn recording_stops_at_budget_while_gameplay_continues_through_eof() {
    use plotema_runtime::responses::live::{self, Capture, Stop};
    let log = std::env::temp_dir().join(format!(
        "plotema-budget-{}-{}.plotema-live",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let mut pkg = data("ordered");
    pkg["events"][0]["variants"] =
        Value::Array((0..100).map(|i| variant(&format!("take-{i}"))).collect());
    let input = "{\"key\":\"Hall.Open\",\"atMs\":0,\"values\":{}}\n".repeat(1002);
    let mut out = vec![];
    live::serve(&bank(&pkg), 0, input.as_bytes(), &mut out, Some(&log)).unwrap();
    let capture = Capture::parse(&fs::read(&log).unwrap()).unwrap();
    assert_eq!(capture.stop, Some(Stop::Limit));
    assert_eq!(capture.rows.len(), 1000);
    let lines = String::from_utf8(out).unwrap();
    let mut replies = lines
        .lines()
        .rev()
        .map(|l| serde_json::from_str::<Value>(l).unwrap());
    assert_eq!(
        replies.next().unwrap(),
        json!({"type":"finished","count":1002,"capture":"limit"})
    );
    let last = replies.next().unwrap();
    assert_eq!(last["step"], 1001);
    assert_eq!(last["selected"], "take-0");
    assert_eq!(last["capture"], "limit");
    fs::remove_file(log).unwrap();
}
