use plotema_core::Store;
use serde_json::{Value, json};

fn setup() -> (Store, Value) {
    let mut db = Store::open(":memory:").unwrap();
    let media=db.call("putAsset",json!({
        "mime":"image/png",
        "base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    })).unwrap();
    let translated = json!({"pt-BR":{"status":"final","text":"farol aceso"},"fr":{"status":"final","text":"feu de port"},"de":{"status":"draft","text":"Leuchtfeuer"}});
    let mut p = json!({"id":"p","revision":0,"updatedAt":0,"title":"The signal","titlePage":{"contact":"editorial-contact"},
        "characters":[
            {"id":"same","name":"Ro Finch","description":"Beacon keeper","color":"#debbbb",
                "profile":{"aliases":"Captain","occupation":"Pilot","pronunciation":"Row","notes":"Beacon sketch",
                "fields":[{"name":"Insignia","value":"Silver badge"}],"portrait":"map","assetIds":["map"]}},
            {"id":"second","name":"Lee Hall","description":"","color":"#bbbbbb"}
        ],
        "locations":[{"id":"same","name":"The beach","description":"A beacon on the headland","mapId":"map"}],
        "assets":[{"id":"map","name":"Map of the inlet","description":"Beacon diagram","hash":media["hash"],"mime":media["mime"],"bytes":media["bytes"]}],
        "variables":[{"id":"same","name":"Weather","description":"Beacon visibility","kind":"enum","options":["Overcast","Clear sky"],"initial":0}],
        "lineFields":[
            {"id":"room","name":"Studio","kind":"text"},
            {"id":"safety","name":"Safety take","kind":"switch"},
            {"id":"mic","name":"Microphone","kind":"list","options":[{"id":"one","name":"Overhead"},{"id":"two","name":"Wireless"}]},
            {"id":"length","name":"Seconds","kind":"number"}
        ],
        "outline":[{"type":"group","id":"chapter","kind":"chapter","title":"Return home","summary":"Beacon duty",
            "children":[{"type":"group","id":"inner","kind":"sequence","title":"High tide","summary":"First call","children":[{"type":"scene","id":"same"}]}]},
            {"type":"scene","id":"end"}]
    });
    let recorded = json!({"voice":"recorded","translations":translated});
    let mut meta = recorded.clone();
    meta["listener"] = json!("second");
    meta["direction"] = json!("Face the beacon");
    meta["tags"] = json!("pier, night");
    meta["assignee"] = json!("Morgan");
    meta["values"] = json!({"room":"Booth west","safety":false,"mic":"one","length":24});
    p["scenes"] = json!([
        {"id":"same","title":"Pier","heading":"EXT. BEACON","productionNumber":"14A","section":"Sea wall",
         "synopsis":"A distant light","notes":"Beacon shifts","status":"final",
         "castIds":["same"],"locationId":"same","storylineIds":["same"],"assetIds":["map"],
         "blocks":[
            {"kind":"parenthetical","id":"cue","text":"(quietly)","speaker":"","meta":{"translations":translated}},
            {"kind":"dialogue","id":"line","text":"Follow the beacon.","speaker":"same","meta":meta},
            {"kind":"dialogue","id":"later","text":"Do you see it?","speaker":"second","meta":recorded},
            {"kind":"action","id":"fog","text":"Fog drifts across the sea.","speaker":"","meta":{"translations":translated}}
         ],
         "choices":[{"id":"cross","target":"end","label":"Trust the beacon","condition":"foggy","effect":"!foggy",
            "logic":{"mode":"all","tests":[{"variable":"same","op":"eq","value":0}],"effects":[{"variable":"same","op":"set","value":1}]},
            "translations":translated}]},
        {"id":"end","title":"Landing","heading":"","synopsis":"","notes":"","status":"draft","blocks":[],"choices":[]}
    ]);
    p["storylines"] = json!([{"id":"same","title":"The homecoming","summary":"Beacon at sea","status":"draft","color":"#00adee",
        "beats":[{"id":"beat","title":"Last signal","description":"Beacon call","status":"review","sceneId":"same"}]}]);
    p["relationships"] = json!([{"id":"pair","from":"same","to":"second","label":"Beacon crew","description":"Night shift",
        "turns":[{"id":"turn","sceneId":"same","label":"Beacon rivals","description":"Working alone"}]}]);
    p["events"] = json!([
        {"id":"first","title":"First crossing","description":"","branch":"","color":"#eeddcc","status":"review","duration":5,"characterIds":[],"storylineIds":[],"after":[]},
        {"id":"next","title":"Return trip","description":"Beacon failure","branch":"Storm route","color":"#abcdef","status":"draft","duration":5,
        "characterIds":["same"],"storylineIds":["same"],"locationId":"same","sceneId":"same","after":[{"eventId":"first","delay":3}]}
    ]);
    p["objectives"] = json!([{
        "id":"obj","title":"Fix the beacon","notes":"Send a warning","published":true,"characterId":"same","locationId":"same","storylineId":"same","translations":translated,
        "stages":[
            {"id":"warning","title":"Light spotted","notes":"Beacon enabled","text":"Look for the beacon","outcome":"active","trigger":{"kind":"scene","target":"same"},"mode":"all","requires":[],"translations":translated},
            {"id":"arrival","title":"Arrival confirmed","notes":"Check the beam","text":"Beacon found","outcome":"completed","trigger":{"kind":"choice","target":"cross"},"mode":"all","requires":["warning"],"translations":translated}
        ]
    }]);
    p["world"] = json!({"templates":[{"id":"prop","name":"Costume","color":"#facbda","fields":[
        {"id":"size","name":"Size","kind":"number"},{"id":"wet","name":"Wet","kind":"switch"},
        {"id":"state","name":"Condition","kind":"list","options":[{"id":"wear","name":"Torn"},{"id":"new","name":"Pristine"}]},
        {"id":"story","name":"Care","kind":"paragraph"}
    ]}],"entries":[{
        "id":"same","name":"Stationmaster’s uniform","description":"Beacon motif","aliases":"Blue uniform","tags":"navy, blue",
        "templateId":"prop","status":"draft","values":{"size":32,"wet":false,"state":"wear","story":"Dry clean only"},
        "assetIds":["map"],"cover":"map","links":[{"kind":"scene","target":"same","label":"Appears in"},
            {"kind":"location","target":"same","label":"Stored at"},{"kind":"character","target":"same","label":"Owned by"},
            {"kind":"storyline","target":"same","label":""},{"kind":"variable","target":"same","label":""}]
    }]});
    let saved = db.call("save", json!({"project":p})).unwrap();
    (db, saved)
}

fn find(db: &mut Store, query: Value) -> Vec<Value> {
    let result = db
        .call(
            "projectSearch",
            json!({"id":"p","revision":1,"query":query,"limit":100}),
        )
        .unwrap();
    let hits = result["hits"].as_array().unwrap().clone();
    assert_eq!(hits.len(), result["total"].as_u64().unwrap() as usize);
    hits
}

fn replace(db: &mut Store, query: Value) -> Value {
    db.call(
        "projectReplace",
        json!({"id":"p","revision":1,"query":query,"selection":{"all":true,"ordinals":[]}}),
    )
    .unwrap()
}

#[test]
fn edits_to_spoken_words_direction_and_preceding_cue_reset_only_the_affected_approvals() {
    let (mut db, saved) = setup();
    for (area, text) in [
        ("script", "Follow"),
        ("production", "Face"),
        ("script", "quietly"),
    ] {
        let update = replace(
            &mut db,
            json!({"text":text,"replacement":"Different","areas":[area]}),
        );
        assert_eq!(update["changed"], 1);
        let scene = &update["project"]["scenes"][0];
        let blocks = &scene["blocks"];
        assert_eq!(scene["status"], "final");
        let meta = &blocks[1]["meta"];
        assert_eq!(meta["status"], "review");
        assert_eq!(meta["voice"], "pickup");
        assert_eq!(meta["translations"]["fr"]["status"], "review");
        assert_eq!(meta["translations"]["pt-BR"]["status"], "review");
        assert_eq!(meta["translations"]["de"]["status"], "draft");
        assert_eq!(blocks[2], saved["scenes"][0]["blocks"][2]);
        assert_eq!(
            blocks[0]["meta"]["translations"]["fr"]["status"],
            if text == "quietly" { "review" } else { "final" }
        );
    }
    let unchanged = replace(
        &mut db,
        json!({"text":"Follow","replacement":"Follow","areas":["script"]}),
    );
    assert_eq!(unchanged["changed"], 0);
    assert_eq!(unchanged["project"], saved);
    let spaced = replace(
        &mut db,
        json!({"text":"(quietly)","replacement":"  (quietly)  ","areas":["script"]}),
    );
    assert_eq!(
        spaced["project"]["scenes"][0]["blocks"][1],
        saved["scenes"][0]["blocks"][1]
    );
    let action = replace(
        &mut db,
        json!({"text":"Fog drifts","replacement":"Mist settles","areas":["script"]}),
    );
    let meta = &action["project"]["scenes"][0]["blocks"][3]["meta"];
    assert_eq!(meta["translations"]["fr"]["status"], "review");
    assert!(meta.get("status").is_none());
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), saved);
}

#[test]
fn localized_edits_keep_the_existing_tag_and_recording_and_touch_only_matching_targets() {
    let (mut db, saved) = setup();
    let query = json!({"text":"farol aceso","replacement":"luz acesa","locale":"PT-br"});
    let hits = find(&mut db, query.clone());
    assert_eq!(hits.len(), 8);
    assert!(hits.iter().all(|h| h["field"] == "translation"
        && h["detail"] == "pt-BR"
        && h["locale"] == "pt-BR"
        && h["editable"] == true));
    let mut scoped = query.clone();
    scoped["speakerId"] = json!("same");
    scoped["kinds"] = json!(["dialogue"]);
    let mut expected = saved.clone();
    expected["scenes"][0]["blocks"][1]["meta"]["translations"]["pt-BR"] =
        json!({"text":"luz acesa","status":"review"});
    let update = replace(&mut db, scoped);
    assert_eq!(update["changed"], 1);
    assert_eq!(update["project"], expected);
    let all = replace(&mut db, query);
    assert_eq!(all["changed"], 8);
    let p = &all["project"];
    for item in [
        &p["scenes"][0]["blocks"][1]["meta"],
        &p["scenes"][0]["choices"][0],
        &p["objectives"][0],
        &p["objectives"][0]["stages"][1],
    ] {
        assert_eq!(item["translations"]["pt-BR"]["status"], "review");
        assert_eq!(item["translations"]["fr"]["status"], "final");
        assert_eq!(item["translations"]["pt-BR"]["text"], "luz acesa");
    }
}

#[test]
fn replacement_is_limited_to_author_text_and_revalidates_the_complete_result() {
    let (mut db, saved) = setup();
    for text in [
        "Equipment",
        "Blue uniform",
        "Weather",
        "!foggy",
        "Torn",
        "24",
        "second",
        "High tide",
        "Dry clean only",
        "Silver badge",
        "The beach",
        "Ro Finch",
        "Storm route",
        "Pier",
        "recorded",
        "same",
    ] {
        let hits = find(
            &mut db,
            json!({"text":text,"replacement":"Other","words":true}),
        );
        assert!(hits.is_empty(), "{text} was writable: {hits:?}");
    }
    let query = json!({"text":"beacon","replacement":"lantern"});
    let preview = find(&mut db, query.clone());
    assert!(preview.iter().all(|hit| hit["editable"] == true));
    let update = replace(&mut db, query);
    assert_eq!(update["changed"], preview.len());
    let p = &update["project"];
    assert_eq!(p["revision"], saved["revision"]);
    assert_eq!(p["outline"][0]["summary"], "lantern duty");
    assert_eq!(p["scenes"][0]["heading"], "EXT. lantern");
    assert_eq!(p["scenes"][0]["choices"][0]["label"], "Trust the lantern");
    assert_eq!(p["objectives"][0]["title"], "Fix the lantern");
    assert_eq!(p["objectives"][0]["stages"][1]["text"], "lantern found");
    for item in [
        &p["scenes"][0]["choices"][0],
        &p["objectives"][0],
        &p["objectives"][0]["stages"][0],
        &p["objectives"][0]["stages"][1],
    ] {
        assert_eq!(item["translations"]["fr"]["status"], "review");
        assert_eq!(item["translations"]["de"]["status"], "draft");
    }
    for path in [
        "/scenes/0/choices/0/logic",
        "/scenes/0/blocks/1/meta/values",
        "/scenes/0/blocks/2",
        "/lineFields",
        "/world/entries/0/values",
        "/assets/0/hash",
    ] {
        assert_eq!(p.pointer(path), saved.pointer(path), "{path}");
    }
    let invalid = replace(
        &mut db,
        json!({"text":"Fix the beacon","replacement":"","areas":["objectives"]}),
    );
    assert_eq!(invalid["error"], "invalid");
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), saved);
}

#[test]
fn ordinals_refer_to_original_text_even_when_an_earlier_title_changes() {
    let (mut db, saved) = setup();
    let query = json!({"text":"beacon","replacement":"beacon beacon","areas":["objectives"]});
    let hits = find(&mut db, query.clone());
    let ordinal = |field: &str| {
        hits.iter()
            .find(|h| h["field"] == field && h["id"] != "warning")
            .unwrap()["ordinal"]
            .as_u64()
            .unwrap()
    };
    let update=db.call("projectReplace",json!({"id":"p","revision":1,"query":query,"selection":{"all":false,"ordinals":[ordinal("title"),ordinal("text")]}})).unwrap();
    assert_eq!(update["changed"], 2);
    let goal = &update["project"]["objectives"][0];
    assert_eq!(goal["title"], "Fix the beacon beacon");
    assert_eq!(goal["stages"][1]["text"], "beacon beacon found");
    assert_eq!(goal["stages"][0], saved["objectives"][0]["stages"][0]);
    assert_eq!(update["project"]["scenes"], saved["scenes"]);
}

#[test]
fn finds_distinct_entities_and_preserves_parent_and_scene_coordinates() {
    let (mut db, saved) = setup();
    let hits = find(&mut db, json!({"text":"beacon"}));
    assert_eq!(hits, find(&mut db, json!({"text":"beacon"})));
    for (area, kind, id, parent) in [
        ("script", "block", "line", None),
        ("scenes", "scene", "same", None),
        ("production", "block", "line", None),
        ("choices", "choice", "cross", None),
        ("characters", "character", "same", None),
        ("locations", "location", "same", None),
        ("assets", "asset", "map", None),
        ("structure", "group", "chapter", None),
        ("variables", "variable", "same", None),
        ("relationships", "relationship", "pair", None),
        ("relationships", "turn", "turn", Some("pair")),
        ("chronology", "event", "next", None),
        ("storylines", "storyline", "same", None),
        ("storylines", "beat", "beat", Some("same")),
        ("world", "entry", "same", None),
        ("objectives", "objective", "obj", None),
        ("objectives", "stage", "warning", Some("obj")),
    ] {
        let hit = hits
            .iter()
            .find(|h| {
                h["area"] == area && h["kind"] == kind && h["id"] == id && h["editable"] == true
            })
            .unwrap_or_else(|| panic!("missing {area} {kind} {id}"));
        assert_eq!(hit["parentId"].as_str(), parent);
        assert_eq!(
            hit["sceneId"].as_str(),
            matches!(kind, "block" | "choice" | "scene").then_some("same")
        );
    }
    let script = find(
        &mut db,
        json!({"text":"beacon","areas":["script"],"speakerId":"same","kinds":["dialogue"],"sceneIds":["same"]}),
    );
    assert_eq!(script.len(), 1);
    assert_eq!(script[0]["detail"], "Ro Finch");
    assert_eq!(script[0]["blockKind"], "dialogue");
    assert_eq!(script[0]["title"], "Pier");
    assert_eq!(find(&mut db, json!({"text":"High tide"}))[0]["id"], "inner");
    assert_eq!(
        find(&mut db, json!({"text":"14A"}))[0]["field"],
        "productionNumber"
    );
    assert_eq!(
        find(&mut db, json!({"text":"Sea wall"}))[0]["field"],
        "section"
    );
    for token in [
        saved["assets"][0]["hash"].as_str().unwrap(),
        "editorial-contact",
        "#debbbb",
    ] {
        assert!(find(&mut db, json!({"text":token})).is_empty());
    }
}

#[test]
fn reference_ids_can_repeat_across_domains_and_typed_values_resolve_to_labels() {
    let (mut db, _) = setup();
    let world = find(&mut db, json!({"text":"Blue uniform"}));
    assert_eq!(world.len(), 1);
    assert_eq!(world[0]["field"], "aliases");
    assert_eq!(world[0]["title"], "Stationmaster’s uniform");
    assert_eq!(world[0]["detail"], "Costume");
    for (area, field, value, detail) in [
        ("production", "customField", "Overhead", "Microphone"),
        ("production", "customField", "false", "Safety take"),
        ("production", "customField", "24", "Seconds"),
        ("production", "customField", "Booth west", "Studio"),
        ("characters", "customField", "Silver badge", "Insignia"),
        ("world", "customField", "Dry clean only", "Care"),
        ("world", "customField", "false", "Wet"),
        ("world", "customField", "Torn", "Condition"),
        ("world", "customField", "32", "Size"),
        ("choices", "condition", "Weather = Overcast", ""),
        ("choices", "effect", "Weather = Clear sky", ""),
        ("objectives", "requires", "Light spotted", "Fix the beacon"),
        (
            "objectives",
            "trigger",
            "Trust the beacon",
            "Fix the beacon",
        ),
        ("production", "listener", "Lee Hall", ""),
        ("production", "speaker", "Ro Finch", ""),
        ("chronology", "requires", "First crossing", ""),
        ("chronology", "branch", "Storm route", ""),
        ("world", "link", "The beach", "Costume"),
        ("world", "link", "The homecoming", "Costume"),
        ("world", "link", "Weather", "Costume"),
        ("world", "link", "Ro Finch", "Costume"),
        ("world", "link", "Pier", "Costume"),
        ("world", "attachment", "Map of the inlet", "Costume"),
        ("choices", "target", "Landing", ""),
        ("choices", "target", "end", ""),
    ] {
        let hits = find(&mut db, json!({"text":value,"areas":[area]}));
        assert!(
            hits.iter().any(|h| h["field"] == field
                && h["detail"].as_str().unwrap_or_default() == detail
                && h["editable"] == false),
            "{area} {value}: {hits:?}"
        );
    }
    for area in ["world", "characters", "locations"] {
        assert_eq!(
            find(&mut db, json!({"text":"Map of the inlet","areas":[area]})).len(),
            1
        );
    }
}
