use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    process::{Command, Output, Stdio},
};

fn project() -> Value {
    json!({"title":"Across the sound","revision":6,"id":"ship","updatedAt":7000,"characters":[],"scenes":[
        {"id":"start","title":"A new voyage","status":"draft","heading":"","synopsis":"","notes":"Private reminder",
        "blocks":[{"id":"s","kind":"action","speaker":"","text":"Stage cue"}],
        "choices":[{"id":"opt","label":"Stay","target":"start","condition":"","effect":"waiting","translations":{"fr":{"status":"review","text":"Remain"}}}]}
    ]})
}
fn builder() -> Command {
    Command::new(env!("CARGO_BIN_EXE_plotema-build"))
}
fn pipe(input: &Value, args: &[&str]) -> Output {
    pipe_bytes(input.to_string().as_bytes(), args)
}
fn pipe_bytes(input: &[u8], args: &[&str]) -> Output {
    let mut child = builder()
        .arg("-")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(input).unwrap();
    child.wait_with_output().unwrap()
}

#[test]
fn stdin_portable_file_and_check_share_one_exact_fingerprint() {
    let dir = tempfile::tempdir().unwrap();
    let input = dir.path().join("Test file.plotema");
    let output = dir.path().join("story.json");
    let portable = json!({"format":"plotema-1","project":project(),"media":{}});
    fs::write(&input, format!("\u{feff}{portable}")).unwrap();
    let capture = pipe(&project(), &[]);
    assert!(capture.status.success(), "{:?}", capture.stderr);
    let story = plotema_runtime::Story::from_json(&capture.stdout).unwrap();
    let report: Value = serde_json::from_slice(&capture.stderr).unwrap();
    assert_eq!(report["sha256"], story.fingerprint());
    assert_eq!(report["bytes"], capture.stdout.len());
    let text = std::str::from_utf8(&capture.stdout).unwrap();
    assert!(!text.contains("Private reminder") && !text.contains("Stage cue"));
    let file = builder()
        .arg(&input)
        .arg("--output")
        .arg(&output)
        .output()
        .unwrap();
    assert!(file.status.success());
    assert!(file.stdout.is_empty());
    assert_eq!(fs::read(&output).unwrap(), capture.stdout);
    let check = pipe(&project(), &["--check"]);
    assert!(check.status.success());
    assert_eq!(check.stdout, capture.stderr);
    let existing = builder()
        .arg(&input)
        .arg("--output")
        .arg(&input)
        .output()
        .unwrap();
    assert_eq!(existing.status.code(), Some(2));
    assert_eq!(
        fs::read_to_string(input).unwrap(),
        format!("\u{feff}{portable}")
    );
}

#[test]
fn release_gate_blocks_unapproved_text_before_writing_files() {
    let dir = tempfile::tempdir().unwrap();
    let settings = dir.path().join("delivery.options.json");
    let artifact = dir.path().join("runtime.json");
    let mut options = json!({"startSceneId":"start","reachableOnly":true,"directions":false,
       "locales":["FR"],"audio":false,"requireFinal":true,"allowFallback":false});
    let args = [
        "--options",
        settings.to_str().unwrap(),
        "--output",
        artifact.to_str().unwrap(),
    ];
    fs::write(&settings, options.to_string()).unwrap();
    let result = pipe(&project(), &args);
    assert_eq!(result.status.code(), Some(1));
    let report: Value = serde_json::from_slice(&result.stderr).unwrap();
    assert_eq!(report["blocked"], true);
    assert_eq!(report["issues"][0]["code"], "unapproved");
    assert!(!artifact.exists());
    options["allowFallback"] = json!(true);
    fs::write(&settings, options.to_string()).unwrap();
    let allowed = pipe(&project(), &args);
    assert!(allowed.status.success());
    let bytes = fs::read_to_string(&artifact).unwrap();
    assert!(!bytes.contains("Remain"));
    assert!(bytes.contains("Stay"));
}

#[test]
fn bad_project_or_ambiguous_mode_never_emits_a_package() {
    let bad = pipe(&json!({"format":"plotema-1","media":{}}), &[]);
    assert_eq!(bad.status.code(), Some(2));
    assert!(bad.stdout.is_empty());
    let ambiguous = builder()
        .args(["-", "--check", "--output", "-"])
        .output()
        .unwrap();
    assert_eq!(ambiguous.status.code(), Some(2));
    assert!(ambiguous.stdout.is_empty());
}

fn transfer(extra: usize) -> (plotema_core::Store, Vec<u8>) {
    let mut store = plotema_core::Store::open(":memory:").unwrap();
    let mut p = project();
    p["revision"] = json!(0);
    p["updatedAt"] = json!(0);
    p["characters"] =
        json!([{"id":"a","name":"Ari","color":"#12ccee","description":"Private profile"}]);
    p["scenes"][0]["choices"][0]["target"] = json!("arrival");
    p["scenes"][0]["choices"][0]["translations"]["fr"] = json!({"status":"final","text":"Au port"});
    p["scenes"].as_array_mut().unwrap().push(json!({
        "id":"arrival","title":"Arrival","status":"final","heading":"","synopsis":"","notes":"",
        "blocks":[{"id":"end","kind":"dialogue","text":"Anchors down","speaker":"a",
            "meta":{"translations":{"fr":{"status":"final","text":"À quai"},"de":{"status":"draft","text":"Private draft"}}}}],
        "choices":[]
    }));
    p["responses"] = json!([{"id":"shipbell","key":"ship.bell","policy":"rotate","description":"Private event",
        "cooldownMs":0,"variants":[{"id":"v","lineIds":["end"],"once":true,"priority":0,"cooldownMs":0}]}]);
    let mut saved = store.call("save", json!({"project":p})).unwrap();
    let scenes = saved["scenes"].as_array_mut().unwrap();
    let last = scenes.pop().unwrap();
    for i in 0..=extra {
        let marker = i.wrapping_mul(2654435761);
        let text = format!(
            "Private deck {i} {marker:x} {}",
            "夜の駅 · ميناء · ".repeat(i % 37)
        );
        let translation = format!("Départ {marker:x} {}", "Le soir arrive. ".repeat(i % 45));
        scenes.push(
            json!({"id":format!("off{i}"),"title":format!("Pier {i}"),"status":"draft",
                "heading":"","synopsis":"","notes":"","choices":[],"blocks":[
                {"id":format!("extra{i}"),"kind":"dialogue","text":text,"speaker":"a",
                "meta":{"translations":{"fr":{"status":"review","text":translation}}}}
            ]}),
        );
    }
    scenes.push(last);
    store
        .call(
            "expandScript",
            json!({"id":"ship","revision":1,"project":saved}),
        )
        .unwrap();
    let mut data = Vec::new();
    assert_eq!(
        store.export_paged("ship", Some(2), &mut data).unwrap(),
        extra + 3
    );
    (store, data)
}

fn settings(responses: bool) -> Value {
    if responses {
        json!({"eventIds":["shipbell"],"locale":"FR","requireFinal":true,"allowFallback":false})
    } else {
        json!({"startSceneId":"","reachableOnly":true,"directions":false,"audio":false,
          "locales":["FR"],"requireFinal":true,"allowFallback":false})
    }
}

fn compare_transfer(extra: usize) {
    let (mut store, bytes) = transfer(extra);
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("Script.JSONL");
    let config = dir.path().join("options.json");
    fs::write(&source, &bytes).unwrap();
    if extra > 0 {
        assert!(bytes.len() > 8 * 1024 * 1024);
    }
    for responses in [false, true] {
        let options = settings(responses);
        fs::write(&config, options.to_string()).unwrap();
        let action = if responses {
            "responseBuild"
        } else {
            "scriptRuntimeBuild"
        };
        let expected = store
            .call(
                action,
                json!({"id":"ship","revision":2,"options":options,"emit":true}),
            )
            .unwrap();
        let mut args = vec!["--options", config.to_str().unwrap(), "--revision", "2"];
        if responses {
            args.push("--responses");
        }
        let output = builder().arg(&source).args(&args).output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(
            output.stdout,
            expected["content"].as_str().unwrap().as_bytes()
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&output.stderr).unwrap(),
            expected["report"]
        );
        let content = std::str::from_utf8(&output.stdout).unwrap();
        assert!(content.contains("À quai") && !content.contains("Private"));
        if responses {
            let bank = plotema_runtime::responses::Bank::from_json(&output.stdout).unwrap();
            assert_eq!(bank.fingerprint(), expected["report"]["sha256"]);
        } else {
            let story = plotema_runtime::Story::from_json(&output.stdout).unwrap();
            let editor =
                plotema_runtime::Story::from_json(expected["content"].as_str().unwrap().as_bytes())
                    .unwrap();
            let mut reader = editor.start();
            reader.set_locale("fr").unwrap();
            reader.choose("opt").unwrap();
            let saved = reader.save().unwrap();
            let resumed = story.resume(&saved).unwrap();
            assert_eq!(resumed.scene().id, "arrival");
            assert_eq!(resumed.text("end"), Some("À quai"));
        }
        args.extend(["--paged", "--check"]);
        let check = pipe_bytes(&bytes, &args);
        assert!(
            check.status.success(),
            "{}",
            String::from_utf8_lossy(&check.stderr)
        );
        assert_eq!(check.stdout, output.stderr);
        assert!(check.stderr.is_empty());
    }
}

#[test]
fn paged_file_and_stdin_match_editor_stories_checkpoints_and_response_banks() {
    compare_transfer(0);
    let (_, bytes) = transfer(0);
    let anonymous = pipe_bytes(&bytes, &["--paged"]);
    assert!(anonymous.status.success());
    assert_eq!(
        serde_json::from_slice::<Value>(&anonymous.stdout).unwrap()["revision"],
        0
    );
}

#[test]
fn script_cli_transfers_playable_media_only_on_request_and_never_replaces_files() {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use plotema_core::Store;

    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("source.db");
    let target = dir.path().join("empty.db");
    let links = dir.path().join("Links.jsonl");
    let bundle = dir.path().join("Ship.plotema-media.jsonl");
    let broken = dir.path().join("Truncated.jsonl");
    let mut store = Store::open(&source).unwrap();
    // 200 ms of mono PCM at 8 kHz.
    let mut wav = b"RIFF\xa4\x0c\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\
        \x80\x3e\0\0\x02\0\x10\0data\x80\x0c\0\0"
        .to_vec();
    wav.extend_from_slice(&[0x42; 3200]);
    let contents = json!({"mime":"audio/wav","base64":STANDARD.encode(wav)});
    let mut clip = store.call("putAsset", contents.clone()).unwrap();
    clip["id"] = json!("bell");
    clip["name"] = json!("Bell.wav");
    clip["description"] = json!("");
    let mut doc = project();
    doc["revision"] = json!(0);
    doc["updatedAt"] = json!(0);
    doc["assets"] = json!([clip]);
    doc["characters"] = json!([{"id":"a","name":"Ari","color":"#12ccee","description":""}]);
    doc["scenes"][0]["blocks"][0] = json!({"id":"s","kind":"dialogue","speaker":"a",
        "text":"All aboard","timing":{"audioId":"bell","offsetMs":10,"durationMs":150}});
    store.call("save", json!({"project":doc})).unwrap();
    drop(store);

    let cli = || Command::new(env!("CARGO_BIN_EXE_plotema-script"));
    let export = |path: &std::path::Path, args: &[&str]| {
        cli()
            .args(["export", "ship", "--database"])
            .arg(&source)
            .arg("--output")
            .arg(path)
            .args(args)
            .output()
            .unwrap()
    };
    let import = |path: &std::path::Path, args: &[&str]| {
        cli()
            .arg("import")
            .arg(path)
            .arg("--database")
            .arg(&target)
            .args(args)
            .output()
            .unwrap()
    };
    let with_media = &["--include-media"];
    assert!(export(&links, &[]).status.success());
    assert_eq!(import(&links, with_media).status.code(), Some(2));
    assert!(!target.exists());
    assert_eq!(import(&links, &[]).status.code(), Some(1));
    let result = export(&bundle, with_media);
    assert!(result.status.success(), "{:?}", result.stderr);
    let saved = fs::read(&bundle).unwrap();
    assert_eq!(export(&bundle, with_media).status.code(), Some(1));
    assert_eq!(fs::read(&bundle).unwrap(), saved);
    fs::write(&broken, &saved[..saved.len() - 4]).unwrap();
    assert_eq!(import(&broken, &[]).status.code(), Some(1));
    let mut empty = Store::open(&target).unwrap();
    assert_eq!(empty.call("list", json!({})).unwrap(), json!([]));
    assert!(
        empty
            .call("getAsset", json!({"hash":clip["hash"]}))
            .is_err()
    );
    drop(empty);

    let result = import(&bundle, &[]);
    assert!(result.status.success(), "{:?}", result.stderr);
    assert_eq!(import(&bundle, &[]).status.code(), Some(1));
    let mut reopened = Store::open(&target).unwrap();
    let options = json!({"startSceneId":"","reachableOnly":true,"directions":true,"audio":true,
        "locales":[],"requireFinal":false,"allowFallback":true});
    let build = reopened
        .call(
            "scriptRuntimeBuild",
            json!({"id":"ship","revision":1,"options":options,"emit":true}),
        )
        .unwrap();
    let story =
        plotema_runtime::Story::from_json(build["content"].as_str().unwrap().as_bytes()).unwrap();
    let reader = story.start();
    assert_eq!(reader.text("s"), Some("All aboard"));
    let audio = reader.scene().lines[0].audio.as_ref().unwrap();
    assert_eq!(audio.hash, clip["hash"].as_str().unwrap());
    assert_eq!(audio.offset_ms, 10);
    let read = reopened
        .call("getAsset", json!({"hash":audio.hash,"waveform":true}))
        .unwrap();
    assert_eq!(read["base64"], contents["base64"]);
    assert_eq!(read["waveform"]["durationMs"], 200);
}

#[test]
#[ignore = "large multilingual transfer and disk-backed compilation"]
fn paged_cli_compiles_the_final_selected_scene_beyond_full_limits() {
    compare_transfer(10037);
}

#[test]
fn paged_build_validates_hidden_input_and_never_publishes_invalid_or_blocked_output() {
    let (_, bytes) = transfer(0);
    let mut records: Vec<Value> = std::str::from_utf8(&bytes)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("options.json");
    let output = dir.path().join("delivery.json");
    let encode = |rows: &[Value]| {
        rows.iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n")
    };
    let mut damaged = records.clone();
    damaged[2]["blocks"][0]["meta"]["translations"]["fr"]["status"] = json!("broken");
    let mut duplicate = records.clone();
    duplicate[2]["blocks"][0]["id"] = json!("end");
    let mut header = records.clone();
    header[0]["project"]["revision"] = json!(2);
    records[3]["blocks"][0]["meta"]["translations"]["fr"]["status"] = json!("draft");
    for responses in [false, true] {
        fs::write(&config, settings(responses).to_string()).unwrap();
        let mut args = vec![
            "--paged",
            "--options",
            config.to_str().unwrap(),
            "--output",
            output.to_str().unwrap(),
        ];
        if responses {
            args.push("--responses");
        }
        for invalid in [
            encode(&damaged),
            encode(&duplicate),
            encode(&header),
            encode(&records[..3]),
            format!("{}\n{{}}", encode(&records)),
        ] {
            let result = pipe_bytes(invalid.as_bytes(), &args);
            assert_eq!(result.status.code(), Some(2), "{:?}", result.stderr);
            assert!(result.stdout.is_empty() && !output.exists());
        }
        let blocked = pipe_bytes(encode(&records).as_bytes(), &args);
        assert_eq!(blocked.status.code(), Some(1));
        assert_eq!(
            serde_json::from_slice::<Value>(&blocked.stderr).unwrap()["blocked"],
            true
        );
        assert!(blocked.stdout.is_empty() && !output.exists());
        fs::write(&output, "Existing package").unwrap();
        let existing = pipe_bytes(&bytes, &args);
        assert_eq!(existing.status.code(), Some(2));
        assert_eq!(fs::read_to_string(&output).unwrap(), "Existing package");
        fs::remove_file(&output).unwrap();
    }
}

#[test]
fn revision_override_is_positive_unique_and_only_for_paged_transfers() {
    for args in [
        vec!["--revision", "5"],
        vec!["--paged", "--revision", "0"],
        vec!["--paged", "--revision", "-1"],
        vec!["--paged", "--revision", "1", "--revision", "2"],
        vec!["--paged", "--revision", "2.7"],
        vec!["--paged", "--revision"],
    ] {
        let out = builder()
            .arg("-")
            .args(args)
            .stdin(Stdio::null())
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(2));
        assert!(out.stdout.is_empty());
    }
}
