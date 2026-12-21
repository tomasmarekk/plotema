use super::Store;
use crate::Error;
use rusqlite::ErrorCode;
use serde_json::{Value, json};
use std::fmt::Write;

#[test]
fn exhausted_database_rolls_back_first_shared_save_and_a_later_scene_edit() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("workspace.sqlite3");
    let mut store = Store::open(&file).unwrap();
    let scene = |id: &str| {
        json!({
            "id":id,"title":id,"status":"draft","synopsis":"","heading":"","notes":"",
            "blocks":[],"choices":[]
        })
    };
    let p = json!({"id":"p","revision":0,"updatedAt":0,"title":"Draft","characters":[],
        "scenes":[scene("first"),scene("second")]});
    let mut current = store.call("save", json!({"project":p})).unwrap();
    for stage in 1..=2 {
        let mut changed = current["scenes"][0].clone();
        let mut text = String::new();
        for n in 0..50_000 {
            write!(&mut text, "{stage}-{n:05} ").unwrap();
        }
        changed["notes"] = Value::String(text);
        let edit = json!({"id":"p","revision":stage,"scenes":[changed]});
        let pages: i64 = store
            .0
            .pragma_query_value(None, "page_count", |r| r.get(0))
            .unwrap();
        store
            .0
            .pragma_update(None, "max_page_count", pages)
            .unwrap();
        let Error::Database(err) = store.call("saveScenes", edit.clone()).unwrap_err() else {
            panic!("expected SQLite storage failure");
        };
        assert_eq!(err.sqlite_error_code(), Some(ErrorCode::DiskFull));
        drop(store);
        store = Store::open(&file).unwrap();
        assert_eq!(store.call("get", json!({"id":"p"})).unwrap(), current);
        if stage == 1 {
            assert!(
                !store
                    .0
                    .prepare("SELECT 1 FROM sqlite_schema WHERE name='scene_versions'")
                    .unwrap()
                    .exists([])
                    .unwrap()
            );
        } else {
            assert_eq!(
                store
                    .0
                    .query_row("SELECT count(*) FROM scene_versions", [], |r| r
                        .get::<_, i64>(0))
                    .unwrap(),
                2
            );
        }
        assert_eq!(
            store.call("saveScenes", edit).unwrap()["revision"],
            stage + 1
        );
        current = store.call("get", json!({"id":"p"})).unwrap();
        assert_eq!(current["scenes"][0], changed);
    }
}

fn script() -> Value {
    let scenes:Vec<_>=(0..97).map(|i|json!({
        "id":format!("s{i}"),"title":format!("Station {i}"),
        "status":"draft","heading":"","synopsis":"",
        "notes": if i==96 { "x".repeat(300_000) } else { String::new() },
        "blocks":[{"id":format!("b{i}"),"kind":"dialogue","text":"The train is here.","speaker":"lee",
            "meta":{"translations":{"fr":{"text":"Le train est là.","status":"final"}}}}],
        "choices":[{"id":format!("c{i}"),"target":"s0","label":"Return to port","condition":"","effect":""}]
    })).collect();
    json!({"id":"p","revision":0,"updatedAt":0,"title":"The night train","scenes":scenes,
        "characters":[{"id":"lee","name":"Lee","description":"","color":"#227799"}]})
}

fn start(store: &mut Store) -> Value {
    store.call("save", json!({"project":script()})).unwrap()
}

fn apply(store: &mut Store, revision: i64, scenes: Vec<Value>) -> crate::Result<Value> {
    store.call(
        "saveScenes",
        json!({"id":"p","revision":revision,"scenes":scenes}),
    )
}

fn event_log(store: &Store) -> Vec<(String, i64, i64, Option<String>)> {
    store.0.prepare("SELECT line_id,revision,flags,locales FROM line_history_events ORDER BY revision,line_id").unwrap()
        .query_map([],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).unwrap()
        .collect::<rusqlite::Result<_>>().unwrap()
}

#[test]
fn disjoint_scene_edits_match_full_saves_without_reading_other_groups() {
    let mut quick = Store::open(":memory:").unwrap();
    let mut full = Store::open(":memory:").unwrap();
    let original = start(&mut quick);
    let mut project = start(&mut full);
    for rev in 1..=10 {
        let a = &mut project["scenes"][39];
        a["title"] = json!(format!("Departure {rev}"));
        a["blocks"][0]["text"] = json!(format!("Where is the \"last\" train? 🚂 {rev}"));
        if rev == 1 {
            let moved = a["blocks"].as_array_mut().unwrap().remove(0);
            a["blocks"] = json!([{"id":"signal","kind":"action","text":"A whistle.","speaker":""}]);
            project["scenes"][83]["blocks"]
                .as_array_mut()
                .unwrap()
                .push(moved);
        }
        project["scenes"][83]["choices"][0]["target"] = json!(format!("s{rev}"));
        project["scenes"][40]["notes"] = json!(format!("Sound cue {rev}"));
        let changes = [83, 39, 40].map(|i| project["scenes"][i].clone()).to_vec();
        super::scenes::GROUP_READS.set(0);
        let ack = apply(&mut quick, rev, changes).unwrap();
        // Scenes 39 and 40 share a group but fall on different directory pages.
        assert_eq!(super::scenes::GROUP_READS.get(), 2);
        assert_eq!(ack["revision"], rev + 1);
        project = full.call("save", json!({"project":project})).unwrap();
        let mut actual = quick
            .call("get", json!({"id":"p","revision":rev+1}))
            .unwrap();
        assert_eq!(actual["updatedAt"], ack["updatedAt"]);
        actual["updatedAt"] = project["updatedAt"].clone();
        assert_eq!(actual, project);
        let row = quick
            .call("scriptPage", json!({"id":"p","query":"Departure"}))
            .unwrap();
        assert_eq!(row["rows"][0]["title"], project["scenes"][39]["title"]);
        assert_eq!(row["rows"][0]["position"], 39);
    }
    assert_eq!(
        project["scenes"][83]["blocks"][1]["meta"]["translations"]["fr"]["status"],
        "review"
    );
    assert_eq!(event_log(&quick), event_log(&full));
    assert_eq!(
        quick.call("get", json!({"id":"p","revision":1})).unwrap(),
        original
    );
    let noop = apply(&mut quick, 11, vec![project["scenes"][40].clone()]).unwrap();
    assert_eq!(noop["revision"], 11);
}

#[test]
fn incremental_validation_checks_global_ids_timing_and_cross_scene_links() {
    let mut store = Store::open(":memory:").unwrap();
    let p = start(&mut store);
    let scene = &p["scenes"][42];
    for (path, value) in [
        ("/blocks/0/id", json!("c70")),
        ("/blocks/0/speaker", json!("ghost")),
        ("/choices/0/target", json!("ghost")),
        ("/title", json!("\n")),
        ("/blocks/0/meta", json!({"listener":"ghost"})),
        (
            "/blocks/0/meta",
            json!({"translations":{"en":{"text":"Hello","status":"draft"},"EN":{"text":"Hi","status":"draft"}}}),
        ),
        (
            "/choices/0",
            json!({"id":"c42","label":"Elsewhere","target":"s1","condition":"","effect":"","prior":{"mode":"all","tests":[{"choice":"unknown","taken":true}]}}),
        ),
    ] {
        let mut changed = scene.clone();
        *changed.pointer_mut(path).unwrap() = value;
        assert!(
            matches!(apply(&mut store, 1, vec![changed]), Err(Error::Invalid(_))),
            "{path}"
        );
    }
    let mut timed = scene.clone();
    timed["blocks"][0]["timing"] = json!({"audioId":"ghost"});
    assert!(matches!(
        apply(&mut store, 1, vec![timed]),
        Err(Error::Invalid(_))
    ));
    let mut edited = scene.clone();
    edited["blocks"]
        .as_array_mut()
        .unwrap()
        .push(json!({"kind":"action","id":"added","speaker":"","text":"Wait."}));
    assert_eq!(
        apply(&mut store, 1, vec![edited.clone()]).unwrap()["revision"],
        2
    );
    let mut other = p["scenes"][70].clone();
    other["blocks"][0]["id"] = json!("added");
    assert!(matches!(
        apply(&mut store, 2, vec![other.clone()]),
        Err(Error::Invalid(_))
    ));
    apply(&mut store, 2, vec![scene.clone()]).unwrap();
    assert_eq!(apply(&mut store, 3, vec![other]).unwrap()["revision"], 4);
}

#[test]
fn anchor_removal_and_number_changes_are_validated_against_the_complete_script() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = script();
    p["facts"] = json!([{"id":"f","title":"Ticket found","notes":"","initial":[],
        "events":[{"id":"e","kind":"learn","blockId":"b3","characterId":"lee"}]}]);
    p["scenes"][58]["productionNumber"] = json!("81A");
    let p = store.call("save", json!({"project":p})).unwrap();
    let mut next = p["scenes"][3].clone();
    next["blocks"] = json!([]);
    assert!(matches!(
        apply(&mut store, 1, vec![next]),
        Err(Error::Invalid(_))
    ));
    let mut next = p["scenes"][3].clone();
    next["productionNumber"] = json!("81a");
    assert!(matches!(
        apply(&mut store, 1, vec![next]),
        Err(Error::Invalid(_))
    ));
    assert_eq!(store.call("get", json!({"id":"p"})).unwrap(), p);
}

#[test]
fn character_links_page_header_records_without_reading_scene_groups() {
    let mut store = Store::open(":memory:").unwrap();
    let mut book = script();
    let entries:Vec<_> = (0..15).map(|i|json!({
        "id":format!("entry{i}"),"templateId":"type","name":format!("Entry {i}"),
        "description":"Unrelated material","aliases":"","tags":"","status":"draft","values":{},
        "links":[{"kind":if i==2 {"scene"} else {"character"},"target":if i==2 {"s0"} else {"lee"},"label":format!("Credit {i}")}],
        "assetIds":[]
    })).collect();
    book["world"] = json!({"templates":[{"id":"type","name":"Sources","color":"#556677","fields":[]}],"entries":entries});
    book["events"] = json!([
        {"id":"a","title":"Later","description":"","color":"#556677","status":"draft","duration":5,
        "branch":"","characterIds":["lee"],"storylineIds":[],"after":[]},
        {"id":"b","title":"First","description":"","color":"#556677","status":"draft","duration":5,"start":5,
        "branch":"","characterIds":["lee"],"storylineIds":[],"after":[]}
    ]);
    book["objectives"] = json!([{"id":"rescue","title":"Find the key","notes":"Unused notes","published":false,
       "characterId":"lee","stages":[{"id":"done","title":"Find","text":"","notes":"","outcome":"completed","mode":"all","requires":[]}]}]);
    store
        .call("createPagedScript", json!({"project":book}))
        .unwrap();
    let query = |revision, character: &str, offset| json!({"id":"p","revision":revision,"view":{"kind":"links","characterId":character,"offset":offset}});
    super::scenes::GROUP_READS.set(0);
    let first = store.call("scriptCharacters", query(1, "lee", 0)).unwrap();
    assert_eq!(first["total"], 14);
    assert_eq!(first["entries"], 15);
    assert_eq!(first["rows"].as_array().unwrap().len(), 6);
    assert_eq!(first["rows"][2]["id"], "entry3");
    assert_eq!(
        first["chronology"],
        json!({"first":"b","count":2,"field":"character","id":"lee"})
    );
    assert_eq!(first["objective"], json!({"id":"rescue","count":1}));
    assert!(!first.to_string().contains("Unrelated material"));
    let last = store.call("scriptCharacters", query(1, "lee", 12)).unwrap();
    assert_eq!(last["rows"].as_array().unwrap().len(), 2);
    assert_eq!(
        last["rows"][1],
        json!({"id":"entry14","name":"Entry 14","template":"Sources","label":"Credit 14"})
    );
    for args in [
        query(1, "lee", 1),
        query(1, "lee", 18),
        query(1, "missing", 0),
        query(2, "lee", 0),
    ] {
        assert!(store.call("scriptCharacters", args).is_err());
    }
    assert_eq!(super::scenes::GROUP_READS.get(), 0);
}

#[test]
fn dialogue_filters_follow_cues_not_names_and_share_the_search_projection() {
    use super::scenes::GROUP_READS;
    for paged in [false, true] {
        let mut store = Store::open(":memory:").unwrap();
        let mut book = script();
        book["characters"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"lee2","name":"Lee","description":"","color":"#996633"}));
        for (n, scene) in book["scenes"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .enumerate()
        {
            let line = &mut scene["blocks"][0];
            line["meta"]["listener"] = json!("lee2");
            if n == 1 {
                line["speaker"] = json!("lee2");
                line["meta"]["listener"] = json!("lee");
                line["meta"]["voice"] = json!("pickup");
                line["text"] = json!("İstanbul, café.");
            } else if n == 2 {
                line["meta"]["voice"] = json!("recorded");
            } else if n == 3 {
                line.as_object_mut().unwrap().remove("meta");
            }
        }
        book["scenes"][0]["blocks"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"aside","text":"Quiet","speaker":"","kind":"action"}));
        if paged {
            let scenes = book["scenes"].take();
            book["scenes"] = json!([]);
            let mut text =
                json!({"format":"plotema-script/1","sceneCount":97,"project":book}).to_string();
            for scene in scenes.as_array().unwrap() {
                write!(&mut text, "\n{scene}").unwrap();
            }
            store.import_paged(text.as_bytes()).unwrap();
        } else {
            store.call("save", json!({"project":book})).unwrap();
        }
        let cues = store
            .call(
                "scriptCharacters",
                json!({"id":"p","revision":1,"view":{"kind":"speakers","query":"lee"}}),
            )
            .unwrap();
        assert_eq!(cues["matches"], 2);
        assert_eq!(cues["rows"][1]["duplicate"], true);
        let mut request = json!({"id":"p","revision":1,"text":true,"lineFilter":{"speaker":"lee","listener":"lee2"}});
        let page = store.call("scriptPage", request.clone()).unwrap();
        assert_eq!(page["matches"], 95);
        assert_eq!(page["rows"][0]["line"]["name"], "Lee");
        assert_eq!(page["rows"][0]["line"]["excerpt"]["match"], "");
        assert_eq!(
            page["rows"][0]["line"]["excerpt"]["after"],
            "The train is here."
        );
        assert!(page["rows"][0]["line"].get("meta").is_none());
        GROUP_READS.set(0);
        request["lineFilter"]["bothWays"] = json!(true);
        request["offset"] = json!(80);
        let final_page = store.call("scriptPage", request.clone()).unwrap();
        assert_eq!(final_page["matches"], 96);
        assert_eq!(final_page["rows"][15]["line"]["id"], "b96");
        request["offset"] = json!(0);
        request["query"] = json!("CAFE\u{301}");
        request["lineFilter"]["voice"] = json!("pickup");
        let cafe = store.call("scriptPage", request.clone()).unwrap();
        assert_eq!(cafe["matches"], 1);
        assert_eq!(cafe["rows"][0]["line"]["speaker"], "lee2");
        assert_eq!(cafe["rows"][0]["line"]["excerpt"]["match"], "café");
        request["query"] = json!("");
        for (filter, n) in [
            (json!({"voice":"pending"}), 95),
            (json!({"voice":"recorded"}), 1),
            (json!({"listener":"lee"}), 1),
            (json!({"kind":"action"}), 1),
            (json!({"kind":"dialogue"}), 97),
            (json!({"speaker":"missing"}), 0),
        ] {
            request["lineFilter"] = filter;
            assert_eq!(
                store.call("scriptPage", request.clone()).unwrap()["matches"],
                n
            );
        }
        assert_eq!(GROUP_READS.get(), 0);
        for f in [
            json!({"speaker":""}),
            json!({"bothWays":true,"speaker":"lee"}),
            json!({"kind":"action","voice":"pickup"}),
            json!({"unknown":true}),
        ] {
            request["lineFilter"] = f;
            assert!(store.call("scriptPage", request.clone()).is_err());
        }
        for extra in [
            json!({"text":false}),
            json!({"locate":"s0"}),
            json!({"revision":0}),
        ] {
            let mut req = json!({"id":"p","text":true,"lineFilter":{"kind":"dialogue"}});
            req.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            assert!(store.call("scriptPage", req).is_err());
        }
    }
}

#[test]
fn first_paragraph_save_after_reopen_updates_only_its_directory_page() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("reader.sqlite3");
    let previous = start(&mut Store::open(&path).unwrap());
    let mut store = Store::open(&path).unwrap();
    // Even an upsert with identical contents would have rebuilt this page.
    store
        .0
        .execute_batch(
            "CREATE TEMP TRIGGER no_rebuild BEFORE INSERT ON script_directory
             WHEN NEW.page=0 BEGIN SELECT RAISE(ABORT,'unrelated page rebuilt'); END;",
        )
        .unwrap();
    let change = json!({"id":"p","revision":1,"position":53,"sceneId":"s53",
        "lineId":"b53","text":"Meet me at the east gate."});
    let saved = store.call("saveParagraph", change).unwrap();
    assert_eq!(saved["revision"], 2);
    let mut expected = previous.clone();
    expected["revision"] = json!(2);
    expected["updatedAt"] = saved["updatedAt"].clone();
    expected["scenes"][53]["blocks"][0]["text"] = json!("Meet me at the east gate.");
    expected["scenes"][53]["blocks"][0]["meta"]["translations"]["fr"]["status"] = json!("review");
    drop(store);
    let mut reopened = Store::open(&path).unwrap();
    assert_eq!(reopened.call("get", json!({"id":"p"})).unwrap(), expected);
    assert_eq!(
        reopened
            .call("get", json!({"id":"p","revision":1}))
            .unwrap(),
        previous
    );
}

#[test]
fn searching_a_script_does_not_certify_it_for_a_cold_edit() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("cold.sqlite3");
    start(&mut Store::open(&path).unwrap());
    let mut reader = Store::open(&path).unwrap();
    let page = reader
        .call("scriptPage", json!({"id":"p","text":true,"query":"train"}))
        .unwrap();
    assert_eq!(page["matches"], 97);
    // A separate connection damages an unrelated group after the search.
    rusqlite::Connection::open(&path).unwrap().execute(
        "UPDATE scene_versions SET content=x'00' WHERE rowid=(SELECT max(rowid) FROM scene_versions)", []
    ).unwrap();
    let result = reader.call(
        "saveParagraph",
        json!({"id":"p","revision":1,"position":0,
        "sceneId":"s0","lineId":"b0","text":"Please step back."}),
    );
    assert!(matches!(result, Err(Error::Corrupt)));
    assert_eq!(reader.call("list", json!({})).unwrap()[0]["revision"], 1);
}

#[test]
fn database_changes_invalidate_a_verified_head_even_when_its_revision_is_unchanged() {
    let directory = tempfile::tempdir().unwrap();
    for external in [false, true] {
        let path = directory.path().join(format!("writer-{external}.sqlite3"));
        let mut store = Store::open(&path).unwrap();
        let p = start(&mut store);
        let break_group = "UPDATE scene_versions SET content=x'00' WHERE rowid=(SELECT max(rowid) FROM scene_versions)";
        if external {
            rusqlite::Connection::open(&path)
                .unwrap()
                .execute(break_group, [])
                .unwrap();
        } else {
            store.0.execute(break_group, []).unwrap();
        }
        let mut edit = p["scenes"][0].clone();
        edit["notes"] = json!("A second whistle.");
        assert!(matches!(
            apply(&mut store, 1, vec![edit]),
            Err(Error::Corrupt)
        ));
        assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 1);
    }
}

#[test]
fn approval_changes_and_revision_digits_count_towards_the_full_size_limit() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = start(&mut store);
    for revision in 1..9 {
        p["scenes"][1]["title"] = json!(format!("Track {revision}"));
        apply(&mut store, revision, vec![p["scenes"][1].clone()]).unwrap();
    }
    p = store.call("get", json!({"id":"p"})).unwrap();
    assert_eq!(p["revision"], 9);
    p["scenes"][1]["blocks"][0]["text"] = json!("\nThe doors close. 🚆");
    let room = crate::model::MAX_BYTES - serde_json::to_vec(&p).unwrap().len();
    // 9 -> 10 and final -> review add exactly two bytes after validation.
    p["scenes"][1]["notes"] = json!("v".repeat(room - 1));
    assert!(matches!(
        apply(&mut store, 9, vec![p["scenes"][1].clone()]),
        Err(Error::Invalid("Project exceeds 8 MiB"))
    ));
    assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 9);
    p["scenes"][1]["notes"] = json!("v".repeat(room - 2));
    apply(&mut store, 9, vec![p["scenes"][1].clone()]).unwrap();
    let head = store.call("get", json!({"id":"p"})).unwrap();
    assert_eq!(
        serde_json::to_vec(&head).unwrap().len(),
        crate::model::MAX_BYTES
    );
    assert_eq!(
        head["scenes"][1]["blocks"][0]["meta"]["translations"]["fr"]["status"],
        "review"
    );
}

#[test]
fn failure_after_directory_update_rolls_back_the_new_groups_and_all_revision_indexes() {
    let mut store = Store::open(":memory:").unwrap();
    store
        .0
        .execute_batch(
            "CREATE TRIGGER reject_line AFTER INSERT ON line_history_events
        WHEN NEW.revision=2 BEGIN SELECT RAISE(ABORT,'test'); END;",
        )
        .unwrap();
    let p = start(&mut store);
    let groups = |store: &Store| {
        store
            .0
            .query_row("SELECT count(*) FROM scene_versions", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap()
    };
    let before = groups(&store);
    let events = event_log(&store);
    let mut changed = p["scenes"][0].clone();
    changed["title"] = json!("Another pier");
    changed["blocks"][0]["text"] = json!("Step back from the platform.");
    super::scenes::GROUP_READS.set(0);
    assert!(matches!(
        apply(&mut store, 1, vec![changed.clone()]),
        Err(Error::Database(_))
    ));
    assert_eq!(super::scenes::GROUP_READS.get(), 1);
    assert_eq!(event_log(&store), events);
    assert_eq!(groups(&store), before);
    let page = store
        .call("scriptPage", json!({"id":"p","revision":1}))
        .unwrap();
    assert_eq!(page["rows"][0]["title"], p["scenes"][0]["title"]);
    assert_eq!(store.call("get", json!({"id":"p"})).unwrap(), p);
    store.0.execute_batch("DROP TRIGGER reject_line").unwrap();
    assert_eq!(apply(&mut store, 1, vec![changed]).unwrap()["revision"], 2);
}

fn reconcile(store: &mut Store, base: i64, scenes: Vec<Value>) -> crate::Result<Value> {
    store.call(
        "saveScenes",
        json!({"id":"p","revision":base,"scenes":scenes,"reconcile":true}),
    )
}

#[test]
fn independent_writers_share_a_group_without_reading_the_rest_of_the_script() {
    let mut store = Store::open(":memory:").unwrap();
    let p = start(&mut store);
    let mut peer = p["scenes"][0].clone();
    peer["blocks"][0]["text"] = json!("There is no service tonight.");
    apply(&mut store, 1, vec![peer.clone()]).unwrap();
    let mut mine = p["scenes"][1].clone();
    mine["notes"] = json!("Start on the platform.");
    assert!(matches!(
        apply(&mut store, 1, vec![mine.clone()]),
        Err(Error::Conflict)
    ));
    super::scenes::GROUP_READS.with(|count| count.set(0));
    let ack = reconcile(&mut store, 1, vec![mine.clone()]).unwrap();
    assert_eq!(super::scenes::GROUP_READS.with(|count| count.get()), 3);
    assert_eq!(ack["revision"], 3);
    peer["blocks"][0]["meta"]["translations"]["fr"]["status"] = json!("review");
    assert_eq!(ack["incoming"], json!([peer]));
    let mut other = p["scenes"][73].clone();
    other["blocks"][0]["text"] = json!("I saw the train leave.");
    let ack = reconcile(&mut store, 1, vec![other]).unwrap();
    assert_eq!(ack["revision"], 4);
    assert_eq!(ack["incoming"], json!([peer, mine]));
    let head = store.call("get", json!({"id":"p"})).unwrap();
    assert_eq!(head["scenes"][0], peer);
    assert_eq!(head["scenes"][1], mine);
    assert_eq!(
        head["scenes"][73]["blocks"][0]["meta"]["translations"]["fr"]["status"],
        "review"
    );
    assert_eq!(
        head["scenes"][73]["blocks"][0]["text"],
        "I saw the train leave."
    );
    assert_eq!(
        store.call("get", json!({"id":"p","revision":1})).unwrap(),
        p
    );
    assert_eq!(
        event_log(&store)
            .iter()
            .filter(|(_, rev, _, _)| *rev == 2)
            .count(),
        1
    );
    assert_eq!(
        event_log(&store)
            .iter()
            .filter(|(_, rev, _, _)| *rev == 4)
            .count(),
        1
    );
}

#[test]
fn overlapping_and_structural_writes_never_partially_reconcile() {
    for grouped in [false, true] {
        let mut store = Store::open(":memory:").unwrap();
        let mut source = script();
        if !grouped {
            source["scenes"].as_array_mut().unwrap().truncate(3);
        }
        let initial = store.call("save", json!({"project":source})).unwrap();
        let mut first = initial["scenes"][0].clone();
        first["notes"] = json!("Leave the station.");
        apply(&mut store, 1, vec![first]).unwrap();
        let mut mine = initial["scenes"][1].clone();
        mine["synopsis"] = json!("The train returns.");
        let mut collision = initial["scenes"][0].clone();
        collision["title"] = json!("There and back");
        let mut reroute = mine.clone();
        reroute["choices"][0]["target"] = json!("s2");
        let mut renumber = mine.clone();
        renumber["productionNumber"] = json!("10A");
        for scenes in [vec![mine.clone(), collision], vec![reroute], vec![renumber]] {
            assert!(matches!(
                reconcile(&mut store, 1, scenes),
                Err(Error::Conflict)
            ));
        }
        assert!(matches!(
            reconcile(&mut store, 3, vec![mine.clone()]),
            Err(Error::Conflict)
        ));
        let ack = reconcile(&mut store, 1, vec![mine.clone()]).unwrap();
        assert_eq!(ack["revision"], 3);
        assert_eq!(ack["incoming"].as_array().unwrap().len(), 1);
        let mut p = store.call("get", json!({"id":"p"})).unwrap();
        for step in 0..3 {
            let revision = p["revision"].as_i64().unwrap();
            let mut local = p["scenes"][1].clone();
            local["notes"] = json!("One more take.");
            match step {
                0 => p["scenes"][0]["choices"][0]["target"] = json!("s2"),
                1 => p["characters"][0]["name"] = json!("Ruth"),
                _ => p["scenes"].as_array_mut().unwrap().swap(0, 2),
            }
            p = store.call("save", json!({"project":p})).unwrap();
            assert!(matches!(
                reconcile(&mut store, revision, vec![local]),
                Err(Error::Conflict)
            ));
            assert_eq!(store.call("get", json!({"id":"p"})).unwrap(), p);
        }
    }
}

#[test]
fn reconcile_after_a_restart_handles_repacking_and_refuses_an_archive_cycle() {
    let directory = tempfile::tempdir().unwrap();
    let file = directory.path().join("team.db");
    let mut a = Store::open(&file).unwrap();
    let mut p = start(&mut a);
    let mut local = p["scenes"][2].clone();
    local["notes"] = json!("Bring in the lights.");
    p["scenes"][1]["notes"] = json!("m".repeat(2000));
    a.call("save", json!({"project":p})).unwrap();
    drop(a);
    let mut b = Store::open(&file).unwrap();
    let receipt = reconcile(&mut b, 1, vec![local.clone()]).unwrap();
    assert_eq!(receipt["incoming"], json!([p["scenes"][1]]));
    assert_eq!(receipt["revision"], 3);
    b.call("archive", json!({"id":"p","revision":3})).unwrap();
    assert!(matches!(
        reconcile(&mut b, 3, vec![local.clone()]),
        Err(Error::Conflict)
    ));
    b.call("unarchive", json!({"id":"p","revision":4})).unwrap();
    assert!(matches!(
        reconcile(&mut b, 3, vec![local]),
        Err(Error::Conflict)
    ));
    assert_eq!(b.call("get", json!({"id":"p"})).unwrap()["revision"], 5);
}

#[test]
fn a_script_text_query_reuses_only_unchanged_scene_groups() {
    let mut store = Store::open(":memory:").unwrap();
    let first = start(&mut store);
    let search = |store: &mut Store, q: &str| {
        super::scenes::GROUP_READS.set(0);
        let page = store
            .call("scriptPage", json!({"id":"p","text":true,"query":q}))
            .unwrap();
        (
            page["matches"].as_u64().unwrap(),
            super::scenes::GROUP_READS.get(),
        )
    };
    let (matches, groups) = search(&mut store, "train");
    assert_eq!(matches, 97);
    assert!(groups > 1);
    assert_eq!(search(&mut store, "TRAIN IS"), (97, 0));
    let mut edited = first["scenes"][42].clone();
    edited["blocks"][0]["text"] = json!("Only a night bus.");
    apply(&mut store, 1, vec![edited]).unwrap();
    assert_eq!(search(&mut store, "train"), (96, 1));
    assert_eq!(search(&mut store, "night bus"), (1, 0));
    assert_eq!(search(&mut store, "Le train est"), (0, 0));

    store
        .0
        .execute("UPDATE scene_versions SET content=x'00'", [])
        .unwrap();
    let bad = store.call("scriptPage", json!({"id":"p","text":true,"query":"train"}));
    assert!(matches!(bad, Err(crate::Error::Corrupt)));
}

#[test]
fn patch_only_the_requested_paragraph_with_its_approval_context() {
    let mut store = Store::open(":memory:").unwrap();
    let mut draft = script();
    let scene = &mut draft["scenes"][52];
    let block = &mut scene["blocks"][0];
    block["emphasis"] = json!([{"start":4,"end":9,"italic":true}]);
    block["meta"]["voice"] = json!("recorded");
    block["meta"]["status"] = json!("final");
    scene["blocks"].as_array_mut().unwrap().insert(
        0,
        json!({"id":"delivery","kind":"parenthetical","speaker":"lee","text":"whispers"}),
    );
    let original = store.call("save", json!({"project":draft})).unwrap();
    let mut patch = json!({"id":"p","position":52,"revision":1,"sceneId":"s52","lineId":"delivery","text":"shouts"});
    for (key, value) in [
        ("position", json!(53)),
        ("lineId", json!("b53")),
        ("sceneId", json!("s53")),
        ("status", json!("final")),
    ] {
        let mut bad = patch.clone();
        bad[key] = value;
        assert!(store.call("saveParagraph", bad).is_err());
    }
    super::scenes::GROUP_READS.set(0);
    let saved = store.call("saveParagraph", patch.clone()).unwrap();
    assert_eq!(super::scenes::GROUP_READS.get(), 3);
    assert_eq!(saved["revision"], 2);
    let meta = &saved["scene"]["blocks"][1]["meta"];
    assert_eq!(meta["voice"], "pickup");
    assert_eq!(meta["status"], "review");
    assert_eq!(meta["translations"]["fr"]["status"], "review");
    assert!(matches!(
        store.call("saveParagraph", patch.clone()),
        Err(crate::Error::Conflict)
    ));
    patch["revision"] = json!(2);
    assert_eq!(store.call("saveParagraph", patch.clone()).unwrap(), saved);
    patch["lineId"] = json!("b52");
    patch["text"] = json!("The last train is here.");
    let applied = store.call("saveParagraph", patch).unwrap();
    assert_eq!(applied["revision"], 3);
    assert_eq!(
        applied["scene"]["blocks"][1]["emphasis"],
        json!([{"start":9,"end":14,"italic":true}])
    );
    let restored = store.call("get", json!({"id":"p"})).unwrap();
    assert_eq!(restored["scenes"][52], applied["scene"]);
    assert_eq!(restored["scenes"][53], original["scenes"][53]);
    assert_eq!(
        store.call("get", json!({"id":"p","revision":1})).unwrap(),
        original
    );
}

#[test]
fn recording_a_filtered_line_requires_current_words_and_preserves_its_production_data() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("takes.sqlite3");
    let mut store = Store::open(&path).unwrap();
    let mut book = script();
    let scene = book["scenes"][0].clone();
    book["scenes"] = json!([]);
    let header = json!({"format":"plotema-script/1","sceneCount":1,"project":book});
    store
        .import_paged(format!("{header}\n{scene}").as_bytes())
        .unwrap();
    let search = json!({"id":"p","text":true,"lineFilter":{"voice":"recorded"}});
    assert_eq!(
        store.call("scriptPage", search.clone()).unwrap()["matches"],
        0
    );
    let mut patch = json!({"id":"p","position":0,"revision":1,"sceneId":"s0","lineId":"b0","text":"Other words.","recording":"recorded","reconcile":true});
    assert!(matches!(
        store.call("saveParagraph", patch.clone()),
        Err(Error::Conflict)
    ));
    patch["text"] = scene["blocks"][0]["text"].clone();
    let saved = store.call("saveParagraph", patch.clone()).unwrap();
    assert_eq!(saved["revision"], 2);
    let mut expected = scene.clone();
    expected["blocks"][0]["meta"]["voice"] = json!("recorded");
    assert_eq!(saved["scene"], expected);
    assert_eq!(
        store.call("scriptPage", search.clone()).unwrap()["matches"],
        1
    );
    patch["revision"] = json!(2);
    assert_eq!(store.call("saveParagraph", patch.clone()).unwrap(), saved);
    let mut edit = patch.clone();
    edit.as_object_mut().unwrap().remove("recording");
    edit["text"] = json!("The last train left.");
    let saved = store.call("saveParagraph", edit).unwrap();
    assert_eq!(saved["revision"], 3);
    assert_eq!(saved["scene"]["blocks"][0]["meta"]["voice"], "pickup");
    assert_eq!(
        store.call("scriptPage", search.clone()).unwrap()["matches"],
        0
    );
    assert!(matches!(
        store.call("saveParagraph", patch),
        Err(Error::Conflict)
    ));
    drop(store);
    let mut reopened = Store::open(path).unwrap();
    let page = reopened
        .call(
            "scriptPage",
            json!({"id":"p","text":true,"lineFilter":{"voice":"pickup"}}),
        )
        .unwrap();
    assert_eq!(page["matches"], 1);
    assert_eq!(page["revision"], 3);
    assert_eq!(page["rows"][0]["line"]["id"], "b0");
    let mut other = paged_writer(&dir.path().join("action.sqlite3"));
    assert!(matches!(other.call("saveParagraph",json!({"id":"coast","revision":1,"position":0,"sceneId":"s0","lineId":"b0","text":"Wait.","recording":"recorded"})),Err(Error::Invalid(_))));
}

fn paged_writer(path: &std::path::Path) -> Store {
    let mut store = Store::open(path).unwrap();
    let mut data = json!({"format":"plotema-script/1","sceneCount":129,
        "project":{"id":"coast","revision":0,"updatedAt":0,"title":"At sea",
        "characters":[],"scenes":[]}})
    .to_string();
    for i in 0..129 {
        let scene = json!({"id":format!("s{i}"),"title":"Ferry","heading":"","notes":"","synopsis":"",
            "status":"draft","blocks":[{"id":format!("b{i}"),"kind":"action","text":"Wait.","speaker":""}],
            "choices":[]});
        write!(&mut data, "\n{scene}").unwrap();
    }
    store.import_paged(data.as_bytes()).unwrap();
    store
}

fn write_first(store: &mut Store) -> crate::Result<Value> {
    store.call(
        "saveParagraph",
        json!({"id":"coast","revision":1,"position":0,
        "sceneId":"s0","lineId":"b0","text":"The ferry departs."}),
    )
}

#[test]
fn script_insert_preview_only_reads_the_target_on_correction() {
    use super::scenes::{GROUP_DECODES, GROUP_READS};
    let dir = tempfile::tempdir().unwrap();
    let mut store = paged_writer(&dir.path().join("draft.sqlite3"));
    let mut request = json!({"id":"coast","revision":1,"sceneId":"s128",
        "position":"append","format":"plain","text":"Haze."});
    assert_eq!(
        store.call("scriptInsertPreview", request.clone()).unwrap()["canApply"],
        true
    );
    for text in [
        "Fog.",
        "INT. DOCK - NIGHT #01A#\n\n!Waves.\n\nEXT. PIER - DAY\n\n!Waiting.",
    ] {
        GROUP_READS.set(0);
        GROUP_DECODES.set(0);
        request["text"] = json!(text);
        request["format"] = json!("fountain");
        let preview = store.call("scriptInsertPreview", request.clone()).unwrap();
        assert_eq!(preview["canApply"], true);
        assert_eq!(GROUP_READS.get(), 1);
        assert_eq!(GROUP_DECODES.get(), 1);
    }
}

#[test]
fn preparing_once_checks_the_snapshot_without_rereading_unrelated_scenes_on_save() {
    use super::scenes::GROUP_READS;
    let dir = tempfile::tempdir().unwrap();
    let mut store = paged_writer(&dir.path().join("draft.sqlite3"));
    let req = json!({"id":"coast","revision":1});
    GROUP_READS.set(0);
    store
        .call(
            "scriptScene",
            json!({"id":"coast","revision":1,"position":0,"sceneId":"s0"}),
        )
        .unwrap();
    assert_eq!(GROUP_READS.get(), 1);
    GROUP_READS.set(0);
    assert_eq!(
        store.call("prepareScriptEdit", req.clone()).unwrap(),
        Value::Null
    );
    assert_eq!(GROUP_READS.get(), 129);
    GROUP_READS.set(0);
    store.call("prepareScriptEdit", req.clone()).unwrap();
    assert_eq!(GROUP_READS.get(), 0);
    let saved = write_first(&mut store).unwrap();
    assert_eq!(saved["scene"]["blocks"][0]["text"], "The ferry departs.");
    assert_eq!(saved["revision"], 2);
    assert!(GROUP_READS.get() < 8);
    assert!(matches!(
        store.call("prepareScriptEdit", req),
        Err(Error::Conflict)
    ));
    GROUP_READS.set(0);
    store
        .call("prepareScriptEdit", json!({"id":"coast","revision":2}))
        .unwrap();
    assert_eq!(GROUP_READS.get(), 0);
}

#[test]
fn a_stale_paragraph_checks_the_paged_manifest_without_scanning_other_scenes() {
    use super::scenes::GROUP_READS;
    let dir = tempfile::tempdir().unwrap();
    let mut store = paged_writer(&dir.path().join("draft.sqlite3"));
    write_first(&mut store).unwrap();
    GROUP_READS.set(0);
    let receipt = store
        .call(
            "saveParagraph",
            json!({"id":"coast","revision":1,"reconcile":true,
        "position":128,"sceneId":"s128","lineId":"b128","text":"The ferry returns."}),
        )
        .unwrap();
    assert_eq!(receipt["revision"], 3);
    assert!(GROUP_READS.get() < 8);

    let mut regular = Store::open(":memory:").unwrap();
    let first = start(&mut regular);
    let mut scene = first["scenes"][2].clone();
    scene["title"] = json!("Terminal");
    apply(&mut regular, 1, vec![scene]).unwrap();
    assert!(matches!(
        regular.call(
            "saveParagraph",
            json!({"id":"p","revision":1,"reconcile":true,
        "position":0,"sceneId":"s0","lineId":"b0","text":"The train returns."})
        ),
        Err(Error::Conflict)
    ));
}

#[test]
fn preparation_cannot_hide_damage_to_other_scenes_or_directory_pages() {
    let dir = tempfile::tempdir().unwrap();
    const DAMAGE: [&str; 2] = [
        "UPDATE scene_versions SET content=x'00' WHERE rowid=(SELECT max(rowid) FROM scene_versions)",
        "UPDATE script_directory SET contents=x'00' WHERE page=3",
    ];
    for (n, sql) in DAMAGE.into_iter().enumerate() {
        for when in ["before", "same", "external"] {
            let path = dir.path().join(format!("check-{n}-{when}.sqlite3"));
            let mut store = paged_writer(&path);
            if when == "before" {
                assert_eq!(store.0.execute(sql, []).unwrap(), 1);
            }
            store
                .call("prepareScriptEdit", json!({"id":"coast","revision":1}))
                .unwrap();
            if when == "same" {
                assert_eq!(store.0.execute(sql, []).unwrap(), 1);
            }
            if when == "external" {
                let db = rusqlite::Connection::open(&path).unwrap();
                assert_eq!(db.execute(sql, []).unwrap(), 1);
            }
            assert!(
                matches!(write_first(&mut store), Err(Error::Corrupt)),
                "{n} {when}"
            );
            assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 1);
        }
    }
}

#[test]
fn external_saves_recheck_every_stored_group_but_only_decode_changed_scenes() {
    use super::scenes::{GROUP_DECODES, GROUP_READS};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("separate.sqlite3");
    let mut writer = paged_writer(&path);
    let mut reader = Store::open(&path).unwrap();
    let search = |reader: &mut Store| {
        reader.call(
            "scriptPage",
            json!({"id":"coast","text":true,"query":"Wait","lineFilter":{"kind":"action"}}),
        )
    };
    assert_eq!(search(&mut reader).unwrap()["matches"], 129);
    write_first(&mut writer).unwrap();
    GROUP_DECODES.set(0);
    GROUP_READS.set(0);
    assert_eq!(search(&mut reader).unwrap()["matches"], 128);
    assert_eq!(GROUP_READS.get(), 129);
    assert_eq!(GROUP_DECODES.get(), 1);
    GROUP_READS.set(0);
    assert_eq!(search(&mut reader).unwrap()["matches"], 128);
    assert_eq!(GROUP_READS.get(), 0);

    // An unrelated change on the same connection as the writer must not
    // create a second source of truth for unchanged scene contents.
    let (id,original):(Vec<u8>,Vec<u8>)=writer.0.query_row(
        "SELECT digest,content FROM scene_versions WHERE project_id='coast' ORDER BY rowid DESC LIMIT 1",
        [],|row|Ok((row.get(0)?,row.get(1)?))).unwrap();
    writer
        .0
        .execute(
            "UPDATE scene_versions SET content=x'00' WHERE project_id='coast' AND digest=?1",
            [&id],
        )
        .unwrap();
    for _ in 0..2 {
        assert!(matches!(search(&mut reader), Err(Error::Corrupt)));
    }
    writer
        .0
        .execute(
            "UPDATE scene_versions SET content=?2 WHERE project_id='coast' AND digest=?1",
            rusqlite::params![id, original],
        )
        .unwrap();
    assert_eq!(search(&mut reader).unwrap()["matches"], 128);
    writer
        .0
        .execute(
            "DELETE FROM scene_versions WHERE project_id='coast' AND digest=?1",
            [&id],
        )
        .unwrap();
    assert!(matches!(search(&mut reader), Err(Error::Corrupt)));
}

fn start_discussion(store: &mut Store) -> crate::Result<Value> {
    store.call(
        "reviewCreate",
        json!({"id":"coast","requestId":uuid::Uuid::new_v4().to_string(),
            "author":"Reader","priority":"normal","body":"Check the ferry.",
            "anchor":{"revision":1,"position":1,"sceneId":"s1","kind":"scene","targetId":"s1"}}),
    )
}

#[test]
fn discussions_preserve_prepared_edits_verified_saves_and_script_search() {
    use super::scenes::GROUP_READS;
    let dir = tempfile::tempdir().unwrap();
    let mut store = paged_writer(&dir.path().join("draft.sqlite3"));
    let query = json!({"id":"coast","text":true,"query":"wait"});
    let results = store.call("scriptPage", query.clone()).unwrap();
    assert_eq!(results["matches"], 129);
    store
        .call("prepareScriptEdit", json!({"id":"coast","revision":1}))
        .unwrap();
    assert_eq!(start_discussion(&mut store).unwrap()["threadId"], 1);

    GROUP_READS.set(0);
    write_first(&mut store).unwrap();
    assert!(GROUP_READS.get() < 8, "lost the prepared snapshot");
    assert_eq!(
        store.call("scriptPage", query.clone()).unwrap()["matches"],
        128
    );

    let reply = json!({"id":"coast","threadId":1,"author":"Writer","body":"Checked.",
        "requestId":uuid::Uuid::new_v4().to_string()});
    let receipt = store.call("reviewReply", reply.clone()).unwrap();
    assert_eq!(store.call("reviewReply", reply).unwrap(), receipt);
    store
        .call(
            "reviewUpdate",
            json!({"id":"coast","threadId":1,"author":"Reader",
        "action":"resolve","version":2,"requestId":uuid::Uuid::new_v4().to_string()}),
        )
        .unwrap();
    GROUP_READS.set(0);
    assert_eq!(
        store.call("scriptPage", query.clone()).unwrap()["matches"],
        128
    );
    assert_eq!(GROUP_READS.get(), 0, "discarded the text index");
    let saved = store
        .call(
            "saveParagraph",
            json!({"id":"coast","revision":2,
        "position":1,"sceneId":"s1","lineId":"b1","text":"They board."}),
        )
        .unwrap();
    assert_eq!(saved["revision"], 3);
    assert!(GROUP_READS.get() < 8, "lost the verified head");
    assert_eq!(store.call("scriptPage", query).unwrap()["matches"], 127);
}

#[test]
fn recording_drafts_preserve_search_without_masking_trigger_changes() {
    use super::scenes::GROUP_READS;
    let dir = tempfile::tempdir().unwrap();
    let mut store = paged_writer(&dir.path().join("script.sqlite3"));
    let query = json!({"id":"coast","text":true,"query":"wait"});
    assert_eq!(
        store.call("scriptPage", query.clone()).unwrap()["matches"],
        129
    );
    let draft = uuid::Uuid::new_v4().to_string();
    let save = json!({"id":"coast","revision":1,"draftId":draft,"speaker":"","version":0,
        "name":"Opening","plan":{"alias":"","role":"","brief":"","locale":"","fps":24,"picture":"","reads":[]}});
    GROUP_READS.set(0);
    store.call("recordingDraftSave", save.clone()).unwrap();
    store
        .call(
            "recordingDraftDelete",
            json!({"id":"coast","draftId":draft,"version":1}),
        )
        .unwrap();
    assert_eq!(
        store.call("scriptPage", query.clone()).unwrap()["matches"],
        129
    );
    assert_eq!(
        GROUP_READS.get(),
        0,
        "draft edits discarded the dialogue index"
    );
    store.0.execute_batch(
        "CREATE TEMP TRIGGER change_script AFTER INSERT ON recording_drafts
         BEGIN UPDATE scene_versions SET content=x'00' WHERE rowid=(SELECT max(rowid) FROM scene_versions); END;"
    ).unwrap();
    store.call("recordingDraftSave", save).unwrap();
    assert!(matches!(
        store.call("scriptPage", query),
        Err(Error::Corrupt)
    ));
}

#[test]
fn story_test_writes_reuse_verified_routes_and_search_but_not_after_trigger_changes() {
    use super::scenes::GROUP_READS;
    let dir = tempfile::tempdir().unwrap();
    let mut store = paged_writer(&dir.path().join("draft.sqlite3"));
    let query = json!({"id":"coast","text":true,"query":"wait"});
    assert_eq!(
        store.call("scriptPage", query.clone()).unwrap()["matches"],
        129
    );
    let save = json!({"id":"coast","revision":1,"name":"Opening","notes":"",
        "route":{"start":"s0","initial":[],"initialValues":{},"path":[]}});
    let saved = store.call("storyTestSave", save.clone()).unwrap();
    let select = |test: &Value| {
        json!({"id":"coast","revision":1,
        "tests":[{"testId":test["testId"],"version":test["version"]}]})
    };
    GROUP_READS.set(0);
    let report = store.call("storyTestRun", select(&saved)).unwrap();
    assert_eq!(report["results"][0]["passed"], true);
    assert_eq!(
        GROUP_READS.get(),
        0,
        "saving a test discarded the verified script"
    );
    let updated = store
        .call(
            "storyTestUpdate",
            json!({"id":"coast","revision":1,
        "testId":saved["testId"],"version":1,"recapture":true,"name":"Pier","notes":""}),
        )
        .unwrap();
    store.call("storyTestRun", select(&updated)).unwrap();
    store
        .call(
            "storyTestDelete",
            json!({"id":"coast","revision":1,
        "testId":saved["testId"],"version":2}),
        )
        .unwrap();
    assert_eq!(store.call("scriptPage", query).unwrap()["matches"], 129);
    assert_eq!(GROUP_READS.get(), 0, "updating a test reloaded the script");
    store.0.execute_batch(
        "CREATE TEMP TRIGGER change_script AFTER INSERT ON story_tests
         BEGIN UPDATE scene_versions SET content=x'00' WHERE rowid=(SELECT max(rowid) FROM scene_versions); END;"
    ).unwrap();
    let case = store.call("storyTestSave", save).unwrap();
    assert_eq!(GROUP_READS.get(), 0);
    assert!(matches!(
        store.call("storyTestRun", select(&case)),
        Err(Error::Corrupt)
    ));
}

#[test]
fn review_writes_cannot_mask_changes_to_the_script() {
    let dir = tempfile::tempdir().unwrap();
    const DAMAGE: &str = "UPDATE scene_versions SET content=x'00' WHERE rowid=(SELECT max(rowid) FROM scene_versions)";
    for case in ["local", "external", "trigger"] {
        let path = dir.path().join(format!("{case}.sqlite3"));
        let mut store = paged_writer(&path);
        store
            .call("prepareScriptEdit", json!({"id":"coast","revision":1}))
            .unwrap();
        match case {
            "local" => assert_eq!(store.0.execute(DAMAGE, []).unwrap(), 1),
            "external" => {
                let db = rusqlite::Connection::open(&path).unwrap();
                assert_eq!(db.execute(DAMAGE, []).unwrap(), 1);
            }
            _ => store
                .0
                .execute_batch(&format!(
                    "CREATE TEMP TRIGGER change_script AFTER INSERT ON review_events
                 BEGIN {DAMAGE}; END;"
                ))
                .unwrap(),
        }
        start_discussion(&mut store).unwrap();
        assert!(
            matches!(write_first(&mut store), Err(Error::Corrupt)),
            "{case}"
        );
        assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 1);
    }
}

#[test]
fn an_ignored_review_write_rolls_back_the_entire_discussion() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = paged_writer(&dir.path().join("draft.sqlite3"));
    store
        .0
        .execute_batch(
            "CREATE TEMP TRIGGER skip_receipt BEFORE INSERT ON review_events
         BEGIN SELECT RAISE(IGNORE); END;",
        )
        .unwrap();
    assert!(matches!(
        start_discussion(&mut store),
        Err(Error::CorruptReview)
    ));
    store.0.execute_batch("DROP TRIGGER skip_receipt").unwrap();
    assert_eq!(start_discussion(&mut store).unwrap()["threadId"], 1);
}

fn prepare_prefix(store: &Store, count: i64) {
    let tx = store.begin("prepareScriptEdit").unwrap();
    let bytes = store
        .0
        .query_row(
            "SELECT coalesce(sum(length(content)),0) FROM
         (SELECT content FROM scene_versions ORDER BY rowid LIMIT ?1)",
            [count],
            |row| row.get::<_, u32>(0),
        )
        .unwrap();
    store
        .prepare_script_edit_with_limit(json!({"id":"coast","revision":1}), bytes as usize)
        .unwrap();
    tx.commit().unwrap();
}

#[test]
fn an_oversized_snapshot_only_rereads_the_unchecked_suffix_on_save() {
    use super::scenes::GROUP_READS;
    let dir = tempfile::tempdir().unwrap();
    for count in [0, 1, 64, 128, 129] {
        let mut store = paged_writer(&dir.path().join(format!("prefix-{count}.sqlite3")));
        GROUP_READS.set(0);
        prepare_prefix(&store, count);
        assert_eq!(GROUP_READS.get(), (count as usize + 1).min(129));
        start_discussion(&mut store).unwrap();
        GROUP_READS.set(0);
        assert_eq!(write_first(&mut store).unwrap()["revision"], 2);
        let remaining = 129 - count as usize;
        assert!(
            (remaining..remaining + 8).contains(&GROUP_READS.get()),
            "prefix {count}, read {} groups",
            GROUP_READS.get()
        );
    }
}

#[test]
fn partial_preparation_rejects_damage_before_and_after_the_boundary() {
    let dir = tempfile::tempdir().unwrap();
    for (index, damage) in [
        "UPDATE scene_versions SET content=zeroblob(length(content)) WHERE rowid=(SELECT min(rowid) FROM scene_versions)",
        "UPDATE scene_versions SET content=zeroblob(length(content)) WHERE rowid=(SELECT max(rowid) FROM scene_versions)",
        "UPDATE script_directory SET contents=x'00' WHERE page=3",
    ].into_iter().enumerate() {
        for after in [false, true] {
            let path = dir.path().join(format!("damage-{index}-{after}.sqlite3"));
            let mut store = paged_writer(&path);
            if !after { assert_eq!(store.0.execute(damage, []).unwrap(), 1); }
            prepare_prefix(&store, 128);
            if after {
                let db = rusqlite::Connection::open(&path).unwrap();
                assert_eq!(db.execute(damage, []).unwrap(), 1);
            }
            assert!(matches!(write_first(&mut store), Err(Error::Corrupt)), "damage {index}, after {after}");
            assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 1);
        }
    }
}

#[test]
fn preparation_checks_inserted_ids_against_both_sides_of_the_split() {
    let dir = tempfile::tempdir().unwrap();
    for (position, other) in [(0, 128), (128, 0)] {
        let mut store = paged_writer(&dir.path().join(format!("ids-{position}.sqlite3")));
        prepare_prefix(&store, 64);
        let mut scene = json!({
            "id":"coast","revision":1,"position":position,"sceneId":format!("s{position}"),
            "title":"Ferry","heading":"","synopsis":"","notes":"","removed":[],
            "blocks":[
                {"id":format!("b{position}"),"kind":"action","speaker":"","text":"Wait."},
                {"id":format!("b{other}"),"insert":true,"kind":"action","speaker":"","text":"Leave."}
            ]
        });
        assert!(matches!(
            store.call("saveScriptScene", scene.clone()),
            Err(Error::Invalid("Duplicate ID"))
        ));
        scene["blocks"][1]["id"] = json!("new-line");
        let saved = store.call("saveScriptScene", scene).unwrap();
        assert_eq!(saved["revision"], 2);
        assert_eq!(saved["scene"]["blocks"][1]["text"], "Leave.");
    }
}

#[test]
fn idle_prefetch_finishes_the_script_without_waiting_for_a_save() {
    use super::scenes::GROUP_READS;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};
    let dir = tempfile::tempdir().unwrap();
    let owner = Arc::new(Mutex::new(Some(paged_writer(
        &dir.path().join("idle.sqlite3"),
    ))));
    {
        let mut slot = owner.lock().unwrap();
        let store = slot.as_mut().unwrap();
        store.enable_script_prefetch(&owner, Option::as_ref);
        prepare_prefix(store, 64);
        start_discussion(store).unwrap();
    }
    let deadline = Instant::now() + Duration::from_secs(10);
    while !owner
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .preparation_finished()
    {
        assert!(Instant::now() < deadline, "idle check did not finish");
        std::thread::sleep(Duration::from_millis(5));
    }
    let mut slot = owner.lock().unwrap();
    let store = slot.as_mut().unwrap();
    assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 1);
    GROUP_READS.set(0);
    assert_eq!(write_first(store).unwrap()["revision"], 2);
    assert!(GROUP_READS.get() < 8, "the writer had to finish the scan");
    drop(slot);
    assert_eq!(Arc::strong_count(&owner), 1);
}

#[test]
fn saving_while_prefetch_needs_the_same_workspace_cannot_deadlock() {
    use super::scenes::GROUP_READS;
    use std::sync::{Arc, Mutex, mpsc};
    let dir = tempfile::tempdir().unwrap();
    let owner = Arc::new(Mutex::new(paged_writer(
        &dir.path().join("handoff.sqlite3"),
    )));
    let (send, receive) = mpsc::channel();
    let writer = std::thread::spawn(move || {
        let mut store = owner.lock().unwrap();
        store.enable_script_prefetch(&owner, |slot| Some(slot));
        prepare_prefix(&store, 64);
        // Keep the workspace lock across the entire preparation and save.
        GROUP_READS.set(0);
        assert_eq!(write_first(&mut store).unwrap()["revision"], 2);
        send.send(GROUP_READS.get()).unwrap();
    });
    let reads = receive
        .recv_timeout(std::time::Duration::from_secs(10))
        .unwrap();
    writer.join().unwrap();
    assert!((65..73).contains(&reads), "unexpected group reads: {reads}");
}

#[test]
fn idle_prefetch_cannot_mix_a_prepared_prefix_with_a_changed_database() {
    use std::sync::{Arc, Mutex};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("stale.sqlite3");
    let owner = Arc::new(Mutex::new(paged_writer(&path)));
    {
        let mut store = owner.lock().unwrap();
        store.enable_script_prefetch(&owner, |slot| Some(slot));
        prepare_prefix(&store, 64);
        let other = rusqlite::Connection::open(&path).unwrap();
        assert_eq!(other.execute(
            "UPDATE scene_versions SET content=x'00' WHERE rowid=(SELECT min(rowid) FROM scene_versions)",
            [],
        ).unwrap(), 1);
    }
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while !owner.lock().unwrap().preparation_finished() {
        assert!(
            std::time::Instant::now() < deadline,
            "stale check did not stop"
        );
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    let mut store = owner.lock().unwrap();
    assert!(matches!(write_first(&mut store), Err(Error::Corrupt)));
    assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 1);
}

fn managed_writer(path: &std::path::Path) -> (Store, [crate::Account; 2]) {
    let mut store = paged_writer(path);
    let users = [
        ("Lead", crate::Role::Admin),
        ("Writer", crate::Role::Editor),
    ]
    .map(|(name, role)| crate::Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    store.enable_project_access().unwrap();
    change_membership(&mut store, &users, 0, true).unwrap();
    (store, users)
}

fn change_membership(
    store: &mut Store,
    users: &[crate::Account],
    version: i64,
    grant: bool,
) -> crate::Result<Value> {
    let members = if grant {
        json!([{"username":"Writer","access":"editor"}])
    } else {
        json!([])
    };
    store.managed_call(
        &users[0],
        users,
        "updateProjectAccess",
        json!({"id":"coast","version":version,"owner":"Lead","members":members}),
    )
}

#[test]
fn reusing_a_script_check_never_reuses_project_access() {
    use super::scenes::GROUP_READS;
    let dir = tempfile::tempdir().unwrap();
    let (mut store, users) = managed_writer(&dir.path().join("grants.sqlite3"));
    let head = json!({"id":"coast","revision":1});
    let query = json!({"id":"coast","text":true,"query":"wait"});
    let save = json!({"id":"coast","revision":1,"position":0,
        "sceneId":"s0","lineId":"b0","text":"The ferry departs."});
    let writer = |store: &mut Store, command, payload| {
        store.managed_call(&users[1], &users, command, payload)
    };
    writer(&mut store, "prepareScriptEdit", head.clone()).unwrap();
    assert_eq!(
        writer(&mut store, "scriptPage", query.clone()).unwrap()["matches"],
        129
    );
    change_membership(&mut store, &users, 1, false).unwrap();
    for (action, data) in [
        ("prepareScriptEdit", head),
        ("scriptPage", query.clone()),
        ("saveParagraph", save.clone()),
    ] {
        assert!(matches!(
            writer(&mut store, action, data),
            Err(Error::Forbidden)
        ));
    }
    change_membership(&mut store, &users, 2, true).unwrap();
    GROUP_READS.set(0);
    assert_eq!(
        writer(&mut store, "scriptPage", query).unwrap()["matches"],
        129
    );
    assert_eq!(GROUP_READS.get(), 0, "grants discarded the text index");
    assert_eq!(
        writer(&mut store, "saveParagraph", save).unwrap()["revision"],
        2
    );
    assert!(GROUP_READS.get() < 8, "grants discarded the script check");
}

#[test]
fn membership_side_effects_still_invalidate_prepared_scripts() {
    let dir = tempfile::tempdir().unwrap();
    let (mut store, users) = managed_writer(&dir.path().join("effects.sqlite3"));
    store.0.execute_batch(
        "CREATE TEMP TRIGGER project_change AFTER UPDATE ON project_access
         BEGIN UPDATE scene_versions SET content=x'00' WHERE rowid=(SELECT max(rowid) FROM scene_versions); END;"
    ).unwrap();
    store
        .managed_call(
            &users[1],
            &users,
            "prepareScriptEdit",
            json!({"id":"coast","revision":1}),
        )
        .unwrap();
    change_membership(&mut store, &users, 1, false).unwrap();
    assert!(matches!(
        store.managed_call(&users[0], &users, "saveParagraph",
            json!({"id":"coast","revision":1,"position":0,"sceneId":"s0","lineId":"b0","text":"Leave."})),
        Err(Error::Corrupt)
    ));
    assert_eq!(
        store
            .managed_call(&users[0], &users, "list", json!({}))
            .unwrap()[0]["revision"],
        1
    );
}

#[test]
fn incomplete_membership_replacements_cannot_report_success() {
    let dir = tempfile::tempdir().unwrap();
    let (mut store, users) = managed_writer(&dir.path().join("incomplete.sqlite3"));
    store
        .0
        .execute_batch(
            "CREATE TEMP TRIGGER incomplete BEFORE DELETE ON project_members
         BEGIN SELECT RAISE(IGNORE); END;",
        )
        .unwrap();
    assert!(matches!(
        change_membership(&mut store, &users, 1, false),
        Err(Error::Corrupt)
    ));
    store.0.execute_batch("DROP TRIGGER incomplete").unwrap();
    let result = change_membership(&mut store, &users, 1, false).unwrap();
    assert_eq!(result["version"], 2);
    assert_eq!(result["members"], json!([]));
}

#[test]
fn script_reader_only_observes_committed_changes_and_cannot_write() {
    let tmp = tempfile::tempdir().unwrap();
    let mut store = Store::open(tmp.path().join("writer.db")).unwrap();
    assert!(
        Store::open(":memory:")
            .unwrap()
            .script_reader()
            .unwrap()
            .is_none()
    );
    let mut reader = store.script_reader().unwrap().unwrap();
    let project = script();
    store
        .call("createPagedScript", json!({"project": project}))
        .unwrap();
    let location = json!({"id":"p","revision":1,"position":0,"sceneId":"s0"});
    let mut change = location.clone();
    change["lineId"] = json!("b0");
    change["text"] = json!("The train is leaving.");
    let tx = store.begin("saveParagraph").unwrap();
    store
        .dispatch("saveParagraph", change.clone(), crate::Caller::Desktop)
        .unwrap();
    let before = reader.call("scriptScene", location.clone()).unwrap();
    assert_eq!(before["scene"]["blocks"][0]["text"], "The train is here.");
    assert_eq!(reader.call("list", json!({})).unwrap()[0]["revision"], 1);
    tx.commit().unwrap();
    assert!(matches!(
        reader.call("scriptScene", location.clone()),
        Err(Error::Conflict)
    ));
    change["revision"] = json!(2);
    change["text"] = json!("Do not write");
    assert!(reader.call("saveParagraph", change).is_err());
    let mut latest = location;
    latest["revision"] = json!(2);
    for db in [&mut reader, &mut store] {
        assert_eq!(
            db.call("scriptScene", latest.clone()).unwrap()["scene"]["blocks"][0]["text"],
            "The train is leaving."
        );
    }
}

#[test]
fn verified_line_lookup_follows_reordering_but_never_shadows_history_or_an_external_write() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("working.db");
    let mut db = Store::open(&path).unwrap();
    let scenes:Vec<_>=(0..91).map(|i|json!({
        "id":format!("scene{i}"),"title":format!("Page {i}"),"heading":"","synopsis":"","notes":"","status":"draft",
        "blocks":[{"id":format!("line{i}"),"kind":"action","speaker":"","text":"Cross the river."}],
        "choices":[{"id":format!("choice{i}"),"target":"scene0","label":"Start over","condition":"","effect":""}]
    })).collect();
    db.call(
        "createPagedScript",
        json!({"project":{"id":"script","revision":0,"updatedAt":0,
        "title":"Journey","characters":[],"scenes":scenes}}),
    )
    .unwrap();
    let read = |store: &Store, n, line: &str| {
        super::scenes::LineReader::new(store, "script", line)
            .read(n)
            .unwrap()
    };
    db.call(
        "saveParagraph",
        json!({"id":"script","revision":1,"sceneId":"scene90","position":90,
        "lineId":"line90","text":"Turn around."}),
    )
    .unwrap();
    assert_eq!(read(&db, 2, "line90").examined, 2);
    assert_eq!(read(&db, 2, "choice90").scene.id, "scene90");
    let old = read(&db, 1, "line90");
    assert_eq!(old.scene.blocks[0].text, "Cross the river.");
    assert_eq!(old.examined, 182);
    db.call(
        "placeScriptScene",
        json!({"id":"script","revision":2,"before":true,
        "anchorId":"scene0","change":{"move":"scene90"}}),
    )
    .unwrap();
    let changed = read(&db, 3, "choice90");
    assert_eq!(changed.examined, 2);
    assert_eq!(changed.scene.blocks[0].text, "Turn around.");
    let mut other = Store::open(&path).unwrap();
    other
        .call(
            "saveParagraph",
            json!({"id":"script","revision":3,"sceneId":"scene90","position":0,
        "lineId":"line90","text":"Walk away."}),
        )
        .unwrap();
    assert_eq!(read(&db, 3, "line90").examined, 182);
    let latest = read(&db, 4, "line90");
    assert_eq!(latest.examined, 182);
    assert_eq!(latest.scene.blocks[0].text, "Walk away.");
}

fn test_recording(writer: &mut Store) -> Value {
    let mut take = writer
        .call(
            "putAsset",
            json!({"mime":"audio/wav","base64":"UklGRgAAAABXQVZF"}),
        )
        .unwrap();
    take["id"] = json!("take");
    take["name"] = json!("Platform");
    take["description"] = json!("");
    take
}

#[test]
fn media_refresh_decodes_only_edited_scenes_and_relabels_unchanged_links() {
    use super::scenes::{GROUP_DECODES, GROUP_READS};

    let dir = tempfile::tempdir().unwrap();
    let mut writer = Store::open(dir.path().join("media.db")).unwrap();
    let mut reader = writer.script_reader().unwrap().unwrap();
    let mut project = script();
    let take = test_recording(&mut writer);
    let mut image = writer.call("putAsset", json!({"mime":"image/png",
        "base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="})).unwrap();
    image["id"] = json!("board");
    image["name"] = json!("Board");
    image["description"] = json!("");
    project["assets"] = json!([take, image]);
    for i in [0, 96] {
        project["scenes"][i]["blocks"][0]["timing"] =
            json!({"audioId":"take","offsetMs":i,"durationMs":350});
    }
    project["scenes"][96]["assetIds"] = json!(["board"]);
    project["scenes"][96]["shots"] = json!([{"id":"shot","title":"Close shot","framing":"","movement":"","lens":"","setup":"","minutes":1,
        "notes":"","castIds":[],"panels":[{"id":"frame","action":"Whistle","imageId":"board","durationMs":1000}]}]);
    writer
        .call("createPagedScript", json!({"project":project}))
        .unwrap();

    let page = |db: &mut Store, revision, asset: &str, query: &str| {
        db.call(
            "scriptAssets",
            json!({"id":"p","revision":revision,"assetId":asset,"query":query}),
        )
        .unwrap()
    };
    let refresh = |reader: &mut Store, revision, decoded| {
        GROUP_READS.set(0);
        GROUP_DECODES.set(0);
        let result = page(reader, revision, "take", "");
        assert_eq!(GROUP_READS.get(), 97);
        assert_eq!(GROUP_DECODES.get(), decoded, "revision {revision}");
        GROUP_READS.set(0);
        assert_eq!(page(reader, revision, "take", ""), result);
        assert_eq!(GROUP_READS.get(), 0);
        result
    };
    let original = refresh(&mut reader, 1, 97);
    assert_eq!(original["rows"][0]["ref"]["id"], "b0");
    let board = page(&mut reader, 1, "board", "97");
    assert_eq!(board["matches"], 2);
    writer
        .call(
            "saveParagraph",
            json!({"id":"p","revision":1,"sceneId":"s96","position":96,
        "lineId":"b96","text":"Snow on the tracks."}),
        )
        .unwrap();
    let edited = refresh(&mut reader, 2, 1);
    assert_eq!(edited["rows"][1]["detail"], "Snow on the tracks.");
    assert_eq!(edited["rows"][1]["offset"], 96);
    assert_eq!(edited["rows"][1]["duration"], 350);
    assert_eq!(page(&mut reader, 2, "take", "snow")["matches"], 1);
    writer.call("saveScriptCharacter",json!({"id":"p","revision":2,"characterId":"lee",
        "fields":{"name":"Robin","color":"#227799","description":"","profile":{"portrait":"board"}}})).unwrap();
    refresh(&mut reader, 3, 0);
    assert_eq!(page(&mut reader, 3, "take", "lee")["matches"], 0);
    assert_eq!(page(&mut reader, 3, "take", "robin")["matches"], 2);
    assert_eq!(page(&mut reader, 3, "board", "robin")["matches"], 1);
    writer
        .call(
            "placeScriptScene",
            json!({"id":"p","revision":3,"anchorId":"s0",
        "before":true,"change":{"move":"s96"}}),
        )
        .unwrap();
    let moved = refresh(&mut reader, 4, 0);
    assert_eq!(moved["rows"][0]["ref"]["id"], "b96");
    assert_eq!(page(&mut reader, 4, "board", "97")["matches"], 0);
    let links = page(&mut reader, 4, "board", "");
    assert_eq!(links["rows"][1]["detail"], "01");
    assert_eq!(
        links["rows"][2]["label"],
        "01.01 · 01 · Station 96 · Close shot"
    );
    writer
        .call(
            "restoreScriptRevision",
            json!({"id":"p","revision":4,"fromRevision":1}),
        )
        .unwrap();
    assert_eq!(refresh(&mut reader, 5, 1), original);
    assert_eq!(page(&mut reader, 5, "board", "97"), board);
}

#[test]
fn media_refresh_checks_reused_blobs_even_when_only_metadata_changed() {
    use super::scenes::{GROUP_DECODES, GROUP_READS};
    use miniz_oxide::{deflate::compress_to_vec_zlib, inflate::decompress_to_vec_zlib};

    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path().join("media.db")).unwrap();
    let mut reader = db.script_reader().unwrap().unwrap();
    let mut project = script();
    project["assets"] = json!([test_recording(&mut db)]);
    project["scenes"][0]["blocks"][0]["timing"] = json!({"audioId":"take"});
    db.call("createPagedScript", json!({"project":project}))
        .unwrap();
    let page = |store: &mut Store, revision| {
        store.call(
            "scriptAssets",
            json!({"id":"p","revision":revision,"assetId":"take"}),
        )
    };
    let rename = |db: &mut Store, revision| {
        db.call(
            "saveScriptAsset",
            json!({"id":"p","revision":revision,"assetId":"take",
            "name":format!("Take {revision}"),"description":"Station platform"}),
        )
        .unwrap();
    };
    let original = page(&mut reader, 1).unwrap();
    let (key, stored): (Vec<u8>, Vec<u8>) =
        db.0.query_row(
            "SELECT digest,content FROM scene_versions WHERE project_id='p' ORDER BY rowid LIMIT 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    let write = |store: &Store, content: &[u8]| {
        assert_eq!(
            store
                .0
                .execute(
                    "UPDATE scene_versions SET content=?2 WHERE project_id='p' AND digest=?1",
                    rusqlite::params![key, content]
                )
                .unwrap(),
            1
        );
    };
    rename(&mut db, 1);
    // A valid alternative encoding must go through the full decoder first.
    let bytes = decompress_to_vec_zlib(&stored).unwrap();
    let other = compress_to_vec_zlib(&bytes, 0);
    assert_ne!(other, stored);
    write(&db, &other);
    GROUP_DECODES.set(0);
    GROUP_READS.set(0);
    let next = page(&mut reader, 2).unwrap();
    assert_eq!(next["rows"], original["rows"]);
    assert_eq!(next["description"], "Station platform");
    assert_eq!(GROUP_READS.get(), 97);
    assert_eq!(GROUP_DECODES.get(), 1);

    rename(&mut db, 2);
    // A different well-formed blob cannot inherit a cached link from its key.
    write(&db, &compress_to_vec_zlib(b"{}", 1));
    for _ in 0..2 {
        assert!(matches!(page(&mut reader, 3), Err(Error::Corrupt)));
    }
    write(&db, &stored);
    assert_eq!(page(&mut reader, 3).unwrap(), next);
    assert!(matches!(page(&mut reader, 2), Err(Error::Conflict)));
}

// A second team can save on the writer connection while three WAL readers
// keep different projections of the same script. Exercise those connections
// independently, including a write that changes no visible revision number.
fn other_project_write(action: &str, request: Value, on_writer: bool) {
    use super::scenes::{GROUP_DECODES, GROUP_READS};
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(dir.path().join("workspace.sqlite3")).unwrap();
    let mut reader = store.script_reader().unwrap().unwrap();
    let mut draft = script();
    let mut file = store
        .call(
            "putAsset",
            json!({"mime":"audio/wav","base64":"UklGRgAAAABXQVZF"}),
        )
        .unwrap();
    file["id"] = json!("take");
    file["name"] = json!("Station");
    file["description"] = json!("");
    draft["assets"] = json!([file]);
    draft["scenes"][96]["blocks"][0]["timing"] = json!({"audioId":"take"});
    store
        .call("createPagedScript", json!({"project":draft}))
        .unwrap();
    let query = |store: &mut Store, reader: &mut Store| {
        let db = if on_writer { store } else { reader };
        db.call(action, request.clone())
    };
    let expected = query(&mut store, &mut reader).unwrap();
    match action {
        "scriptAssets" => assert_eq!(expected["rows"][0]["usage"], 1),
        "recordingQueue" => assert_eq!(expected["total"], 97),
        "scriptPage" => assert_eq!(expected["located"], "s96"),
        "referenceRead" => assert_eq!(expected["context"]["labels"][0]["targetId"], "s96"),
        _ => unreachable!(),
    }
    let mut other = script();
    other["id"] = json!("south");
    other["scenes"][96]["blocks"][0]["text"] = json!("A different train.");
    store.call("save", json!({"project":other})).unwrap();
    GROUP_READS.set(0);
    GROUP_DECODES.set(0);
    assert_eq!(query(&mut store, &mut reader).unwrap(), expected);
    // Caret navigation must still open the hinted scene and the destination.
    let selected = if action == "scriptPage" { 2 } else { 0 };
    assert_eq!(
        GROUP_READS.get(),
        97 + selected,
        "recheck the compressed rows once"
    );
    assert_eq!(
        GROUP_DECODES.get(),
        selected,
        "avoid reconstructing unchanged scenes"
    );
    GROUP_READS.set(0);
    assert_eq!(query(&mut store, &mut reader).unwrap(), expected);
    assert_eq!(GROUP_READS.get(), selected);
    // A changed backing row must never inherit the old proof, even with
    // the same project ID, revision and manifest and after a failed retry.
    let (key, original): (Vec<u8>, Vec<u8>) = store
        .0
        .query_row(
            "SELECT digest,content FROM scene_versions
             WHERE project_id='p' ORDER BY rowid DESC LIMIT 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    store
        .0
        .execute(
            "UPDATE scene_versions SET content=x'00' WHERE project_id='p' AND digest=?1",
            [&key],
        )
        .unwrap();
    for _ in 0..2 {
        assert!(matches!(
            query(&mut store, &mut reader),
            Err(Error::Corrupt)
        ));
    }
    store
        .0
        .execute(
            "UPDATE scene_versions SET content=?2 WHERE project_id='p' AND digest=?1",
            rusqlite::params![key, original],
        )
        .unwrap();
    assert_eq!(query(&mut store, &mut reader).unwrap(), expected);
    store
        .0
        .execute(
            "DELETE FROM scene_versions WHERE project_id='p' AND digest=?1",
            [&key],
        )
        .unwrap();
    assert!(matches!(
        query(&mut store, &mut reader),
        Err(Error::Corrupt)
    ));
}

#[test]
fn other_project_writes_preserve_the_recording_queue() {
    other_project_write(
        "recordingQueue",
        json!({"id":"p","revision":1,
        "selection":{"speaker":"lee","locale":"","query":"","limit":20,"offset":0}}),
        true,
    );
}

#[test]
fn other_project_writes_preserve_asset_usage() {
    other_project_write("scriptAssets", json!({"id":"p","revision":1}), false);
}

#[test]
fn other_project_writes_preserve_the_position_of_a_moved_line() {
    other_project_write(
        "scriptPage",
        json!({"id":"p","revision":1,"locate":"s0","locateBlock":"b96"}),
        false,
    );
}

#[test]
fn other_project_writes_preserve_recording_backlinks() {
    other_project_write(
        "referenceRead",
        json!({"id":"p","revision":1,"kind":"asset","targetId":"take"}),
        false,
    );
}
