use super::*;
use crate::graph::{analyze, play};

pub(super) fn data() -> Value {
    json!({
        "id":"p","title":"Private writing room","revision":1,"updatedAt":1,"characters":[],
        "variables":[
            {"id":"n","name":"Secret score","kind":"number","description":"","initial":0,"min":0,"max":5},
            {"id":"k","name":"Secret state","kind":"switch","description":"","initial":0}
        ],
        "scenes":[
            {"id":"a","title":"Private chapter","status":"draft","heading":"","synopsis":"","notes":"Private note",
             "blocks":[{"id":"line","kind":"action","speaker":"","text":"Private dialogue"}],
             "choices":[
                {"id":"loop","label":"Private loop","target":"a","condition":"!left","effect":"visit",
                 "logic":{"mode":"all","tests":[],"effects":[
                    {"op":"add","value":2,"variable":"n"},{"op":"toggle","variable":"k","value":0}]}},
                {"id":"go","label":"Private action","target":"b","condition":"visit","effect":"left",
                 "logic":{"mode":"all","tests":[{"op":"ge","value":4,"variable":"n"}],"effects":[]}},
                {"id":"never","label":"Conditional","target":"c","condition":"absent","effect":""}
             ]},
            {"id":"b","title":"Private scene","status":"draft","heading":"","synopsis":"","notes":"","blocks":[],
             "choices":[{"id":"finish","label":"","target":"end","condition":"left","effect":"!visit"}]},
            {"id":"c","title":"Private trap","status":"draft","heading":"","synopsis":"","notes":"","blocks":[],
             "choices":[{"id":"stuck","label":"Hidden","target":"end","condition":"absent","effect":""}]},
            {"id":"end","title":"Private ending","status":"draft","heading":"","synopsis":"","notes":"","blocks":[],"choices":[]}
        ]
    })
}

fn project(value: Value) -> Project {
    let p: Project = serde_json::from_value(value).unwrap();
    p.validate().unwrap();
    p
}

fn route(path: &[&str]) -> Route {
    Route {
        start: String::new(),
        initial: vec![],
        initial_values: BTreeMap::new(),
        path: path.iter().map(|s| s.to_string()).collect(),
    }
}

fn baseline(path: &[&str]) -> Baseline {
    let b = capture(&project(data()), route(path)).unwrap();
    b.validate().unwrap();
    b
}

fn one(p: &Project, b: &Baseline) -> Value {
    replay(p, &[b]).unwrap()["results"][0].take()
}

#[test]
fn trace_roundtrips_without_script_text_and_matches_play_for_every_prefix() {
    let p = project(data());
    let mut r = route(&["loop", "loop", "loop", "go", "finish"]);
    r.initial = vec!["unused".into()];
    r.initial_values.insert("n".into(), 1);
    let b = capture(&p, r.clone()).unwrap();
    let serialized = serde_json::to_string(&b).unwrap();
    for private in [
        "Private",
        "Secret",
        "Conditional",
        "Hidden",
        "dialogue",
        "description",
        "speaker",
    ] {
        assert!(!serialized.contains(private));
    }
    let b: Baseline = serde_json::from_str(&serialized).unwrap();
    b.validate().unwrap();
    assert_eq!(b.scenes(), ["a", "a", "a", "a", "b", "end"]);
    assert_eq!(b.status(), "ending");
    assert_eq!(b.observations(), 13);
    assert!(b.menus.len() < b.frames.len());
    let mut values = BTreeMap::new();
    let mut flags = r
        .initial
        .iter()
        .cloned()
        .collect::<std::collections::BTreeSet<_>>();
    for (at, frame) in b.frames.iter().enumerate() {
        let expected = play(&p, None, &r.path[..at], &r.initial, &r.initial_values).unwrap();
        let menu = &b.menus[frame.menu];
        values.extend(frame.values.clone());
        if let Some(flag) = frame.flag.as_deref() {
            if let Some(name) = flag.strip_prefix('!') {
                flags.remove(name);
            } else {
                flags.insert(flag.into());
            }
        }
        assert_eq!(expected["sceneId"], frame.scene_id);
        assert_eq!(expected["flags"], json!(flags));
        assert_eq!(expected["values"], json!(values));
        for id in expected["available"].as_array().unwrap() {
            assert_eq!(menu.outcome(id.as_str().unwrap()), "available");
        }
        for item in expected["blocked"].as_array().unwrap() {
            assert_eq!(menu.outcome(item["id"].as_str().unwrap()), "blocked");
        }
    }
    let report = replay(&p, &[&b]).unwrap();
    assert_eq!(
        report,
        json!({
            "results":[{"passed":true,"steps":5,"sceneId":"end","status":"ending"}],
            "coverage":{"scenes":["a","b","end"],"taken":["loop","go","finish"],
              "allowed":["loop","go","finish"],"denied":["go","never"]}
        })
    );
}

#[test]
fn reordering_renaming_and_unrelated_state_are_not_behavior_changes() {
    let b = baseline(&["loop", "loop", "go", "finish"]);
    let mut v = data();
    v["scenes"][0]["title"] = json!("Rewritten scene");
    v["scenes"][0]["choices"][1]["label"] = json!("Renamed option");
    v["scenes"][0]["choices"].as_array_mut().unwrap().reverse();
    v["variables"].as_array_mut().unwrap().reverse();
    v["variables"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"extra","name":"Extra","description":"","initial":1,"kind":"switch"}));
    v["scenes"][0]["choices"][2]["logic"]["effects"]
        .as_array_mut()
        .unwrap()
        .push(json!({"variable":"extra","op":"toggle","value":0}));
    assert_eq!(one(&project(v), &b)["passed"], true);
}

#[test]
fn wrong_effect_is_reported_at_arrival_even_when_the_ending_is_unchanged() {
    let b = baseline(&["loop", "loop", "go", "finish"]);
    let mut v = data();
    v["scenes"][0]["choices"][0]["logic"]["effects"][0]["value"] = json!(3);
    let result = one(&project(v), &b);
    assert_eq!(
        result,
        json!({"passed":false,"steps":4,"sceneId":"end","status":"ending",
        "first":{"at":1,"code":"variable","key":"n","expected":"2","actual":"3"}})
    );
    let mut v = data();
    v["scenes"][1]["choices"][0]["effect"] = json!("");
    let result = one(&project(v), &b);
    assert_eq!(
        result["first"],
        json!({"at":4,"code":"flag","key":"visit","expected":"false","actual":"true"})
    );
    let mut v = data();
    v["scenes"][0]["choices"][0]["effect"] = json!("other");
    let result = one(&project(v), &b);
    assert_eq!(
        result["first"],
        json!({"at":1,"code":"flag","key":"visit","expected":"true","actual":"false"})
    );
    assert_eq!(result["steps"], 2);
}

#[test]
fn changed_defaults_and_bad_initial_overrides_are_distinct() {
    let original = project(data());
    let mut r = route(&[]);
    let plain = capture(&original, r.clone()).unwrap();
    r.initial_values.insert("n".into(), 4);
    let explicit = capture(&original, r).unwrap();
    let mut v = data();
    v["variables"][0]["initial"] = json!(1);
    let p = project(v);
    assert_eq!(
        one(&p, &plain)["first"],
        json!({"at":0,"code":"variable","key":"n","expected":"0","actual":"1"})
    );
    assert_eq!(one(&p, &explicit)["passed"], true);
    let mut v = data();
    v["variables"][0]["max"] = json!(3);
    v["scenes"][0]["choices"][1]["logic"]["tests"][0]["value"] = json!(2);
    let actual = one(&project(v), &explicit);
    assert_eq!(actual["status"], "invalid");
    assert_eq!(
        actual["first"],
        json!({"at":0,"code":"initial","key":"n","expected":"4","actual":"invalid"})
    );
    let mut v = data();
    v["variables"].as_array_mut().unwrap().remove(0);
    v["scenes"][0]["choices"][0]["logic"]["effects"]
        .as_array_mut()
        .unwrap()
        .remove(0);
    v["scenes"][0]["choices"][1]["logic"]["tests"] = json!([]);
    let report = replay(&project(v), &[&plain, &explicit]).unwrap();
    assert_eq!(report["results"][0]["first"]["code"], "variable");
    assert_eq!(
        report["results"][1]["first"],
        json!({"at":0,"code":"initial","key":"n","expected":"4","actual":"missing"})
    );
}

#[test]
fn explicit_start_is_independent_of_entry_and_deleted_starts_have_no_coverage() {
    let p = project(data());
    let default = capture(&p, route(&[])).unwrap();
    let mut r = route(&[]);
    r.start = "a".into();
    let fixed = capture(&p, r).unwrap();
    let mut v = data();
    v["startSceneId"] = json!("c");
    let changed = project(v.clone());
    assert_eq!(
        one(&changed, &default)["first"],
        json!({"at":0,"code":"start","key":"","expected":"a","actual":"c"})
    );
    assert_eq!(one(&changed, &fixed)["passed"], true);
    v["scenes"].as_array_mut().unwrap().remove(0);
    let report = replay(&project(v), &[&fixed]).unwrap();
    assert_eq!(
        report["coverage"],
        json!({"scenes":[],"taken":[],"allowed":[],"denied":[]})
    );
    assert_eq!(
        report["results"][0],
        json!({"passed":false,"steps":0,"sceneId":"","status":"invalid",
        "first":{"at":0,"code":"start","key":"","expected":"a","actual":""}})
    );
}

#[test]
fn missing_locked_and_redirected_choices_stop_at_the_last_playable_scene() {
    let b = baseline(&["loop", "loop", "go", "finish"]);
    for (removed, code, actual) in [(true, "choice", "missing"), (false, "locked", "blocked")] {
        let mut v = data();
        if removed {
            v["scenes"][0]["choices"].as_array_mut().unwrap().remove(0);
        } else {
            v["scenes"][0]["choices"][0]["condition"] = json!("locked");
        }
        let report = replay(&project(v), &[&b]).unwrap();
        assert_eq!(
            report["results"][0],
            json!({"passed":false,"steps":0,"sceneId":"a","status":"blocked",
            "first":{"at":0,"code":code,"key":"loop","expected":"available","actual":actual}})
        );
        assert_eq!(report["coverage"]["taken"], json!([]));
    }
    let mut v = data();
    v["scenes"][0]["choices"][1]["target"] = json!("c");
    let report = replay(&project(v), &[&b]).unwrap();
    assert_eq!(
        report["results"][0],
        json!({"passed":false,"steps":3,"sceneId":"c","status":"blocked",
        "first":{"at":3,"code":"scene","key":"","expected":"b","actual":"c"}})
    );
    assert_eq!(report["coverage"]["scenes"], json!(["a", "c"]));
    assert_eq!(
        report["coverage"]["denied"],
        json!(["go", "never", "stuck"])
    );
}

#[test]
fn unused_options_and_terminal_states_are_observable() {
    let b = baseline(&["loop", "loop", "go", "finish"]);
    let mut v = data();
    v["scenes"][0]["choices"][2]["condition"] = json!("");
    let result = one(&project(v), &b);
    assert_eq!(result["steps"], 4);
    assert_eq!(
        result["first"],
        json!({"at":0,"code":"available","key":"never","expected":"blocked","actual":"available"})
    );
    let mut v = data();
    v["scenes"][0]["choices"].as_array_mut().unwrap().pop();
    assert_eq!(
        one(&project(v), &b)["first"],
        json!({"at":0,"code":"blocked","key":"never","expected":"blocked","actual":"missing"})
    );
    let mut v = data();
    v["scenes"][3]["choices"] =
        json!([{"id":"epilogue","label":"","target":"a","condition":"locked","effect":""}]);
    assert_eq!(
        one(&project(v), &b)["first"],
        json!({"at":4,"code":"status","key":"","expected":"ending","actual":"blocked"})
    );
}

#[test]
fn new_effects_on_previously_unmodified_variables_or_flags_are_detected() {
    let b = baseline(&["loop", "loop"]);
    let mut v = data();
    v["variables"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"x","name":"X","description":"","initial":0,"kind":"switch"}));
    let original = capture(&project(v.clone()), b.route.clone()).unwrap();
    v["scenes"][0]["choices"][0]["logic"]["effects"]
        .as_array_mut()
        .unwrap()
        .push(json!({"variable":"x","op":"toggle","value":0}));
    let p = project(v);
    assert_eq!(
        one(&p, &original)["first"],
        json!({"at":1,"code":"variable","key":"x","expected":"0","actual":"1"})
    );
    assert_eq!(one(&p, &b)["passed"], true);
    let mut v = data();
    v["scenes"][0]["choices"][0]["effect"] = json!("");
    let original = capture(&project(v), b.route.clone()).unwrap();
    assert_eq!(
        one(&p, &original)["first"],
        json!({"at":1,"code":"flag","key":"visit","expected":"false","actual":"true"})
    );
}

#[test]
fn untrusted_baselines_are_validated_without_requiring_live_project_references() {
    let original = baseline(&["loop", "loop", "go", "finish"]);
    let mut bad = Vec::new();
    let mut tamper = |modify: fn(&mut Baseline)| {
        let mut b = original.clone();
        modify(&mut b);
        let decoded = serde_json::from_slice::<Baseline>(&serde_json::to_vec(&b).unwrap()).unwrap();
        assert!(decoded.validate().is_err());
        bad.push(decoded);
    };
    tamper(|b| b.frames[1].menu = usize::MAX);
    tamper(|b| b.frames[0].scene_id = "bad scene".into());
    tamper(|b| {
        b.frames.pop();
    });
    tamper(|b| b.route.start = "b".into());
    tamper(|b| b.route.path[0] = "never".into());
    tamper(|b| b.frames[2].scene_id = "elsewhere".into());
    tamper(|b| b.menus[0].available.push("loop".into()));
    tamper(|b| b.menus[0].blocked = vec!["loop".into()]);
    tamper(|b| b.menus.push(b.menus[0].clone()));
    tamper(|b| b.frames[1].flag = Some("!unset".into()));
    tamper(|b| {
        b.frames[1].values.insert("undeclared".into(), 1);
    });
    tamper(|b| {
        b.frames[1].values.insert("k".into(), 0);
    });
    tamper(|b| {
        b.route.initial_values.insert("n".into(), 1);
    });
    assert!(replay(&project(data()), &bad.iter().collect::<Vec<_>>()).is_err());
}

#[test]
fn capture_rejects_bad_routes_and_inputs() {
    let p = project(data());
    assert!(capture(&p, route(&["go"])).is_err());
    assert!(capture(&p, route(&["finish"])).is_err());
    let mut r = route(&[]);
    r.start = "missing".into();
    assert!(capture(&p, r).is_err());
    for flags in [
        vec!["!forbidden".into()],
        vec!["flag".into(), " flag ".into()],
        vec!["a".repeat(257)],
        (0..513).map(|i| i.to_string()).collect(),
    ] {
        let mut r = route(&[]);
        r.initial = flags;
        assert!(capture(&p, r).is_err());
    }
    let mut r = route(&[]);
    r.initial = vec!["visit".into(), "unused".into()];
    r.initial_values.insert("n".into(), 4);
    r.path.push("go".into());
    let b = capture(&p, r.clone()).unwrap();
    assert_eq!(one(&p, &b)["status"], "playing");
    r.initial_values.insert("n".into(), 6);
    assert!(capture(&p, r).is_err());
}

#[test]
fn capture_and_replay_bound_steps_choice_work_and_trace_size() {
    let p = project(data());
    let mut r = route(&[]);
    r.path = vec!["loop".into(); CASE_STEPS + 1];
    assert!(capture(&p, r.clone()).is_err());
    r.path.pop();
    let b = capture(&p, r.clone()).unwrap();
    b.validate().unwrap();
    assert!(replay(&p, &[&b; 11]).is_err());
    assert!(replay(&p, &[&b; 129]).is_err());
    let mut wide = data();
    for i in 0..8 {
        wide["scenes"][0]["choices"].as_array_mut().unwrap().push(json!({
            "id":format!("extra{i}"),"condition":"absent","target":"c","effect":"","label":"More"
        }));
    }
    let wide = project(wide);
    assert!(
        capture(&wide, r.clone())
            .err()
            .unwrap()
            .to_string()
            .contains("100,000")
    );
    assert!(
        replay(&wide, &[&b])
            .unwrap_err()
            .to_string()
            .contains("100,000")
    );
    let mut long = data();
    let id = "x".repeat(MAX_ID_BYTES);
    long["scenes"][0]["choices"][0]["id"] = json!(id);
    r.path.fill(id);
    assert!(
        capture(&project(long), r)
            .err()
            .unwrap()
            .to_string()
            .contains("1 MiB")
    );
}

#[test]
fn suggestions_are_shortest_playable_routes_and_include_the_requested_choice() {
    let p = project(data());
    for (scene, choice, path, destination) in [
        ("a", None, vec![], "a"),
        ("a", Some("loop"), vec!["loop"], "a"),
        ("a", Some("go"), vec!["loop", "loop", "go"], "b"),
        ("end", None, vec!["loop", "loop", "go", "finish"], "end"),
    ] {
        let result = suggest(&p, scene, choice).unwrap();
        assert_eq!(result, json!({"path":path,"complete":true}));
        let actual: Vec<String> = serde_json::from_value(result["path"].clone()).unwrap();
        assert_eq!(
            play(&p, None, &actual, &[], &BTreeMap::new()).unwrap()["sceneId"],
            destination
        );
    }
    for (scene, choice) in [("c", None), ("a", Some("never"))] {
        assert_eq!(
            suggest(&p, scene, choice).unwrap(),
            json!({"path":null,"complete":true})
        );
    }
    assert!(suggest(&p, "missing", None).is_err());
    assert!(suggest(&p, "a", Some("finish")).is_err());
    let mut v = data();
    v["startSceneId"] = json!("c");
    assert_eq!(
        suggest(&project(v), "a", None).unwrap(),
        json!({"path":null,"complete":true})
    );
}

#[test]
fn suggestions_distinguish_search_cutoff_from_unreachability() {
    let mut v = data();
    v["variables"][0]["max"] = json!(1_000_000);
    v["scenes"][0]["choices"][1]["logic"]["tests"][0]["value"] = json!(1_000_000);
    let p = project(v);
    assert_eq!(
        suggest(&p, "end", None).unwrap(),
        json!({"path":null,"complete":false})
    );
    assert_eq!(analyze(&p)["complete"], false);
}
