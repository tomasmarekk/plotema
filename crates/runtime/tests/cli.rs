use serde_json::{Value, json};
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Output, Stdio};

// Cargo runs integration tests in the package root. Resolve the fixture there
// so a cached test binary also exercises the current checkout after a move.
const EXAMPLE: &str = "examples/ferry.json";

fn cli() -> Command {
    Command::new(env!("CARGO_BIN_EXE_plotema-runtime"))
}
fn play() -> Command {
    let mut cli = cli();
    cli.args(["play", EXAMPLE]);
    cli
}

fn result(output: Output) -> Value {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

fn failed(output: Output) -> String {
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    serde_json::from_slice::<Value>(&output.stderr).unwrap()["error"]
        .as_str()
        .unwrap()
        .to_owned()
}

#[test]
fn help_version_and_validation() {
    for arg in ["--help", "--version"] {
        let output = cli().arg(arg).output().unwrap();
        assert!(output.status.success());
        assert!(
            String::from_utf8(output.stdout)
                .unwrap()
                .contains("plotema-runtime")
        );
    }
    let report = result(cli().args(["validate", EXAMPLE]).output().unwrap());
    assert_eq!(report["valid"], true);
    assert_eq!(report["sha256"].as_str().unwrap().len(), 64);
    assert_eq!(report["scenes"], 2);
    assert_eq!(report["choices"], 2);
    assert_eq!(report["lines"], 3);
    assert_eq!(report["locales"], json!(["fr"]));
}

#[test]
fn deterministic_json_and_blocked_state() {
    let output = play()
        .args(["--locale", "fr", "--set", "charge=0"])
        .output()
        .unwrap();
    let again = play()
        .args(["--locale", "fr", "--set", "charge=0"])
        .output()
        .unwrap();
    assert_eq!(output.stdout, again.stdout);
    assert!(output.stderr.is_empty());
    let json = result(output);
    assert_eq!(json["status"], "blocked");
    assert_eq!(json["available"], json!([]));
    assert_eq!(json["choices"][0]["id"], "light");
    assert_eq!(json["lines"][0]["fallback"], true);
    assert_eq!(json["lines"][1]["text"], "Tu vois l’autre rive ?");
    assert_eq!(json["lines"][1]["listener"], "ren");
    assert_eq!(json["lines"][1]["startMs"], 900);
    let at_end = result(play().args(["--scene", "west"]).output().unwrap());
    assert_eq!(at_end["status"], "ending");
    let override_state = result(
        play()
            .args(["--flag", "ready", "--set", "lamp=1"])
            .output()
            .unwrap(),
    );
    assert_eq!(override_state["available"], json!(["cross"]));
}

#[test]
fn errors_go_to_stderr_and_do_not_mutate_existing_files() {
    for args in [
        vec!["--choose", "cross"],
        vec!["--choose", "light", "--choose", "light"],
        vec!["--unknown", "other"],
        vec!["--set", "charge=6"],
        vec!["--scene", "west", "--resume", EXAMPLE],
        vec!["--choose", "light", "--path", EXAMPLE],
        vec!["--flag", "ready", "--clear-flag", "ready"],
        vec!["--locale", "fr", "--locale", "ja"],
    ] {
        assert!(!failed(play().args(args).output().unwrap()).is_empty());
    }
}

struct Scratch(PathBuf);
impl Scratch {
    fn new(name: &str) -> Self {
        let scratch = std::env::temp_dir().join(format!(
            "plotema-runtime-{}-{}-{name}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        assert!(!scratch.exists());
        Scratch(scratch)
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

#[test]
fn one_use_and_prior_conditions_share_a_saved_route_with_the_journal() {
    let file = Scratch::new("loop.json");
    let state = Scratch::new("loop-save.json");
    let mut story: Value = serde_json::from_slice(&fs::read(EXAMPLE).unwrap()).unwrap();
    story["scenes"][0]["choices"][0]["once"] = json!(true);
    story["scenes"][0]["choices"][1]["prior"] =
        json!({"mode":"all","tests":[{"choice":"light","taken":true}]});
    story["objectives"] = json!([{"id":"ferry","title":"Get home","stages":[
        {"id":"lit","text":"Light on","outcome":"active","mode":"all","requires":[],"trigger":{"kind":"choice","target":"light"}}
    ]}]);
    fs::File::create_new(&file.0)
        .unwrap()
        .write_all(story.to_string().as_bytes())
        .unwrap();
    let step = result(
        cli()
            .arg("play")
            .arg(&file.0)
            .args(["--choose", "light", "--save"])
            .arg(&state.0)
            .output()
            .unwrap(),
    );
    assert_eq!(step["taken"], json!(["light"]));
    assert_eq!(step["available"], json!(["cross"]));
    assert_eq!(step["journal"][0]["stageId"], "lit");
    let saved = fs::read(&state.0).unwrap();
    failed(
        cli()
            .arg("play")
            .arg(&file.0)
            .arg("--resume")
            .arg(&state.0)
            .args(["--clear-flag", "ready", "--choose", "light"])
            .output()
            .unwrap(),
    );
    assert_eq!(saved, fs::read(&state.0).unwrap());
    let end = result(
        cli()
            .arg("play")
            .arg(&file.0)
            .arg("--resume")
            .arg(&state.0)
            .args(["--choose", "cross"])
            .output()
            .unwrap(),
    );
    assert_eq!(step["journal"], end["journal"]);
    assert_eq!(step["taken"], end["taken"]);
    assert_eq!(end["status"], "ending");
    assert!(result(play().output().unwrap()).get("taken").is_none());
}

#[test]
fn cli_validation_and_resume_include_localized_journal() {
    let file = Scratch::new("goals.json");
    let state = Scratch::new("goals-save.json");
    let mut story: Value = serde_json::from_slice(&fs::read(EXAMPLE).unwrap()).unwrap();
    story["objectives"] = json!([{"id":"ferry","title":"Get home","translations":{"fr":"Rentrer"},"stages":[
        {"id":"lit","text":"Light on","outcome":"active","mode":"all","requires":[],"trigger":{"kind":"choice","target":"light"}},
        {"id":"here","text":"Arrived","translations":{"fr":"Arrivée"},"outcome":"completed","mode":"all","requires":["lit"],"trigger":{"kind":"scene","target":"west"}}
    ]}]);
    fs::File::create_new(&file.0)
        .unwrap()
        .write_all(story.to_string().as_bytes())
        .unwrap();
    let validation = result(cli().arg("validate").arg(&file.0).output().unwrap());
    assert_eq!(validation["objectives"], 1);
    assert_eq!(validation["stages"], 2);
    let partial = result(
        cli()
            .arg("play")
            .arg(&file.0)
            .args(["--choose", "light", "--locale", "fr", "--save"])
            .arg(&state.0)
            .output()
            .unwrap(),
    );
    assert_eq!(
        partial["journal"][0],
        json!({"objectiveId":"ferry","stageId":"lit","step":1,"outcome":"active","title":"Rentrer","text":"Light on"})
    );
    let end = result(
        cli()
            .arg("play")
            .arg(&file.0)
            .arg("--resume")
            .arg(&state.0)
            .args(["--choose", "cross"])
            .output()
            .unwrap(),
    );
    assert_eq!(end["journal"][0], partial["journal"][0]);
    assert_eq!(
        end["journal"][1],
        json!({"objectiveId":"ferry","stageId":"here","step":2,"outcome":"completed","title":"Rentrer","text":"Arrivée"})
    );
    assert!(result(play().output().unwrap()).get("journal").is_none());
}

#[test]
fn resume_and_replay_match_an_uninterrupted_run() {
    let state = Scratch::new("save.json");
    let path = Scratch::new("path.json");
    fs::File::create_new(&path.0)
        .unwrap()
        .write_all(br#"["cross"]"#)
        .unwrap();
    let step = result(
        play()
            .args(["--locale", "FR", "--choose", "light", "--save"])
            .arg(&state.0)
            .output()
            .unwrap(),
    );
    assert_eq!(step["flags"], json!(["ready"]));
    assert_eq!(step["available"], json!(["cross"]));
    assert_eq!(step["values"], json!({"charge":1,"lamp":1,"side":0}));
    let saved = fs::read(&state.0).unwrap();
    failed(play().arg("--save").arg(&state.0).output().unwrap());
    assert_eq!(fs::read(&state.0).unwrap(), saved);

    let resumed = result(
        play()
            .arg("--resume")
            .arg(&state.0)
            .arg("--path")
            .arg(&path.0)
            .output()
            .unwrap(),
    );
    let all = result(
        play()
            .args(["--locale", "fr", "--choose", "light", "--choose", "cross"])
            .output()
            .unwrap(),
    );
    assert_eq!(resumed, all);
    assert_eq!(resumed["status"], "ending");
    assert_eq!(resumed["lines"][0]["text"], "Juste à temps.");
}

#[test]
fn interactive_numbers_follow_available_choices_and_leave_stdout_machine_readable() {
    let mut process = play()
        .arg("--interactive")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    process
        .stdin
        .take()
        .unwrap()
        .write_all(b"0\n1\n1\n")
        .unwrap();
    let output = process.wait_with_output().unwrap();
    let prompt = String::from_utf8_lossy(&output.stderr);
    assert!(prompt.contains("Jo  Can you see the other bank?"));
    assert!(prompt.contains("1. Switch on the lantern. [light]"));
    assert!(prompt.contains("1. Cross the river. [cross]"));
    assert!(prompt.contains("[ending]"));
    assert_eq!(result(output)["sceneId"], "west");
}

#[test]
fn story_update_round_trip_never_overwrites_inputs_or_existing_outputs() {
    let next = Scratch::new("new.json");
    let patch = Scratch::new("change.plotemaupdate");
    let restored = Scratch::new("restored.json");
    let content = fs::read_to_string(EXAMPLE)
        .unwrap()
        .replace("\"revision\": 4", "\"revision\": 5")
        .replace("The Last Ferry", "The Last Ferry ⛴");
    fs::File::create_new(&next.0)
        .unwrap()
        .write_all(content.as_bytes())
        .unwrap();
    let diff = result(
        cli()
            .args(["diff", EXAMPLE])
            .arg(&next.0)
            .arg("--output")
            .arg(&patch.0)
            .output()
            .unwrap(),
    );
    assert!(fs::metadata(&patch.0).unwrap().len() < content.len() as u64);
    failed(
        cli()
            .arg("apply")
            .arg(&next.0)
            .arg(&patch.0)
            .arg("--output")
            .arg(&restored.0)
            .output()
            .unwrap(),
    );
    assert!(!restored.0.exists());
    let apply = |dest: &Scratch| {
        cli()
            .args(["apply", EXAMPLE])
            .arg(&patch.0)
            .arg("--output")
            .arg(&dest.0)
            .output()
            .unwrap()
    };
    failed(apply(&patch));
    let report = result(apply(&restored));
    assert_eq!(report["sha256"], diff["sha256"]);
    assert_eq!(fs::read(&restored.0).unwrap(), content.as_bytes());
}
