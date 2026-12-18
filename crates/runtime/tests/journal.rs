use plotema_runtime::{Outcome, Story};
use serde_json::{Value, json};

fn package() -> Value {
    let mut doc: Value = serde_json::from_slice(include_bytes!("../examples/ferry.json")).unwrap();
    doc["objectives"] = json!([
        {"id":"ferry","title":"Return home","translations":{"Fr":"Rentrer"},"stages":[
            {"id":"start","text":"At the quay","translations":{"FR":"Au quai"},"outcome":"active","trigger":{"kind":"scene","target":"quay"},"mode":"any","requires":[]},
            {"id":"prepare","text":"Prepare the crossing","outcome":"active","trigger":{"kind":"scene","target":"quay"},"mode":"all","requires":["start"]},
            {"id":"lit","text":"Lantern lit","outcome":"active","trigger":{"kind":"choice","target":"light"},"mode":"all","requires":["start","prepare"]},
            {"id":"return","text":"Back at the quay","outcome":"active","trigger":{"kind":"scene","target":"quay"},"mode":"all","requires":["lit"]},
            {"id":"crossed","text":"A safe crossing","outcome":"completed","trigger":{"kind":"choice","target":"cross"},"mode":"any","requires":["return","start"]},
            {"id":"late","text":"Late arrival","outcome":"failed","trigger":{"kind":"scene","target":"west"},"mode":"all","requires":[]}
        ]},
        {"id":"tide","title":"Beat the tide","stages":[
            {"id":"wait","text":"Missed the tide","outcome":"failed","trigger":{"kind":"choice","target":"light"},"mode":"all","requires":[]},
            {"id":"caught","text":"Before high tide","outcome":"completed","trigger":{"kind":"scene","target":"west"},"mode":"all","requires":[]}
        ]}
    ]);
    doc
}

fn read(doc: &Value) -> plotema_runtime::Result<Story> {
    Story::from_json(doc.to_string().as_bytes())
}

#[test]
fn entry_order_loops_closure_and_relocalization_survive_resume() {
    let story = read(&package()).unwrap();
    let mut p = story.start();
    assert_eq!(story.objectives().len(), 2);
    assert_eq!(p.journal().len(), 2);
    let initial = p.save().unwrap();
    assert!(p.choose("cross").is_err());
    assert_eq!(initial, p.save().unwrap());
    p.choose("light").unwrap();
    assert_eq!(
        p.journal_since(2)
            .iter()
            .map(|e| e.stage_id)
            .collect::<Vec<_>>(),
        ["lit", "wait", "return"]
    );
    p.set_locale("Fr").unwrap();
    assert_eq!(p.journal()[0].title, "Rentrer");
    assert_eq!(p.journal()[0].text, "Au quai");
    assert_eq!(p.journal()[1].text, "Prepare the crossing");
    assert_eq!(p.journal()[3].outcome, Outcome::Failed);
    let mut resumed = story.resume(&p.save().unwrap()).unwrap();
    p.choose("cross").unwrap();
    resumed.choose("cross").unwrap();
    assert_eq!(resumed.save().unwrap(), p.save().unwrap());
    assert_eq!(p.journal(), resumed.journal());
    assert_eq!(
        resumed
            .journal()
            .iter()
            .map(|e| (e.stage_id, e.step))
            .collect::<Vec<_>>(),
        [
            ("start", 0),
            ("prepare", 0),
            ("lit", 1),
            ("wait", 1),
            ("return", 1),
            ("crossed", 2)
        ]
    );
    assert_eq!(resumed.journal()[5].outcome, Outcome::Completed);
    resumed.set_locale("").unwrap();
    assert_eq!(resumed.journal()[0].title, "Return home");
    assert!(resumed.journal_since(usize::MAX).is_empty());
    assert_eq!(
        story.resume(&resumed.save().unwrap()).unwrap().journal(),
        resumed.journal()
    );
}

#[test]
fn custom_entry_host_overrides_and_any_prerequisites() {
    let story = read(&package()).unwrap();
    let p = story.start_at("west").unwrap();
    assert_eq!(
        p.journal().iter().map(|e| e.stage_id).collect::<Vec<_>>(),
        ["late", "caught"]
    );
    assert_eq!(
        story.resume(&p.save().unwrap()).unwrap().journal(),
        p.journal()
    );
    let mut p = story.start();
    p.set_flag("ready", true).unwrap();
    p.set_variable("lamp", 1).unwrap();
    p.choose("cross").unwrap();
    let again = story.resume(&p.save().unwrap()).unwrap();
    assert_eq!(again.journal(), p.journal());
    assert_eq!(
        again
            .journal()
            .iter()
            .map(|e| e.stage_id)
            .collect::<Vec<_>>(),
        ["start", "prepare", "crossed", "caught"]
    );
}

#[test]
fn saves_rebuild_progress_only_from_the_bound_route() {
    let story = read(&package()).unwrap();
    let mut p = story.start();
    p.choose("light").unwrap();
    p.choose("cross").unwrap();
    let mut data: Value = serde_json::from_slice(&p.save().unwrap()).unwrap();
    assert_eq!(
        data["journal"],
        json!({"startSceneId":"quay","choices":[0,1]})
    );
    assert!(!data.to_string().contains("crossed"));
    for trail in [
        json!(null),
        json!({"startSceneId":"quay","choices":[0]}),
        json!({"startSceneId":"quay","choices":[0,1,1]}),
        json!({"startSceneId":"quay","choices":[0,2]}),
        json!({"startSceneId":"quay","choices":[0,1],"stages":["lit"]}),
        json!({"startSceneId":"quay","choices":vec![0;100_001]}),
    ] {
        data["journal"] = trail;
        assert!(story.resume(data.to_string().as_bytes()).is_err());
    }
    data.as_object_mut().unwrap().remove("journal");
    assert!(story.resume(data.to_string().as_bytes()).is_err());
    let legacy = Story::from_json(include_bytes!("../examples/ferry.json")).unwrap();
    let mut old: Value = serde_json::from_slice(&legacy.start().save().unwrap()).unwrap();
    assert!(old.get("journal").is_none());
    old["journal"] = json!(null);
    assert!(legacy.resume(old.to_string().as_bytes()).is_err());
}

#[test]
fn shipped_stages_require_valid_targets_locales_and_dependencies() {
    for (path, replacement) in [
        ("/0/stages", json!([])),
        ("/0/id", json!("wait")),
        ("/0/translations", json!({"FR":"a","fr":"b"})),
        ("/0/stages/0/translations", json!({"fr":"  "})),
        ("/0/stages/0/translations", json!({"de":"Text"})),
        ("/0/stages/0/text", json!("  ")),
        ("/0/stages/0/trigger", json!(null)),
        ("/0/stages/0/trigger/target", json!("light")),
        ("/0/stages/2/trigger/target", json!("quay")),
        ("/0/stages/0/requires", json!(["start"])),
        ("/0/stages/0/requires", json!(["lit"])),
        ("/0/stages/1/requires", json!(["start", "start"])),
        ("/1/stages/0/requires", json!(["lit"])),
        ("/1/stages/0/requires", json!(vec!["lit"; 65])),
    ] {
        let mut p = package();
        *p["objectives"].pointer_mut(path).unwrap() = replacement;
        assert!(read(&p).is_err(), "{path}");
    }
    let mut p = package();
    p["objectives"][0]["stages"][0]["notes"] = json!("internal");
    assert!(read(&p).is_err());
}

#[test]
fn a_large_localized_title_cannot_expand_without_bound() {
    let mut p = package();
    let goal = &mut p["objectives"][0];
    goal["translations"] = json!({"fr":"a".repeat(65536)});
    let stage = goal["stages"][0].clone();
    goal["stages"] = (0..129)
        .map(|id| {
            let mut s = stage.clone();
            s["id"] = json!(format!("item{id}"));
            s
        })
        .collect();
    assert!(read(&p).is_err());
}

#[test]
fn migration_rebuilds_journal_and_consumed_choices_by_identity_in_the_new_order() {
    let mut pkg = package();
    pkg["scenes"][0]["choices"][0]["once"] = json!(true);
    let old = read(&pkg).unwrap();
    let mut player = old.start();
    player.choose("light").unwrap();
    player.set_flag("ready", false).unwrap();
    let original = player.save().unwrap();
    pkg["scenes"][0]["choices"]
        .as_array_mut()
        .unwrap()
        .reverse();
    pkg["scenes"].as_array_mut().unwrap().reverse();
    pkg["objectives"][0]["stages"][2]["text"] = json!("Light restored.");
    pkg["revision"] = json!(5);
    let next = read(&pkg).unwrap();
    let migrated = player.migrate(&next).unwrap();
    assert_eq!(migrated.journal()[2].text, "Light restored.");
    assert!(!migrated.can_choose("light"));
    assert_eq!(migrated.values()["charge"], 1);
    let saved = migrated.save().unwrap();
    let mut resumed = next.resume(&saved).unwrap();
    assert_eq!(resumed.taken(), migrated.taken());
    assert_eq!(resumed.journal(), migrated.journal());
    resumed.set_flag("ready", true).unwrap();
    resumed.choose("cross").unwrap();
    assert_eq!(resumed.scene().id, "west");
    let mut changed = pkg.clone();
    changed["scenes"][1]["choices"][1]["target"] = json!("west");
    assert!(player.migrate(&read(&changed).unwrap()).is_err());
    pkg["objectives"][1]["stages"][0]["outcome"] = json!("completed");
    assert!(player.migrate(&read(&pkg).unwrap()).is_err());
    assert_eq!(player.save().unwrap(), original);
}
