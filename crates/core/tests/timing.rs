use base64::{Engine as _, engine::general_purpose::STANDARD};
use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

fn project() -> Value {
    json!({
        "id":"p","revision":0,"updatedAt":0,"title":"Signals",
        "characters":[{"id":"a","name":"Ari & Bo","color":"#fedcba","description":""}],
        "scenes":[
            {"id":"s","title":"Departure","heading":"","synopsis":"","notes":"Private","status":"draft",
             "blocks":[
                {"id":"action","kind":"action","text":"Stage business","speaker":"",
                    "timing":{"durationMs":3000,"gapMs":-100}},
                {"id":"a1","kind":"dialogue","text":"Open <door>","speaker":"a",
                    "meta":{"direction":"Secret direction","translations":{"pt-BR":{"text":"Abrir","status":"review"}}},
                    "timing":{"durationMs":1000,"gapMs":-1500}},
                {"id":"b1","kind":"dialogue","text":"Two","speaker":"",
                    "meta":{"translations":{"PT-br":{"text":"Dois","status":"draft"}}},
                    "timing":{"durationMs":400,"gapMs":-2000}},
                {"id":"blank","kind":"dialogue","text":"  ","speaker":"a",
                    "meta":{"translations":{"pt-BR":{"text":"Unspoken","status":"final"}}},
                    "timing":{"durationMs":100,"gapMs":100}}
             ],"choices":[]},
            {"id":"t","title":"Arrival","heading":"","synopsis":"","notes":"","status":"draft",
             "blocks":[
                {"id":"aside","kind":"parenthetical","text":"(quietly)","speaker":"",
                    "timing":{"gapMs":200,"durationMs":200}},
                {"id":"cut","kind":"transition","text":"CUT TO:","speaker":"","timing":{"durationMs":100}},
                {"id":"c1","kind":"dialogue","text":"Again!","speaker":"a",
                    "timing":{"durationMs":1000,"gapMs":750}}
             ],"choices":[]},
            {"id":"empty","title":"Empty","heading":"","synopsis":"","notes":"","status":"draft","blocks":[],"choices":[]}
        ]
    })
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

fn preview(db: &mut Store, project: &Value, id: &str, locale: &str) -> Value {
    call(
        db,
        "sceneTiming",
        json!({"project":project,"sceneId":id,"locale":locale}),
    )
}

fn export(project: &Value, ids: Value, format: &str) -> Value {
    json!({"project":project,"sceneIds":ids,"format":format,"speakers":false})
}

fn audio(db: &mut Store, id: &str, byte: u8) -> Value {
    let mut wav = b"RIFF0000WAVE".to_vec();
    wav.push(byte);
    let mut file = call(
        db,
        "putAsset",
        json!({"mime":"audio/wav","base64":STANDARD.encode(wav)}),
    );
    file["id"] = json!(id);
    file["name"] = json!("Clip");
    file["description"] = json!("");
    file
}

#[test]
fn timeline_orders_overlaps_uses_max_end_and_matches_the_translation_clock() {
    let mut db = Store::open(":memory:").unwrap();
    let script = project();
    let original = preview(&mut db, &script, "s", "");
    assert_eq!(
        original,
        json!({"durationMs":3000,"cues":[
            {"lineId":"action","startMs":0,"endMs":3000,"clamped":true,"estimated":false,"missing":false,"text":"Stage business"},
            {"lineId":"a1","startMs":1500,"endMs":2500,"clamped":false,"estimated":false,"missing":false,"text":"Open <door>"},
            {"lineId":"b1","startMs":1500,"endMs":1900,"clamped":true,"estimated":false,"missing":false,"text":"Two"},
            {"lineId":"blank","startMs":2000,"endMs":2100,"clamped":false,"estimated":false,"missing":false,"text":"  "}
        ]})
    );
    let mut expected = original.clone();
    expected["cues"][1]["text"] = json!("Abrir");
    expected["cues"][2]["text"] = json!("Dois");
    assert_eq!(preview(&mut db, &script, "s", "pt-br"), expected);
    let partial = preview(&mut db, &script, "t", "pt-BR");
    assert_eq!(partial["durationMs"], 2250);
    assert_eq!(
        partial["cues"][2],
        json!({
            "lineId":"c1","startMs":1250,"endMs":2250,"text":"Again!","estimated":false,"clamped":false,"missing":true
        })
    );
    assert_eq!(
        preview(&mut db, &script, "empty", ""),
        json!({"durationMs":0,"cues":[]})
    );
}

#[test]
fn estimates_are_source_based_multilingual_and_prevent_zero_length_cues() {
    let mut db = Store::open(":memory:").unwrap();
    let mut script = project();
    let mut durations = Vec::new();
    for text in [
        "",
        "Wait for the light",
        "明日は晴れです",
        "éééééééééééééééééééé",
        "e\u{301}".repeat(20).as_str(),
    ] {
        script["scenes"][0]["blocks"] = json!([{"id":"a","kind":"dialogue","speaker":"a","text":text,
            "meta":{"translations":{"cs":{"text":"Jiná slova","status":"final"}}}
        }]);
        let source = preview(&mut db, &script, "s", "");
        let target = preview(&mut db, &script, "s", "CS");
        assert_eq!(source["durationMs"], target["durationMs"]);
        assert_eq!(source["cues"][0]["estimated"], true);
        durations.push(source["durationMs"].as_i64().unwrap());
    }
    assert_eq!(durations, [1000, 1500, 1400, 1300, 1300]);
    script["scenes"][0]["blocks"][0]["text"] = json!("勢".repeat(25_000));
    assert_eq!(preview(&mut db, &script, "s", "")["durationMs"], 3_600_000);
}

#[test]
fn srt_repeated_visits_include_all_silent_time_without_silent_captions() {
    let mut db = Store::open(":memory:").unwrap();
    let mut req = export(&project(), json!(["s", "empty", "t", "s"]), "srt");
    req["speakers"] = json!(true);
    assert_eq!(
        call(&mut db, "subtitles", req),
        concat!(
            "1\r\n00:00:01,500 --> 00:00:02,500\r\nAri &amp; Bo: Open &lt;door&gt;\r\n\r\n",
            "2\r\n00:00:01,500 --> 00:00:01,900\r\nTwo\r\n\r\n",
            "3\r\n00:00:04,250 --> 00:00:05,250\r\nAri &amp; Bo: Again!\r\n\r\n",
            "4\r\n00:00:06,750 --> 00:00:07,750\r\nAri &amp; Bo: Open &lt;door&gt;\r\n\r\n",
            "5\r\n00:00:06,750 --> 00:00:07,150\r\nTwo\r\n\r\n",
        )
    );
}

#[test]
fn webvtt_localization_is_strict_without_exposing_blank_source_or_direction() {
    let mut db = Store::open(":memory:").unwrap();
    let mut req = export(&project(), json!(["s"]), "vtt");
    req["locale"] = json!("Pt-Br");
    assert_eq!(
        call(&mut db, "subtitles", req.clone()),
        concat!(
            "WEBVTT\n\n",
            "00:00:01.500 --> 00:00:02.500\nAbrir\n\n",
            "00:00:01.500 --> 00:00:01.900\nDois\n\n"
        )
    );
    req["sceneIds"] = json!(["s", "t"]);
    invalid(&mut db, "subtitles", req.clone());
    req["project"]["scenes"][1]["blocks"][2]["meta"] =
        json!({"translations":{"pt-BR":{"text":" \t\r\n","status":"final"}}});
    invalid(&mut db, "subtitles", req);
}

#[test]
fn literal_caption_payload_cannot_inject_another_cue_and_large_clocks_do_not_wrap() {
    let mut db = Store::open(":memory:").unwrap();
    let mut doc = project();
    doc["scenes"][0]["blocks"] = json!([
        {"id":"pause","kind":"action","text":"","speaker":"","timing":{"durationMs":3_600_000,"gapMs":3_600_000}},
        {"id":"line","kind":"dialogue","text":" A <b> &\r\n\n  \n00:00:03.000 --> 00:00:04.000\r東京\u{0}字","speaker":"","timing":{"durationMs":100}}
    ]);
    doc["scenes"][0]["omitted"] = json!(true);
    doc["scenes"][0]["productionNumber"] = json!("02");
    let vtt = call(&mut db, "subtitles", export(&doc, json!(["s"]), "vtt"));
    assert_eq!(
        vtt,
        "WEBVTT\n\n02:00:00.000 --> 02:00:00.100\nA &lt;b&gt; &amp;\n00:00:03.000 --&gt; 00:00:04.000\n東京 字\n\n"
    );
    let long = call(
        &mut db,
        "subtitles",
        export(&doc, json!(vec!["s"; 600]), "vtt"),
    );
    assert!(long.as_str().unwrap().ends_with("1200:00:59.900 --> 1200:01:00.000\nA &lt;b&gt; &amp;\n00:00:03.000 --&gt; 00:00:04.000\n東京 字\n\n"));
}

#[test]
fn validation_requires_integer_bounds_and_real_audio_references() {
    let mut db = Store::open(":memory:").unwrap();
    let mut doc = project();
    let file = audio(&mut db, "clip", 1);
    let mut image = file.clone();
    image["mime"] = json!("image/jpeg");
    image["id"] = json!("image");
    doc["assets"] = json!([file, image]);
    for timing in [
        json!({"durationMs":99}),
        json!({"durationMs":3_600_001}),
        json!({"durationMs":100.5}),
        json!({"gapMs":-3_600_001}),
        json!({"gapMs":3_600_001}),
        json!({"gapMs":"500"}),
        json!({"audioId":""}),
        json!({"audioId":"absent"}),
        json!({"audioId":"image"}),
        json!({"offsetMs":0}),
        json!({"audioId":"clip","offsetMs":-1}),
        json!({"audioId":"clip","offsetMs":3_600_001}),
        json!({"duration":1}),
    ] {
        doc["scenes"][0]["blocks"][0]["timing"] = timing;
        invalid(&mut db, "validate", json!({"project":doc}));
        invalid(&mut db, "sceneTiming", json!({"project":doc,"sceneId":"t"}));
        invalid(&mut db, "subtitles", export(&doc, json!(["t"]), "vtt"));
    }
    doc["assets"] = json!([file]);
    doc["scenes"][0]["blocks"][0]["timing"] =
        json!({"gapMs":-3_600_000,"durationMs":100,"audioId":"clip","offsetMs":3_600_000});
    let saved = save(&mut db, &doc);
    assert_eq!(preview(&mut db, &saved, "s", "")["cues"][0]["endMs"], 100);
}

#[test]
fn timing_changes_are_indexed_and_text_restore_preserves_the_current_clip() {
    let mut db = Store::open(":memory:").unwrap();
    let mut doc = project();
    doc["assets"] = json!([audio(&mut db, "clip", 1)]);
    let first = save(&mut db, &doc);
    let mut next = first.clone();
    let timing = json!({"durationMs":4400,"gapMs":130,"audioId":"clip","offsetMs":60});
    next["scenes"][0]["blocks"][1]["timing"] = timing.clone();
    next = save(&mut db, &next);
    let history = call(
        &mut db,
        "lineHistory",
        json!({"id":"p","revision":2,"lineId":"a1"}),
    );
    assert_eq!(history["entries"][0]["changes"], json!(["production"]));
    assert_eq!(history["entries"][0]["line"]["timing"], timing);
    assert_eq!(
        history["entries"][1]["line"]["timing"],
        first["scenes"][0]["blocks"][1]["timing"]
    );
    assert_eq!(call(&mut db, "get", json!({"id":"p","revision":1})), first);
    next["scenes"][0]["blocks"][1]["text"] = json!("Rewritten");
    save(&mut db, &next);
    let restored = call(
        &mut db,
        "restoreText",
        json!({"id":"p","lineId":"a1","revision":3,"fromRevision":1}),
    );
    assert_eq!(restored["scenes"][0]["blocks"][1]["timing"], timing);
    assert_eq!(restored["scenes"][0]["blocks"][1]["text"], "Open <door>");
    let text = call(
        &mut db,
        "export",
        json!({"project":restored,"format":"json"}),
    );
    let imported = call(
        &mut db,
        "import",
        json!({"text":text,"format":"json","title":""}),
    );
    assert_eq!(imported["scenes"], restored["scenes"]);
    let mut edited = restored;
    edited["scenes"][0]["blocks"][1]["kind"] = json!("action");
    edited["scenes"][0]["blocks"][1]["speaker"] = json!("");
    let changed = save(&mut db, &edited);
    assert_eq!(changed["scenes"][0]["blocks"][1]["timing"], timing);
    let previous = call(
        &mut db,
        "restore",
        json!({"id":"p","revision":5,"fromRevision":1}),
    );
    assert_eq!(previous["scenes"], first["scenes"]);
}

#[test]
fn rejected_requests_are_bounded_and_do_not_create_empty_downloads() {
    let mut db = Store::open(":memory:").unwrap();
    let mut doc = project();
    for ids in [
        json!([]),
        json!(["unknown"]),
        json!(["empty"]),
        json!(vec!["s"; 10_001]),
    ] {
        invalid(&mut db, "subtitles", export(&doc, ids, "vtt"));
    }
    invalid(
        &mut db,
        "sceneTiming",
        json!({"project":doc,"sceneId":"missing"}),
    );
    invalid(
        &mut db,
        "sceneTiming",
        json!({"project":doc,"sceneId":"s","locale":"invalid__"}),
    );
    invalid(&mut db, "subtitles", export(&doc, json!(["s"]), "csv"));
    let mut req = export(&doc, json!(["s"]), "vtt");
    req["locale"] = json!("not a tag");
    invalid(&mut db, "subtitles", req);
    doc["scenes"][0]["blocks"] = Value::Array((0..11).map(|i|
        json!({"id":format!("x{i}"),"kind":"action","speaker":"","text":"","timing":{"durationMs":100}})
    ).collect());
    let err = db
        .call("subtitles", export(&doc, json!(vec!["s"; 10_000]), "vtt"))
        .unwrap_err();
    assert!(err.to_string().contains("100,000"));
    doc["scenes"][0]["blocks"] =
        json!([{"id":"long","kind":"dialogue","text":"&".repeat(4_000),"speaker":""}]);
    let err = db
        .call("subtitles", export(&doc, json!(vec!["s"; 1_000]), "vtt"))
        .unwrap_err();
    assert!(err.to_string().contains("16 MiB"));
}

fn rehearsal(script: &Value, scenes: Value) -> Value {
    json!({"project":script,"sceneIds":scenes,"locale":"pt-br","headings":false,
        "action":false,"directions":false,"transitions":false})
}

#[test]
fn table_read_retains_visits_and_source_clocks_without_duplicating_text() {
    let mut db = Store::open(":memory:").unwrap();
    let mut script = project();
    script["scenes"][2]["productionNumber"] = json!("2A");
    script["scenes"][2]["omitted"] = json!(true);
    script["scenes"][2]["blocks"] =
        json!([{"id":"out","speaker":"a","kind":"dialogue","text":"Never say this."}]);
    let p = call(
        &mut db,
        "tableRead",
        rehearsal(&script, json!(["t", "empty", "s", "t"])),
    );
    assert_eq!(
        p["visits"],
        json!([
            {"index":0,"page":0,"first":0},{"index":2,"page":1,"first":1},{"index":3,"page":0,"first":3}
        ])
    );
    assert_eq!(
        p["pages"][0]["cues"][0],
        json!({"block":2,"text":"Again!","ms":1000,"missing":true})
    );
    assert_eq!(
        p["pages"][1]["cues"],
        json!([
            {"block":1,"text":"Abrir","ms":1000,"missing":false},
            {"block":2,"text":"Dois","ms":400,"missing":false}
        ])
    );
    assert_eq!(p["pages"].as_array().unwrap().len(), 2);
    assert_eq!(p["total"], 4);
    assert_eq!(p["durationMs"], 3400);
    assert_eq!(p["missing"], 2);
    for private in [
        "Unspoken",
        "Secret direction",
        "Private",
        "Never say this.",
        "Stage business",
    ] {
        assert!(!p.to_string().contains(private));
    }
}

#[test]
fn table_read_narration_preserves_indices_and_handles_an_empty_selection() {
    let mut db = Store::open(":memory:").unwrap();
    let mut script = project();
    script["scenes"][1]["heading"] = json!("INT. STATION");
    let mut req = rehearsal(&script, json!(["empty", "t", "s"]));
    req["locale"] = json!("");
    let plan = call(&mut db, "tableRead", req.clone());
    assert_eq!(plan["visits"][0]["index"], 1);
    assert_eq!(plan["pages"][2]["cues"][0]["text"], "Open <door>");
    assert_eq!(plan["missing"], 0);
    for key in ["headings", "action", "directions", "transitions"] {
        req[key] = json!(true);
    }
    let plan = call(&mut db, "tableRead", req);
    let text: Vec<_> = plan["pages"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|p| p["cues"].as_array().unwrap())
        .map(|b| b["text"].as_str().unwrap())
        .collect();
    assert_eq!(
        text,
        [
            "Empty",
            "INT. STATION",
            "(quietly)",
            "CUT TO:",
            "Again!",
            "Departure",
            "Stage business",
            "Open <door>",
            "Two"
        ]
    );
    assert_eq!(plan["pages"][1]["cues"][0]["block"], Value::Null);
    assert_eq!(
        call(&mut db, "tableRead", rehearsal(&script, json!(["empty"])))["total"],
        0
    );
    for ids in [json!([]), json!(["s", "gone"]), json!(vec!["s"; 10001])] {
        invalid(&mut db, "tableRead", rehearsal(&script, ids));
    }
    let mut req = rehearsal(&script, json!(["s"]));
    req["locale"] = json!("not a language");
    invalid(&mut db, "tableRead", req);
}

#[test]
fn only_project_editors_can_prepare_timing_subtitles_and_table_reads() {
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
    let script = project();
    let requests = [
        (
            "scriptTiming",
            json!({"id":"p","revision":1,"position":0,"sceneId":"s"}),
        ),
        (
            "scriptTiming",
            json!({"id":"p","revision":1,"position":0,"sceneId":"s","dubLocale":"fr"}),
        ),
        ("sceneTiming", json!({"project":script,"sceneId":"s"})),
        (
            "sceneTiming",
            json!({"project":script,"sceneId":"s","dubLocale":"fr"}),
        ),
        ("subtitles", export(&script, json!(["t"]), "srt")),
        ("tableRead", rehearsal(&script, json!(["t"]))),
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
    for (action, req) in &requests {
        assert_eq!(
            db.managed_call(&users[1], &users, action, req.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.managed_call(&users[0], &users, "save", json!({"project":script}))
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

fn merge(db: &mut Store, local: &Value, id: Option<&str>, side: &str) -> Value {
    let mut args = json!({"project":local,"latestRevision":2});
    let preview = call(db, "mergePreview", args.clone());
    assert!(preview["problem"].is_null(), "{preview}");
    let conflicts = preview["conflicts"].as_array().unwrap();
    if let Some(id) = id {
        assert_eq!(conflicts.len(), 1, "{conflicts:?}");
        assert_eq!(conflicts[0]["id"], id);
        assert_eq!(conflicts[0]["editable"], false);
        args["resolutions"] = json!([{"id":id,"side":side}]);
        let chosen = call(db, "mergePreview", args.clone());
        assert!(chosen["problem"].is_null(), "{chosen}");
    } else {
        assert!(conflicts.is_empty(), "{conflicts:?}");
    }
    call(db, "mergeApply", args)
}

#[test]
fn independent_gap_duration_and_dialogue_changes_merge_while_same_field_conflicts() {
    for conflict in [true, false] {
        let mut db = Store::open(":memory:").unwrap();
        let mut local = save(&mut db, &project());
        let mut latest = local.clone();
        local["scenes"][0]["blocks"][1]["timing"]["durationMs"] = json!(850);
        latest["scenes"][0]["blocks"][1]["timing"]["gapMs"] = json!(450);
        latest["scenes"][0]["blocks"][1]["text"] = json!("Let us in.");
        if conflict {
            latest["scenes"][0]["blocks"][1]["timing"]["durationMs"] = json!(3500);
        }
        save(&mut db, &latest);
        let merged = merge(
            &mut db,
            &local,
            conflict.then_some("value/scenes/s/blocks/a1/timing/durationMs"),
            "local",
        );
        let block = &merged["scenes"][0]["blocks"][1];
        assert_eq!(block["text"], "Let us in.");
        assert_eq!(block["timing"], json!({"durationMs":850,"gapMs":450}));
    }
}

#[test]
fn clearing_timing_merges_with_an_independent_audio_attachment() {
    let mut db = Store::open(":memory:").unwrap();
    let mut doc = project();
    doc["assets"] = json!([audio(&mut db, "clip", 1)]);
    let mut local = save(&mut db, &doc);
    let mut latest = local.clone();
    local["scenes"][0]["blocks"][1]
        .as_object_mut()
        .unwrap()
        .remove("timing");
    latest["scenes"][0]["blocks"][1]["timing"]["audioId"] = json!("clip");
    save(&mut db, &latest);
    let merged = merge(&mut db, &local, None, "");
    assert_eq!(
        merged["scenes"][0]["blocks"][1]["timing"],
        json!({"audioId":"clip"})
    );
}

#[test]
fn changing_clip_and_trimming_old_audio_require_one_coherent_choice() {
    for side in ["local", "latest"] {
        let mut db = Store::open(":memory:").unwrap();
        let mut doc = project();
        doc["assets"] = json!([audio(&mut db, "clip", 1), audio(&mut db, "new", 2)]);
        doc["scenes"][0]["blocks"][1]["timing"] = json!({"audioId":"clip","offsetMs":500});
        let mut local = save(&mut db, &doc);
        let mut latest = local.clone();
        local["scenes"][0]["blocks"][1]["timing"] = json!({"audioId":"new","gapMs":50});
        latest["scenes"][0]["blocks"][1]["timing"] =
            json!({"audioId":"clip","offsetMs":675,"durationMs":900});
        save(&mut db, &latest);
        let merged = merge(
            &mut db,
            &local,
            Some("value/scenes/s/blocks/a1/timing/audioId"),
            side,
        );
        let t = &merged["scenes"][0]["blocks"][1]["timing"];
        assert_eq!(t["durationMs"], 900);
        assert_eq!(t["gapMs"], 50);
        if side == "local" {
            assert_eq!(t["audioId"], "new");
            assert!(t.get("offsetMs").is_none());
        } else {
            assert_eq!(t["audioId"], "clip");
            assert_eq!(t["offsetMs"], 675);
        }
    }
}

#[test]
fn removing_or_replacing_audio_conflicts_with_new_clip_use_without_losing_other_edits() {
    for replace in [true, false] {
        for side in ["local", "latest"] {
            let mut db = Store::open(":memory:").unwrap();
            let mut doc = project();
            let old = audio(&mut db, "clip", 1);
            doc["assets"] = json!([old]);
            let mut local = save(&mut db, &doc);
            let mut latest = local.clone();
            local["assets"] = if replace {
                json!([audio(&mut db, "clip", 2)])
            } else {
                json!([])
            };
            local["scenes"][0]["blocks"][1]["timing"]["gapMs"] = json!(500);
            latest["scenes"][0]["blocks"][1]["timing"]["audioId"] = json!("clip");
            latest["scenes"][0]["blocks"][1]["timing"]["offsetMs"] = json!(610);
            latest["scenes"][0]["blocks"][1]["text"] = json!("New words");
            save(&mut db, &latest);
            let conflict = if replace {
                "dependency/assets/clip/$file"
            } else {
                "dependency/assets/clip/$references"
            };
            let result = merge(&mut db, &local, Some(conflict), side);
            let line = &result["scenes"][0]["blocks"][1];
            assert_eq!(line["timing"]["gapMs"], 500);
            assert_eq!(line["text"], "New words");
            if side == "local" {
                assert!(line["timing"].get("audioId").is_none());
                assert!(line["timing"].get("offsetMs").is_none());
                assert_eq!(result["assets"], local["assets"]);
            } else {
                assert_eq!(line["timing"]["audioId"], "clip");
                assert_eq!(line["timing"]["offsetMs"], 610);
                assert_eq!(result["assets"], latest["assets"]);
            }
        }
    }
}

#[test]
fn timing_dubs_return_only_matching_hashes_and_spoken_count_in_full_and_paged_scenes() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let mut dub = audio(&mut db, "dub", 1);
    dub["description"] = json!("Private booth");
    p["assets"] = json!([dub, audio(&mut db, "source", 2), audio(&mut db, "other", 3)]);
    let blocks = &mut p["scenes"][0]["blocks"];
    blocks[0]["timing"]["audioId"] = json!("source");
    blocks[1]["timing"]["audioId"] = json!("source");
    let linked = json!({"voice":"recorded","audioId":"other"});
    let meta = &mut blocks[1]["meta"];
    meta["translations"]["FR"] = json!({"text":"Ouvrez","status":"final"});
    meta["translations"]["fr-CA"] = json!({"text":"Ouvre","status":"final"});
    meta["translations"]["it"] = json!({"text":"  ","status":"final"});
    meta["translations"]["de"] = json!({"text":"Öffnen","status":"final"});
    meta["translations"]["es"] = json!({"text":"Abrir","status":"final"});
    meta["voiceTracks"] = json!({
        "fr":{"voice":"recorded","audioId":"dub"},
        "fr-ca":linked,"pt-br":linked,"pt":linked,"it":linked,
        "de":{"voice":"recorded"},"es":{"audioId":"other"}
    });
    blocks[2]["meta"]["translations"]["fr"] = json!({"text":"Deux","status":"final"});
    blocks[2]["meta"]["voiceTracks"] = json!({"fr":{"voice":"pickup","audioId":"other"}});
    blocks[3]["meta"]["voiceTracks"] = json!({"pt-br":linked});
    p["scenes"][1]["blocks"][2]["meta"] = json!({
        "translations":{"fr":{"text":"Encore","status":"final"}},"voiceTracks":{"fr":linked}
    });
    let saved = save(&mut db, &p);
    call(&mut db, "expandScript", json!({"id":"p","revision":1}));
    for (locale, dubs) in [
        ("Fr", json!({"a1":dub["hash"]})),
        ("FR-ca", json!({"a1":p["assets"][2]["hash"]})),
        ("fr-FR", json!({})),
        ("pt-BR", json!({})),
        ("pt", json!({})),
        ("it", json!({})),
        ("de", json!({})),
        ("es", json!({})),
    ] {
        let expected = json!({"spoken":2,"dubs":dubs});
        let full = json!({"project":saved,"sceneId":"s","dubLocale":locale});
        let paged = json!({"id":"p","revision":2,"position":0,"sceneId":"s","dubLocale":locale});
        assert_eq!(call(&mut db, "sceneTiming", full), expected, "{locale}");
        assert_eq!(call(&mut db, "scriptTiming", paged), expected, "{locale}");
    }
    let restored = call(&mut db, "compactScript", json!({"id":"p","revision":2}));
    assert_eq!(restored["scenes"], saved["scenes"]);
}

#[test]
fn timing_dubs_reject_ambiguous_requests_and_stale_or_omitted_scenes() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][1]["productionNumber"] = json!("2");
    p["scenes"][1]["omitted"] = json!(true);
    let saved = save(&mut db, &p);
    call(&mut db, "expandScript", json!({"id":"p","revision":1}));
    let full = json!({"project":saved,"sceneId":"s","dubLocale":"fr"});
    let mut paged = json!({"id":"p","revision":2,"position":0,"sceneId":"s","dubLocale":"fr"});
    for locale in ["", "fr_CA", "fr-"] {
        for (action, mut req) in [
            ("sceneTiming", full.clone()),
            ("scriptTiming", paged.clone()),
        ] {
            req["dubLocale"] = json!(locale);
            invalid(&mut db, action, req);
        }
    }
    for locale in ["", "pt-BR"] {
        let mut mixed = full.clone();
        mixed["locale"] = json!(locale);
        invalid(&mut db, "sceneTiming", mixed);
    }
    for flag in ["navigation", "storyboard"] {
        let mut mixed = paged.clone();
        mixed[flag] = json!(true);
        invalid(&mut db, "scriptTiming", mixed);
    }
    paged["revision"] = json!(1);
    assert_eq!(
        db.call("scriptTiming", paged.clone()).unwrap_err().code(),
        "conflict"
    );
    paged["revision"] = json!(2);
    paged["position"] = json!(1);
    assert_eq!(
        db.call("scriptTiming", paged.clone()).unwrap_err().code(),
        "not_found"
    );
    paged["sceneId"] = json!("t");
    invalid(&mut db, "scriptTiming", paged);
    let mut omitted = full;
    omitted["sceneId"] = json!("t");
    invalid(&mut db, "sceneTiming", omitted);
}

#[test]
fn scene_timing_reads_only_used_media_and_saves_only_timing() {
    let mut db = Store::open(":memory:").unwrap();
    let mut doc = project();
    doc["assets"] = json!([audio(&mut db, "signal", 1), audio(&mut db, "unused", 2)]);
    doc["scenes"][0]["blocks"][1]["timing"]["audioId"] = json!("signal");
    let original = save(&mut db, &doc);
    let at = json!({"id":"p","revision":1,"position":0,"sceneId":"s"});
    let scoped = call(&mut db, "scriptTiming", at.clone());
    assert_eq!(scoped["id"], "p");
    assert_eq!(scoped["scenes"].as_array().unwrap().len(), 1);
    assert_eq!(scoped["assets"].as_array().unwrap().len(), 1);
    assert_eq!(scoped["assets"][0]["id"], "signal");
    for absent in ["Secret direction", "Private", "Arrival", "unused"] {
        assert!(!scoped.to_string().contains(absent));
    }
    for locale in ["", "pt-BR"] {
        let clock = |project: &Value| json!({"project":project,"sceneId":"s","locale":locale});
        let full = call(&mut db, "sceneTiming", clock(&original));
        assert_eq!(full, call(&mut db, "sceneTiming", clock(&scoped)));
    }
    let mut change = at.clone();
    change["changes"] = json!([{"lineId":"a1","timing":null},
        {"lineId":"action","timing":{"durationMs":1750,"audioId":"signal","offsetMs":225}}]);
    for extra in [
        json!({"lineId":"a1","timing":null}),
        json!({"lineId":"b1","timing":{"durationMs":99}}),
        json!({"lineId":"b1","timing":{"audioId":"unknown"}}),
        json!({"lineId":"b1","text":"altered","timing":null}),
        json!({"lineId":"b1"}),
        json!({"lineId":"b1","timing":{}}),
    ] {
        let mut bad = change.clone();
        bad["changes"].as_array_mut().unwrap().push(extra);
        invalid(&mut db, "saveScriptTiming", bad);
    }
    let mut wrong = change.clone();
    wrong["changes"][0]["lineId"] = json!("c1");
    assert_eq!(
        db.call("saveScriptTiming", wrong).unwrap_err().code(),
        "not_found"
    );
    assert_eq!(call(&mut db, "get", json!({"id":"p"})), original);
    let result = call(&mut db, "saveScriptTiming", change.clone());
    assert_eq!(result["revision"], 2);
    let mut expected = original["scenes"].clone();
    expected[0]["blocks"][1]
        .as_object_mut()
        .unwrap()
        .remove("timing");
    expected[0]["blocks"][0]["timing"] = change["changes"][1]["timing"].clone();
    assert_eq!(result["scene"], expected[0]);
    assert_eq!(call(&mut db, "get", json!({"id":"p"}))["scenes"], expected);
    assert_eq!(db.call("scriptTiming", at).unwrap_err().code(), "conflict");
    assert_eq!(
        db.call("saveScriptTiming", change).unwrap_err().code(),
        "conflict"
    );
}

#[test]
fn timing_navigation_skips_omissions_and_empty_pages_in_both_directions() {
    for action in ["save", "createPagedScript"] {
        let mut db = Store::open(":memory:").unwrap();
        let mut doc = project();
        let mut scenes = vec![doc["scenes"][0].clone()];
        for i in 1..82 {
            let mut item = doc["scenes"][2].clone();
            item["id"] = json!(format!("gap{i}"));
            if i % 2 == 1 {
                item["omitted"] = json!(true);
                item["productionNumber"] = json!(i.to_string());
                item["blocks"] = json!([{"id":format!("hidden{i}"),"kind":"action","speaker":"","text":"Do not show this."}]);
            }
            scenes.push(item);
        }
        scenes.push(doc["scenes"][1].clone());
        scenes.push(json!({"id":"last","title":"Landing","heading":"","synopsis":"","notes":"",
            "status":"draft","blocks":[{"id":"end","kind":"action","speaker":"","text":"Fade out."}],"choices":[]}));
        doc["scenes"] = json!(scenes);
        let receipt = call(&mut db, action, json!({"project":doc}));
        let source = |position: usize, scene: &str| json!({"id":receipt["id"], "revision":1, "position":position, "sceneId":scene, "navigation":true});
        let first = call(&mut db, "scriptTiming", source(0, "s"));
        assert!(first["previous"].is_null());
        assert_eq!(
            first["next"],
            json!({"id":"t","title":"Arrival","position":82})
        );
        assert_eq!(first["project"]["scenes"].as_array().unwrap().len(), 1);
        for absent in [
            "Again!",
            "Do not show this.",
            "Fade out.",
            "Secret direction",
        ] {
            assert!(!first.to_string().contains(absent));
        }
        let middle = call(&mut db, "scriptTiming", source(82, "t"));
        assert_eq!(middle["previous"]["id"], "s");
        assert_eq!(middle["next"]["position"], 83);
        let last = call(&mut db, "scriptTiming", source(83, "last"));
        assert_eq!(last["previous"], first["next"]);
        assert!(last["next"].is_null());
        invalid(&mut db, "scriptTiming", source(1, "gap1"));
        assert_eq!(
            db.call("scriptTiming", source(82, "last"))
                .unwrap_err()
                .code(),
            "not_found"
        );
        let mut outdated = source(0, "s");
        outdated["revision"] = json!(2);
        assert_eq!(
            db.call("scriptTiming", outdated).unwrap_err().code(),
            "conflict"
        );
    }
}

fn still(db: &mut Store, id: &str, byte: u8) -> Value {
    let mut image = b"\x89PNG\r\n\x1a\n0000IHDR".to_vec();
    image.push(byte);
    let mut file = call(
        db,
        "putAsset",
        json!({"mime":"image/png","base64":STANDARD.encode(image)}),
    );
    file["id"] = json!(id);
    file["name"] = json!("Frame.png");
    file["description"] = json!("");
    file
}

#[test]
fn paged_board_reads_only_linked_art_and_saves_shots_and_audio_atomically() {
    let mut db = Store::open(":memory:").unwrap();
    let mut doc = project();
    doc["characters"].as_array_mut().unwrap().extend([
        json!({"id":"extra","name":"Guard","color":"#333333","description":"Confidential"}),
        json!({"id":"remote","name":"Unseen","color":"#111111","description":""}),
    ]);
    let picture = still(&mut db, "art", 1);
    let upload = still(&mut db, "upload", 2);
    let clip = audio(&mut db, "clip", 1);
    doc["assets"] = json!([clip, picture, still(&mut db, "unused", 3)]);
    let cut = json!({"id":"cut1","title":"Gate","framing":"","movement":"","lens":"","setup":"",
        "minutes":2,"notes":"Overhead","castIds":["extra"],"panels":[
        {"id":"frame","action":"Guard turns","durationMs":1250,"imageId":"art","lineId":"a1"}]});
    doc["scenes"][0]["shots"] = json!([cut]);
    doc["scenes"][2]["shots"] = json!([cut]);
    call(&mut db, "createPagedScript", json!({"project":doc}));
    let at = json!({"id":"p","revision":1,"position":0,"sceneId":"s"});
    let initial = call(&mut db, "scriptScene", at.clone());
    let plain = call(&mut db, "scriptTiming", at.clone());
    assert!(plain["scenes"][0].get("shots").is_none());
    assert!(!plain.to_string().contains("Overhead"));
    let mut read = at.clone();
    read["navigation"] = json!(true);
    read["storyboard"] = json!(true);
    let scoped = call(&mut db, "scriptTiming", read);
    let view = &scoped["project"];
    assert_eq!(view["scenes"][0]["shots"], json!([cut]));
    assert_eq!(view["assets"], json!([picture]));
    assert_eq!(view["characters"][1]["name"], "Guard");
    for absent in [
        "Confidential",
        "Unseen",
        "Private",
        "Secret direction",
        "unused",
        "Arrival",
    ] {
        assert!(!view.to_string().contains(absent));
    }
    let list = call(
        &mut db,
        "scriptCharacters",
        json!({"id":"p","revision":1,
        "view":{"kind":"files","imagesOnly":true}}),
    );
    assert_eq!(list["matches"], 2);
    let nav = call(
        &mut db,
        "scriptTiming",
        json!({"id":"p","revision":1,"position":1,"sceneId":"t","navigation":true,"storyboard":true}),
    );
    assert!(nav["next"].is_null());
    assert_eq!(nav["nextBoard"]["id"], "empty");

    let mut updated = cut.clone();
    updated["panels"][0]["imageId"] = json!("upload");
    let mut edit = at.clone();
    edit["changes"] = json!([{"lineId":"a1","timing":{"durationMs":2250,"audioId":"clip"}}]);
    edit["storyboard"] = json!({"shots":[updated],"images":[upload]});
    for invalid_board in [
        json!({"shots":[updated],"images":[picture]}),
        json!({"shots":[cut],"images":[upload]}),
        json!({"shots":[cut],"order":["cut1","cut1"]}),
        json!({"shots":[cut,cut]}),
        json!({"shots":[],"order":["unknown"]}),
        json!({"shots":[cut],"order":[]}),
        json!({"shots":[{"id":"cut1","text":"overwrite"}]}),
    ] {
        let mut bad = edit.clone();
        bad["storyboard"] = invalid_board;
        invalid(&mut db, "saveScriptTiming", bad);
    }
    for (field, value) in [("imageId", json!("clip")), ("durationMs", json!(0))] {
        let mut bad = edit.clone();
        bad["storyboard"]["shots"][0]["panels"][0][field] = value;
        bad["storyboard"]["images"] = json!([]);
        invalid(&mut db, "saveScriptTiming", bad);
    }
    assert_eq!(call(&mut db, "scriptScene", at.clone()), initial);
    let result = call(&mut db, "saveScriptTiming", edit.clone());
    let mut expected = initial["scene"].clone();
    expected["shots"] = json!([updated]);
    expected["blocks"][1]["timing"] = edit["changes"][0]["timing"].clone();
    assert_eq!(result["revision"], 2);
    assert_eq!(result["scene"], expected);
    drop(result);
    edit["reconcile"] = json!(true);
    assert_eq!(
        db.call("saveScriptTiming", edit).unwrap_err().code(),
        "conflict"
    );
    let saved = call(
        &mut db,
        "scriptTiming",
        json!({"id":"p","revision":2,"sceneId":"s","position":0,"storyboard":true}),
    );
    assert_eq!(saved["assets"], json!([clip, upload]));
    let silent = call(
        &mut db,
        "saveScriptTiming",
        json!({"id":"p","revision":2,"sceneId":"empty","position":2,
        "changes":[],"storyboard":{"shots":[],"order":[]}}),
    );
    assert_eq!(silent["revision"], 3);
    assert!(silent["scene"].get("shots").is_none());
    let copy = call(
        &mut db,
        "scriptScene",
        json!({"id":"p","revision":3,"sceneId":"s","position":0}),
    );
    assert_eq!(copy["scene"], expected);
}

#[test]
fn paged_subtitles_match_full_clocks_and_ignore_omitted_time_across_pages() {
    let mut db = Store::open(":memory:").unwrap();
    let mut doc = project();
    for i in 1..=42 {
        let mut scene = doc["scenes"][2].clone();
        scene["id"] = json!(format!("gap{i}"));
        scene["productionNumber"] = json!(format!("{i}A"));
        scene["omitted"] = json!(true);
        scene["blocks"] = json!([{"id":format!("hidden{i}"),"kind":"dialogue","text":"Never print","speaker":"a"}]);
        doc["scenes"].as_array_mut().unwrap().insert(i, scene);
    }
    call(&mut db, "createPagedScript", json!({"project":doc}));
    let mut req = json!({"id":"p","revision":1,"scope":{"kind":"path","sceneIds":["s","gap8","t","empty","s"]}});
    let info = call(&mut db, "scriptSubtitles", req.clone());
    assert_eq!(
        info,
        json!({"scenes":4,"spoken":5,"estimated":0,"languages":[{"tag":"pt-BR","translated":4,"unapproved":4}]})
    );
    for format in ["vtt", "srt"] {
        for speakers in [false, true] {
            req["output"] = json!({"format":format,"speakers":speakers});
            let mut reference = export(&doc, json!(["s", "t", "empty", "s"]), format);
            reference["speakers"] = json!(speakers);
            assert_eq!(
                call(&mut db, "scriptSubtitles", req.clone())["text"],
                call(&mut db, "subtitles", reference)
            );
        }
    }
    req["output"]["locale"] = json!("pt-br");
    invalid(&mut db, "scriptSubtitles", req.clone());
    req["scope"] = json!({"kind":"range","from":"s","to":"gap42"});
    let mut reference = export(&doc, json!(["s"]), "srt");
    reference["speakers"] = json!(true);
    reference["locale"] = json!("PT-BR");
    assert_eq!(
        call(&mut db, "scriptSubtitles", req.clone())["text"],
        call(&mut db, "subtitles", reference)
    );
    req["scope"] = json!({"kind":"all"});
    req["output"] = json!({"format":"vtt","speakers":false});
    assert_eq!(
        call(&mut db, "scriptSubtitles", req.clone())["text"],
        call(&mut db, "subtitles", export(&doc, json!(["s", "t"]), "vtt"))
    );
    for bad in [
        json!({"kind":"path","sceneIds":[]}),
        json!({"kind":"path","sceneIds":["s","absent"]}),
        json!({"kind":"range","from":"t","to":"s"}),
        json!({"kind":"path","sceneIds":["gap1","empty"]}),
        json!({"kind":"path","sceneIds":vec!["s";100_002]}),
    ] {
        req["scope"] = bad;
        invalid(&mut db, "scriptSubtitles", req.clone());
    }
    req["scope"] = json!({"kind":"all"});
    call(
        &mut db,
        "saveScriptTiming",
        json!({"id":"p","revision":1,"position":0,"sceneId":"s","changes":[{"lineId":"a1","timing":{"durationMs":543}}]}),
    );
    assert_eq!(
        db.call("scriptSubtitles", req.clone()).unwrap_err().code(),
        "conflict"
    );
    req["output"] = Value::Null;
    assert_eq!(
        db.call("scriptSubtitles", req).unwrap_err().code(),
        "conflict"
    );
}

#[test]
fn subtitle_limits_account_for_every_visit_even_when_the_clock_is_reused() {
    let mut db = Store::open(":memory:").unwrap();
    let mut doc = project();
    for i in 0..16 {
        doc["scenes"][0]["blocks"]
            .as_array_mut()
            .unwrap()
            .push(json!({
                "id":format!("stage{i}"),"speaker":"","kind":"action","text":"Stop."
            }));
    }
    call(&mut db, "createPagedScript", json!({"project":doc}));
    let mut req =
        json!({"id":"p","revision":1,"scope":{"kind":"path","sceneIds":vec!["s";20_000]}});
    let info = call(&mut db, "scriptSubtitles", req.clone());
    assert_eq!(info["spoken"], 40_000);
    assert_eq!(info["estimated"], 320_000);
    req["output"] = json!({"format":"vtt","speakers":false});
    let text = call(&mut db, "scriptSubtitles", req.clone());
    assert_eq!(
        text["text"].as_str().unwrap().matches(" --> ").count(),
        40_000
    );
    doc["id"] = json!("over");
    doc["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"extra","speaker":"","kind":"action","text":"One more."}));
    call(&mut db, "createPagedScript", json!({"project":doc}));
    req["id"] = json!("over");
    invalid(&mut db, "scriptSubtitles", req.clone());
    req["output"] = Value::Null;
    invalid(&mut db, "scriptSubtitles", req);
}

#[test]
fn saved_subtitles_require_editor_access_on_both_requests() {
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
    db.enable_project_access().unwrap();
    db.managed_call(
        &users[0],
        &users,
        "createPagedScript",
        json!({"project":project()}),
    )
    .unwrap();
    let req = json!({"id":"p","revision":1,"scope":{"kind":"all"}});
    assert_eq!(
        db.managed_call(&users[1], &users, "scriptSubtitles", req.clone())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    for (version, access) in [(1, "editor"), (2, "reviewer")] {
        db.managed_call(&users[0],&users,"updateProjectAccess",json!({
            "id":"p","version":version,"owner":"admin","members":[{"username":"writer","access":access}]
        })).unwrap();
        for output in [Value::Null, json!({"format":"srt","speakers":true})] {
            let mut payload = req.clone();
            payload["output"] = output;
            let response = db.managed_call(&users[1], &users, "scriptSubtitles", payload);
            if access == "editor" {
                response.unwrap();
            } else {
                assert_eq!(response.unwrap_err().code(), "forbidden");
            }
        }
    }
}

#[test]
fn subtitle_pages_resume_within_a_scene_and_never_mix_revisions() {
    let mut db = Store::open(":memory:").unwrap();
    let mut doc = project();
    doc["scenes"][0]["blocks"][1]["text"] = json!("x".repeat(3000));
    doc["scenes"][0]["blocks"][2]["text"] = json!("&".repeat(9000));
    call(&mut db, "createPagedScript", json!({"project":doc}));
    let visits = vec!["s"; 220];
    for format in ["vtt", "srt"] {
        let mut reference = export(&doc, json!(visits), format);
        reference["speakers"] = json!(true);
        let expected = call(&mut db, "subtitles", reference);
        let mut req = json!({"id":"p","revision":1,"scope":{"kind":"path","sceneIds":visits},
            "output":{"format":format,"speakers":true}});
        let mut parts = 0;
        let mut output = String::new();
        let mut within = false;
        loop {
            let part = call(&mut db, "scriptSubtitles", req.clone());
            let text = part["text"].as_str().unwrap();
            assert!(text.len() <= 4 * 1024 * 1024 && !text.is_empty());
            output.push_str(text);
            parts += 1;
            if part["next"].is_null() {
                break;
            }
            assert!(parts < 6);
            assert_eq!(part["next"]["bytes"], output.len());
            within |= part["next"]["line"] == 1;
            req["cursor"] = part["next"].clone();
        }
        assert!(within && parts >= 3);
        assert!(expected.as_str() == Some(&output));
        for key in ["visit", "line", "offsetMs", "index", "bytes"] {
            let mut bad = req.clone();
            bad["cursor"][key] = json!(i64::MAX);
            invalid(&mut db, "scriptSubtitles", bad);
        }
        if format == "srt" {
            call(
                &mut db,
                "saveScriptTiming",
                json!({"id":"p","revision":1,"position":0,"sceneId":"s","changes":[{"lineId":"a1","timing":{"durationMs":504}}]}),
            );
            assert_eq!(
                db.call("scriptSubtitles", req).unwrap_err().code(),
                "conflict"
            );
        }
    }
}

fn paged_rehearsal() -> Value {
    json!({"id":"p","revision":2,"offset":0,"end":3,"options":{
        "locale":"pt-br","headings":false,"action":false,"directions":false,"transitions":false
    }})
}

#[test]
fn rehearsal_shares_only_the_recorded_track_for_the_final_words_in_both_editors() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let mut dub = audio(&mut db, "dub", 2);
    dub["description"] = json!("Private booth");
    p["assets"] = json!([audio(&mut db, "src", 1), dub, audio(&mut db, "alt", 3)]);
    let line = &mut p["scenes"][0]["blocks"][1];
    line["timing"] = json!({"audioId":"src","offsetMs":700,"durationMs":350});
    line["meta"]["translations"]["pt-BR"]["status"] = json!("final");
    line["meta"]["translations"]["pt"] = json!({"text":"Abre","status":"final"});
    line["meta"]["voiceTracks"] = json!({
        "pt-br":{"voice":"recorded","audioId":"dub"},
        "pt":{"voice":"recorded","audioId":"alt"}
    });
    let second = &mut p["scenes"][0]["blocks"][2]["meta"];
    second["translations"]["PT-br"]["status"] = json!("final");
    second["voiceTracks"] = json!({"pt-br":{"voice":"pickup","audioId":"alt"}});
    let saved = save(&mut db, &p);
    let mut req = rehearsal(&saved, json!(["s", "s"]));
    req["locale"] = json!("PT-br");
    let full = call(&mut db, "tableRead", req.clone());
    let cues = &full["pages"][0]["cues"];
    assert_eq!(
        cues[0],
        json!({"block":1, "ms":350, "text":"Abrir", "missing":false, "dubAudioId":"dub"})
    );
    assert!(cues[1].get("dubAudioId").is_none());
    assert_eq!(full["pages"].as_array().unwrap().len(), 1);
    assert_eq!(full["durationMs"], 1500);
    for locale in ["", "pt", "pt-PT"] {
        let mut other = req.clone();
        other["locale"] = json!(locale);
        if locale == "pt" {
            other["project"]["scenes"][0]["blocks"][1]["meta"]["translations"] = json!({});
        }
        let plan = call(&mut db, "tableRead", other);
        let first = &plan["pages"][0]["cues"][0];
        assert_eq!(first["missing"], !locale.is_empty());
        assert!(first.get("dubAudioId").is_none());
    }
    for (field, value) in [
        (
            "translations",
            json!({"pt-BR":{"text":"Abrir","status":"review"}}),
        ),
        (
            "translations",
            json!({"pt-BR":{"text":"  ","status":"final"}}),
        ),
        ("voiceTracks", json!({"pt-br":{"audioId":"dub"}})),
        ("voiceTracks", json!({"pt-br":{"voice":"recorded"}})),
        (
            "voiceTracks",
            json!({"pt-br":{"voice":"pickup","audioId":"dub"}}),
        ),
    ] {
        let mut inactive = req.clone();
        inactive["project"]["scenes"][0]["blocks"][1]["meta"][field] = value;
        let plan = call(&mut db, "tableRead", inactive);
        assert!(plan["pages"][0]["cues"][0].get("dubAudioId").is_none());
    }

    call(
        &mut db,
        "expandScript",
        json!({"id":"p","revision":1,"project":saved}),
    );
    let mut q = paged_rehearsal();
    let book = call(&mut db, "scriptTableRead", q.clone());
    assert_eq!(
        book["rows"][0]["cues"],
        json!([
            {"block":1,"role":"a","recorded":true,"dubbed":true},{"block":2}
        ])
    );
    assert_eq!(book["assets"], json!([]));
    assert!(!book.to_string().contains("Abrir"));
    assert!(!book.to_string().contains("dubAudioId"));
    q["sceneId"] = json!("s");
    let mut detail = call(&mut db, "scriptTableRead", q.clone());
    assert_eq!(detail["assets"].as_array().unwrap().len(), 1);
    assert_eq!(detail["assets"][0]["id"], "dub");
    assert_eq!(detail["assets"][0]["hash"], dub["hash"]);
    assert!(!detail.to_string().contains("Private"));
    assert!(!detail.to_string().contains("voiceTracks"));
    for cue in detail["cues"].as_array_mut().unwrap() {
        assert!(cue["line"].get("timing").is_none());
        cue.as_object_mut().unwrap().remove("line");
    }
    assert_eq!(detail["cues"], *cues);
    q["options"]["locale"] = json!("");
    let src = call(&mut db, "scriptTableRead", q);
    assert_eq!(src["assets"].as_array().unwrap().len(), 1);
    assert_eq!(src["assets"][0]["id"], "src");
    assert_eq!(src["cues"][0]["line"]["timing"]["offsetMs"], 700);
    assert!(!src.to_string().contains("dubAudioId"));
    let restored = call(&mut db, "compactScript", json!({"id":"p","revision":2}));
    assert_eq!(restored["scenes"], saved["scenes"]);
}

#[test]
fn paged_rehearsal_indexes_only_marks_and_resolves_current_text_and_source_audio() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let mut sound = audio(&mut db, "clip", 1);
    sound["description"] = json!("Private session");
    p["assets"] = json!([sound, audio(&mut db, "other", 2)]);
    p["scenes"][0]["blocks"][1]["timing"] =
        json!({"audioId":"clip","offsetMs":300,"durationMs":1000});
    p["characters"][0]["description"] = json!("Private biography");
    p["scenes"][2]["productionNumber"] = json!("42A");
    p["scenes"][2]["omitted"] = json!(true);
    p["scenes"][2]["blocks"] =
        json!([{"id":"omit","kind":"dialogue","text":"Never say this.","speaker":"a"}]);
    let saved = save(&mut db, &p);
    let full = call(
        &mut db,
        "tableRead",
        rehearsal(&saved, json!(["s", "t", "empty"])),
    );
    call(
        &mut db,
        "expandScript",
        json!({"id":"p","revision":1,"project":saved}),
    );
    let read = "scriptTableRead";
    let mut q = paged_rehearsal();
    let book = call(&mut db, read, q.clone());
    assert_eq!(book["next"], 3);
    assert_eq!(book["rows"].as_array().unwrap().len(), 2);
    assert_eq!(
        book["rows"][0]["cues"],
        json!([{"block":1,"role":"a","recorded":true},{"block":2}])
    );
    assert_eq!(book["languages"], json!(["pt-BR"]));
    assert_eq!(book["characters"][0]["name"], "Ari & Bo");
    assert_eq!(book["assets"], json!([]));
    for text in [
        "Abrir",
        "Open <door>",
        "Never say this.",
        "Secret direction",
        "Private",
        "Again!",
    ] {
        assert!(!book.to_string().contains(text));
    }
    for (i, id) in ["s", "t"].iter().enumerate() {
        q["sceneId"] = json!(id);
        q["offset"] = json!(i);
        let mut detail = call(&mut db, read, q.clone());
        assert_eq!(detail["assets"], json!([]));
        assert_eq!(book["rows"][i]["ms"], full["pages"][i]["ms"]);
        assert_eq!(book["rows"][i]["missing"], full["pages"][i]["missing"]);
        assert!(!detail.to_string().contains("Private"));
        assert!(!detail.to_string().contains("Secret direction"));
        for cue in detail["cues"].as_array_mut().unwrap() {
            assert!(cue["line"]["timing"].is_null());
            cue.as_object_mut().unwrap().remove("line");
        }
        assert_eq!(detail["cues"], full["pages"][i]["cues"]);
    }
    q["offset"] = json!(0);
    assert_eq!(db.call(read, q.clone()).unwrap_err().code(), "conflict");
    q["sceneId"] = json!("s");
    q["options"]["locale"] = json!("");
    let detail = call(&mut db, read, q.clone());
    assert_eq!(detail["assets"].as_array().unwrap().len(), 1);
    assert_eq!(detail["assets"][0]["hash"], sound["hash"]);
    assert_eq!(
        detail["cues"][0]["line"]["timing"],
        json!({"audioId":"clip","offsetMs":300})
    );
    assert!(!detail.to_string().contains("Private"));
    q["offset"] = json!(2);
    q["sceneId"] = json!("empty");
    assert_eq!(db.call(read, q.clone()).unwrap_err().code(), "conflict");
    q["offset"] = json!(3);
    invalid(&mut db, read, q);
    call(&mut db, "compactScript", json!({"id":"p","revision":2}));
    assert_eq!(
        db.call(read, paged_rehearsal()).unwrap_err().code(),
        "conflict"
    );
}

#[test]
fn paged_rehearsal_checks_editor_access_on_index_and_every_scene() {
    let users = [("admin", Role::Admin), ("writer", Role::Editor)].map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    db.managed_call(&users[0], &users, "save", json!({"project":project()}))
        .unwrap();
    db.managed_call(
        &users[0],
        &users,
        "expandScript",
        json!({"id":"p","revision":1}),
    )
    .unwrap();
    for (version, access) in [(1, "editor"), (2, "reviewer")] {
        db.managed_call(&users[0],&users,"updateProjectAccess",json!({
            "id":"p","version":version,"owner":"admin","members":[{"username":"writer","access":access}]
        })).unwrap();
        let mut detail = paged_rehearsal();
        detail["sceneId"] = json!("s");
        for input in [paged_rehearsal(), detail] {
            let result = db.managed_call(&users[1], &users, "scriptTableRead", input);
            if access == "editor" {
                result.unwrap();
            } else {
                assert_eq!(result.unwrap_err().code(), "forbidden");
            }
        }
    }
}

#[test]
fn timing_attempt_recovers_only_its_own_revision_and_closes_a_delayed_save() {
    for create in ["save", "createPagedScript"] {
        let mut db = Store::open(":memory:").unwrap();
        call(&mut db, create, json!({"project":project()}));
        let editor = uuid::Uuid::new_v4().to_string();
        let mut check = json!({"id":"p","sceneId":"s","position":0,"revision":1,"attempt":{"editor":editor,"number":1}});
        let mut edit = check.clone();
        edit["changes"] = json!([{"lineId":"a1","timing":{"durationMs":2134}}]);
        edit["receiptOnly"] = json!(true);
        assert_eq!(
            call(&mut db, "checkScriptSceneSave", check.clone()),
            json!({"saved":false})
        );
        assert_eq!(
            db.call("saveScriptTiming", edit.clone())
                .unwrap_err()
                .code(),
            "conflict"
        );
        check["attempt"]["number"] = json!(2);
        edit["attempt"] = check["attempt"].clone();
        let saved = call(&mut db, "saveScriptTiming", edit.clone());
        assert_eq!(saved["revision"], 2);
        assert!(saved.get("scene").is_none());
        assert_eq!(
            db.call("saveScriptTiming", edit).unwrap_err().code(),
            "conflict"
        );
        let mut other = check.clone();
        other["attempt"]["editor"] = json!(uuid::Uuid::new_v4().to_string());
        assert_eq!(
            call(&mut db, "checkScriptSceneSave", other),
            json!({"saved":false})
        );
        call(
            &mut db,
            "saveScriptTiming",
            json!({"id":"p","sceneId":"s","position":0,"revision":2,
            "changes":[{"lineId":"a1","timing":{"durationMs":3000}}]}),
        );
        let confirmed = call(&mut db, "checkScriptSceneSave", check.clone());
        assert_eq!(confirmed["saved"], true);
        let receipt = &confirmed["receipt"];
        assert_eq!(receipt["revision"], 2);
        assert_eq!(receipt["scene"]["blocks"][1]["timing"]["durationMs"], 2134);
        check["sceneId"] = json!("t");
        assert_eq!(
            db.call("checkScriptSceneSave", check).unwrap_err().code(),
            "conflict"
        );
    }
}

#[test]
fn timing_attempt_preserves_the_reconciled_base_for_undo() {
    let mut db = Store::open(":memory:").unwrap();
    call(&mut db, "createPagedScript", json!({"project":project()}));
    let check = json!({"id":"p","sceneId":"s","position":0,"revision":1,
        "attempt":{"editor":uuid::Uuid::new_v4().to_string(),"number":1}});
    call(
        &mut db,
        "saveScriptTiming",
        json!({"id":"p","sceneId":"t","position":1,"revision":1,
        "changes":[{"lineId":"c1","timing":{"durationMs":2050}}]}),
    );
    let mut edit = check.clone();
    edit["reconcile"] = json!(true);
    edit["changes"] = json!([{"lineId":"a1","timing":{"durationMs":2200}}]);
    let result = call(&mut db, "saveScriptTiming", edit);
    let receipt = &call(&mut db, "checkScriptSceneSave", check)["receipt"];
    assert_eq!(receipt["revision"], 3);
    assert_eq!(receipt["reconciledFrom"], 1);
    assert_eq!(receipt["position"], 0);
    assert_eq!(receipt["scene"], result["scene"]);
    call(
        &mut db,
        "restoreScriptRevision",
        json!({"id":"p","revision":3,"fromRevision":2}),
    );
    let restored = call(&mut db, "compactScript", json!({"id":"p","revision":4}));
    assert_eq!(restored["scenes"][0], project()["scenes"][0]);
    assert_eq!(
        restored["scenes"][1]["blocks"][2]["timing"]["durationMs"],
        2050
    );
}
