use plotema_runtime::{Error, LineKind, MAX_BYTES, Story};
use serde_json::{Value, json};

const SAMPLE: &[u8] = include_bytes!("../examples/ferry.json");

fn package() -> Value {
    serde_json::from_slice(SAMPLE).unwrap()
}
fn read(value: &Value) -> plotema_runtime::Result<Story> {
    Story::from_json(&serde_json::to_vec(value).unwrap())
}

#[test]
fn history_guards_validate_identity_bounds_and_unambiguous_predicates() {
    let mut pkg = package();
    for bad in [
        json!({"mode":"all","tests":[]}),
        json!({"mode":"all","tests":[{"choice":"light","taken":false}]}),
        json!({"mode":"all","tests":[{"choice":"fog","taken":false}]}),
        json!({"mode":"any","tests":[{"choice":"unknown","taken":true}]}),
        json!({"mode":"all","tests":[{"choice":"cross","taken":false},{"choice":"cross","taken":true}]}),
        json!({"mode":"all","tests":[{"choice":"cross","taken":true,"constant":true}]}),
        json!({"mode":"any","tests":[{"constant":true,"alias":"extra"}]}),
        json!({"mode":"any","tests":[{"constant":"true"}]}),
        json!({"mode":"all","tests":vec![json!({"constant":true});33]}),
    ] {
        pkg["scenes"][0]["choices"][0]["prior"] = bad.clone();
        assert!(read(&pkg).is_err(), "{bad}");
    }
    pkg["scenes"][0]["choices"][0]["prior"] =
        json!({"mode":"all","tests":vec![json!({"constant":true});32]});
    assert_eq!(read(&pkg).unwrap().start().available(), ["light"]);
}

#[test]
fn resume_replays_choice_history_even_when_host_overrides_other_guards() {
    let mut pkg = package();
    let choices = &mut pkg["scenes"][0]["choices"];
    choices[0]["once"] = json!(true);
    choices[1]["prior"] =
        json!({"mode":"any","tests":[{"constant":false},{"choice":"light","taken":true}]});
    let story = read(&pkg).unwrap();
    let mut p = story.start();
    let initial = p.save().unwrap();
    p.set_flag("ready", true).unwrap();
    p.set_variable("lamp", 1).unwrap();
    assert_eq!(p.status(), "blocked");
    assert!(!p.can_choose("cross"));
    assert!(p.taken().is_empty());
    let mut p = story.resume(&initial).unwrap();
    let original = p.clone();
    p.choose("light").unwrap();
    assert_eq!(p.taken().iter().copied().collect::<Vec<_>>(), ["light"]);
    assert_eq!(p.available(), ["cross"]);
    assert_eq!(original.available(), ["light"]);
    p.set_flag("ready", false).unwrap();
    assert_eq!(p.status(), "blocked");
    let bytes = p.save().unwrap();
    assert!(matches!(p.choose("light"), Err(Error::Unavailable)));
    assert_eq!(p.save().unwrap(), bytes);
    let mut restored = story.resume(&bytes).unwrap();
    assert_eq!(restored.save().unwrap(), bytes);
    assert!(!restored.can_choose("light"));
    restored.set_flag("ready", true).unwrap();
    restored.choose("cross").unwrap();
    assert_eq!(restored.status(), "ending");
    assert!(restored.journal().is_empty());
    let mut invalid: Value = serde_json::from_slice(&bytes).unwrap();
    invalid["journal"]["choices"] = json!([0, 0]);
    assert!(matches!(
        story.resume(invalid.to_string().as_bytes()),
        Err(Error::InvalidState)
    ));
    invalid["sceneId"] = json!("west");
    invalid["journal"]["choices"] = json!([1]);
    assert!(matches!(
        story.resume(invalid.to_string().as_bytes()),
        Err(Error::InvalidState)
    ));
    invalid.as_object_mut().unwrap().remove("journal");
    assert!(matches!(
        story.resume(invalid.to_string().as_bytes()),
        Err(Error::InvalidState)
    ));
    let legacy = read(&package()).unwrap();
    let save: Value = serde_json::from_slice(&legacy.start().save().unwrap()).unwrap();
    assert!(save.get("journal").is_none() && save.get("taken").is_none());
}

#[test]
fn stable_lookup_locale_fallback_and_audio() {
    let mut pkg = package();
    pkg["scenes"][0]["lines"][1]["audio"] =
        json!({"hash":"ab".repeat(32),"mime":"audio/ogg","offsetMs":120});
    pkg["translations"]["pt-BR"] = json!({"light":"Acender","fog":"   ","greeting":"Olá"});
    let story = read(&pkg).unwrap();
    assert_eq!(story.title(), "The Last Ferry");
    assert_eq!(story.project_id(), "ferry");
    assert_eq!(story.revision(), 4);
    assert_eq!(story.locales().collect::<Vec<_>>(), ["fr", "pt-BR"]);
    assert_eq!(story.character("jo").unwrap().name, "Jo");
    assert_eq!(story.line("fog").unwrap().kind, LineKind::Action);
    let line = story.line("greeting").unwrap();
    assert_eq!(line.listener.as_deref(), Some("ren"));
    assert_eq!(line.audio.as_ref().unwrap().offset_ms, 120);
    assert_eq!((line.start_ms, line.duration_ms), (900, 2000));
    assert_eq!(story.choice("cross").unwrap().target, "west");
    assert!(story.choice("greeting").is_none());
    assert!(story.line("cross").is_none());
    let mut p = story.start();
    assert!(!p.is_fallback("fog"));
    p.set_locale("PT-br").unwrap();
    assert_eq!(p.locale(), "pt-BR");
    assert_eq!(p.text("greeting"), Some("Olá"));
    assert_eq!(p.text("light"), Some("Acender"));
    assert_eq!(p.text("fog"), story.source("fog"));
    assert!(p.is_fallback("fog"));
    assert!(p.is_fallback("cross"));
    assert!(!p.is_fallback("unknown"));
    assert_eq!(p.text("unknown"), None);
    p.set_locale("fr-CA").unwrap();
    assert!(p.is_fallback("greeting"));
    assert!(p.set_locale("bad tag").is_err());
    assert_eq!(p.locale(), "fr-CA");
    p.set_locale("").unwrap();
    assert_eq!(p.text("greeting"), story.source("greeting"));
}

#[test]
fn empty_source_remains_empty_and_is_not_reported_as_missing() {
    let mut pkg = package();
    pkg["strings"]["cross"] = json!("");
    pkg["strings"]["fog"] = json!(" ");
    let story = read(&pkg).unwrap();
    let mut p = story.start();
    p.set_locale("fr").unwrap();
    assert_eq!(p.text("cross"), Some(""));
    assert_eq!(p.text("fog"), Some(" "));
    assert!(!p.is_fallback("fog"));
    assert!(!p.is_fallback("cross"));
}

#[test]
fn guards_apply_atomically_and_distinguish_blocked_from_an_ending() {
    let story = Story::from_json(SAMPLE).unwrap();
    let mut p = story.start();
    assert_eq!(p.status(), "playing");
    assert_eq!(p.available(), ["light"]);
    let state = p.save().unwrap();
    assert!(matches!(p.choose("cross"), Err(Error::Unavailable)));
    assert!(matches!(p.choose("unknown"), Err(Error::UnknownChoice)));
    assert_eq!(state, p.save().unwrap());
    p.set_variable("charge", 0).unwrap();
    assert_eq!(p.status(), "blocked");
    assert!(p.available().is_empty());
    p.set_flag("ready", true).unwrap();
    assert_eq!(p.status(), "blocked");
    p.set_variable("lamp", 1).unwrap();
    assert!(p.can_choose("cross"));
    p.choose("cross").unwrap();
    assert_eq!(p.scene().id, "west");
    assert!(p.flags().is_empty());
    assert_eq!(p.values()["side"], 1);
    assert_eq!(p.status(), "ending");
    assert!(matches!(p.choose("light"), Err(Error::Unavailable)));
    assert_eq!(story.start().values()["charge"], 2);
    assert_eq!(story.start_at("west").unwrap().status(), "ending");
    assert!(story.start_at("bogus").is_err());
}

#[test]
fn effects_clamp_and_any_mode_still_requires_the_legacy_flag() {
    let mut pkg = package();
    let route = &mut pkg["scenes"][0]["choices"][0];
    route["condition"] = json!("  Δelta.1  ");
    route["effect"] = json!("!Δelta.1");
    route["logic"]["mode"] = json!("any");
    route["logic"]["tests"] = json!([{"variable":"charge","op":"le","value":2},{"variable":"charge","op":"ge","value":4}]);
    route["logic"]["effects"][1]["value"] = json!(-1000000);
    let story = read(&pkg).unwrap();
    let mut p = story.start();
    assert_eq!(p.status(), "blocked");
    assert!(p.set_flag("δelta.1", true).is_err());
    assert_eq!(p.status(), "blocked");
    p.set_flag("Δelta.1", true).unwrap();
    p.set_variable("charge", 3).unwrap();
    assert!(!p.can_choose("light"));
    p.set_variable("charge", 4).unwrap();
    p.choose("light").unwrap();
    assert!(p.flags().is_empty());
    assert_eq!(p.values()["lamp"], 1);
    assert_eq!(p.values()["charge"], 0);

    pkg["scenes"][0]["choices"][0]["logic"]["tests"] = json!([]);
    pkg["scenes"][0]["choices"][0]["logic"]["effects"][1]["value"] = json!(1000000);
    let story = read(&pkg).unwrap();
    let mut p = story.start();
    p.set_flag("Δelta.1", true).unwrap();
    p.choose("light").unwrap();
    assert_eq!(p.values()["charge"], 5);
}

#[test]
fn save_resume_validates_every_field_and_exact_package_bytes() {
    let story = Story::from_json(SAMPLE).unwrap();
    let mut p = story.start();
    p.set_locale("FR").unwrap();
    p.choose("light").unwrap();
    let save = p.save().unwrap();
    let mut resumed = story.resume(&save).unwrap();
    assert_eq!(resumed.save().unwrap(), save);
    assert_eq!(resumed.available(), ["cross"]);
    assert_eq!(resumed.locale(), "fr");
    resumed.choose("cross").unwrap();
    assert_eq!(resumed.status(), "ending");
    assert_eq!(p.status(), "playing");

    let edited = Story::from_json(&[SAMPLE, b" "].concat()).unwrap();
    assert!(matches!(edited.resume(&save), Err(Error::WrongPackage)));
    let snapshot: Value = serde_json::from_slice(&save).unwrap();
    for (field, bad) in [
        ("sceneId", json!("missing")),
        ("format", json!("v0")),
        ("fingerprint", json!("")),
        ("flags", json!(["ready", "ready"])),
        ("flags", json!(["injected"])),
        ("flags", json!(["!ready"])),
        ("values", json!({})),
        ("values", json!({"charge":1,"lamp":2,"side":0})),
        ("values", json!({"charge":1,"lamp":1,"invented":0})),
        ("locale", json!("pt--BR")),
        ("extra", json!(true)),
    ] {
        let mut bad_state = snapshot.clone();
        bad_state[field] = bad;
        assert!(
            story
                .resume(&serde_json::to_vec(&bad_state).unwrap())
                .is_err(),
            "{field}"
        );
    }
    let repeated = String::from_utf8(save)
        .unwrap()
        .replace("\"lamp\":1", "\"lamp\":0,\"lamp\":1");
    assert!(story.resume(repeated.as_bytes()).is_err());
    let huge = vec![b' '; MAX_BYTES + 1];
    assert!(story.resume(&huge).is_err());
    assert!(Story::from_json(&huge).is_err());
}

#[test]
fn invalid_overrides_leave_the_host_state_unchanged() {
    let story = Story::from_json(SAMPLE).unwrap();
    let mut p = story.start();
    let save = p.save().unwrap();
    assert!(p.set_flag("absent", true).is_err());
    assert!(p.set_flag("!ready", true).is_err());
    for (id, value) in [("charge", 6), ("side", 2), ("lamp", -1), ("unknown", 1)] {
        assert!(p.set_variable(id, value).is_err());
    }
    assert_eq!(save, p.save().unwrap());
}

#[test]
fn malformed_packages_are_rejected_before_playback() {
    let original = package();
    for (path, bad) in [
        ("/format", json!("plotema-runtime-2")),
        ("/revision", json!(-1)),
        ("/projectId", json!("../sample")),
        ("/startSceneId", json!("missing")),
        ("/scenes", json!([])),
        ("/scenes/1/id", json!("quay")),
        ("/scenes/1/title", json!("\n")),
        ("/scenes/0/lines/1/id", json!("light")),
        ("/scenes/0/lines/1/kind", json!("code")),
        ("/scenes/1/lines/0/id", json!("fog")),
        ("/scenes/0/lines/0/startMs", json!(901)),
        ("/scenes/0/lines/0/durationMs", json!(99)),
        ("/scenes/0/lines/1/listener", json!("ghost")),
        ("/scenes/0/lines/1/speaker", json!("ghost")),
        ("/scenes/0/choices/0/id", json!("fog")),
        ("/scenes/0/choices/1/target", json!("missing")),
        ("/scenes/0/choices/1/effect", json!("!!bad")),
        ("/scenes/0/choices/1/condition", json!("a b")),
        ("/scenes/0/choices/1/condition", json!("x".repeat(1025))),
        ("/variables/0/min", json!(5)),
        ("/variables/0/max", json!(1000001)),
        ("/variables/1/name", json!(" BATTERY ")),
        ("/variables/2/initial", json!(2)),
        ("/variables/2/options", json!(["A", "a "])),
        ("/scenes/0/choices/1/logic/tests/0/op", json!("gt")),
        (
            "/scenes/0/choices/0/logic/tests/0/variable",
            json!("missing"),
        ),
        ("/scenes/0/choices/0/logic/effects/0/value", json!(1)),
        ("/scenes/0/choices/0/logic/effects/1/op", json!("toggle")),
        ("/scenes/0/choices/0/logic/effects/1/value", json!(-1000001)),
        ("/scenes/0/choices/1/logic/effects/0/value", json!(2)),
        (
            "/scenes/0/choices/0/logic/effects/1",
            json!({"variable":"lamp","op":"set","value":0}),
        ),
        (
            "/scenes/0/choices/0/logic/tests",
            json!(vec![json!({"variable":"charge","op":"lt","value":3}); 33]),
        ),
        ("/strings", json!({})),
        ("/translations", json!({"FR":{},"fr":{}})),
        ("/translations", json!({"en":{"missing":"Other"}})),
        ("/translations", json!({"en-":{}})),
        ("/translations/fr/greeting", json!("a".repeat(65537))),
    ] {
        let mut copy = original.clone();
        *copy.pointer_mut(path).unwrap() = bad;
        assert!(read(&copy).is_err(), "unexpectedly accepted {path}");
    }
    for (hash, mime, offset) in [
        ("a".repeat(63), "audio/wav", 0),
        ("B".repeat(64), "audio/wav", 0),
        ("a".repeat(64), "image/png", 0),
        ("a".repeat(64), "audio/wav", 3600001),
    ] {
        let mut copy = original.clone();
        copy["scenes"][0]["lines"][0]["audio"] = json!({"hash":hash,"mime":mime,"offsetMs":offset});
        assert!(read(&copy).is_err());
    }
    let dup = serde_json::to_string(&original)
        .unwrap()
        .replace("\"strings\":{", "\"strings\":{\"fog\":\"duplicate\",");
    assert!(Story::from_json(dup.as_bytes()).is_err());
}

#[test]
fn a_long_cycle_does_not_accumulate_history() {
    let mut pkg = package();
    let c = &mut pkg["scenes"][0]["choices"][0];
    c["condition"] = json!("");
    c["effect"] = json!("");
    c["logic"]["tests"] = json!([]);
    let story = read(&pkg).unwrap();
    let mut p = story.start();
    for _ in 0..100_000 {
        p.choose("light").unwrap()
    }
    assert_eq!(p.values()["lamp"], 0);
    assert_eq!(p.values()["charge"], 0);
    assert!(p.save().unwrap().len() < 512);
}

#[test]
fn malformed_root_and_oversized_sequences_are_refused() {
    use plotema_runtime::{MAX_STEPS, parse_path};
    assert!(parse_path(br#"["cross"][]"#).is_err());
    assert!(parse_path(br#"["../step"]"#).is_err());
    assert!(parse_path(&serde_json::to_vec(&vec!["light"; MAX_STEPS + 1]).unwrap()).is_err());
    let story = Story::from_json(SAMPLE).unwrap();
    let positional = json!(["plotema-save-1", story.fingerprint(), "west", "", [], {"lamp":1,"charge":0,"side":0}]);
    assert!(
        story
            .resume(&serde_json::to_vec(&positional).unwrap())
            .is_err()
    );
    let mut save: Value = serde_json::from_slice(&story.start().save().unwrap()).unwrap();
    save["flags"] = json!(vec!["ready"; 200001]);
    assert!(story.resume(&serde_json::to_vec(&save).unwrap()).is_err());
}

#[test]
fn migration_remaps_enum_labels_and_retains_host_state_without_replaying_effects() {
    let old = Story::from_json(SAMPLE).unwrap();
    let mut player = old.start();
    player.set_locale("fr").unwrap();
    player.choose("light").unwrap();
    player.set_variable("charge", 4).unwrap();
    let save = player.save().unwrap();

    let mut pkg = package();
    pkg["revision"] = json!(5);
    pkg["translations"]["fr"]["greeting"] = json!("Bonsoir.");
    pkg["variables"][2]["options"] = json!(["West", "East"]);
    pkg["variables"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"heard","name":"Heard bell","kind":"switch","initial":1}));
    let next = read(&pkg).unwrap();
    assert!(matches!(next.resume(&save), Err(Error::WrongPackage)));
    let moved = old.resume(&save).unwrap().migrate(&next).unwrap();
    assert_eq!(moved.text("greeting"), Some("Bonsoir."));
    assert_eq!(moved.values()["side"], 1);
    assert_eq!(moved.values()["charge"], 4);
    assert_eq!(moved.values()["heard"], 1);
    assert!(moved.flags().contains("ready"));
    let updated = moved.save().unwrap();
    assert_eq!(next.resume(&updated).unwrap().values(), moved.values());
    assert!(matches!(old.resume(&updated), Err(Error::WrongPackage)));
    assert_eq!(player.save().unwrap(), save);
}

#[test]
fn migration_rejects_incompatible_revisions_without_touching_the_live_player() {
    let old = Story::from_json(SAMPLE).unwrap();
    let mut player = old.start();
    player.choose("light").unwrap();
    player.set_variable("charge", 5).unwrap();
    let save = player.save().unwrap();
    for (pointer, value) in [
        ("/projectId", json!("elsewhere")),
        ("/revision", json!(3)),
        ("/variables/0/max", json!(4)),
        ("/variables/2/options/0", json!("North")),
        (
            "/variables/2",
            json!({"id":"side","name":"Bank","kind":"switch","initial":0}),
        ),
    ] {
        let mut pkg = package();
        *pkg.pointer_mut(pointer).unwrap() = value;
        if pointer == "/variables/2" {
            pkg["scenes"][0]["choices"][1]
                .as_object_mut()
                .unwrap()
                .remove("logic");
        }
        assert!(player.migrate(&read(&pkg).unwrap()).is_err(), "{pointer}");
        assert_eq!(player.save().unwrap(), save);
    }
    let mut pkg = package();
    pkg["scenes"][0]["choices"][0]["once"] = json!(true);
    assert!(player.migrate(&read(&pkg).unwrap()).is_err());
    let mut pkg = package();
    for choice in pkg["scenes"][0]["choices"].as_array_mut().unwrap() {
        choice["condition"] = json!("");
        choice["effect"] = json!("");
    }
    assert!(matches!(
        player.migrate(&read(&pkg).unwrap()),
        Err(Error::UnknownFlag)
    ));
}
