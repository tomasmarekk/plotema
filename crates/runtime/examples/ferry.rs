//! A host can supply inventory state, render timed lines and persist a checkpoint.
use plotema_runtime::{Result, Story};

fn main() -> Result<()> {
    let story = Story::from_json(include_bytes!("ferry.json"))?;
    let mut player = story.start();
    player.set_variable("charge", 1)?;
    player.set_locale("fr")?;
    for line in &player.scene().lines {
        let speaker = story.character(&line.speaker).map_or("Action", |a| &a.name);
        let text = player.text(&line.id).unwrap();
        println!("{:>5} ms  {speaker}  {text}", line.start_ms);
    }
    player.choose("light")?;
    let saved = player.save()?;

    let mut resumed = story.resume(&saved)?;
    if resumed.can_choose("cross") {
        println!("> {}", resumed.text("cross").unwrap());
        resumed.choose("cross")?;
    }
    assert_eq!(resumed.status(), "ending");
    println!("{}", resumed.text("arrival").unwrap());
    Ok(())
}
