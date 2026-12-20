use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

const PIXEL: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

fn panel(id: &str, duration: u32) -> Value {
    json!({"id":id,"action":"","durationMs":duration})
}

fn shot(id: &str, setup: &str, panels: Value) -> Value {
    json!({"id":id,"title":"","framing":"","movement":"","lens":"","setup":setup,"minutes":0,
    "notes":"","castIds":[],"panels":panels})
}

fn sample() -> Value {
    let mut first = shot(
        "open",
        "Rail",
        json!([
            {"id":"start","action":"Pan over water","durationMs":1150,"lineId":"rope","imageId":"frame"},
            panel("hold",850)
        ]),
    );
    first["title"] = json!("Wide");
    first["castIds"] = json!(["actor"]);
    first["minutes"] = json!(20);
    first["notes"] = json!("Private plan");
    first["movement"] = json!("Track left");
    first["framing"] = json!("Medium");
    first["lens"] = json!("50mm");
    json!({
        "id":"p","revision":0,"updatedAt":0,"title":"The Harbour",
        "characters":[{"id":"actor","name":"Eve","description":"Character note","color":"#fedcba"}],
        "scenes":[
            {"id":"port","title":"Landing","productionNumber":"01A","heading":"INT. BOAT","synopsis":"","notes":"Scene note","status":"draft",
                "blocks":[{"id":"rope","kind":"action","speaker":"","text":"Confidential script line.","timing":{"durationMs":700}}],"choices":[],
                "shots":[first,shot("middle","Dock",json!([panel("look",523)])),
                shot("last"," Rail ",json!([panel("dolly",1000)]))]},
            {"id":"cabin","title":"Return","heading":"INT. CABIN","synopsis":"","notes":"","status":"draft",
                "blocks":[{"id":"lamp","kind":"action","speaker":"","text":"Confidential ending."}],"choices":[],
                "shots":[shot("open","",json!([panel("start",1)]))]}
        ]
    })
}

fn with_media(db: &mut Store) -> Value {
    let mut p = sample();
    let mut file = db
        .call("putAsset", json!({"mime":"image/png","base64":PIXEL}))
        .unwrap();
    file["id"] = json!("frame");
    file["name"] = json!("Still.png");
    file["description"] = json!("Asset note");
    p["assets"] = json!([file]);
    p
}

fn request(p: &Value, format: &str, by_setup: bool, notes: bool) -> Value {
    json!({"project":p,"format":format,"sceneIds":["cabin","port"],"bySetup":by_setup,"notes":notes})
}

fn report(p: &Value, format: &str, by_setup: bool, notes: bool) -> String {
    let result = Store::open(":memory:")
        .unwrap()
        .call("storyboardReport", request(p, format, by_setup, notes))
        .unwrap();
    assert_eq!(result["count"], 5);
    result["content"].as_str().unwrap().to_owned()
}

#[test]
fn setup_order_keeps_scene_local_cut_times_original_shot_numbers_and_single_crew_estimates() {
    let mut db = Store::open(":memory:").unwrap();
    let p = with_media(&mut db);
    let csv = report(&p, "csv", true, true);
    let mut lines = csv
        .strip_prefix('\u{feff}')
        .unwrap()
        .split_terminator("\r\n");
    let header = lines.next().unwrap();
    assert!(header.starts_with("scene_id,scene_number,production_number,"));
    assert!(header.ends_with("warnings,shot_notes"));
    let rows: Vec<_> = lines
        .map(|line| {
            line.strip_prefix('"')
                .unwrap()
                .strip_suffix('"')
                .unwrap()
                .split("\",\"")
                .collect::<Vec<_>>()
        })
        .collect();
    assert!(
        rows.iter()
            .all(|row| row.len() == header.split(',').count())
    );
    assert_eq!(
        rows.iter().map(|r| r[15]).collect::<Vec<_>>(),
        ["start", "hold", "dolly", "look", "start"]
    );
    assert_eq!(
        &rows[0][..7],
        ["port", "1", "01A", "Landing", "false", "open", "1"]
    );
    assert_eq!(
        &rows[0][9..15],
        ["Medium", "Track left", "50mm", "20", "actor", "Eve"]
    );
    assert_eq!(
        &rows[0][24..],
        ["frame", "Still.png", "rope", "1", "", "Private plan"]
    );
    assert_eq!(rows[1][12], "");
    assert_eq!(rows[1][29], "");
    assert_eq!(rows[2][6], "3");
    assert_eq!(
        &rows[2][16..23],
        [
            "1",
            "4",
            "2523",
            "3523",
            "1000",
            "00:00:02.523",
            "00:00:03.523"
        ]
    );
    assert_eq!(&rows[3][16..21], ["1", "3", "2000", "2523", "523"]);
    assert_eq!(&rows[4][16..21], ["1", "1", "0", "1", "1"]);
    let csv = report(&p, "csv", false, false);
    assert!(csv.find("\"look\"").unwrap() < csv.find("\"dolly\"").unwrap());
    assert!(!csv.contains("shot_notes") && !csv.contains("Private plan"));
}

#[test]
fn sheets_escape_text_and_emit_only_data_image_placeholders() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = with_media(&mut db);
    p["title"] = json!("<Deck>");
    p["scenes"][0]["shots"][0]["notes"] = json!("Private plan <script>bad()</script>");
    p["assets"][0]["name"] = json!("One\" & two.png");
    p["scenes"][0]["shots"][0]["panels"][0]["action"] = json!("</p><img src=x>");
    let html = report(&p, "sheets", true, false);
    for text in [
        "&lt;Deck&gt;",
        "img-src data:",
        "default-src 'none'",
        r#"<img data-image-id="frame" alt="One&quot; &amp; two.png">"#,
        "&lt;/p&gt;&lt;img src=x&gt;",
        "00:00:02.523",
        "Crew 20 min",
        "Paragraph 1",
        "Eve",
        "01A",
        "Track left",
        "50mm",
    ] {
        assert!(html.contains(text), "{text}");
    }
    for text in [
        "<script>",
        "<img src=",
        "Private plan",
        "Asset note",
        "Confidential",
        "Scene note",
        "Character note",
        PIXEL,
    ] {
        assert!(!html.contains(text), "{text}");
    }
    assert_eq!(html.matches("<article>").count(), 2);
    assert_eq!(html.matches("<figure>").count(), 5);
    assert_eq!(html.matches("<img ").count(), 1);
    assert!(html.find("Shot 03").unwrap() < html.find("Shot 02").unwrap());
    assert!(report(&p, "sheets", false, true).contains("Private plan &lt;script&gt;"));
}

#[test]
fn missing_links_are_visible_and_never_resolved_against_another_scene() {
    let mut p = sample();
    p["characters"] = json!([]);
    p["scenes"][0]["blocks"] = json!([]);
    p["scenes"][1]["blocks"][0]["id"] = json!("rope");
    for format in ["csv", "sheets"] {
        let text = report(&p, format, false, false);
        for term in [
            "Missing cast member",
            "Missing image",
            "Missing line",
            "actor",
            "frame",
            "rope",
        ] {
            assert!(text.contains(term), "{term}");
        }
        assert!(!text.contains("data-image-id") && !text.contains("Confidential"));
    }
}

#[test]
fn exported_csv_cells_guard_formula_prefixes_and_multiline_notes() {
    let mut p = sample();
    p["scenes"][0]["title"] = json!("＝13");
    p["scenes"][0]["shots"][0]["lens"] = json!("+100");
    p["scenes"][0]["shots"][0]["panels"][0]["action"] = json!("=X,\"line\"\n2");
    p["scenes"][0]["shots"][0]["notes"] = json!("  @test");
    p["characters"][0]["name"] = json!("－Negative");
    let csv = report(&p, "csv", false, true);
    for cell in [
        "\"\t＝13\"",
        "\"\t+100\"",
        "\"\t=X,\"\"line\"\"\n2\"",
        "\"\t  @test\"",
        "\"\t－Negative\"",
    ] {
        assert!(csv.contains(cell), "{cell}");
    }
    assert!(!csv.contains("Confidential"));
}

#[test]
fn scene_selection_is_explicit_and_never_uses_client_derived_timestamps() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = sample();
    p["scenes"][0]["shots"] = json!([]);
    let mut r = request(&p, "sheets", true, false);
    let result = db.call("storyboardReport", r.clone()).unwrap();
    assert_eq!(result["count"], 1);
    assert!(result["content"].as_str().unwrap().contains("Scene 02"));
    for ids in [
        json!([]),
        json!(["cabin", "cabin"]),
        json!(["unknown"]),
        json!(["port"]),
    ] {
        r["sceneIds"] = ids;
        assert_eq!(
            db.call("storyboardReport", r.clone()).unwrap_err().code(),
            "invalid"
        );
    }
    r["sceneIds"] = json!(["cabin"]);
    r["startMs"] = json!(5000);
    assert_eq!(
        db.call("storyboardReport", r).unwrap_err().code(),
        "invalid"
    );
}

#[test]
fn validation_preserves_required_empty_fields_and_rejects_malformed_panels() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = sample();
    p["scenes"][1]["shots"][0]["panels"][0]["imageId"] = json!("");
    p["scenes"][1]["shots"][0]["panels"][0]["lineId"] = json!("");
    let saved = db.call("save", json!({"project":p})).unwrap();
    assert_eq!(saved["scenes"], p["scenes"]);
    for (field, val) in [
        ("/id", json!("middle")),
        ("/id", json!("bad/id")),
        ("/title", json!("c".repeat(257))),
        ("/framing", json!("a\nb")),
        ("/movement", json!("🌐".repeat(65))),
        ("/lens", json!("\t")),
        ("/setup", json!("x\u{0}")),
        ("/minutes", json!(-1)),
        ("/minutes", json!(10000)),
        ("/minutes", json!(3.5)),
        ("/castIds", json!(["actor", "actor"])),
        ("/castIds", json!([""])),
        (
            "/castIds",
            json!((0..65).map(|i| format!("c{i}")).collect::<Vec<_>>()),
        ),
        ("/panels", json!([])),
        ("/panels/0/id", json!("open")),
        ("/panels/0/id", json!("look")),
        ("/panels/0/action", json!("🌐".repeat(1025))),
        ("/notes", json!("x\u{7}")),
        ("/panels/0/durationMs", json!(0)),
        ("/panels/0/durationMs", json!(1.1)),
        ("/panels/0/durationMs", json!(3_600_001)),
        ("/panels/0/imageId", json!("a b")),
        ("/panels/0/lineId", json!("../x")),
    ] {
        let mut bad = p.clone();
        *bad["scenes"][0]["shots"][0].pointer_mut(field).unwrap() = val;
        assert_eq!(
            db.call("validate", json!({"project":bad}))
                .unwrap_err()
                .code(),
            "invalid",
            "{field}"
        );
    }
    for key in [
        "id", "title", "setup", "framing", "movement", "lens", "minutes", "notes", "castIds",
        "panels",
    ] {
        let mut bad = p.clone();
        bad["scenes"][0]["shots"][0]
            .as_object_mut()
            .unwrap()
            .remove(key);
        assert!(
            db.call("validate", json!({"project":bad})).is_err(),
            "{key}"
        );
    }
    for key in ["id", "action", "durationMs"] {
        let mut bad = p.clone();
        bad["scenes"][0]["shots"][0]["panels"][0]
            .as_object_mut()
            .unwrap()
            .remove(key);
        assert!(
            db.call("validate", json!({"project":bad})).is_err(),
            "{key}"
        );
    }
    let mut bad = with_media(&mut db);
    bad["assets"][0]["mime"] = json!("audio/wav");
    assert_eq!(
        db.call("validate", json!({"project":bad}))
            .unwrap_err()
            .code(),
        "invalid"
    );
}

#[test]
fn limits_are_per_scene_and_the_clock_can_exceed_u32() {
    let mut p = sample();
    let mut db = Store::open(":memory:").unwrap();
    let shots: Vec<_> = (0..1000)
        .map(|i| {
            shot(
                &format!("s{i}"),
                "",
                Value::Array(
                    (0..3)
                        .map(|j| panel(&format!("p{i}-{j}"), 3_600_000))
                        .collect(),
                ),
            )
        })
        .collect();
    p["scenes"][0]["shots"] = Value::Array(shots);
    let r = db
        .call("storyboardReport", request(&p, "csv", true, false))
        .unwrap();
    assert_eq!(r["count"], 3001);
    let text = r["content"].as_str().unwrap();
    assert!(text.contains("\"10800000000\",\"3600000\",\"2999:00:00.000\",\"3000:00:00.000\""));
    p["scenes"][0]["shots"][0]["panels"]
        .as_array_mut()
        .unwrap()
        .push(panel("extra", 1));
    assert!(db.call("validate", json!({"project":p})).is_err());
    p["scenes"][0]["shots"][0]["panels"] = json!([panel("one", 1)]);
    p["scenes"][0]["shots"].as_array_mut().unwrap().push(shot(
        "another",
        "",
        json!([panel("two", 1)]),
    ));
    assert!(db.call("validate", json!({"project":p})).is_err());
}

#[test]
fn legacy_and_portable_roundtrip_archival_and_reference_backlinks() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = with_media(&mut db);
    let mut original = p.clone();
    original["scenes"][0]
        .as_object_mut()
        .unwrap()
        .remove("shots");
    original["scenes"][1]["shots"] = json!([]);
    let old = db.call("save", json!({"project":original})).unwrap();
    for scene in old["scenes"].as_array().unwrap() {
        assert!(scene.get("shots").is_none());
    }
    p["revision"] = old["revision"].clone();
    let saved = db.call("save", json!({"project":p})).unwrap();
    assert_eq!(saved["scenes"], p["scenes"]);
    let json = db
        .call("export", json!({"project":saved,"format":"json"}))
        .unwrap();
    let imported = db
        .call("import", json!({"text":json,"format":"json"}))
        .unwrap();
    let copy = db.call("save", json!({"project":imported})).unwrap();
    assert_ne!(copy["id"], p["id"]);
    assert_eq!(copy["scenes"], p["scenes"]);
    let mut detached = saved.clone();
    detached["assets"] = json!([]);
    detached["characters"] = json!([]);
    detached["scenes"][0]["blocks"] = json!([]);
    db.call("save", json!({"project": detached})).unwrap();
    let read = |db: &mut Store, kind: &str, target: &str, revision: u32| {
        db.call(
            "referenceRead",
            json!({"id":"p","kind":kind,"targetId":target,"revision":revision}),
        )
        .unwrap()
    };
    for (kind, key) in [("character", "actor"), ("asset", "frame")] {
        let back = read(&mut db, kind, key, 2);
        assert!(
            back["context"]["labels"]
                .as_array()
                .unwrap()
                .iter()
                .any(|l| l["kind"] == "scene" && l["targetId"] == "port")
        );
    }
    let archive = read(&mut db, "scene", "port", 2);
    assert_eq!(archive["record"]["shots"], p["scenes"][0]["shots"]);
    assert_eq!(archive["context"]["assets"][0]["id"], "frame");
    assert!(
        archive["context"]["labels"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l["kind"] == "character" && l["targetId"] == "actor")
    );
    let current = read(&mut db, "scene", "port", 3);
    assert_eq!(current["context"]["assets"], json!([]));
    assert_eq!(current["context"]["labels"], json!([]));
    let restored = db
        .call("restore", json!({"id":"p","revision":3,"fromRevision":2}))
        .unwrap();
    assert_eq!(restored["scenes"], p["scenes"]);
    assert_eq!(restored["assets"], p["assets"]);
}

#[test]
fn runtime_script_and_audio_timing_are_independent_of_the_picture_track() {
    let mut db = Store::open(":memory:").unwrap();
    let p = sample();
    let mut baseline = p.clone();
    for scene in baseline["scenes"].as_array_mut().unwrap() {
        scene.as_object_mut().unwrap().remove("shots");
    }
    for (action, options) in [
        ("export", json!({"format":"fdx"})),
        ("export", json!({"format":"fountain"})),
        ("export", json!({"format":"csv"})),
        ("sceneTiming", json!({"sceneId":"port"})),
        (
            "runtimeBuild",
            json!({"emit":true,"options":{"startSceneId":"","reachableOnly":false,"directions":true,"audio":true,"locales":[],"requireFinal":true,"allowFallback":true}}),
        ),
    ] {
        let mut run = |p: &Value| {
            let mut r = options.clone();
            r["project"] = p.clone();
            db.call(action, r).unwrap()
        };
        let written = run(&p);
        assert_eq!(written, run(&baseline), "{action}");
        assert!(!written.to_string().contains("Private plan"));
        if action == "runtimeBuild" {
            assert!(written["content"].is_string());
        }
        if action == "sceneTiming" {
            assert_eq!(written["durationMs"], 700);
        }
    }
}

#[test]
fn concurrent_edits_to_two_scenes_merge_and_same_scene_requires_one_explicit_cut() {
    for clear in [true, false] {
        for side in ["latest", "local"] {
            let mut db = Store::open(":memory:").unwrap();
            let mut left = db.call("save", json!({"project":sample()})).unwrap();
            let mut right = left.clone();
            left["scenes"][0]["notes"] = json!("Rewritten note");
            left["scenes"][0]["shots"][0]["title"] = json!("From shore");
            left["scenes"][1]["shots"][0]["panels"][0]["durationMs"] = json!(950);
            right["scenes"][0]["blocks"][0]["text"] = json!("Clouds");
            if clear {
                right["scenes"][0].as_object_mut().unwrap().remove("shots");
            } else {
                right["scenes"][0]["shots"][1]["panels"][0]["durationMs"] = json!(800);
            }
            db.call("save", json!({"project":right})).unwrap();
            let mut request = json!({"project":left,"latestRevision":2});
            let review = db.call("mergePreview", request.clone()).unwrap();
            assert_eq!(review["conflicts"].as_array().unwrap().len(), 1);
            let conflict = &review["conflicts"][0];
            assert_eq!(conflict["path"], json!(["scenes", "port", "shots"]));
            assert_eq!(conflict["kind"], "value");
            assert_eq!(conflict["editable"], false);
            assert_eq!(conflict["local"], left["scenes"][0]["shots"]);
            assert_eq!(conflict["latest"], right["scenes"][0]["shots"]);
            assert!(db.call("mergeApply", request.clone()).is_err());
            request["resolutions"] = json!([{"id":conflict["id"],"side":side}]);
            let p = db.call("mergeApply", request).unwrap();
            let expected = if side == "local" { &left } else { &right };
            assert_eq!(p["scenes"][0]["shots"], expected["scenes"][0]["shots"]);
            assert_eq!(p["scenes"][1]["shots"], left["scenes"][1]["shots"]);
            assert_eq!(p["scenes"][0]["blocks"][0]["text"], "Clouds");
            assert_eq!(p["scenes"][0]["notes"], "Rewritten note");
        }
    }
}

#[test]
fn report_requires_editor_grants_on_an_active_project() {
    let mut db = Store::open(":memory:").unwrap();
    let accounts = [
        ("owner", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: name.into(),
    });
    let [owner, writer, reader] = &accounts;
    let r = request(&sample(), "csv", true, true);
    assert_eq!(
        db.workspace_call(Some(reader), "storyboardReport", r.clone())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    db.enable_project_access().unwrap();
    let mut call =
        |actor: &Account, act: &str, body: Value| db.managed_call(actor, &accounts, act, body);
    assert_eq!(
        call(writer, "storyboardReport", r.clone())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    call(owner, "save", json!({"project":sample()})).unwrap();
    let grant = |version, access| json!({"id":"p","version":version,"owner":"owner","members":[{"username":"writer","access":access}]});
    call(owner, "updateProjectAccess", grant(1, "editor")).unwrap();
    assert_eq!(
        call(writer, "storyboardReport", r.clone()).unwrap()["count"],
        5
    );
    call(owner, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    assert_eq!(
        call(writer, "storyboardReport", r.clone())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    call(owner, "archive", json!({"id":"p","revision":1})).unwrap();
    assert_eq!(
        call(owner, "storyboardReport", r).unwrap_err().code(),
        "forbidden"
    );
}

#[test]
fn paged_board_reports_match_the_working_document_including_omissions_and_draft_art() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = with_media(&mut db);
    let mut other = p["scenes"][1].clone();
    other["id"] = json!("landing");
    other["omitted"] = json!(true);
    other["productionNumber"] = json!("01B");
    other["blocks"] = json!([]);
    other["shots"][0]["panels"][0]["action"] = json!("Alternate angle");
    other["shots"][0]["panels"][0]["imageId"] = json!("frame");
    p["scenes"].as_array_mut().unwrap().insert(1, other);
    db.call("createPagedScript", json!({"project":p})).unwrap();
    p["revision"] = json!(1);
    let mut pending = p["assets"][0].clone();
    pending["id"] = json!("sketch");
    pending["name"] = json!("Draft.png");
    let bytes = pending["bytes"].as_u64().unwrap();
    p["assets"].as_array_mut().unwrap().push(pending.clone());
    p["scenes"][2]["shots"][0]["panels"][0]["imageId"] = json!("sketch");
    p["scenes"][2]["shots"][0]["panels"][0]["action"] = json!("=Draft action");
    let mut req = json!({"id":"p","revision":1,"draft":{
        "position":2,"sceneId":"cabin","storyboard":{"shots":p["scenes"][2]["shots"],"images":[pending]}
    }});
    let info = db.call("scriptStoryboard", req.clone()).unwrap();
    assert_eq!(
        info,
        json!({
            "included":{"scenes":2,"panels":5,"hasArt":true,"imageBytes":bytes*2},
            "omitted":{"scenes":1,"panels":1,"hasArt":true,"imageBytes":bytes}
        })
    );
    for format in ["csv", "sheets"] {
        for omitted in [false, true] {
            for notes in [false, true] {
                let mut reference = request(&p, format, !notes, notes);
                if omitted {
                    reference["sceneIds"] = json!(["cabin", "landing", "port"]);
                }
                req["output"] = json!({"format":format,"omitted":omitted,"bySetup":!notes,"notes":notes,"images":format=="sheets"});
                let part = db.call("scriptStoryboard", req.clone()).unwrap();
                let full = db.call("storyboardReport", reference).unwrap();
                assert_eq!(part["next"], Value::Null);
                assert_eq!(part["count"], full["count"]);
                assert_eq!(part["content"], full["content"]);
                let content = part["content"].as_str().unwrap();
                assert!(content.contains("Draft action"));
                assert_eq!(content.contains("Alternate angle"), omitted);
                assert_eq!(content.contains("Private plan"), notes);
                assert_eq!(
                    part["assets"].as_array().unwrap().len(),
                    if format == "sheets" { 2 } else { 0 }
                );
                for excluded in [
                    "Confidential",
                    "Scene note",
                    "Character note",
                    "Asset note",
                    "description",
                ] {
                    assert!(!part.to_string().contains(excluded));
                }
            }
        }
    }
    let stored = db
        .call(
            "scriptScene",
            json!({"id":"p","revision":1,"position":2,"sceneId":"cabin"}),
        )
        .unwrap();
    assert_eq!(stored["scene"]["shots"], sample()["scenes"][1]["shots"]);
    req["draft"]["storyboard"] = json!({"shots":[],"order":[]});
    req["output"] = Value::Null;
    assert_eq!(
        db.call("scriptStoryboard", req).unwrap()["included"]["panels"],
        4
    );
}

#[test]
fn paged_board_rejects_bad_draft_positions_invalid_shots_and_reused_image_ids() {
    let mut db = Store::open(":memory:").unwrap();
    let p = with_media(&mut db);
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let mut bad = p["scenes"][0]["shots"][0].clone();
    bad["panels"][0]["durationMs"] = json!(0);
    for draft in [
        json!({"position":1,"sceneId":"port","storyboard":{"order":[],"shots":[]}}),
        json!({"position":0,"sceneId":"port","storyboard":{"shots":[bad]}}),
        json!({"position":0,"sceneId":"port","storyboard":{"shots":[],"order":["open"],"images":p["assets"]}}),
        json!({"position":0,"sceneId":"port","storyboard":{"shots":[],"order":["unknown"]}}),
    ] {
        let req = json!({"id":"p","revision":1,"draft":draft});
        assert_eq!(
            db.call("scriptStoryboard", req).unwrap_err().code(),
            "invalid"
        );
    }
    for cursor in [
        json!({"position":1,"bytes":0}),
        json!({"position":2,"bytes":10}),
        json!({"position":0,"bytes":1}),
    ] {
        let payload = json!({"id":"p","revision":1,"cursor":cursor,"output":{"format":"csv","omitted":false,"images":false,"notes":false,"bySetup":false}});
        assert_eq!(
            db.call("scriptStoryboard", payload).unwrap_err().code(),
            "invalid"
        );
    }
}

#[test]
fn board_pages_keep_the_header_and_cut_order_and_refuse_to_continue_after_a_write() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = sample();
    let panels: Vec<_> = (0..640).map(|i|json!({
        "id":format!("frame{i}"),"durationMs":1327,"action":format!("Cut {i} {}", "x".repeat(3520))
    })).collect();
    p["scenes"][0]["shots"][0]["panels"] = json!(panels);
    db.call("createPagedScript", json!({"project":p})).unwrap();
    p["revision"] = json!(1);
    let mut req = json!({"id":"p","revision":1});
    for format in ["sheets", "csv"] {
        req["output"] =
            json!({"format":format,"omitted":false,"bySetup":true,"notes":false,"images":false});
        req["cursor"] = Value::Null;
        let first = db.call("scriptStoryboard", req.clone()).unwrap();
        assert_eq!(first["count"], 642);
        let prefix = first["content"].as_str().unwrap();
        assert_eq!(first["next"], json!({"position":1,"bytes":prefix.len()}));
        req["cursor"] = first["next"].clone();
        let second = db.call("scriptStoryboard", req.clone()).unwrap();
        assert_eq!(second["count"], 1);
        assert!(second["next"].is_null());
        let reference = db
            .call("storyboardReport", request(&p, format, true, false))
            .unwrap();
        let complete = [prefix, second["content"].as_str().unwrap()].concat();
        assert!(complete == reference["content"].as_str().unwrap());
        let mut oversized = req.clone();
        oversized["cursor"]["bytes"] = json!(64 * 1024 * 1024);
        assert_eq!(
            db.call("scriptStoryboard", oversized).unwrap_err().code(),
            "invalid"
        );
    }
    db.call(
        "saveScriptTiming",
        json!({"id":"p","revision":1,"sceneId":"port","position":0,
        "changes":[{"lineId":"rope","timing":{"durationMs":2300}}]}),
    )
    .unwrap();
    assert_eq!(
        db.call("scriptStoryboard", req).unwrap_err().code(),
        "conflict"
    );
}

#[test]
fn paged_boards_require_current_editor_rights_for_counts_and_each_page() {
    let accounts = [("owner", Role::Admin), ("writer", Role::Editor)].map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: name.into(),
    });
    let [owner, writer] = &accounts;
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    let mut call =
        |actor: &Account, act: &str, body: Value| db.managed_call(actor, &accounts, act, body);
    call(owner, "createPagedScript", json!({"project":sample()})).unwrap();
    for (version, access) in [(1, "editor"), (2, "reviewer")] {
        call(owner,"updateProjectAccess",json!({"id":"p","version":version,"owner":"owner","members":[{"username":"writer","access":access}]})).unwrap();
        let output =
            json!({"format":"sheets","omitted":true,"bySetup":false,"notes":true,"images":true});
        for extra in [
            json!({}),
            json!({"output":output}),
            json!({"output":output,"cursor":{"position":1,"bytes":100}}),
        ] {
            let mut req = extra;
            req["id"] = json!("p");
            req["revision"] = json!(1);
            let result = call(writer, "scriptStoryboard", req);
            if access == "editor" {
                result.unwrap();
            } else {
                assert_eq!(result.unwrap_err().code(), "forbidden");
            }
        }
    }
}
