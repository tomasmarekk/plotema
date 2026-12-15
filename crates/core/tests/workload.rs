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
