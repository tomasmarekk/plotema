use plotema_core::Store;
use serde_json::{Value, json};

fn beats(project: &mut Value) -> &mut Vec<Value> {
    project["storylines"][0]["beats"].as_array_mut().unwrap()
}

fn clear_rule(beat: &mut Value) {
    beat.as_object_mut().unwrap().remove("payoff");
}

#[test]
fn legacy_projects_json_roundtrip_restore_and_export_privacy() {
    let mut store = Store::open(":memory:").unwrap();
    let mut old = sample();
    clear_rule(&mut beats(&mut old)[2]);
    assert_eq!(
        check(&mut store, &old, "paths"),
        json!({"complete":true,"results":[],"routes":[null]})
    );
    let mut saved = store.call("save", json!({"project":old})).unwrap();
    assert_eq!(saved["storylines"], old["storylines"]);
    saved["storylines"] = sample()["storylines"].take();
    beats(&mut saved)[0]["title"] = json!("PRIVATE SETUP");
    let saved = store.call("save", json!({"project":saved})).unwrap();
    let text = store
        .call("export", json!({"project":saved,"format":"json"}))
        .unwrap();
    let imported = store
        .call("import", json!({"format":"json","text":text}))
        .unwrap();
    assert_eq!(imported["storylines"], saved["storylines"]);
    for format in ["fdx", "fountain", "csv"] {
        let text = store
            .call("export", json!({"project":saved,"format":format}))
            .unwrap();
        assert!(!text.as_str().unwrap().contains("PRIVATE SETUP"));
    }
    let package = store
        .call(
            "runtimeBuild",
            json!({"project":saved,"options":{
        "startSceneId":"","reachableOnly":false,"directions":true,"audio":true,
        "locales":[],"requireFinal":true,"allowFallback":true},"emit":true}),
        )
        .unwrap();
    let text = package["content"].as_str().unwrap();
    assert!(
        !text.contains("PRIVATE SETUP") && !text.contains("payoff") && !text.contains("storylines")
    );
    let restored = store
        .call("restore", json!({"id":"p","revision":2,"fromRevision":1}))
        .unwrap();
    assert_eq!(restored["storylines"], old["storylines"]);
    let restored = store
        .call("restore", json!({"id":"p","revision":3,"fromRevision":2}))
        .unwrap();
    assert_eq!(restored["storylines"], saved["storylines"]);
}

#[test]
fn rule_cap_setup_width_and_single_beat_filter_are_enforced() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = sample();
    let rows = beats(&mut p);
    *rows = (0..17).map(|i| beat(&format!("seed{i}"), "one")).collect();
    let names: Vec<_> = (0..16).map(|i| format!("seed{i}")).collect();
    for i in 0..1_000 {
        let mut item = beat(&format!("p{i}"), "two");
        item["payoff"] = json!({"mode":"all","setups":names,"required":true});
        rows.push(item);
    }
    let selected = store
        .call(
            "continuity",
            json!({"project":p,"mode":"paths","beatId":"p999"}),
        )
        .unwrap();
    assert_eq!(selected["results"].as_array().unwrap().len(), 1);
    assert_eq!(
        path(&selected, &selected["results"][0]["success"]),
        ["start-one", "one-two"]
    );
    let mut extra = beat("extra", "pay");
    extra["payoff"] = rule(&["seed0"]);
    beats(&mut p).push(extra);
    assert_eq!(
        store
            .call("validate", json!({"project":p}))
            .unwrap_err()
            .code(),
        "invalid"
    );
    beats(&mut p).pop();
    beats(&mut p)[17]["payoff"]["setups"]
        .as_array_mut()
        .unwrap()
        .push(json!("seed16"));
    assert_eq!(
        store
            .call("validate", json!({"project":p}))
            .unwrap_err()
            .code(),
        "invalid"
    );
}

#[test]
fn cutoff_keeps_real_early_paths_and_never_infers_unreachability_or_failure() {
    let mut p = sample();
    p["variables"] = json!([{"id":"v","name":"Count","description":"","kind":"number","initial":0,"min":0,"max":100_000}]);
    p["scenes"][0] = scene("start", &["pay", "start", "one"]);
    p["scenes"][0]["choices"][1]["logic"] =
        json!({"mode":"all","tests":[],"effects":[{"variable":"v","op":"add","value":1}]});
    p["scenes"][0]["choices"][2]["logic"] =
        json!({"mode":"all","tests":[{"variable":"v","op":"eq","value":100_000}],"effects":[]});
    let mut second = beat("later", "end");
    second["payoff"] = rule(&["clue"]);
    beats(&mut p).push(second);
    let result = run(&p, "paths");
    assert_eq!(result["complete"], false);
    assert_eq!(result["results"][0]["complete"], false);
    assert_eq!(result["results"][1]["complete"], false);
    assert_eq!(codes(&result["results"][0]), ["early"]);
    assert_eq!(
        path(&result, &issue(&result["results"][0], "early")["witness"]),
        ["start-pay"]
    );
    assert_eq!(result["results"][1]["issues"], json!([]));
}

#[test]
fn authorization_depends_on_project_membership_and_actor_role() {
    use plotema_core::{Account, Role};
    let mut store = Store::open(":memory:").unwrap();
    let users = [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: name.into(),
    });
    let [admin, writer, reader] = &users;
    let request = json!({"project":sample(),"mode":"paths"});
    assert_eq!(
        store
            .workspace_call(Some(reader), "continuity", request.clone())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    store.enable_project_access().unwrap();
    let mut call = |actor: &Account, action: &str, payload: Value| {
        store.managed_call(actor, &users, action, payload)
    };
    assert_eq!(
        call(writer, "continuity", request.clone())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    call(admin, "save", json!({"project":sample()})).unwrap();
    let grant = |version, access| json!({"id":"p","version":version,"owner":"admin","members":[{"username":"writer","access":access}]});
    call(admin, "updateProjectAccess", grant(1, "editor")).unwrap();
    let result = call(writer, "continuity", request.clone()).unwrap();
    assert_eq!(result["results"][0]["beatId"], "reveal");
    call(admin, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    for user in [writer, reader] {
        assert_eq!(
            call(user, "continuity", request.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    call(admin, "archive", json!({"id":"p","revision":1})).unwrap();
    assert_eq!(
        call(admin, "continuity", request).unwrap_err().code(),
        "forbidden"
    );
}

fn merge(
    left: fn(&mut Value),
    right: fn(&mut Value),
    reverse: bool,
    resolution: Option<&str>,
) -> (Value, Value) {
    merge_from(sample(), left, right, reverse, resolution)
}

fn merge_from(
    mut original: Value,
    left: fn(&mut Value),
    right: fn(&mut Value),
    reverse: bool,
    resolution: Option<&str>,
) -> (Value, Value) {
    let mut store = Store::open(":memory:").unwrap();
    clear_rule(beats(&mut original).last_mut().unwrap());
    let mut local = store.call("save", json!({"project":original})).unwrap();
    let mut latest = local.clone();
    left(&mut local);
    right(&mut latest);
    if reverse {
        std::mem::swap(&mut local, &mut latest);
    }
    store.call("save", json!({"project":latest})).unwrap();
    let preview = store
        .call("mergePreview", json!({"project":local}))
        .unwrap();
    let conflicts = preview["conflicts"].as_array().unwrap();
    let mut request = json!({"project":local,"latestRevision":2});
    assert_eq!(
        conflicts.len(),
        usize::from(resolution.is_some()),
        "{preview}"
    );
    if let Some(side) = resolution {
        assert_eq!(
            store
                .call("mergeApply", request.clone())
                .unwrap_err()
                .code(),
            "invalid"
        );
        request["resolutions"] = json!([{"id":conflicts[0]["id"],"side":side}]);
    }
    let review = store.call("mergePreview", request.clone()).unwrap();
    assert!(review["problem"].is_null(), "{review}");
    let result = store.call("mergeApply", request).unwrap();
    assert_eq!(review["result"]["storylines"], result["storylines"]);
    assert_eq!(store.call("get", json!({"id":"p"})).unwrap(), result);
    (preview, result)
}

#[test]
fn merging_independent_prose_and_links_retains_both_but_semantics_conflict_as_a_unit() {
    let link = |p: &mut Value| beats(p)[2]["payoff"] = rule(&["clue"]);
    let text = |p: &mut Value| beats(p)[2]["title"] = json!("Changed");
    let other = |p: &mut Value| {
        beats(p)[2]["payoff"] = json!({"setups":["hint"],"mode":"any","required":false})
    };
    for reverse in [false, true] {
        let (_, mut merged) = merge(link, text, reverse, None);
        assert_eq!(beats(&mut merged)[2]["payoff"], rule(&["clue"]));
        assert_eq!(beats(&mut merged)[2]["title"], "Changed");
        let (preview, mut chosen) = merge(link, other, reverse, Some("local"));
        assert_eq!(
            preview["conflicts"][0]["path"],
            json!(["storylines", "arc", "beats", "reveal", "payoff"])
        );
        assert_eq!(beats(&mut chosen)[2]["payoff"]["required"], !reverse);
    }
}

#[test]
fn concurrently_introduced_cycles_can_be_resolved_without_losing_independent_edits() {
    for reverse in [false, true] {
        for side in ["latest", "local"] {
            let (preview, mut merged) = merge(
                |p| {
                    beats(p)[0]["payoff"] = rule(&["hint"]);
                    beats(p)[2]["title"] = json!("New title");
                },
                |p| {
                    beats(p)[1]["payoff"] = rule(&["clue"]);
                    beats(p)[2]["payoff"] = rule(&["clue"]);
                    beats(p)[0]["description"] = json!("New words");
                },
                reverse,
                Some(side),
            );
            let conflict = &preview["conflicts"][0];
            assert_eq!(conflict["kind"], "dependency");
            assert_eq!(
                conflict["path"],
                json!(["storylines", "arc", "beats", "$payoffs"])
            );
            assert_eq!(conflict["local"].as_array().unwrap().len(), 2);
            let rows = beats(&mut merged);
            assert_eq!(rows[0]["description"], "New words");
            assert_eq!(rows[2]["title"], "New title");
            assert_eq!(rows[2]["payoff"], rule(&["clue"]));
            let index = usize::from(reverse != (side == "latest"));
            assert!(rows[index].get("payoff").is_some());
            assert!(rows[1 - index].get("payoff").is_none());
        }
    }
}

#[test]
fn deleting_a_setup_against_new_use_is_resolvable_in_both_directions() {
    for reverse in [false, true] {
        for side in ["latest", "local"] {
            let (preview, mut merged) = merge(
                |p| {
                    beats(p).remove(0);
                    beats(p)[1]["title"] = json!("Updated payoff");
                },
                |p| {
                    beats(p)[2]["payoff"] = rule(&["clue"]);
                    let mut new = beat("later", "end");
                    new["payoff"] = rule(&["clue"]);
                    beats(p).push(new);
                    beats(p)[1]["description"] = json!("Untouched");
                },
                reverse,
                Some(side),
            );
            assert_eq!(preview["conflicts"][0]["kind"], "dependency");
            let keep = reverse != (side == "latest");
            let rows = beats(&mut merged);
            assert_eq!(rows.iter().any(|b| b["id"] == "clue"), keep);
            assert!(rows.iter().any(|b| b["title"] == "Updated payoff"));
            assert!(rows.iter().any(|b| b["description"] == "Untouched"));
            for name in ["reveal", "later"] {
                let row = rows.iter().find(|r| r["id"] == name).unwrap();
                assert_eq!(row.get("payoff").is_some(), keep);
            }
        }
    }
}

fn beat(id: &str, scene: &str) -> Value {
    json!({"id":id,"title":id,"description":"","sceneId":scene,"status":"draft"})
}

fn rule(setups: &[&str]) -> Value {
    json!({"mode":"all","setups":setups,"required":true})
}

fn scene(id: &str, targets: &[&str]) -> Value {
    let choices: Vec<_> = targets
        .iter()
        .map(|to| {
            json!({
                "id":format!("{id}-{to}"),"target":to,"label":to,"condition":"","effect":""
            })
        })
        .collect();
    json!({"id":id,"title":id,"heading":"","synopsis":"","notes":"","status":"draft","blocks":[],"choices":choices})
}

fn sample() -> Value {
    let mut reveal = beat("reveal", "pay");
    reveal["payoff"] = rule(&["clue", "hint"]);
    json!({
        "id":"p","revision":0,"updatedAt":0,"title":"Night","characters":[],
        "scenes":[scene("start",&["one","pay"]),scene("one",&["two","pay"]),scene("two",&["pay","end"]),scene("pay",&[]),scene("end",&[])],
        "storylines":[{"id":"arc","title":"Secret","color":"#112233","status":"draft","summary":"",
            "beats":[beat("clue","one"),beat("hint","two"),reveal]}]
    })
}

fn check(store: &mut Store, p: &Value, mode: &str) -> Value {
    store
        .call("continuity", json!({"project":p,"mode":mode}))
        .unwrap()
}

fn run(p: &Value, mode: &str) -> Value {
    check(&mut Store::open(":memory:").unwrap(), p, mode)
}

fn issue<'a>(row: &'a Value, code: &str) -> &'a Value {
    row["issues"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["code"] == code)
        .unwrap_or_else(|| panic!("Missing {code} in {row}"))
}

fn codes(row: &Value) -> Vec<&str> {
    row["issues"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["code"].as_str().unwrap())
        .collect()
}

fn path(report: &Value, witness: &Value) -> Vec<String> {
    let mut at = witness.as_u64().unwrap() as usize;
    let mut path = vec![];
    assert!(report["routes"][0].is_null());
    while at != 0 {
        let edge = &report["routes"][at];
        let parent = edge["parent"].as_u64().unwrap() as usize;
        assert!(parent < at);
        path.push(edge["choice"].as_str().unwrap().to_owned());
        at = parent;
    }
    path.reverse();
    path
}

#[test]
fn cross_story_merge_resolves_both_sides_of_a_cycle_without_losing_prose() {
    for reverse in [true, false] {
        for side in ["latest", "local"] {
            let (preview, mut merged) = merge_from(
                woven(),
                |p| {
                    beats(p)[0]["payoff"] = json!({"mode":"any","setups":["hint"],"required":true,"origins":{"hint":"trail"}});
                    p["storylines"][1]["beats"][0]["title"] = json!("Second clue");
                },
                |p| {
                    p["storylines"][1]["beats"][0]["payoff"] = json!({"mode":"all","setups":["clue"],"required":false,"origins":{"clue":"arc"}});
                    beats(p)[0]["description"] = json!("Keep this");
                },
                reverse,
                Some(side),
            );
            assert_eq!(
                preview["conflicts"][0]["path"],
                json!(["storylines", "$payoffs"])
            );
            let left = (side == "local") != reverse;
            assert_eq!(beats(&mut merged)[0].get("payoff").is_some(), left);
            assert_eq!(beats(&mut merged)[0]["description"], "Keep this");
            let hint = &merged["storylines"][1]["beats"][0];
            assert_eq!(hint.get("payoff").is_some(), !left);
            assert_eq!(hint["title"], "Second clue");
        }
    }
}

#[test]
fn deleting_a_cross_story_setup_or_its_storyline_against_a_new_link_is_resolvable() {
    let delete: [fn(&mut Value); 2] = [
        |p| {
            p["storylines"].as_array_mut().unwrap().pop();
        },
        |p| p["storylines"][1]["beats"] = json!([]),
    ];
    for remove in delete {
        for reverse in [true, false] {
            for side in ["latest", "local"] {
                let (_, mut merged) = merge_from(
                    woven(),
                    remove,
                    |p| {
                        beats(p)[1]["payoff"] = json!({"mode":"all","setups":["hint"],"required":true,"origins":{"hint":"trail"}});
                        beats(p)[1]["title"] = json!("The last scene");
                    },
                    reverse,
                    Some(side),
                );
                let keep = (side == "local") == reverse;
                assert_eq!(beats(&mut merged)[1]["title"], "The last scene");
                assert_eq!(beats(&mut merged)[1].get("payoff").is_some(), keep);
                assert_eq!(merged["storylines"][1]["beats"][0]["id"].is_string(), keep);
            }
        }
    }
}

fn woven() -> Value {
    let mut p = sample();
    let mut other = p["storylines"][0].clone();
    other["id"] = json!("trail");
    other["title"] = json!("Trail");
    other["beats"] = json!([beats(&mut p).remove(1)]);
    p["storylines"].as_array_mut().unwrap().push(other);
    beats(&mut p)[1]["payoff"]["origins"] = json!({"hint":"trail"});
    p
}

#[test]
fn paged_setup_picker_pages_across_stories_and_blocks_indirect_cycles() {
    let mut p = woven();
    beats(&mut p)[0]["payoff"] = json!({"mode":"any","required":false,
        "setups":["hint"],"origins":{"hint":"trail"}});
    beats(&mut p)[1]["payoff"] = rule(&["clue"]);
    for i in 0..40 {
        let mut candidate = beat(&format!("seed{i}"), "one");
        candidate["description"] = json!("Private draft");
        beats(&mut p).push(candidate);
    }
    let mut store = Store::open(":memory:").unwrap();
    store
        .call("createPagedScript", json!({"project":p}))
        .unwrap();
    let mut query =
        json!({"id":"p","revision":1,"sceneId":"start","view":"setups","beatId":"reveal"});
    let first = store.call("scriptStorylines", query.clone()).unwrap();
    assert_eq!(first["matches"], 42);
    assert_eq!(first["rows"].as_array().unwrap().len(), 40);
    assert_eq!(first["payoffCount"], 2);
    assert_eq!(first["scenes"].as_array().unwrap().len(), 1);
    assert_eq!(first["scenes"][0]["position"], 1);
    assert!(!first.to_string().contains("Private draft"));
    query["offset"] = json!(40);
    let tail = store.call("scriptStorylines", query.clone()).unwrap();
    assert_eq!(tail["rows"][0]["id"], "seed39");
    assert_eq!(tail["rows"][1]["id"], "hint");
    assert_eq!(tail["rows"][1]["storylineId"], "trail");
    query["offset"] = json!(0);
    query["query"] = json!("dRaFt");
    assert_eq!(
        store.call("scriptStorylines", query.clone()).unwrap()["matches"],
        40
    );
    query["query"] = json!("");
    query["beatId"] = json!("hint");
    query["selected"] = json!(["clue", "reveal", "seed39"]);
    let filtered = store.call("scriptStorylines", query.clone()).unwrap();
    assert_eq!(filtered["matches"], 3);
    assert_eq!(filtered["rows"][0]["cycle"], true);
    assert_eq!(filtered["rows"][1]["cycle"], true);
    assert_eq!(filtered["rows"][2]["cycle"], false);
    query["storylineId"] = json!("trail");
    assert_eq!(store.call("scriptStorylines", query).unwrap()["matches"], 0);

    let cyclic =
        json!({"mode":"any","required":true,"setups":["reveal"],"origins":{"reveal":"arc"}});
    let draft = json!({"id":"p","revision":1,"kind":"continuity",
        "query":{"storylineId":"trail","beatId":"hint","mode":"paths","payoff":cyclic}});
    assert!(store.call("scriptContinuityCheck", draft).is_err());
    for invalid in [
        cyclic,
        rule(&["hint"]),
        rule(&["missing"]),
        rule(&[]),
        rule(&["seed0"]),
        rule(&["seed0", "seed0"]),
    ] {
        let request = json!({"id":"p","revision":1,"storylineId":"trail",
            "change":{"kind":"payoff","beatId":"hint","payoff":invalid}});
        assert_eq!(
            store
                .call("saveScriptStoryline", request)
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    let full = store
        .call("compactScript", json!({"id":"p","revision":1}))
        .unwrap();
    assert_eq!(full["storylines"], p["storylines"]);
}

#[test]
fn paged_payoff_preview_matches_full_and_saves_replay_on_the_same_revision_only() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("payoffs.db");
    let mut store = Store::open(&path).unwrap();
    let mut p = woven();
    let original = beats(&mut p)[1]["payoff"].take();
    clear_rule(&mut beats(&mut p)[1]);
    beats(&mut p)[0]["anchor"] = json!({"kind":"choice","id":"one-two"});
    store
        .call("createPagedScript", json!({"project":p}))
        .unwrap();
    let save = "saveScriptStoryline";
    let draft = |rev, mode: &str, rule: &Value| {
        json!({"id":"p","revision":rev,"kind":"continuity",
        "query":{"storylineId":"arc","beatId":"reveal","mode":mode,"payoff":rule}})
    };
    let write = |rev, change: Value| {
        json!({"id":"p","revision":rev,"storylineId":"arc",
        "requestId":uuid::Uuid::new_v4().to_string(),"change":change})
    };
    let mut first = None;
    let mut alternate = original.clone();
    alternate["mode"] = json!("any");
    alternate["required"] = json!(false);
    for (rev, rule) in [(1, &original), (2, &alternate)] {
        beats(&mut p)[1]["payoff"] = rule.clone();
        for mode in ["outline", "paths"] {
            let full = check(&mut store, &p, mode);
            let preview = store
                .call("scriptContinuityCheck", draft(rev, mode, rule))
                .unwrap();
            assert_eq!(preview["results"], full["results"]);
            assert_eq!(preview["routes"], full["routes"]);
            assert_eq!(
                preview["titles"],
                json!({"clue":"clue","hint":"hint · Trail","reveal":"reveal"})
            );
            if rev == 1 && mode == "paths" {
                assert_eq!(preview["sceneTitles"]["end"], "end");
            }
        }
        let request = write(
            rev,
            json!({"kind":"payoff","beatId":"reveal","payoff":rule}),
        );
        let receipt = store.call(save, request.clone()).unwrap();
        assert_eq!(receipt["beatId"], "reveal");
        assert_eq!(receipt["revision"], rev + 1);
        assert_eq!(store.call(save, request.clone()).unwrap(), receipt);
        first.get_or_insert(request);
        assert_eq!(
            store
                .call("scriptContinuityCheck", draft(rev, "paths", rule))
                .unwrap_err()
                .code(),
            "conflict"
        );
    }
    drop(store);
    let mut store = Store::open(&path).unwrap();
    assert_eq!(
        store.call(save, first.unwrap()).unwrap_err().code(),
        "conflict"
    );
    let read = |rev| json!({"id":"p","revision":rev,"sceneId":"start","storylineId":"arc"});
    let before = store.call("scriptStorylines", read(3)).unwrap();
    assert_eq!(before["beats"][1]["beat"]["payoff"], alternate);
    let remove = write(3, json!({"kind":"removePayoff","beatId":"reveal"}));
    let receipt = store.call(save, remove.clone()).unwrap();
    assert_eq!(store.call(save, remove).unwrap(), receipt);
    let after = store.call("scriptStorylines", read(4)).unwrap();
    assert!(after["beats"][1]["beat"].get("payoff").is_none());
    assert_eq!(after["beats"][0]["used"], false);
    for (rev, source, expected) in [(4, 3, &before), (5, 4, &after), (6, 3, &before)] {
        store
            .call(
                "restoreScriptRevision",
                json!({"id":"p","revision":rev,"fromRevision":source}),
            )
            .unwrap();
        assert_eq!(
            store.call("scriptStorylines", read(rev + 1)).unwrap()["beats"],
            expected["beats"]
        );
    }
    let full = store
        .call("compactScript", json!({"id":"p","revision":7}))
        .unwrap();
    assert_eq!(full["storylines"], p["storylines"]);
    assert_eq!(full["scenes"], p["scenes"]);
}

#[test]
fn paged_payoff_reads_writes_and_retries_recheck_edit_access() {
    use plotema_core::{Account, Role};
    let users = [("admin", Role::Admin), ("writer", Role::Editor)].map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: name.into(),
    });
    let [admin, writer] = &users;
    let mut store = Store::open(":memory:").unwrap();
    store.enable_project_access().unwrap();
    let mut call = |actor: &Account, action: &str, payload: Value| {
        store.managed_call(actor, &users, action, payload)
    };
    call(admin, "createPagedScript", json!({"project":sample()})).unwrap();
    let grant = |version, access| {
        json!({"id":"p","version":version,"owner":"admin",
        "members":[{"username":"writer","access":access}]})
    };
    call(admin, "updateProjectAccess", grant(1, "editor")).unwrap();
    let save = json!({"id":"p","revision":1,"storylineId":"arc",
        "requestId":uuid::Uuid::new_v4().to_string(),
        "change":{"kind":"payoff","beatId":"reveal","payoff":rule(&["clue"])}});
    let receipt = call(writer, "saveScriptStoryline", save.clone()).unwrap();
    assert_eq!(receipt["revision"], 2);
    let query = json!({"id":"p","revision":2,"sceneId":"start","view":"setups","beatId":"reveal"});
    let preview = json!({"id":"p","revision":2,"kind":"continuity",
        "query":{"storylineId":"arc","beatId":"reveal","mode":"paths","payoff":rule(&["hint"])}});
    call(writer, "scriptStorylines", query.clone()).unwrap();
    call(writer, "scriptContinuityCheck", preview.clone()).unwrap();
    call(admin, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    let remove = json!({"id":"p","revision":2,"storylineId":"arc",
        "change":{"kind":"removePayoff","beatId":"reveal"}});
    for (action, data) in [
        ("scriptStorylines", query),
        ("scriptContinuityCheck", preview),
        ("saveScriptStoryline", save),
        ("saveScriptStoryline", remove),
    ] {
        assert_eq!(call(writer, action, data).unwrap_err().code(), "forbidden");
    }
    let latest = call(
        admin,
        "scriptStorylines",
        json!({"id":"p","revision":2,"sceneId":"start"}),
    )
    .unwrap();
    assert_eq!(latest["beats"][2]["beat"]["payoff"], rule(&["clue"]));
}

fn anchored() -> Value {
    let mut p = sample();
    let mut start = scene("start", &["pay", "skip"]);
    start["choices"][1]["target"] = json!("pay");
    start["blocks"] = json!([
        {"id":"left","kind":"action","speaker":"","text":"First"},
        {"id":"right","kind":"action","speaker":"","text":"Second"}
    ]);
    p["scenes"] = json!([start, scene("pay", &[])]);
    p["storylines"][0]["beats"] = json!([beat("hint", "start"), beat("gift", "pay")]);
    beats(&mut p)[1]["payoff"] = rule(&["hint"]);
    p
}

#[test]
fn different_choices_with_the_same_destination_give_distinct_setup_histories() {
    let mut p = anchored();
    beats(&mut p)[0]["anchor"] = json!({"kind":"choice","id":"start-skip"});
    let report = run(&p, "paths");
    let row = &report["results"][0];
    assert_eq!(path(&report, &row["success"]), ["start-skip"]);
    assert_eq!(
        path(&report, &issue(row, "early")["witness"]),
        ["start-pay"]
    );
    assert_eq!(codes(&run(&p, "outline")["results"][0]), ["needsPath"]);
    p["scenes"][0]["choices"][1]["condition"] = json!("locked");
    let report = run(&p, "paths");
    assert_eq!(codes(&report["results"][0]), ["early", "neverReady"]);
    assert!(report["results"][0]["success"].is_null());
}

#[test]
fn choosing_the_payoff_includes_the_edge_in_evidence_and_other_exits_can_skip_it() {
    let mut p = anchored();
    beats(&mut p)[1]["sceneId"] = json!("start");
    beats(&mut p)[1]["anchor"] = json!({"kind":"choice","id":"start-skip"});
    let report = run(&p, "paths");
    let row = &report["results"][0];
    assert_eq!(path(&report, &row["success"]), ["start-skip"]);
    assert_eq!(
        path(&report, &issue(row, "skipped")["witness"]),
        ["start-pay"]
    );
    beats(&mut p)[0]["anchor"] = json!({"kind":"choice","id":"start-pay"});
    let report = run(&p, "paths");
    let row = &report["results"][0];
    assert_eq!(issue(row, "early")["sceneId"], "pay");
    assert_eq!(
        path(&report, &issue(row, "early")["witness"]),
        ["start-skip"]
    );
    assert_eq!(codes(row), ["skipped", "early", "neverReady"]);
    p["scenes"][0]["choices"][0]["target"] = json!("start");
    let report = run(&p, "paths");
    let row = &report["results"][0];
    assert_eq!(path(&report, &row["success"]), ["start-pay", "start-skip"]);
    assert_eq!(codes(row), ["early"]);
}

#[test]
fn line_order_overrides_story_order_and_disambiguates_cross_story_ties() {
    let mut p = anchored();
    beats(&mut p)[1]["sceneId"] = json!("start");
    beats(&mut p)[0]["anchor"] = json!({"kind":"line","id":"right"});
    beats(&mut p)[1]["anchor"] = json!({"kind":"line","id":"left"});
    for mode in ["outline", "paths"] {
        let report = run(&p, mode);
        assert!(codes(&report["results"][0]).contains(&"early"));
    }
    let mut other = p["storylines"][0].clone();
    other["id"] = json!("second");
    other["beats"] = json!([beats(&mut p).remove(0)]);
    p["storylines"].as_array_mut().unwrap().push(other);
    beats(&mut p)[0]["payoff"]["origins"] = json!({"hint":"second"});
    p["scenes"][0]["blocks"].as_array_mut().unwrap().reverse();
    for mode in ["outline", "paths"] {
        assert_eq!(run(&p, mode)["results"][0]["success"], 0);
    }
    p["characters"] = json!([{"id":"a","name":"A","description":"","color":"#aaccee"},{"id":"b","name":"B","description":"","color":"#bbccdd"}]);
    for (i, speaker) in ["a", "b"].iter().enumerate() {
        p["scenes"][0]["blocks"][i]["kind"] = json!("dialogue");
        p["scenes"][0]["blocks"][i]["speaker"] = json!(speaker);
    }
    p["scenes"][0]["blocks"][1]["dualWith"] = json!("right");
    assert!(codes(&run(&p, "paths")["results"][0]).contains(&"early"));
}

#[test]
fn moving_a_paragraph_while_anchoring_it_follows_the_paragraph_after_merge() {
    for reverse in [true, false] {
        let (_, mut merged) = merge_from(
            anchored(),
            |p| {
                let line = p["scenes"][0]["blocks"].as_array_mut().unwrap().remove(0);
                p["scenes"][1]["blocks"] = json!([line]);
                beats(p)[0]["title"] = json!("Earlier");
            },
            |p| beats(p)[0]["anchor"] = json!({"kind":"line","id":"left"}),
            reverse,
            None,
        );
        assert_eq!(beats(&mut merged)[0]["sceneId"], "pay");
        assert_eq!(beats(&mut merged)[0]["title"], "Earlier");
        assert_eq!(beats(&mut merged)[0]["anchor"]["id"], "left");
    }
}

#[test]
fn merging_an_anchor_against_target_deletion_or_another_anchor_keeps_the_chosen_pair() {
    for side in ["latest", "local"] {
        let anchor = |p: &mut Value| beats(p)[0]["anchor"] = json!({"kind":"line","id":"left"});
        let (_, mut merged) = merge_from(
            anchored(),
            anchor,
            |p| {
                p["scenes"][0]["blocks"].as_array_mut().unwrap().remove(0);
            },
            false,
            Some(side),
        );
        assert_eq!(
            beats(&mut merged)[0].get("anchor").is_some(),
            side == "local"
        );
        assert_eq!(
            merged["scenes"][0]["blocks"].as_array().unwrap().len(),
            if side == "local" { 2 } else { 1 }
        );
        let (preview, mut merged) = merge_from(
            anchored(),
            anchor,
            |p| {
                beats(p)[0]["anchor"] = json!({"kind":"choice","id":"start-skip"});
            },
            false,
            Some(side),
        );
        assert_eq!(preview["conflicts"][0]["path"][4], "$placement");
        assert_eq!(
            beats(&mut merged)[0]["anchor"]["id"],
            if side == "local" {
                "left"
            } else {
                "start-skip"
            }
        );
    }
}

#[test]
fn anchors_must_belong_to_the_right_scene_and_record_type() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = anchored();
    for bad in [
        json!({"kind":"choice","id":"left"}),
        json!({"kind":"line","id":"start-pay"}),
        json!({"kind":"other","id":"right"}),
        json!({"kind":"line","id":"unknown"}),
    ] {
        beats(&mut p)[0]["anchor"] = bad;
        assert_eq!(
            store.call("save", json!({"project":p})).unwrap_err().code(),
            "invalid"
        );
    }
    beats(&mut p)[0]["anchor"] = json!({"kind":"line","id":"left"});
    for invalid in [json!("pay"), Value::Null] {
        beats(&mut p)[0]["sceneId"] = invalid;
        assert_eq!(
            store.call("save", json!({"project":p})).unwrap_err().code(),
            "invalid"
        );
    }
    beats(&mut p)[0]["sceneId"] = json!("start");
    let saved = store.call("save", json!({"project":p})).unwrap();
    assert_eq!(saved["storylines"], p["storylines"]);
}

#[test]
fn external_setups_round_trip_and_follow_each_playable_path() {
    let mut store = Store::open(":memory:").unwrap();
    let saved = store.call("save", json!({"project":woven()})).unwrap();
    let mut p = store.call("get", json!({"id":"p"})).unwrap();
    assert_eq!(saved, p);
    assert_eq!(p["storylines"], woven()["storylines"]);
    let report = run(&p, "paths");
    let row = &report["results"][0];
    assert_eq!(issue(row, "early")["missing"], json!(["clue", "hint"]));
    assert_eq!(
        path(&report, &row["success"]),
        ["start-one", "one-two", "two-pay"]
    );
    assert_eq!(codes(row), ["early", "skipped"]);
    assert_eq!(run(&p, "outline")["results"][0]["success"], 0);
    p["scenes"][2]["productionNumber"] = json!("3");
    p["scenes"][2]["omitted"] = json!(true);
    assert_eq!(
        issue(&run(&p, "outline")["results"][0], "unplaced")["missing"],
        json!(["hint"])
    );
    beats(&mut p)[1]["payoff"]["mode"] = json!("any");
    let report = run(&p, "paths");
    assert_eq!(
        path(&report, &report["results"][0]["success"]),
        ["start-one", "one-pay"]
    );
    p["storylines"].as_array_mut().unwrap().reverse();
    assert_eq!(run(&p, "paths"), report);
}

#[test]
fn different_storylines_have_no_implicit_order_in_a_shared_scene() {
    let mut p = woven();
    p["storylines"][1]["beats"][0]["sceneId"] = json!("pay");
    p["scenes"][3] = scene("pay", &["pay"]);
    p["scenes"][0] = scene("start", &["one"]);
    for _ in 0..2 {
        let report = run(&p, "paths");
        let row = &report["results"][0];
        assert_eq!(issue(row, "early")["missing"], json!(["hint"]));
        assert_eq!(
            path(&report, &row["success"]),
            ["start-one", "one-pay", "pay-pay"]
        );
        assert_eq!(
            issue(&run(&p, "outline")["results"][0], "early")["missing"],
            json!(["hint"])
        );
        p["storylines"].as_array_mut().unwrap().reverse();
    }
}

#[test]
fn stale_origins_and_transitive_cycles_between_storylines_are_rejected() {
    let mut store = Store::open(":memory:").unwrap();
    for origins in [
        json!({}),
        json!({"hint":"arc"}),
        json!({"hint":"absent"}),
        json!({"hint":"trail","ghost":"trail"}),
        json!({"hint":"trail","clue":"arc"}),
    ] {
        let mut p = woven();
        beats(&mut p)[1]["payoff"]["origins"] = origins;
        assert_eq!(
            store.call("save", json!({"project":p})).unwrap_err().code(),
            "invalid"
        );
    }
    let mut p = woven();
    beats(&mut p)[0]["payoff"] =
        json!({"setups":["hint"],"mode":"any","required":false,"origins":{"hint":"trail"}});
    beats(&mut p)[1]["payoff"] = rule(&["clue"]);
    p["storylines"][1]["beats"][0]["payoff"] =
        json!({"setups":["reveal"],"mode":"all","required":true,"origins":{"reveal":"arc"}});
    assert_eq!(
        store.call("save", json!({"project":p})).unwrap_err().code(),
        "invalid"
    );
}

#[test]
fn shortest_playable_evidence_for_early_success_and_skipped_in_the_same_graph() {
    let p = sample();
    let mut store = Store::open(":memory:").unwrap();
    let report = check(&mut store, &p, "paths");
    assert_eq!(report["complete"], true);
    let row = &report["results"][0];
    assert_eq!(row["storylineId"], "arc");
    assert_eq!(row["beatId"], "reveal");
    assert_eq!(codes(row), ["early", "skipped"]);
    let early = issue(row, "early");
    assert_eq!(early["missing"], json!(["clue", "hint"]));
    let skipped = issue(row, "skipped");
    assert_eq!(skipped["sceneId"], "end");
    for (witness, expected, destination) in [
        (&early["witness"], vec!["start-pay"], "pay"),
        (
            &row["success"],
            vec!["start-one", "one-two", "two-pay"],
            "pay",
        ),
        (
            &skipped["witness"],
            vec!["start-one", "one-two", "two-end"],
            "end",
        ),
    ] {
        let route = path(&report, witness);
        assert_eq!(route, expected);
        let playback = store
            .call("play", json!({"project":p,"path":route}))
            .unwrap();
        assert_eq!(playback["sceneId"], destination);
    }
    assert_eq!(report["routes"].as_array().unwrap().len(), 6);
    assert_eq!(report, check(&mut store, &p, "paths"));
    assert_eq!(check(&mut store, &p, "outline")["results"][0]["success"], 0);
}

#[test]
fn playable_loops_apply_flags_and_typed_guards_and_ignore_impossible_shortcuts() {
    let mut p = sample();
    p["startSceneId"] = json!("two");
    p["variables"] = json!([{"id":"key","name":"Key","kind":"number","description":"","min":0,"max":5,"initial":0}]);
    p["scenes"][2] = scene("two", &["one", "pay", "end"]);
    let links = &mut p["scenes"][2]["choices"];
    links[0]["effect"] = json!("visited");
    links[0]["logic"] =
        json!({"mode":"all","tests":[],"effects":[{"op":"add","variable":"key","value":1}]});
    links[1]["condition"] = json!("visited");
    links[1]["logic"] =
        json!({"mode":"all","tests":[{"op":"ge","variable":"key","value":2}],"effects":[]});
    links[2]["condition"] = json!("unobtainable");
    p["scenes"][1]["choices"][1]["condition"] = json!("!visited");
    let report = run(&p, "paths");
    let row = &report["results"][0];
    assert_eq!(row["issues"], json!([]));
    let route = path(&report, &row["success"]);
    assert_eq!(
        route,
        ["two-one", "one-two", "two-one", "one-two", "two-pay"]
    );
    let mut store = Store::open(":memory:").unwrap();
    let frame = store
        .call("play", json!({"project":p,"path":route}))
        .unwrap();
    assert_eq!(frame["values"]["key"], 2);
    assert_eq!(frame["flags"], json!(["visited"]));
    p["scenes"][2]["choices"][1]["condition"] = json!("unobtainable");
    assert_eq!(codes(&run(&p, "paths")["results"][0]), ["unreachable"]);
}

#[test]
fn loops_returning_to_the_same_state_can_discharge_a_previously_early_payoff() {
    let mut p = sample();
    p["startSceneId"] = json!("pay");
    p["scenes"][3] = scene("pay", &["one"]);
    let result = run(&p, "paths");
    let row = &result["results"][0];
    assert_eq!(issue(row, "early")["witness"], 0);
    assert_eq!(
        path(&result, &row["success"]),
        ["pay-one", "one-two", "two-pay"]
    );
    assert_eq!(
        path(&result, &issue(row, "skipped")["witness"]),
        ["pay-one", "one-two", "two-end"]
    );
}

#[test]
fn any_requires_one_setup_while_a_partial_all_setup_does_not_create_an_obligation() {
    let mut p = sample();
    p["scenes"][0] = scene("start", &["one"]);
    p["scenes"][1] = scene("one", &["end", "pay"]);
    let report = run(&p, "paths");
    let row = &report["results"][0];
    assert_eq!(codes(row), ["early", "neverReady"]);
    assert_eq!(issue(row, "early")["missing"], json!(["hint"]));
    assert!(row.get("success").is_none());
    p["storylines"][0]["beats"][2]["payoff"]["mode"] = json!("any");
    let report = run(&p, "paths");
    let row = &report["results"][0];
    assert_eq!(codes(row), ["skipped"]);
    assert_eq!(path(&report, &row["success"]), ["start-one", "one-pay"]);
    p["storylines"][0]["beats"][2]["payoff"]["required"] = json!(false);
    assert_eq!(run(&p, "paths")["results"][0]["issues"], json!([]));
    p["storylines"][0]["beats"][2]["payoff"]["required"] = json!(true);
    p["scenes"][4] = scene("end", &["pay"]);
    p["scenes"][4]["choices"][0]["condition"] = json!("locked");
    assert_eq!(run(&p, "paths")["results"][0]["issues"], json!([]));
}

#[test]
fn scene_ties_use_beat_order_and_omissions_only_change_outline_checks() {
    let mut p = sample();
    p["startSceneId"] = json!("pay");
    p["storylines"][0]["beats"][0]["sceneId"] = json!("pay");
    p["storylines"][0]["beats"][1]["sceneId"] = json!("pay");
    for mode in ["outline", "paths"] {
        let result = run(&p, mode);
        assert_eq!(result["results"][0]["success"], 0);
    }
    p["storylines"][0]["beats"]
        .as_array_mut()
        .unwrap()
        .swap(1, 2);
    for mode in ["outline", "paths"] {
        let result = run(&p, mode);
        let row = &result["results"][0];
        assert_eq!(codes(row), ["early", "skipped", "neverReady"]);
        assert_eq!(issue(row, "early")["missing"], json!(["hint"]));
        assert_eq!(
            issue(row, "skipped")["sceneId"],
            if mode == "outline" { "end" } else { "pay" }
        );
    }
    p["scenes"][3]["omitted"] = json!(true);
    p["scenes"][3]["productionNumber"] = json!("23A");
    let row = &run(&p, "outline")["results"][0];
    assert_eq!(codes(row), ["unplaced"]);
    assert_eq!(
        issue(row, "unplaced")["missing"],
        json!(["clue", "hint", "reveal"])
    );
    assert_eq!(
        issue(&run(&p, "paths")["results"][0], "early")["witness"],
        0
    );
    p["storylines"][0]["beats"][0]["sceneId"] = json!("");
    assert_eq!(
        issue(&run(&p, "paths")["results"][0], "unplaced")["missing"],
        json!(["clue"])
    );
}

#[test]
fn cycles_implicit_cross_story_dependencies_self_links_and_unknown_filter_are_rejected() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = sample();
    let mut other = p["storylines"][0].clone();
    other["id"] = json!("other");
    other["beats"] = json!([beat("foreign", "start")]);
    p["storylines"].as_array_mut().unwrap().push(other);
    let check_invalid = |store: &mut Store, bad: &Value| {
        assert_eq!(
            store
                .call("save", json!({"project":bad}))
                .unwrap_err()
                .code(),
            "invalid"
        );
        assert_eq!(
            store
                .call("continuity", json!({"project":bad,"mode":"outline"}))
                .unwrap_err()
                .code(),
            "invalid"
        );
    };
    for bad in [
        rule(&[]),
        rule(&["hint", "hint"]),
        rule(&["reveal"]),
        rule(&["foreign"]),
        rule(&["missing"]),
        json!({"mode":"all","setups":["hint"]}),
        json!({"mode":"two","setups":["hint"],"required":true}),
    ] {
        let mut badp = p.clone();
        badp["storylines"][0]["beats"][2]["payoff"] = bad;
        check_invalid(&mut store, &badp);
    }
    p["storylines"][0]["beats"][0]["payoff"] = rule(&["hint"]);
    p["storylines"][0]["beats"][1]["payoff"] = rule(&["reveal"]);
    check_invalid(&mut store, &p);
    p["storylines"][0]["beats"][2]["payoff"] = rule(&["clue"]);
    check_invalid(&mut store, &p);
    for extra in [
        json!({"beatId":"clue"}),
        json!({"beatId":"unknown"}),
        json!({"mode":"fast"}),
        json!({"state":{}}),
    ] {
        let mut request = json!({"project":sample(),"mode":"paths"});
        request
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        assert_eq!(
            store.call("continuity", request).unwrap_err().code(),
            "invalid"
        );
    }
}
