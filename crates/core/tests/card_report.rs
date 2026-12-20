use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

fn sample() -> Value {
    json!({
        "id":"internal-id","revision":0,"updatedAt":0,"title":"Night </title><script> & Dawn",
        "characters":[
            {"id":"pilot","name":"Ina","color":"#b9c9ae","description":"Confidential performer"},
            {"id":"listener","name":"Elías","color":"#b9c9ae","description":""},
            {"id":"witness","name":"Rin","color":"#b9c9ae","description":""}
        ],
        "storylines":[
            {"id":"sky","title":"@Return","color":"#dbbaaa","summary":"Confidential arc","status":"draft",
                "beats":[
                    {"id":"b1","title":"Landfall","description":"Confidential beat","sceneId":"a","status":"final"},
                    {"id":"b2","title":"Unplaced","description":"","status":"draft"}
                ]}
        ],
        "outline":[
            {"type":"group","id":"g","kind":"chapter","title":"Strait","summary":"Confidential chapter",
                "children":[{"type":"scene","id":"a"},{"type":"scene","id":"b"}]},
            {"type":"scene","id":"c"}
        ],
        "scenes":[
            {"id":"a","title":"=Land, \"here\"","heading":"INT. BOAT","synopsis":"  +Signal <now>\nKeep the line.  ",
                "section":"Outdated","productionNumber":"003C","notes":"Confidential scene",
                "castIds":["witness","pilot"],"status":"final","blocks":[
                    {"kind":"dialogue","id":"line","speaker":"pilot","text":"Confidential line",
                     "timing":{"durationMs":5000,"gapMs":1500},
                     "meta":{"direction":"Confidential direction","listener":"listener"}},
                    {"kind":"action","id":"action","speaker":"","text":"café","timing":{"durationMs":200,"gapMs":-9000}}
                ],
                "choices":[{"id":"branch","target":"b","condition":"secret","effect":"!secret","label":"Confidential choice"}]},
            {"id":"b","title":"Cut away","heading":"","synopsis":"Omitted scene copy","notes":"","status":"draft","omitted":true,"productionNumber":"004","blocks":[],"choices":[]},
            {"id":"c","title":"Sunrise","section":"Outdated","heading":"","synopsis":"海が光る","notes":"","status":"review",
             "blocks":[{"kind":"dialogue","id":"last","speaker":"pilot","text":"Look!"}],"choices":[]}
        ]
    })
}

fn save(project: Value) -> (Store, Value) {
    let mut db = Store::open(":memory:").unwrap();
    let saved = db.call("save", json!({"project":project})).unwrap();
    (db, saved)
}
fn head() -> Value {
    json!({"id":"internal-id","revision":1})
}
fn request(format: &str) -> Value {
    json!({"id":"internal-id","revision":1,"format":format,"cast":true,"headings":true,"beats":true,"omitted":false})
}
fn content(db: &mut Store, payload: Value, count: usize) -> String {
    let mut result = db.call("cardReport", payload).unwrap();
    assert_eq!(result["count"], count);
    assert_eq!(result.as_object().unwrap().len(), 2);
    let Value::String(s) = result["content"].take() else {
        panic!("Report content is not a string")
    };
    for private in [
        "Confidential",
        "internal-id",
        "Outdated",
        "secret",
        "Unplaced",
    ] {
        assert!(!s.contains(private), "Unexpected report content {private}");
    }
    s
}

#[test]
fn stats_match_authoritative_clock_including_overlaps_estimates_and_empty_scenes() {
    let (mut db, saved) = save(sample());
    let rows = db.call("cardStats", head()).unwrap();
    assert_eq!(
        rows,
        json!([
            {"id":"a","durationMs":6500,"estimated":false,"words":3,"lines":1},
            {"id":"b","durationMs":0,"estimated":false,"words":0,"lines":0},
            {"id":"c","durationMs":1000,"estimated":true,"words":1,"lines":1}
        ])
    );
    for row in rows.as_array().unwrap() {
        let clock = db
            .call("sceneTiming", json!({"project":saved,"sceneId":row["id"]}))
            .unwrap();
        assert_eq!(clock["durationMs"], row["durationMs"]);
    }
}

#[test]
fn print_handoffs_escape_authored_text_and_include_the_full_synopsis() {
    let mut project = sample();
    let long = format!(
        "{}\nThe very last sentence.",
        "An unbroken horizon. ".repeat(6000)
    );
    project["scenes"][2]["synopsis"] = json!(long);
    let (mut db, _) = save(project);
    for format in ["cards", "treatment"] {
        let printed = content(&mut db, request(format), 2);
        assert!(printed.starts_with("<!doctype html>"));
        assert!(printed.contains("default-src 'none'"));
        assert!(printed.contains("Night &lt;/title&gt;&lt;script&gt; &amp; Dawn"));
        assert!(printed.contains("  +Signal &lt;now&gt;\nKeep the line.  "));
        assert!(printed.contains(&long));
        assert_eq!(printed.matches("<article>").count(), 2);
        assert_eq!(printed.matches("Elías").count(), 1);
        assert!(printed.contains("0:06.5"));
        assert_eq!(printed.matches("Ina").count(), 2);
        for included in [
            "#003C",
            "Scene 03",
            "Strait",
            "INT. BOAT",
            "Rin",
            "Landfall",
            "@Return",
        ] {
            assert!(printed.contains(included), "Missing {included}");
        }
        for excluded in [
            "<script",
            "<img",
            "src=",
            "http://",
            "https://",
            "Cut away",
            "Omitted scene copy",
        ] {
            assert!(!printed.contains(excluded), "Unexpected {excluded}");
        }
    }
}

#[test]
fn csv_preserves_production_numbers_and_guards_formulas_in_payloads_and_names() {
    let (mut db, _) = save(sample());
    let report = content(&mut db, request("csv"), 2);
    assert!(report.starts_with("\u{feff}order,production_number,group,title,status,omitted,heading,synopsis,cast,beats,words,lines,duration_ms,estimated\r\n"));
    assert!(report.contains("1,\"003C\",\"Strait\",\"\t=Land, \"\"here\"\"\""));
    assert!(report.contains("\"\t  +Signal <now>\nKeep the line.  \""));
    assert!(report.contains("\"Rin\nIna\nElías\",\"\t@Return / Landfall\",3,1,6500,false\r\n"));
    assert!(report.contains("3,\"\",\"\",\"Sunrise\""));
    assert!(report.ends_with(",1,1,1000,true\r\n"));
}

#[test]
fn selection_uses_staged_order_and_parent_groups_without_saving_changes() {
    let (mut db, saved) = save(sample());
    for format in ["treatment", "cards", "csv"] {
        let mut query = request(format);
        query["sceneIds"] = json!(["a", "c"]);
        query["order"] = json!([{"type":"group","id":"g","children":[{"type":"scene","id":"c"},{"type":"scene","id":"b"}]},{"type":"scene","id":"a"}]);
        query["cast"] = json!(false);
        query["headings"] = json!(false);
        query["beats"] = json!(false);
        let report = content(&mut db, query, 2);
        assert!(report.find("Sunrise").unwrap() < report.find("=Land,").unwrap());
        for excluded in [
            "INT. BOAT",
            "Elías",
            "Ina",
            "Rin",
            "@Return",
            "Landfall",
            "Omitted scene copy",
        ] {
            assert!(!report.contains(excluded));
        }
        if format == "csv" {
            assert!(report.contains("1,\"\",\"Strait\",\"Sunrise\""));
            assert!(report.contains("3,\"003C\",\"\","));
            assert!(!report.contains("heading,synopsis"));
        }
    }
    assert_eq!(db.call("get", json!({"id":"internal-id"})).unwrap(), saved);
}

#[test]
fn omitted_requires_explicit_opt_in_and_legacy_sections_are_supported() {
    let mut p = sample();
    p.as_object_mut().unwrap().remove("outline");
    p["scenes"][0]["section"] = json!("Legacy chapter");
    p["scenes"][2].as_object_mut().unwrap().remove("section");
    let (mut db, _) = save(p);
    for format in ["csv", "cards", "treatment"] {
        let mut query = request(format);
        query["sceneIds"] = json!(["b"]);
        assert_eq!(
            db.call("cardReport", query.clone()).unwrap_err().code(),
            "invalid"
        );
        query["omitted"] = json!(true);
        query["sceneIds"] = json!(["b", "a"]);
        let report = content(&mut db, query, 2);
        assert!(report.contains("Legacy chapter"));
        assert!(report.contains("Omitted scene copy"));
        assert!(!report.contains("Sunrise"));
        if format != "csv" {
            assert!(report.contains(">Omitted<"));
        }
    }
}

#[test]
fn rejects_stale_archived_empty_or_forged_requests() {
    let (mut db, mut saved) = save(sample());
    for (field, bad) in [
        ("sceneIds", json!([])),
        ("sceneIds", json!(["a", "a"])),
        ("sceneIds", json!(["a", "missing"])),
        ("order", json!([{"type":"scene","id":"a"}])),
        ("format", json!("pdf")),
        ("notes", json!(true)),
        ("cast", json!("yes")),
        ("project", saved.clone()),
    ] {
        let mut query = request("csv");
        query[field] = bad;
        assert_eq!(db.call("cardReport", query).unwrap_err().code(), "invalid");
    }
    let mut bad = head();
    bad["project"] = saved.clone();
    assert_eq!(db.call("cardStats", bad).unwrap_err().code(), "invalid");
    saved["title"] = json!("Second revision");
    db.call("save", json!({"project":saved})).unwrap();
    let calls = [("cardStats", head()), ("cardReport", request("cards"))];
    for (command, payload) in calls.clone() {
        assert_eq!(db.call(command, payload).unwrap_err().code(), "conflict");
    }
    db.call("archive", json!({"id":"internal-id","revision":2}))
        .unwrap();
    for (command, mut payload) in calls {
        payload["revision"] = json!(3);
        assert_eq!(db.call(command, payload).unwrap_err().code(), "not_found");
    }
}

#[test]
fn report_and_stats_follow_active_editor_grants() {
    let users = [
        ("owner", Role::Admin),
        ("writer", Role::Editor),
        ("restricted", Role::Editor),
        ("reader", Role::Reviewer),
        ("other", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let (mut db, _) = save(sample());
    let calls = [("cardStats", head()), ("cardReport", request("cards"))];
    for (command, query) in calls.clone() {
        assert_eq!(
            db.workspace_call(Some(&users[3]), command, query.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
        assert!(
            db.workspace_call(Some(&users[1]), command, query.clone())
                .is_ok()
        );
        assert!(db.workspace_call(None, command, query).is_ok());
    }
    db.enable_project_access().unwrap();
    db.managed_call(&users[0],&users,"updateProjectAccess",json!({"id":"internal-id","version":0,"owner":"owner","members":[
        {"username":"writer","access":"editor"},{"username":"restricted","access":"reviewer"},{"username":"reader","access":"reviewer"}
    ]})).unwrap();
    for (command, query) in calls.clone() {
        for user in &users[..2] {
            assert!(
                db.managed_call(user, &users, command, query.clone())
                    .is_ok()
            );
        }
        for user in &users[2..] {
            assert_eq!(
                db.managed_call(user, &users, command, query.clone())
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
        assert_eq!(db.call(command, query).unwrap_err().code(), "forbidden");
    }
    db.managed_call(
        &users[0],
        &users,
        "updateProjectAccess",
        json!({"id":"internal-id","version":1,"owner":"owner","members":[]}),
    )
    .unwrap();
    for (command, query) in calls {
        assert_eq!(
            db.managed_call(&users[1], &users, command, query)
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
}

#[test]
fn paged_card_statistics_and_reports_match_full_output_even_for_a_trial() {
    let (mut full, _) = save(sample());
    let mut paged = Store::open(":memory:").unwrap();
    paged
        .call("createPagedScript", json!({"project":sample()}))
        .unwrap();
    let stats = full.call("cardStats", head()).unwrap();
    assert_eq!(paged.call("cardStats", head()).unwrap(), stats);
    let read = json!({"id":"internal-id","revision":1,"offset":0});
    let cards = paged.call("scriptCards", read).unwrap();
    let summary = &cards["rows"][0];
    assert_eq!(summary["stats"], stats[0]);
    assert_eq!(
        summary["scene"]["castIds"],
        json!(["witness", "pilot", "listener"])
    );
    for field in [
        "Confidential scene",
        "Confidential performer",
        "Confidential direction",
        "secret",
    ] {
        assert!(!cards.to_string().contains(field));
    }
    for format in ["csv", "cards", "treatment"] {
        for trial in [false, true] {
            let mut input = request(format);
            if trial {
                input["order"] = json!([{"type":"scene","id":"c"},{"type":"group","id":"g","children":[{"type":"scene","id":"a"},{"type":"scene","id":"b"}]}]);
            }
            assert_eq!(
                content(&mut full, input.clone(), 2),
                content(&mut paged, input, 2)
            );
        }
    }
}
