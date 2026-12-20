use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

const LIMIT: i64 = 5_000_000 * 1440;

fn event(id: &str, start: i64, duration: i64, place: &str) -> Value {
    json!({"id":id,"title":id,"description":"","color":"#11AAee","status":"draft",
        "start":start,"duration":duration,"locationId":place,"sceneId":"s",
        "characterIds":["a"],"storylineIds":["arc"],"branch":"","after":[]})
}

fn project(events: Vec<Value>) -> Value {
    json!({
        "id":"p","revision":0,"updatedAt":0,"title":"Signals",
        "characters":[
            {"id":"a","name":"Ari","color":"#fedcba","description":""},
            {"id":"b","name":"Bo","color":"#fedcba","description":""}
        ],
        "scenes":[{"id":"s","title":"Departure","heading":"","synopsis":"","notes":"",
            "status":"draft","blocks":[],"choices":[]}],
        "locations":[{"id":"x","name":"East","description":""},{"id":"y","name":"West","description":""}],
        "storylines":[{"id":"arc","title":"Return","summary":"","status":"draft","color":"#fedcba","beats":[]}],
        "calendarOrigin":"2000-03-01","events":events
    })
}

fn sample() -> Value {
    let first = event("first", -1, 3, "x");
    let mut second = event("second", 10, 0, "y");
    second["after"] = json!([{"eventId":"first","delay":8}]);
    project(vec![first, second])
}

fn call(db: &mut Store, action: &str, payload: Value) -> Value {
    db.call(action, payload)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn invalid(db: &mut Store, action: &str, payload: Value) {
    assert_eq!(db.call(action, payload).unwrap_err().code(), "invalid");
}

fn save(db: &mut Store, project: &Value) -> Value {
    call(db, "save", json!({"project":project}))
}

#[test]
fn review_uses_the_linked_scene_and_keeps_independent_event_details() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = sample();
    p["events"][1]["branch"] = json!("Fog");
    p["events"][1]["description"] = json!("Private event notes");
    let s = &mut p["scenes"][0];
    s["locationId"] = json!("x");
    s["status"] = json!("review");
    s["synopsis"] = json!("Boarding before the storm.");
    s["blocks"] = json!([{"id":"line","kind":"dialogue","text":"Are we leaving?","speaker":"a","meta":{"listener":"b"}}]);
    p["storylines"] = json!([
        {"id":"arc","title":"Return","summary":"","status":"draft","color":"#fedcba","beats":[]},
        {"id":"departure","title":"Departure","summary":"","status":"draft","color":"#fedcba","beats":[
         {"id":"beat","title":"A question","description":"","status":"draft","sceneId":"s"}]}
    ]);
    let saved = save(&mut db, &p);
    let req = json!({"project":saved,"changes":[
        {"id":"second","fields":["title","status","location"],"addCast":["b"],"addStorylines":["departure"]},
        {"id":"first","fields":["description"],"removeStorylines":["arc"]}
    ]});
    let result = call(&mut db, "eventReview", req);
    let mut second = saved["events"][1].clone();
    second["title"] = json!("Departure");
    second["locationId"] = json!("x");
    second["status"] = json!("review");
    second["characterIds"] = json!(["a", "b"]);
    second["storylineIds"] = json!(["arc", "departure"]);
    let mut first = saved["events"][0].clone();
    first["description"] = json!("Boarding before the storm.");
    first["storylineIds"] = json!([]);
    assert_eq!(result["events"], json!([second, first]));
    assert_eq!(result["before"], result["after"]);
    assert_eq!(call(&mut db, "get", json!({"id":"p"})), saved);
}

#[test]
fn review_includes_unselected_events_in_the_continuity_preview() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project(vec![event("east", 50, 25, "x"), event("west", 60, 25, "y")]);
    p["events"][0]["characterIds"] = json!(["b"]);
    p["events"][1]["characterIds"] = json!(["a"]);
    p["events"][1].as_object_mut().unwrap().remove("sceneId");
    p["scenes"][0]["castIds"] = json!(["a"]);
    let result = call(
        &mut db,
        "eventReview",
        json!({"project":p,"changes":[{"id":"east","fields":[],"addCast":["a"],"removeCast":["b"]}]}),
    );
    assert_eq!(result["before"]["issues"], json!([]));
    assert_eq!(
        result["after"]["issues"],
        json!([{"kind":"overlap","eventId":"west","otherId":"east","characterId":"a","delta":15}])
    );
    assert_eq!(result["events"][0]["characterIds"], json!(["a"]));
    p["events"][0] = result["events"][0].clone();
    let next = call(
        &mut db,
        "eventReview",
        json!({"project":p,"changes":[{"id":"east","fields":["location"]}]}),
    );
    assert_eq!(next["before"], result["after"]);
    assert_eq!(next["after"]["issues"], json!([]));
    assert!(next["events"][0].get("locationId").is_none());
}

#[test]
fn review_rejects_repeated_unlinked_omitted_unchanged_and_forged_edits() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = sample();
    p["scenes"][0]["castIds"] = json!(["a", "b"]);
    p["scenes"][0]["storylineIds"] = json!(["arc"]);
    p["events"][1].as_object_mut().unwrap().remove("sceneId");
    for changes in [
        json!([]),
        json!([{"id":"first","fields":[]}]),
        json!([{"id":"first","fields":["title","title"]}]),
        json!([{"id":"first","fields":["status"]}]),
        json!([{"id":"first","fields":["title"]},{"id":"first","fields":["location"]}]),
        json!([{"id":"first","fields":["start"]}]),
        json!([{"id":"first","fields":["title"],"title":"Injected"}]),
        json!([{"id":"first","fields":[],"removeStorylines":["arc"]}]),
        json!([{"id":"first","fields":[],"addCast":["b","b"]}]),
        json!([{"id":"first","fields":[],"addCast":["a"]}]),
        json!([{"id":"first","fields":[],"removeCast":["a"]}]),
        json!([{"id":"first","fields":[],"addCast":["unknown"]}]),
        json!([{"id":"second","fields":["title"]}]),
    ] {
        invalid(
            &mut db,
            "eventReview",
            json!({"project":p,"changes":changes}),
        );
    }
    p["scenes"][0]["omitted"] = json!(true);
    invalid(
        &mut db,
        "eventReview",
        json!({"project":p,"changes":[{"id":"first","fields":["title"]}]}),
    );
}

#[test]
fn review_limits_expansion_before_repeating_long_scene_synopses() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project(
        (0..80)
            .map(|i| event(&format!("e{i}"), i, 1, "x"))
            .collect(),
    );
    p["scenes"][0]["synopsis"] = json!("A".repeat(150_000));
    let changes = (0..80)
        .map(|i| json!({"id":format!("e{i}"),"fields":["description"]}))
        .collect::<Vec<_>>();
    call(&mut db, "chronology", json!({"project":p}));
    invalid(
        &mut db,
        "eventReview",
        json!({"project":p,"changes":changes}),
    );
}

#[test]
fn timeline_roundtrips_and_restores_without_forcing_fields_on_legacy_projects() {
    let mut db = Store::open(":memory:").unwrap();
    let mut draft = sample();
    let full = draft.as_object_mut().unwrap();
    full.remove("calendarOrigin");
    full.remove("events");
    let mut saved = save(&mut db, &draft);
    assert!(saved.get("events").is_none() && saved.get("calendarOrigin").is_none());
    assert_eq!(
        call(&mut db, "chronology", json!({"project":saved})),
        json!({"issues":[],"truncated":false})
    );
    let mut timeline = sample();
    timeline["events"][0]
        .as_object_mut()
        .unwrap()
        .remove("start");
    saved["events"] = timeline["events"].clone();
    saved["calendarOrigin"] = timeline["calendarOrigin"].clone();
    let mut next = save(&mut db, &saved);
    let text = call(&mut db, "export", json!({"project":next,"format":"json"}));
    let copy = call(&mut db, "import", json!({"text":text,"format":"json"}));
    assert_eq!(copy["events"], timeline["events"]);
    assert_eq!(copy["calendarOrigin"], timeline["calendarOrigin"]);
    next["events"] = json!([]);
    save(&mut db, &next);
    let restored = call(
        &mut db,
        "restore",
        json!({"id":"p","revision":3,"fromRevision":2}),
    );
    assert_eq!(restored["events"], timeline["events"]);
    assert_eq!(restored["revision"], 4);
}

#[test]
fn invalid_fields_dates_dependencies_and_cycles_never_reach_a_snapshot() {
    let mut db = Store::open(":memory:").unwrap();
    for bad_date in [
        "",
        "0000-01-01",
        "1900-02-29",
        "2027-02-29",
        "2000-01-32",
        "3000-04-00",
        "2024-13-01",
        "2024-1-01",
        "2000/10/09",
        "1234-12-01Z",
    ] {
        let mut p = sample();
        p["calendarOrigin"] = json!(bad_date);
        invalid(&mut db, "save", json!({"project":p}));
    }
    for (field, bad) in [
        ("id", json!("second")),
        ("id", json!("bad/id")),
        ("title", json!("  ")),
        ("color", json!("#000")),
        ("status", json!("pending")),
        ("start", json!(LIMIT + 1)),
        ("start", json!(-LIMIT - 1)),
        ("duration", json!(LIMIT + 1)),
        ("duration", json!(-1)),
        ("start", json!(0.5)),
        ("duration", json!(0.4)),
        ("branch", json!("a\nb")),
        ("branch", json!("z".repeat(129))),
        ("characterIds", json!(["missing"])),
        ("characterIds", json!(["a", "a"])),
        ("storylineIds", json!(["arc", "arc"])),
        ("storylineIds", json!(["other"])),
        ("sceneId", json!("unknown")),
        ("locationId", json!("missing")),
        ("after", json!([{"eventId":"second","delay":0}])),
        ("after", json!([{"eventId":"first","delay":0}])),
        ("after", json!([{"eventId":"missing","delay":0}])),
    ] {
        let mut p = sample();
        p["events"][0][field] = bad;
        invalid(&mut db, "save", json!({"project":p}));
    }
    for links in [
        json!([{"eventId":"first","delay":1},{"eventId":"first","delay":2}]),
        json!([{"eventId":"first","delay":-1}]),
        json!([{"eventId":"first","delay":LIMIT+1}]),
        json!([{"eventId":"first","delay":0.2}]),
    ] {
        let mut p = sample();
        p["events"][1]["after"] = links;
        invalid(&mut db, "chronology", json!({"project":p}));
    }
    let mut p = sample();
    p["events"][0]["start"] = json!(-LIMIT);
    p["events"][0]["duration"] = json!(LIMIT);
    p["events"][1]["start"] = json!(LIMIT);
    p["events"][1]["after"][0]["delay"] = json!(LIMIT);
    p["events"][1]["sceneId"] = json!("");
    p["events"][1]["locationId"] = json!("");
    p["events"][1]["branch"] = json!("é".repeat(128));
    p["calendarOrigin"] = json!("2000-02-29");
    assert_eq!(save(&mut db, &p)["revision"], 1);
}

#[test]
fn overlap_requires_a_shared_character_two_places_and_compatible_branches() {
    let mut events = vec![
        event("A", 1, 9, "x"),
        event("B", 5, 15, "y"),
        event("C", 4, 1, "y"),
        event("D", 9, 2, ""),
        event("E", 7, 1, "x"),
        event("F", 3, 2, "x"),
    ];
    events[0]["branch"] = json!("red");
    events[1]["branch"] = json!(" blue ");
    events[1]["after"] = json!([{"eventId":"A","delay":3}]);
    events[2]["characterIds"] = json!(["b"]);
    events[4]["branch"] = json!("blue");
    events[4]["characterIds"] = json!(["b", "a"]);
    events[1]["characterIds"] = json!(["a", "b"]);
    let mut db = Store::open(":memory:").unwrap();
    let report = call(&mut db, "chronology", json!({"project":project(events)}));
    assert_eq!(
        report,
        json!({"issues":[
        {"kind":"order","eventId":"B","otherId":"A","delta":8},
        {"kind":"overlap","eventId":"E","otherId":"B","characterId":"a","delta":1},
        {"kind":"overlap","eventId":"E","otherId":"B","characterId":"b","delta":1}
    ],"truncated":false})
    );
}

#[test]
fn overlap_points_share_the_start_instant_and_intervals_exclude_the_end() {
    let mut db = Store::open(":memory:").unwrap();
    for (start, duration, other, span, delta) in [
        (0, 0, 0, 0, Some(0)),
        (-10, 10, 0, 5, None),
        (-10, 10, 0, 0, None),
        (0, 0, 0, 1, Some(0)),
        (0, 5, 0, 0, Some(0)),
        (0, 5, 4, 0, Some(0)),
        (0, 5, 4, 3, Some(1)),
        (2, 2, 2, 4, Some(2)),
        (10, 1, 0, 8, None),
    ] {
        let mut a = event("a", start, duration, "x");
        a["branch"] = json!("one");
        let p = project(vec![a, event("b", other, span, "y")]);
        let report = call(&mut db, "chronology", json!({"project":p}));
        let expected = delta.map_or_else(
            || json!([]),
            |v| {
                json!([
                    {"kind":"overlap","eventId":"b","otherId":"a","characterId":"a","delta":v}
                ])
            },
        );
        assert_eq!(report["issues"], expected);
    }
}

#[test]
fn undated_dependencies_warn_once_per_link_and_do_not_invent_times() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = sample();
    p["events"][1].as_object_mut().unwrap().remove("start");
    let mut child = event("child", 1, 1, "x");
    child["after"] = json!([{"eventId":"second","delay":0}]);
    let mut unknown = event("unknown", 5, 1, "y");
    unknown.as_object_mut().unwrap().remove("start");
    p["events"].as_array_mut().unwrap().extend([child, unknown]);
    let report = call(&mut db, "chronology", json!({"project":p}));
    assert_eq!(
        report["issues"],
        json!([
            {"kind":"undated","eventId":"second","otherId":"first"},
            {"kind":"undated","eventId":"child","otherId":"second"}
        ])
    );
    let moved = call(
        &mut db,
        "eventShift",
        json!({"project":p,"ids":["first"],"delta":90,"cascade":true}),
    );
    assert_eq!(moved["moves"], json!([{"id":"first","start":89}]));
    invalid(
        &mut db,
        "eventShift",
        json!({"project":p,"ids":["second"],"delta":1,"cascade":true}),
    );
}

#[test]
fn shifts_obey_all_constraints_only_on_affected_descendants() {
    let mut db = Store::open(":memory:").unwrap();
    let external = event("external", 80, 5, "");
    let mut root = event("root", 10, 2, "");
    root["after"] = json!([{"eventId":"external","delay":10}]);
    let mut middle = event("middle", 30, 10, "");
    middle["after"] = json!([{"eventId":"root","delay":0},{"eventId":"external","delay":5}]);
    let mut child = event("child", 44, 1, "");
    child["after"] = json!([{"eventId":"middle","delay":8}]);
    let mut unrelated = event("other", 16, 1, "");
    unrelated["after"] = json!([{"eventId":"external","delay":8}]);
    let p = project(vec![child, middle, root, external, unrelated]);
    let mut req = json!({"project":p,"ids":["root","middle"],"delta":20,"cascade":true});
    assert_eq!(
        call(&mut db, "eventShift", req.clone())["moves"],
        json!([
            {"id":"child","start":108},{"id":"middle","start":90},{"id":"root","start":30}
        ])
    );
    req["cascade"] = json!(false);
    assert_eq!(
        call(&mut db, "eventShift", req)["moves"],
        json!([
            {"id":"middle","start":50},{"id":"root","start":30}
        ])
    );
    let backwards = json!({"project":sample(),"ids":["first"],"delta":-100,"cascade":true});
    assert_eq!(
        call(&mut db, "eventShift", backwards)["moves"],
        json!([{"id":"first","start":-101}])
    );
}

#[test]
fn invalid_selections_and_out_of_bounds_moves_fail_as_a_whole() {
    let mut db = Store::open(":memory:").unwrap();
    for ids in [json!([]), json!(["no"]), json!(["first", "first"])] {
        invalid(&mut db, "eventCsv", json!({"project":sample(),"ids":ids}));
        invalid(
            &mut db,
            "eventShift",
            json!({"project":sample(),"ids":ids,"delta":1,"cascade":false}),
        );
    }
    for delta in [-LIMIT, LIMIT, i64::MAX, i64::MIN] {
        invalid(
            &mut db,
            "eventShift",
            json!({"project":sample(),"ids":["first"],"delta":delta,"cascade":true}),
        );
    }
    let p = project(vec![event("edge", LIMIT, LIMIT, "")]);
    let moved = call(
        &mut db,
        "eventShift",
        json!({"project":p,"ids":["edge"],"delta":-2*LIMIT,"cascade":true}),
    );
    assert_eq!(moved["moves"], json!([{"id":"edge","start":-LIMIT}]));
}

#[test]
fn csv_obeys_selected_order_resolves_labels_and_uses_floor_days() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = sample();
    p["events"][0]["title"] = json!("=A1");
    p["events"][1]["description"] = json!("One, \"two\"\nThree");
    p["events"][1]["characterIds"] = json!(["b", "a"]);
    p["events"][1]["branch"] = json!("+B1");
    let output = call(
        &mut db,
        "eventCsv",
        json!({"project":p,"ids":["second","first"]}),
    );
    let csv = output.as_str().unwrap();
    assert!(csv.starts_with(
        "\u{feff}id,title,status,branch,color,start_minute,start_day,start_time,start_date,"
    ));
    let rows = csv.split("\r\n").collect::<Vec<_>>();
    assert_eq!(rows.len(), 4);
    assert!(rows[1].starts_with("\"second\",\"second\",\"draft\",\"\t+B1\""));
    assert!(
        rows[1].contains("\"Bo\nAri\",\"Return\",\"\t=A1 (+8 min)\",\"One, \"\"two\"\"\nThree\"")
    );
    assert!(rows[2].starts_with("\"first\",\"\t=A1\""));
    assert!(
        rows[2].contains(
            ",-1,0,23:59,\"2000-02-29\",2,1,00:02,\"2000-03-01\",3,\"Departure\",\"East\""
        )
    );
    p["events"][1].as_object_mut().unwrap().remove("start");
    p.as_object_mut().unwrap().remove("calendarOrigin");
    let output = call(
        &mut db,
        "eventCsv",
        json!({"project":p,"ids":["second","first"]}),
    );
    assert!(output.as_str().unwrap().contains("\"#11AAee\",,,,,,,,,0,"));
    assert!(
        output
            .as_str()
            .unwrap()
            .contains(",-1,0,23:59,,2,1,00:02,,3,")
    );
}

#[test]
fn absolute_dates_allow_century_boundaries_and_extended_years() {
    let mut db = Store::open(":memory:").unwrap();
    for (origin, minute, date) in [
        ("1900-03-01", -1, "1900-02-28"),
        ("2400-02-28", 1440, "2400-02-29"),
        ("0001-01-01", -1, "+000000-12-31"),
        ("9999-12-31", 1440, "+010000-01-01"),
        ("2000-01-01", -146097 * 1440, "1600-01-01"),
        ("2000-01-01", 146097 * 1440, "2400-01-01"),
    ] {
        let mut p = project(vec![event("instant", minute, 0, "")]);
        p["calendarOrigin"] = json!(origin);
        let output = call(&mut db, "eventCsv", json!({"project":p,"ids":["instant"]}));
        assert!(output.as_str().unwrap().contains(date), "{output}");
    }
}

#[test]
fn long_dependency_chains_are_iterative_and_dense_overlaps_are_bounded() {
    let mut db = Store::open(":memory:").unwrap();
    let events = (0..10_000)
        .map(|i| {
            let mut e = event(&i.to_string(), 0, 1, "x");
            if i > 0 {
                e["after"] = json!([{"eventId":(i-1).to_string(),"delay":1}]);
            }
            e
        })
        .collect();
    let p = project(events);
    let result = call(
        &mut db,
        "eventShift",
        json!({"project":p,"ids":["0"],"delta":1,"cascade":true}),
    );
    assert_eq!(result["moves"][9999], json!({"id":"9999","start":19999}));
    let mut p = project(
        (0..400)
            .map(|i| event(&i.to_string(), 0, 10, "x"))
            .collect(),
    );
    let report = call(&mut db, "chronology", json!({"project":p}));
    assert_eq!(report, json!({"issues":[],"truncated":false}));
    for index in (0..400).step_by(2) {
        p["events"][index]["locationId"] = json!("y");
    }
    let report = call(&mut db, "chronology", json!({"project":p}));
    assert_eq!(report["truncated"], true);
    assert_eq!(report["issues"].as_array().unwrap().len(), 1000);
}

#[test]
fn timeline_commands_require_editor_access_on_an_active_project() {
    let users = [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut db = Store::open(":memory:").unwrap();
    let p = sample();
    let requests = [
        ("chronology", json!({"project":p})),
        (
            "eventReview",
            json!({"project":p,"changes":[{"id":"first","fields":["title"]}]}),
        ),
        (
            "eventShift",
            json!({"project":p,"ids":["first"],"delta":1,"cascade":true}),
        ),
        ("eventCsv", json!({"project":p,"ids":["second"]})),
    ];
    for (action, req) in &requests {
        assert_eq!(
            db.workspace_call(Some(&users[2]), action, req.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.enable_project_access().unwrap();
    db.managed_call(&users[0], &users, "save", json!({"project":p}))
        .unwrap();
    for (version, access) in [(1, "editor"), (2, "reviewer")] {
        db.managed_call(&users[0],&users,"updateProjectAccess",json!({
            "id":"p","version":version,"owner":"admin","members":[{"username":"writer","access":access}]
        })).unwrap();
        for (action, req) in &requests {
            let result = db.managed_call(&users[1], &users, action, req.clone());
            if access == "editor" {
                result.unwrap();
            } else {
                assert_eq!(result.unwrap_err().code(), "forbidden");
            }
        }
    }
    db.managed_call(&users[0], &users, "archive", json!({"id":"p","revision":1}))
        .unwrap();
    for (action, req) in requests {
        assert_eq!(
            db.managed_call(&users[0], &users, action, req)
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
}

#[test]
fn merge_preserves_independent_fields_and_resolves_individual_prerequisite_delays() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = sample();
    p["events"]
        .as_array_mut()
        .unwrap()
        .push(event("third", 35, 1, ""));
    let mut local = save(&mut db, &p);
    let mut latest = local.clone();
    local["events"][1]["after"][0]["delay"] = json!(30);
    local["events"][1]["start"] = json!(20);
    local["calendarOrigin"] = json!("2001-01-01");
    latest["events"][1]["after"] =
        json!([{"eventId":"first","delay":22},{"eventId":"third","delay":3}]);
    latest["events"][1]["title"] = json!("Return");
    save(&mut db, &latest);
    let mut req = json!({"project":local,"latestRevision":2});
    let preview = call(&mut db, "mergePreview", req.clone());
    let conflicts = preview["conflicts"].as_array().unwrap();
    assert_eq!(conflicts.len(), 1, "{preview}");
    assert_eq!(
        conflicts[0]["path"],
        json!(["events", "second", "after", "first", "delay"])
    );
    req["resolutions"] = json!([{"id":conflicts[0]["id"],"side":"local"}]);
    let merged = call(&mut db, "mergeApply", req);
    assert_eq!(merged["calendarOrigin"], "2001-01-01");
    assert_eq!(merged["events"][1]["start"], 20);
    assert_eq!(merged["events"][1]["title"], "Return");
    assert_eq!(
        merged["events"][1]["after"],
        json!([{"eventId":"first","delay":30},{"eventId":"third","delay":3}])
    );
}

#[test]
fn deletion_vs_new_event_links_restores_only_the_chosen_references() {
    for side in ["latest", "local"] {
        let mut db = Store::open(":memory:").unwrap();
        let mut p = sample();
        p["events"][1]["after"] = json!([]);
        let mut local = save(&mut db, &p);
        let mut latest = local.clone();
        local["events"].as_array_mut().unwrap().remove(0);
        local["characters"].as_array_mut().unwrap().remove(1);
        local["events"][0]["description"] = json!("Keep this");
        latest["events"][1]["characterIds"] = json!(["a", "b"]);
        latest["events"][1]["after"] = json!([{"eventId":"first","delay":7}]);
        save(&mut db, &latest);
        let mut req = json!({"project":local,"latestRevision":2});
        let preview = call(&mut db, "mergePreview", req.clone());
        let conflicts = preview["conflicts"].as_array().unwrap();
        assert_eq!(conflicts.len(), 2, "{preview}");
        assert!(conflicts.iter().all(|c| c["kind"] == "dependency"));
        req["resolutions"] = Value::Array(
            conflicts
                .iter()
                .map(|c| json!({"id":c["id"],"side":side}))
                .collect(),
        );
        let merged = call(&mut db, "mergeApply", req);
        let retained = if side == "latest" { &latest } else { &local };
        assert_eq!(merged["characters"], retained["characters"]);
        let last = merged["events"].as_array().unwrap().last().unwrap();
        let expected = retained["events"].as_array().unwrap().last().unwrap();
        assert_eq!(last["after"], expected["after"]);
        assert_eq!(last["characterIds"], expected["characterIds"]);
        assert_eq!(last["description"], "Keep this");
    }
}

#[test]
fn merge_cannot_introduce_a_cycle_from_two_valid_drafts() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = sample();
    p["events"][1]["after"] = json!([]);
    let mut local = save(&mut db, &p);
    let mut latest = local.clone();
    local["events"][1]["after"] = json!([{"eventId":"first","delay":0}]);
    latest["events"][0]["after"] = json!([{"eventId":"second","delay":0}]);
    let head = save(&mut db, &latest);
    let req = json!({"project":local,"latestRevision":2});
    let preview = call(&mut db, "mergePreview", req.clone());
    assert!(preview["problem"].as_str().unwrap().contains("cycle"));
    assert!(preview["result"].is_null());
    invalid(&mut db, "mergeApply", req);
    assert_eq!(call(&mut db, "get", json!({"id":"p"})), head);
}

fn paged(p: &Value) -> Store {
    let mut db = Store::open(":memory:").unwrap();
    save(&mut db, p);
    call(&mut db, "expandScript", json!({"id":"p","revision":1}));
    db
}

fn read_events(revision: i64, offset: usize) -> Value {
    json!({"id":"p","revision":revision,"offset":offset,"chronology":true})
}

fn write_events(changes: &Value) -> Value {
    json!({"id":"p","revision":2,"templates":[],"entries":[],"assets":[],"removeEntries":[],"removeTemplates":[],"chronology":changes})
}

fn check_events(changes: &Value, query: Value) -> Value {
    json!({"id":"p","revision":2,"draft":changes,"query":query})
}

#[test]
fn paged_drafts_match_full_conflicts_cascades_reviews_and_csv() {
    let mut p = sample();
    p["scenes"][0]["synopsis"] = json!("The train departs.");
    p["scenes"][0]["blocks"] = json!([{"id":"line","kind":"dialogue","text":"Are we leaving?","speaker":"a","meta":{"listener":"b","translations":{"fr":{"status":"final","text":"On part ?"}}}}]);
    let mut db = paged(&p);
    p["events"][0]["start"] = json!(7);
    p["calendarOrigin"] = json!("2024-02-29");
    let draft = json!({"events":[p["events"][0]],"removeEvents":[],"calendarOrigin":"2024-02-29"});
    let before = call(&mut db, "scriptWorld", read_events(2, 0));
    assert_eq!(before["rows"][0]["castIds"], json!(["a", "b"]));
    assert_eq!(before["rows"][0]["blocks"], json!([]));
    assert!(!before.to_string().contains("leaving"));
    for (action, params) in [
        ("chronology", json!({})),
        (
            "eventShift",
            json!({"ids":["first"],"delta":5,"cascade":true}),
        ),
        (
            "eventReview",
            json!({"changes":[{"id":"second","fields":["title","description"],"addCast":["b"]}]}),
        ),
        ("eventCsv", json!({"ids":["second","first"]})),
    ] {
        let mut req = params.clone();
        req["project"] = p.clone();
        let mut query = params;
        query["kind"] = json!(action);
        let full = call(&mut db, action, req);
        let result = call(&mut db, "scriptEventCheck", check_events(&draft, query));
        assert_eq!(full, result, "{action}");
    }
    assert_eq!(before, call(&mut db, "scriptWorld", read_events(2, 0)));
    let mut edit = write_events(&draft);
    edit["requestId"] = json!(uuid::Uuid::new_v4().to_string());
    let saved = call(&mut db, "saveScriptWorld", edit.clone());
    assert_eq!(saved["revision"], 3);
    assert_eq!(call(&mut db, "saveScriptWorld", edit), saved);
    assert_eq!(
        db.call(
            "scriptEventCheck",
            check_events(&draft, json!({"kind":"chronology"}))
        )
        .unwrap_err()
        .code(),
        "conflict"
    );
    let compact = call(&mut db, "compactScript", json!({"id":"p","revision":3}));
    for key in ["events", "scenes", "calendarOrigin"] {
        assert_eq!(compact[key], p[key], "{key}");
    }
}

#[test]
fn paged_calendar_rejects_broken_graphs_and_mixed_edits_without_publishing() {
    let mut db = paged(&sample());
    let before = call(&mut db, "scriptWorld", read_events(2, 0));
    let mut cycle = event("first", 0, 1, "x");
    cycle["after"] = json!([{"eventId":"second","delay":0}]);
    let mut missing = event("unknown", 0, 1, "x");
    missing["sceneId"] = json!("ghost");
    for draft in [
        json!({"events":[],"removeEvents":[],"calendarOrigin":"2025-02-29"}),
        json!({"events":[cycle],"removeEvents":[]}),
        json!({"events":[missing],"removeEvents":[]}),
        json!({"events":[],"removeEvents":["first"]}),
        json!({"events":[sample()["events"][0]],"removeEvents":["first"]}),
    ] {
        invalid(
            &mut db,
            "scriptEventCheck",
            check_events(&draft, json!({"kind":"chronology"})),
        );
        invalid(&mut db, "saveScriptWorld", write_events(&draft));
    }
    let draft = json!({"events":[],"removeEvents":["second"],"calendarOrigin":""});
    let mut edit = write_events(&draft);
    edit["continuity"] = json!({"facts":[],"worldTracks":[],"removeFacts":[],"removeTracks":[]});
    invalid(&mut db, "saveScriptWorld", edit);
    let mut read = read_events(2, 0);
    read["atlas"] = json!(true);
    invalid(&mut db, "scriptWorld", read);
    assert_eq!(before, call(&mut db, "scriptWorld", read_events(2, 0)));
    call(&mut db, "saveScriptWorld", write_events(&draft));
    let result = call(&mut db, "scriptWorld", read_events(3, 0));
    let calendar = &result["catalog"]["chronology"];
    assert_eq!(calendar["events"], json!([sample()["events"][0]]));
    assert!(calendar.get("calendarOrigin").is_none());
    call(
        &mut db,
        "restoreScriptRevision",
        json!({"id":"p","revision":3,"fromRevision":2}),
    );
    let restored = call(&mut db, "scriptWorld", read_events(4, 0));
    assert_eq!(
        before["catalog"]["chronology"],
        restored["catalog"]["chronology"]
    );
}

#[test]
fn paged_calendar_honors_project_access_without_rewriting_reserved_scenes() {
    let mut db = paged(&sample());
    db.enable_project_access().unwrap();
    let accounts = [
        ("Admin", Role::Admin),
        ("Writer", Role::Editor),
        ("Reader", Role::Reviewer),
        ("Outside", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut run = |who: usize, action: &str, payload: Value| {
        db.managed_call(&accounts[who], &accounts, action, payload)
    };
    run(
        0,
        "updateProjectAccess",
        json!({"id":"p","owner":null,"version":0,"members":[
        {"username":"Writer","access":"editor"},{"username":"Reader","access":"reviewer"}]}),
    )
    .unwrap();
    let acl = run(0, "projectAccess", json!({"id":"p"})).unwrap();
    let draft = json!({"events":[],"removeEvents":["second"]});
    let check = check_events(&draft, json!({"kind":"chronology"}));
    for who in 2..4 {
        for (action, req) in [
            ("scriptWorld", read_events(2, 0)),
            ("scriptEventCheck", check.clone()),
            ("saveScriptWorld", write_events(&draft)),
        ] {
            assert_eq!(run(who, action, req).unwrap_err().code(), "forbidden");
        }
    }
    run(
        0,
        "updateSceneReservation",
        json!({"id":"p","sceneId":"s","edit":{"kind":"reserve","revision":2}}),
    )
    .unwrap();
    run(1, "scriptEventCheck", check).unwrap();
    run(1, "saveScriptWorld", write_events(&draft)).unwrap();
    assert_eq!(run(0, "projectAccess", json!({"id":"p"})).unwrap(), acl);
    let scene = run(
        1,
        "scriptScene",
        json!({"id":"p","revision":3,"position":0,"sceneId":"s"}),
    )
    .unwrap();
    assert_eq!(scene["scene"], sample()["scenes"][0]);
}

#[test]
fn large_calendar_reads_late_scene_sources_and_preserves_original_script() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = save(&mut db, &sample());
    let mut seed = 763;
    for i in 1..=520 {
        let notes = (0..1800)
            .map(|_| {
                seed = (seed * 48271_i64) % 2147483647;
                format!("{seed:08x}夜")
            })
            .collect::<String>();
        p["scenes"].as_array_mut().unwrap().push(json!({"id":format!("s{i}"),"title":format!("Stop {i}"),"heading":"",
            "synopsis":format!("At platform {i}"),"notes":notes,"status":"final","choices":[],"blocks":[]}));
    }
    p["storylines"][0]["beats"] =
        json!([{"id":"beat","title":"Exit","description":"","status":"draft","sceneId":"s520"}]);
    p["scenes"][520]["castIds"] = json!(["b"]);
    p["scenes"][520]["blocks"] = json!([{"id":"last","kind":"dialogue","text":"Back home","speaker":"a","meta":{"listener":"b"}}]);
    assert!(serde_json::to_vec(&p).unwrap().len() > 8 * 1024 * 1024);
    call(
        &mut db,
        "expandScript",
        json!({"id":"p","revision":1,"project":p}),
    );
    let page = call(&mut db, "scriptWorld", read_events(2, 512));
    assert_eq!(page["rows"].as_array().unwrap().len(), 9);
    assert!(page.get("catalog").is_none());
    let last = &page["rows"][8];
    assert_eq!(last["castIds"], json!(["b", "a"]));
    assert_eq!(last["notes"], "");
    let mut late = event("late", 140, 10, "x");
    late["sceneId"] = json!("s520");
    late["storylineIds"] = json!([]);
    let draft = json!({"events":[late],"removeEvents":[]});
    let result = call(
        &mut db,
        "scriptEventCheck",
        check_events(
            &draft,
            json!({"kind":"eventReview","changes":[
        {"id":"late","fields":["description","title"],"addCast":["b"],"addStorylines":["arc"]}]}),
        ),
    );
    let item = &result["events"][0];
    assert_eq!(item["title"], "Stop 520");
    assert_eq!(item["description"], "At platform 520");
    assert_eq!(item["characterIds"], json!(["a", "b"]));
    assert_eq!(item["storylineIds"], json!(["arc"]));
    let changes = json!({"events":[item],"removeEvents":[]});
    call(&mut db, "saveScriptWorld", write_events(&changes));
    let scene = call(
        &mut db,
        "scriptScene",
        json!({"id":"p","revision":3,"position":520,"sceneId":"s520"}),
    );
    assert_eq!(scene["scene"], p["scenes"][520]);
    let csv = call(
        &mut db,
        "scriptEventCheck",
        json!({"id":"p","revision":3,"draft":{"events":[],"removeEvents":[]},"query":{"kind":"eventCsv","ids":["late"]}}),
    );
    assert!(csv.as_str().unwrap().contains("Stop 520"));
}

#[test]
fn atlas_links_count_events_and_prefer_dated_entries_without_sending_the_schedule() {
    let mut p = sample();
    p["events"][0].as_object_mut().unwrap().remove("start");
    p["events"][1]["locationId"] = json!("x");
    let mut db = paged(&p);
    let response = call(
        &mut db,
        "scriptWorld",
        json!({"id":"p","revision":2,"offset":0,"atlas":true}),
    );
    let catalog = &response["catalog"];
    assert_eq!(
        catalog["locationEvents"],
        json!({"x":{"field":"location","id":"x","first":"second","count":2}})
    );
    assert!(catalog["atlas"].get("events").is_none());
}
