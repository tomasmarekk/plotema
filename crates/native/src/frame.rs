use plotema_runtime::{Player, Story};
use serde_json::{Value, json};
use std::collections::BTreeSet;

pub fn snapshot(story: &Story, player: &Player<'_>) -> Value {
    let scene = player.scene();
    let mut cast = BTreeSet::new();
    let lines = scene
        .lines
        .iter()
        .map(|line| {
            if !line.speaker.is_empty() {
                cast.insert(&line.speaker);
            }
            if let Some(listener) = &line.listener {
                cast.insert(listener);
            }
            json!({
                "id":line.id,"kind":line.kind,"text":player.text(&line.id),
                "fallback":player.is_fallback(&line.id),"speaker":line.speaker,
                "listener":line.listener,"startMs":line.start_ms,"durationMs":line.duration_ms,
                "audio":line.audio,
            })
        })
        .collect::<Vec<_>>();
    let characters = cast
        .into_iter()
        .filter_map(|id| story.character(id))
        .collect::<Vec<_>>();
    let choices = scene
        .choices
        .iter()
        .map(|c| {
            json!({
                "id":c.id,"target":c.target,"text":player.text(&c.id),
                "enabled":player.can_choose(&c.id),"fallback":player.is_fallback(&c.id)
            })
        })
        .collect::<Vec<_>>();
    let variables = story
        .variables()
        .map(|v| {
            json!({
                "id":v.id,"name":v.name,"kind":v.kind,"value":player.values()[&v.id],
                "min":v.min,"max":v.max,"options":v.options,
            })
        })
        .collect::<Vec<_>>();
    json!({"ok":true,"frame":{
        "projectId":story.project_id(),"revision":story.revision(),"fingerprint":story.fingerprint(),
        "title":story.title(),"sceneId":scene.id,"sceneTitle":scene.title,"status":player.status(),
        "locale":player.locale(),"lines":lines,"choices":choices,"characters":characters,
        "variables":variables,"flags":player.flags(),"taken":player.taken()
    }})
}
