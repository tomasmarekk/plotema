use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

const REPORT: &str = "dialogueWorkload";
const ACTIONS: [&str; 2] = [REPORT, "workloadWorkbook"];

fn project() -> Value {
    json!({
        "id":"p","revision":0,"updatedAt":0,"title":"Counterpoint",
        "characters":[
            {"id":"a","name":"Ada","description":"Private profile","color":"#010203",
             "profile":{"actor":"  René  Woods "}},
            {"id":"b","name":"Beck","description":"","color":"#040506",
             "profile":{"actor":"rene\u{301} WOODS"}}
        ],
        "locations":[{"id":"l","name":"Shore","description":"Outside"}],
        "scenes":[
            {"id":"s","title":"Walk","status":"final","heading":"","synopsis":"","notes":"Private",
             "locationId":"l","choices":[],"blocks":[
                {"id":"a1","kind":"dialogue","speaker":"a","text":"Keep walking.",
                 "timing":{"durationMs":1800},"meta":{"listener":"b","voice":"recorded","assignee":" Jo ",
                    "translations":{"fr-CA":{"text":"Continue ton chemin.","status":"review"}}}},
                {"id":"b1","kind":"dialogue","speaker":"b","text":"Wait!",
                 "timing":{"durationMs":1400,"gapMs":-700},
                 "meta":{"status":"review","voice":"pickup","assignee":"Jo",
                    "translations":{"FR-ca":{"text":"   ","status":"final"}}}},
                {"id":"stage","kind":"action","speaker":"a","text":"Private movement."},
                {"id":"blank","kind":"dialogue","speaker":"a","text":"  \n\t",
                 "meta":{"translations":{"fr-CA":{"text":"Invisible","status":"final"}}}}
             ]},
            {"id":"t","title":"Stop","status":"draft","heading":"","synopsis":"","notes":"","choices":[],
             "blocks":[{"id":"u","kind":"dialogue","speaker":"","text":"Who?",
                    "meta":{"translations":{"FR-CA":{"text":"Qui?","status":"final"}}}}]},
            {"id":"cut","title":"Later","status":"draft","heading":"","synopsis":"","notes":"","choices":[],
             "productionNumber":"01A","omitted":true,
             "blocks":[{"id":"cut1","kind":"dialogue","speaker":"a","text":"Behind you."}]}
        ]
    })
}

fn save(db: &mut Store, project: Value) -> Value {
    db.call("save", json!({"project":project})).unwrap()
}

fn request(revision: i64, group: &str) -> Value {
    json!({"id":"p","revision":revision,"groupBy":group,"includeOmitted":false})
}

fn keys(report: &Value) -> Vec<&str> {
    report["groups"]
        .as_array()
        .unwrap()
        .iter()
        .map(|g| g["key"].as_str().unwrap())
        .collect()
}

#[test]
fn source_counts_nonblank_speech_without_listener_or_gap_time() {
    let mut db = Store::open(":memory:").unwrap();
    save(&mut db, project());
    let report = db.call(REPORT, request(1, "speaker")).unwrap();
    assert_eq!(report["locale"], "");
    assert_eq!(report["scoped"], false);
    assert_eq!(report["revision"], 1);
    assert!(report.get("baseline").is_none());
    assert_eq!(keys(&report), ["a", "b", ""]);
    assert_eq!(report["groups"][2]["label"], "");
    assert_eq!(report["groups"][0]["counts"]["lines"], 1);
    assert_eq!(report["groups"][1]["counts"]["lines"], 1);
    assert_eq!(
        report["totals"],
        json!({
            "lines":3,"words":4,"targetWords":0,"speechMs":4200,"estimated":1,
            "draft":1,"review":1,"final":1,"missing":0,
            "pending":1,"recorded":1,"pickup":1,
            "beforeLines":0,"beforeWords":0,"added":0,"removed":0,"edited":0,
            "recast":0,"moved":0,"entered":0,"left":0
        })
    );
    assert_eq!(
        report["lines"][0],
        json!({
            "id":"a1","group":0,"words":2,"targetWords":0,"speechMs":1800,"estimated":false,
            "edited":false,"recast":false,"moved":false
        })
    );
    assert_eq!(report["lines"][2]["estimated"], true);
    for marker in [
        "Private",
        "Keep walking",
        "Continue",
        "René",
        "Jo",
        "Invisible",
        "Behind",
    ] {
        assert!(!report.to_string().contains(marker));
    }
    let mut all = request(1, "actor");
    all["includeOmitted"] = json!(true);
    let all = db.call(REPORT, all).unwrap();
    assert_eq!(keys(&all), ["rené woods", ""]);
    assert_eq!(all["groups"][0]["counts"]["lines"], 3);
    assert_eq!(all["totals"]["words"], 6);
}

#[test]
fn locale_counts_approved_target_words_and_missing_without_retiming_or_changing_voice() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = save(&mut db, project());
    p["scenes"][0]["blocks"][0]["meta"]["translations"]["fr-CA"]["text"] = json!("Continue donc.");
    p["scenes"][1]["blocks"][0]["meta"]["translations"]["FR-CA"]["status"] = json!("draft");
    save(&mut db, p);
    let mut query = request(2, "assignee");
    query["baseline"] = json!(1);
    let source = db.call(REPORT, query.clone()).unwrap();
    assert_eq!(source["totals"]["edited"], 0);
    assert_eq!(keys(&source), ["Jo", ""]);
    query["locale"] = json!("fr-ca");
    let report = db.call(REPORT, query).unwrap();
    let totals = &report["totals"];
    assert_eq!(totals["edited"], 1);
    assert_eq!(report["lines"][0]["edited"], true);
    assert_eq!(report["lines"][2]["edited"], false);
    assert_eq!(totals["words"], 4);
    assert_eq!(totals["targetWords"], 3);
    assert_eq!(totals["missing"], 1);
    assert_eq!(totals["review"], 1);
    assert_eq!(totals["draft"], 1);
    assert_eq!(totals["final"], 0);
    assert_eq!(totals["pickup"], 1);
    assert_eq!(totals["speechMs"], 4200);
    assert_eq!(totals["beforeWords"], 4);
}

#[test]
fn stable_id_pairing_counts_moves_and_recasts_once_and_keeps_removed_work() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = save(&mut db, project());
    let mut moved = p["scenes"][0]["blocks"].as_array_mut().unwrap().remove(0);
    moved["speaker"] = json!("b");
    moved["text"] = json!("Keep walking now.");
    p["scenes"][1]["blocks"] = json!([moved]);
    p["characters"][0]["name"] = json!("Adele");
    p["characters"][1]["profile"]["actor"] = json!("Alice Doyle");
    p["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id":"new","kind":"dialogue","speaker":"b","text":"Wait more."
        }));
    save(&mut db, p);
    let mut query = request(2, "speaker");
    query["baseline"] = json!(1);
    let report = db.call(REPORT, query.clone()).unwrap();
    assert_eq!(keys(&report), ["b", "a", ""]);
    assert_eq!(report["groups"][1]["label"], "Adele");
    let totals = &report["totals"];
    for (field, n) in [
        ("lines", 3),
        ("words", 6),
        ("beforeLines", 3),
        ("beforeWords", 4),
        ("added", 1),
        ("removed", 1),
        ("edited", 1),
        ("moved", 1),
        ("recast", 2),
        ("entered", 1),
        ("left", 1),
    ] {
        assert_eq!(totals[field], n, "{field}");
    }
    let groups = &report["groups"];
    assert_eq!(groups[0]["counts"]["entered"], 1);
    assert_eq!(groups[0]["counts"]["recast"], 2);
    assert_eq!(groups[1]["counts"]["lines"], 0);
    assert_eq!(groups[1]["counts"]["left"], 1);
    assert_eq!(groups[1]["counts"]["removed"], 0);
    assert_eq!(groups[2]["counts"]["removed"], 1);
    let lines = &report["lines"];
    assert_eq!(lines[0]["id"], "b1");
    assert!(lines[1].get("priorGroup").is_none());
    assert_eq!(lines[2]["id"], "a1");
    assert_eq!(lines[2]["group"], 0);
    assert_eq!(lines[2]["priorGroup"], 1);
    assert_eq!(lines[2]["edited"], true);
    assert_eq!(lines[2]["moved"], true);
    assert_eq!(lines[2]["recast"], true);
    assert_eq!(lines[3]["id"], "u");
    assert_eq!(lines[3]["priorGroup"], 2);
    assert!(lines[3].get("group").is_none());
    assert_eq!(lines[3]["words"], 1);
    assert_eq!(lines[3]["estimated"], true);
    query["groupBy"] = json!("scene");
    let scenes = db.call(REPORT, query.clone()).unwrap();
    assert_eq!(keys(&scenes), ["s", "t"]);
    assert_eq!(scenes["totals"]["recast"], 2);
    assert_eq!(scenes["totals"]["entered"], 1);
    query["groupBy"] = json!("actor");
    let actors = db.call(REPORT, query).unwrap();
    assert_eq!(actors["totals"]["entered"], 2);
    assert_eq!(
        db.call("history", json!({"id":"p"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn scope_is_strictly_current_dialogue_but_includes_blanks_and_omissions() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = save(&mut db, project());
    p["scenes"][0]["blocks"][0]["text"] = json!("");
    p["scenes"][1]["productionNumber"] = json!("2");
    p["scenes"][1]["omitted"] = json!(true);
    save(&mut db, p);
    let mut query = request(2, "location");
    query["baseline"] = json!(1);
    query["lineIds"] = json!(["u", "a1", "blank", "cut1"]);
    let old = db.call(REPORT, query.clone()).unwrap();
    assert_eq!(old["scoped"], true);
    assert_eq!(old["totals"]["lines"], 0);
    assert_eq!(old["totals"]["removed"], 2);
    assert_eq!(keys(&old), ["l", ""]);
    assert_eq!(old["groups"][0]["label"], "Shore");
    assert_eq!(old["lines"][0]["id"], "a1");
    assert_eq!(old["lines"][0]["speechMs"], 1800);
    assert_eq!(old["lines"][1]["id"], "u");
    query["includeOmitted"] = json!(true);
    let all = db.call(REPORT, query.clone()).unwrap();
    assert_eq!(all["totals"]["lines"], 2);
    assert_eq!(all["totals"]["removed"], 1);
    assert_eq!(all["totals"]["beforeLines"], 3);
    query["lineIds"] = json!([]);
    let empty = db.call(REPORT, query).unwrap();
    assert_eq!(empty["scoped"], true);
    assert_eq!(empty["lines"], json!([]));
    assert_eq!(empty["groups"], json!([]));
}

#[test]
fn current_only_and_same_revision_do_not_invent_edits() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = save(&mut db, project());
    p["characters"][0]["profile"]["actor"] = json!("RENÉ WOODS");
    p["scenes"][0]["blocks"][1]["meta"]["voice"] = json!("recorded");
    save(&mut db, p);
    let mut query = request(2, "actor");
    for revision in [1, 2] {
        query["baseline"] = json!(revision);
        let report = db.call(REPORT, query.clone()).unwrap();
        assert_eq!(report["baseline"], revision);
        assert_eq!(report["groups"][0]["label"], "RENÉ WOODS");
        assert_eq!(report["totals"]["beforeLines"], 3);
        assert_eq!(report["totals"]["recorded"], 2);
        for key in [
            "edited", "moved", "recast", "entered", "left", "added", "removed",
        ] {
            assert_eq!(report["totals"][key], 0);
        }
    }
}

#[test]
fn chapter_groups_use_the_outermost_id_and_legacy_section_runs() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][0]["section"] = json!(" First ");
    p["scenes"][2]["section"] = json!("First");
    let mut p = save(&mut db, p);
    let mut query = request(1, "chapter");
    query["includeOmitted"] = json!(true);
    let legacy = db.call(REPORT, query).unwrap();
    assert_eq!(keys(&legacy), ["section-0", "", "section-2"]);
    assert_eq!(legacy["groups"][0]["label"], "First");
    p["outline"] = json!([
        {"type":"group","id":"act","kind":"act","title":"Departure","summary":"","children":[
            {"type":"group","id":"part","kind":"chapter","title":"One","summary":"","children":[
                {"type":"scene","id":"s"}]},
            {"type":"scene","id":"t"}]},
        {"type":"scene","id":"cut"}
    ]);
    save(&mut db, p);
    let mut query = request(2, "chapter");
    query["includeOmitted"] = json!(true);
    let current = db.call(REPORT, query).unwrap();
    assert_eq!(keys(&current), ["act", ""]);
    assert_eq!(current["groups"][0]["counts"]["lines"], 3);
}

#[test]
fn custom_fields_distinguish_missing_false_and_zero_and_resolve_stable_options() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = save(&mut db, project());
    p["lineFields"] = json!([
        {"id":"region","name":"Region","kind":"list","options":[
            {"id":"e","name":"East"},{"id":"w","name":"West"}]},
        {"id":"sync","name":"Sync","kind":"switch"},
        {"id":"code","name":"Code","kind":"text"},
        {"id":"batch","name":"Batch","kind":"number"}
    ]);
    p["scenes"][0]["blocks"][0]["meta"]["values"] = json!({
        "region":"e","sync":false,"code":"  Café  ","batch":0
    });
    p["scenes"][0]["blocks"][1]["meta"]["values"] = json!({
        "region":"w","sync":true,"code":"Cafe\u{301}","batch":-12
    });
    p["scenes"][1]["blocks"][0]["meta"]["values"] = json!({"code":"café"});
    let mut p = save(&mut db, p);
    for (field, expected) in [
        ("sync", vec!["false", "true", ""]),
        ("region", vec!["e", "w", ""]),
        ("code", vec!["Café", "café", ""]),
        ("batch", vec!["0", "-12", ""]),
    ] {
        let mut query = request(2, &format!("field/{field}"));
        query["baseline"] = json!(1);
        let report = db.call(REPORT, query).unwrap();
        assert_eq!(keys(&report), expected);
        assert_eq!(
            report["totals"]["entered"],
            if field == "code" { 3 } else { 2 }
        );
        if field != "code" {
            assert!(!report.to_string().contains("Café"));
        }
    }
    p["lineFields"][0]["options"][0]["name"] = json!("Eastern");
    p["scenes"][0]["blocks"][0]["meta"]["values"]["region"] = json!("w");
    save(&mut db, p);
    let mut query = request(3, "field/region");
    query["baseline"] = json!(2);
    let report = db.call(REPORT, query).unwrap();
    assert_eq!(keys(&report), ["w", "", "e"]);
    assert_eq!(report["groups"][2]["label"], "Eastern");
    assert_eq!(report["groups"][2]["counts"]["left"], 1);
    assert_eq!(report["groups"][0]["counts"]["entered"], 1);
}

#[test]
fn both_endpoints_validate_requests_and_stale_heads_without_mutation() {
    let mut db = Store::open(":memory:").unwrap();
    save(&mut db, project());
    let mut valid = request(1, "scene");
    valid["baseline"] = json!(1);
    for action in ACTIONS {
        for (key, value) in [
            ("groupBy", json!("field/missing")),
            ("groupBy", json!("unknown")),
            ("lineIds", json!(["a1", "a1"])),
            ("lineIds", json!(["stage"])),
            ("lineIds", json!(["other"])),
            ("lineIds", Value::Null),
            ("baseline", json!(2)),
            ("baseline", json!(0)),
            ("baseline", Value::Null),
            ("locale", json!("FR CA")),
            ("project", project()),
        ] {
            let mut query = valid.clone();
            query[key] = value;
            assert_eq!(
                db.call(action, query).unwrap_err().code(),
                "invalid",
                "{key}"
            );
        }
        assert_eq!(
            db.call(action, json!(["p", 1, 1, "", "actor", false, []]))
                .unwrap_err()
                .code(),
            "invalid"
        );
        assert_eq!(
            db.call(action, request(2, "speaker")).unwrap_err().code(),
            "conflict"
        );
        assert_eq!(
            db.call(
                action,
                json!({"id":"missing","revision":1,"groupBy":"scene","includeOmitted":false})
            )
            .unwrap_err()
            .code(),
            "not_found"
        );
    }
    assert_eq!(
        db.call("history", json!({"id":"p"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn large_cast_labels_are_sent_once_and_speech_totals_exceed_32_bits() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let name = "Tall".repeat(2048);
    p["characters"][0]["profile"]["actor"] = json!(name);
    p["scenes"] = json!([p["scenes"][0]]);
    p["scenes"][0]["blocks"] = Value::Array(
        (0..1250)
            .map(|i| {
                json!({
                    "id":format!("word-{i}"),"kind":"dialogue","text":"Here.","speaker":"a",
                    "timing":{"durationMs":3600000}
                })
            })
            .collect(),
    );
    save(&mut db, p);
    let report = db.call(REPORT, request(1, "actor")).unwrap();
    assert_eq!(report["totals"]["speechMs"], 4_500_000_000_i64);
    assert_eq!(report["groups"].as_array().unwrap().len(), 1);
    assert_eq!(report["groups"][0]["label"], name);
    assert_eq!(report["lines"].as_array().unwrap().len(), 1250);
    assert!(report.to_string().len() < 300_000);
}

#[test]
fn archive_and_editor_grants_are_enforced_for_reports_and_workbooks() {
    let [owner, writer, reviewer] = [
        ("studio", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let accounts = [owner.clone(), writer.clone(), reviewer.clone()];
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("workspace.db");
    let mut db = Store::open(&path).unwrap();
    let mut other = Store::open(&path).unwrap();
    save(&mut db, project());
    for action in ACTIONS {
        let query = request(1, "speaker");
        assert_eq!(
            db.workspace_call(Some(&reviewer), action, query.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
        db.workspace_call(None, action, query.clone()).unwrap();
        db.workspace_call(Some(&writer), action, query).unwrap();
    }
    db.call("archive", json!({"id":"p","revision":1})).unwrap();
    for action in ACTIONS {
        assert_eq!(
            other.call(action, request(2, "scene")).unwrap_err().code(),
            "not_found"
        );
    }
    db.call("unarchive", json!({"id":"p","revision":2}))
        .unwrap();
    db.enable_project_access().unwrap();
    for (version, role) in [(0, "editor"), (1, "reviewer")] {
        db.managed_call(&owner,&accounts,"updateProjectAccess",json!({
            "id":"p","version":version,"owner":null,"members":[{"username":"writer","access":role}]
        })).unwrap();
        for action in ACTIONS {
            let mut query = request(3, "speaker");
            query["baseline"] = json!(1);
            let result = other.managed_call(&writer, &accounts, action, query.clone());
            if role == "editor" {
                result.unwrap();
            } else {
                assert_eq!(result.unwrap_err().code(), "forbidden");
            }
            assert_eq!(
                other
                    .managed_call(&reviewer, &accounts, action, query.clone())
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
            assert_eq!(other.call(action, query).unwrap_err().code(), "forbidden");
        }
    }
    db.managed_call(&owner, &accounts, "archive", json!({"id":"p","revision":3}))
        .unwrap();
    for action in ACTIONS {
        assert_eq!(
            other
                .managed_call(&owner, &accounts, action, request(4, "scene"))
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
}

fn window(db: &mut Store, query: &Value, part: Value) -> Value {
    let mut req = query.clone();
    req.as_object_mut()
        .unwrap()
        .extend(part.as_object().unwrap().clone());
    db.call(REPORT, req).unwrap()
}

#[test]
fn workload_reports_match_across_both_switches_and_keep_production_data_private() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["lineFields"] = json!([{"id":"studio","kind":"list","name":"Stage","options":[{"id":"near","name":"Near"},{"id":"far","name":"Far"}]}]);
    p["scenes"][0]["blocks"][0]["meta"]["values"] = json!({"studio":"near"});
    p["scenes"][0]["section"] = json!("First act");
    p["scenes"][1]["section"] = json!("First act");
    let mut p = save(&mut db, p);
    let mut moved = p["scenes"][0]["blocks"].as_array_mut().unwrap().remove(0);
    moved["speaker"] = json!("b");
    moved["text"] = json!("Call again.");
    p["scenes"][1]["blocks"] = json!([moved]);
    p["characters"][1]["profile"]["actor"] = json!("Basil");
    save(&mut db, p);
    let mut controls = vec![];
    for by in [
        "actor",
        "scene",
        "location",
        "chapter",
        "speaker",
        "assignee",
        "field/studio",
    ] {
        let mut req = request(2, by);
        req["baseline"] = json!(1);
        req["locale"] = json!("fr-CA");
        let expected = db.call(REPORT, req.clone()).unwrap();
        controls.push((req, expected));
    }
    db.call("expandScript", json!({"id":"p","revision":2}))
        .unwrap();
    for (req, expected) in &controls {
        let mut q = req.clone();
        q["revision"] = json!(3);
        let mut complete = db.call(REPORT, q.clone()).unwrap();
        complete["revision"] = json!(2);
        assert_eq!(&complete, expected);
        let summary = window(&mut db, &q, json!({"summary":true}));
        assert_eq!(summary["lineCount"], 3);
        assert_eq!(summary["lines"], json!([]));
        assert_eq!(summary["totals"], expected["totals"]);
        assert_eq!(summary["groups"], expected["groups"]);
        assert!(!summary.to_string().contains("Private"));
        assert!(!summary.to_string().contains("Call again"));
        let details = window(&mut db, &q, json!({"detail":{"metric":"both"}}));
        assert_eq!(details["total"], 3);
        assert_eq!(details["active"], 2);
        assert_eq!(details["words"], expected["totals"]["words"]);
        assert_eq!(details["target"], expected["totals"]["targetWords"]);
        assert_eq!(details["ms"], expected["totals"]["speechMs"]);
        assert!(!details.to_string().contains("Private"));
        for (i, row) in details["rows"].as_array().unwrap().iter().enumerate() {
            assert_eq!(row["line"], expected["lines"][i]);
        }
        assert!(
            db.call("workloadWorkbook", q)
                .unwrap()
                .as_str()
                .unwrap()
                .starts_with("UEs")
        );
    }
    let mut q = request(3, "speaker");
    q["baseline"] = json!(1);
    q["locale"] = json!("fr-CA");
    for (metric, n) in [
        ("added", 0),
        ("removed", 1),
        ("moved", 1),
        ("recast", 2),
        ("left", 1),
        ("entered", 1),
        ("edited", 1),
        ("missing", 1),
        ("translated", 1),
        ("remaining", 1),
        ("pending", 0),
        ("recorded", 1),
        ("pickup", 1),
        ("notFinal", 2),
        ("lines", 2),
        ("beforeLines", 3),
    ] {
        let detail = window(&mut db, &q, json!({"detail":{"metric":metric}}));
        assert_eq!(detail["total"], n, "{metric}");
    }
    for query in ["KEEP WALKING", "Basil", "ton chemin", "CALL AGAIN"] {
        let page = window(
            &mut db,
            &q,
            json!({"detail":{"metric":"moved","query":query}}),
        );
        assert_eq!(page["total"], 1);
        assert_eq!(page["rows"][0]["prior"]["block"]["text"], "Keep walking.");
        assert_eq!(page["rows"][0]["current"]["sceneIndex"], 1);
        assert_eq!(page["rows"][0]["current"]["block"]["text"], "Call again.");
    }
    let removed = window(
        &mut db,
        &q,
        json!({"detail":{"metric":"removed","query":"Who?"}}),
    );
    assert_eq!(removed["total"], 1);
    assert_eq!(removed["active"], 0);
    assert!(removed["rows"][0]["current"].is_null());
    db.call("compactScript", json!({"id":"p","revision":3}))
        .unwrap();
    q["revision"] = json!(4);
    q["baseline"] = json!(3);
    let same = window(&mut db, &q, json!({"detail":{"metric":"both"}}));
    assert_eq!(same["total"], 2);
    assert_eq!(same["rows"][0]["current"], same["rows"][0]["prior"]);
    assert_eq!(
        window(&mut db, &q, json!({"summary":true}))["totals"]["edited"],
        0
    );
}

#[test]
fn workload_drilldown_respects_view_and_checked_ids_and_revalidates_its_cache() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = save(&mut db, project());
    db.call("expandScript", json!({"id":"p","revision":1}))
        .unwrap();
    let mut q = request(2, "actor");
    q["view"] = json!({"query":"walking","omitted":true});
    q["baseline"] = json!(1);
    let one = window(&mut db, &q, json!({"summary":true}));
    assert_eq!(one["totals"]["lines"], 1);
    assert_eq!(one["totals"]["beforeLines"], 1);
    assert_eq!(one["scoped"], true);
    let ids = window(
        &mut db,
        &q,
        json!({"detail":{"metric":"both","index":0,"idsOnly":true}}),
    );
    assert_eq!(ids["lineIds"], json!(["a1"]));
    assert_eq!(ids["rows"], json!([]));
    for part in [
        json!({"index":1,"metric":"both"}),
        json!({"metric":"other"}),
        json!({"offset":1,"metric":"lines"}),
        json!({"metric":"lines","query":"x".repeat(257)}),
    ] {
        let mut bad = q.clone();
        bad["detail"] = part;
        assert_eq!(db.call(REPORT, bad).unwrap_err().code(), "invalid");
    }
    let mut checked = q.clone();
    checked["lineIds"] = json!(["a1", "cut1", "blank"]);
    assert_eq!(
        db.call(REPORT, checked.clone()).unwrap_err().code(),
        "invalid"
    );
    checked.as_object_mut().unwrap().remove("view");
    checked["includeOmitted"] = json!(true);
    assert_eq!(
        window(&mut db, &checked, json!({"summary":true}))["lineCount"],
        2
    );
    checked["lineIds"] = json!(["stage"]);
    assert_eq!(db.call(REPORT, checked).unwrap_err().code(), "invalid");
    assert_eq!(window(&mut db, &q, json!({"summary":true})), one);
    p["scenes"][0]["blocks"][0]["text"] = json!("Return home");
    db.call(
        "saveScenes",
        json!({"id":"p","revision":2,"scenes":[p["scenes"][0]]}),
    )
    .unwrap();
    q["detail"] = json!({"metric":"lines"});
    assert_eq!(db.call(REPORT, q.clone()).unwrap_err().code(), "conflict");
    q["revision"] = json!(3);
    assert_eq!(db.call(REPORT, q).unwrap()["total"], 0);
}

#[test]
fn workload_keeps_all_filtered_ids_over_the_full_limit_and_pages_variable_text() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"] = json!([]);
    let count = 1003;
    let mut stream =
        json!({"format":"plotema-script/1","sceneCount":count,"project":p}).to_string();
    for i in 0..count {
        let blocks:Vec<_>=(0..100).map(|j|{
            let n=i*100+j;
            let mut state=n as u64+41;
            let mut text=format!("Call {n} ");
            for _ in 0..if n%347==0{1024}else{n%37+1}{
                state=state.wrapping_mul(6364136223846793005).wrapping_add(1);
                text.push_str(["wind ", "سفر ", "雪 ", "tide ", "🌊 ", "e\u{301}cho ", "橋", "άνοιξη "][(state>>61)as usize]);
            }
            json!({"id":format!("n{n}"),"kind":"dialogue","text":text,"speaker":if j%2==0{"a"}else{"b"}})
        }).collect();
        stream.push('\n');
        stream.push_str(&json!({"id":format!("s{i}"),"title":format!("Deck {i}"),"status":"draft","heading":"","synopsis":"","notes":"","choices":[],"blocks":blocks}).to_string());
    }
    db.import_paged(std::io::Cursor::new(stream)).unwrap();
    let mut q = request(1, "actor");
    q["view"] = json!({"query":"Call","omitted":true});
    let summary = window(&mut db, &q, json!({"summary":true}));
    assert_eq!(summary["totals"]["lines"], 100300);
    assert_eq!(summary["groups"].as_array().unwrap().len(), 1);
    assert!(summary.to_string().len() < 4096);
    let mut offset = 0;
    while offset < 100300 {
        let batch = window(
            &mut db,
            &q,
            json!({"detail":{"metric":"lines","index":0,"offset":offset,"idsOnly":true}}),
        );
        let ids = batch["lineIds"].as_array().unwrap();
        assert_eq!(ids.len(), 32000.min(100300 - offset));
        for (k, key) in ids.iter().enumerate() {
            assert_eq!(key, &format!("n{}", offset + k));
        }
        offset += ids.len();
    }
    let page = window(
        &mut db,
        &q,
        json!({"detail":{"metric":"lines","index":0,"offset":100280}}),
    );
    assert_eq!(page["rows"].as_array().unwrap().len(), 20);
    assert_eq!(page["rows"][19]["line"]["id"], "n100299");
    assert_eq!(page["ms"], summary["totals"]["speechMs"]);
    let last = window(
        &mut db,
        &q,
        json!({"detail":{"metric":"lines","query":"Call 100299 "}}),
    );
    assert_eq!(last["total"], 1);
    assert_eq!(last["rows"][0]["line"]["id"], "n100299");
}
