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
    let mut child = builder()
        .arg("-")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.to_string().as_bytes())
        .unwrap();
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
