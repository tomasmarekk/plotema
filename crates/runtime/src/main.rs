//! Small, deterministic command-line host for a Plotema runtime package.
#![forbid(unsafe_code)]

use plotema_runtime::{FORMAT, MAX_BYTES, MAX_STEPS, Player, Story, parse_path};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{self, BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

const HELP: &str = "\
plotema-runtime validate FILE
plotema-runtime diff BASE TARGET --output UPDATE
plotema-runtime apply BASE UPDATE --output TARGET
plotema-runtime play FILE [OPTIONS]
plotema-runtime responses FILE --trace EVENTS.json
plotema-runtime responses FILE --tests SUITE.json
plotema-runtime responses FILE --stream SEED [--capture FILE.plotema-live]
plotema-runtime --version

Play options
  --scene ID        Start at another scene
  --resume PATH     Load a save for these exact package bytes
  --locale TAG      Choose a language. An empty tag uses the source.
  --set ID=N        Set a variable before replay. Repeat for different IDs.
  --flag NAME       Set a story flag before replay
  --clear-flag NAME Clear a story flag before replay
  --choose ID       Take a choice. Repeat in order for scripted playback.
  --path PATH       Replay a JSON array of choice IDs in place of --choose
  --interactive     Continue with numbered choices on stdin
  --save PATH       Write final state to a new file

Results are JSON on stdout. Prompts and errors use stderr.";

fn read(path: &Path) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    File::open(path)?
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_BYTES {
        return Err("Input exceeds 16 MiB".into());
    }
    Ok(bytes)
}

#[derive(Default)]
struct Options {
    scene: Option<String>,
    locale: Option<String>,
    resume: Option<PathBuf>,
    save: Option<PathBuf>,
    path: Option<PathBuf>,
    flags: BTreeMap<String, bool>,
    values: BTreeMap<String, i32>,
    choices: Vec<String>,
    interactive: bool,
}

fn options(mut args: impl Iterator<Item = String>) -> Result<Options> {
    let mut o = Options::default();
    while let Some(key) = args.next() {
        if key == "--interactive" && !o.interactive {
            o.interactive = true;
            continue;
        }
        let value = args.next().ok_or("Missing option value. See --help.")?;
        match key.as_str() {
            "--scene" if o.scene.is_none() => o.scene = Some(value),
            "--locale" if o.locale.is_none() => o.locale = Some(value),
            "--resume" if o.resume.is_none() => o.resume = Some(value.into()),
            "--save" if o.save.is_none() => o.save = Some(value.into()),
            "--path" if o.path.is_none() => o.path = Some(value.into()),
            "--choose" => o.choices.push(value),
            "--flag" | "--clear-flag" => {
                if o.flags
                    .insert(value.trim().to_owned(), key == "--flag")
                    .is_some()
                {
                    return Err("Duplicate flag override".into());
                }
            }
            "--set" => {
                let (id, number) = value.split_once('=').ok_or("Expected --set ID=N")?;
                if o.values.insert(id.to_owned(), number.parse()?).is_some() {
                    return Err("Duplicate variable override".into());
                }
            }
            _ => return Err("Unknown or duplicate option. See --help.".into()),
        }
    }
    if o.scene.is_some() && o.resume.is_some() {
        return Err("Choose one of --scene or --resume".into());
    }
    if let Some(path) = o.path.take() {
        if !o.choices.is_empty() {
            return Err("Choose one of --path or --choose".into());
        }
        o.choices = parse_path(&read(&path)?)?;
    }
    if o.choices.len() > MAX_STEPS {
        return Err("A path supports up to 100000 choices".into());
    }
    Ok(o)
}

fn plain(text: &str) -> String {
    text.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect()
}

fn interactive(story: &Story, player: &mut Player<'_>) -> Result<()> {
    let mut input = io::stdin().lock();
    let mut prompt = io::stderr().lock();
    let mut displayed = 0;
    loop {
        let scene = player.scene();
        writeln!(prompt, "\n{}", scene.title)?;
        for event in player.journal_since(displayed) {
            writeln!(
                prompt,
                "[{}] {} — {}",
                event.outcome.as_str(),
                plain(event.title),
                plain(event.text)
            )?;
            displayed += 1;
        }
        for line in &scene.lines {
            if let Some(actor) = story.character(&line.speaker) {
                write!(prompt, "{}  ", actor.name)?;
            }
            writeln!(prompt, "{}", plain(player.text(&line.id).unwrap()))?;
        }
        let choices = player.available();
        if choices.is_empty() {
            writeln!(prompt, "[{}]", player.status())?;
            break;
        }
        for (i, id) in choices.iter().enumerate() {
            writeln!(
                prompt,
                "  {}. {} [{}]",
                i + 1,
                plain(player.text(id).unwrap()),
                id
            )?;
        }
        loop {
            write!(prompt, "Choice number or q to stop > ")?;
            prompt.flush()?;
            let mut answer = String::new();
            if input.by_ref().take(1025).read_line(&mut answer)? > 1024 {
                return Err("Input line is too long".into());
            }
            if answer.is_empty() || answer.trim().eq_ignore_ascii_case("q") {
                return Ok(());
            }
            if let Some(id) = answer
                .trim()
                .parse::<usize>()
                .ok()
                .and_then(|n| n.checked_sub(1))
                .and_then(|n| choices.get(n))
            {
                player.choose(id)?;
                break;
            }
        }
    }
    Ok(())
}

#[derive(Serialize)]
struct Cue<'a> {
    #[serde(flatten)]
    line: &'a plotema_runtime::Line,
    text: &'a str,
    fallback: bool,
}

fn play(story: &Story, o: Options) -> Result<Value> {
    let mut player = if let Some(path) = o.resume {
        story.resume(&read(&path)?)?
    } else if let Some(scene) = o.scene {
        story.start_at(&scene)?
    } else {
        story.start()
    };
    if let Some(locale) = o.locale {
        player.set_locale(&locale)?
    }
    for (name, value) in o.flags {
        player.set_flag(&name, value)?
    }
    for (id, value) in o.values {
        player.set_variable(&id, value)?
    }
    for (step, id) in o.choices.iter().enumerate() {
        player
            .choose(id)
            .map_err(|error| format!("Step {}: {error}", step + 1))?;
    }
    if o.interactive {
        interactive(story, &mut player)?
    }
    if let Some(path) = o.save {
        let bytes = player.save()?;
        File::create_new(path)?.write_all(&bytes)?;
    }
    let scene = player.scene();
    let lines = scene
        .lines
        .iter()
        .map(|line| Cue {
            line,
            text: player.text(&line.id).unwrap(),
            fallback: player.is_fallback(&line.id),
        })
        .collect::<Vec<_>>();
    let choices = scene
        .choices
        .iter()
        .map(|choice| {
            json!({
                "id":choice.id,"target":choice.target,"text":player.text(&choice.id),
                "fallback":player.is_fallback(&choice.id)
            })
        })
        .collect::<Vec<_>>();
    let mut result = json!({
        "sha256":story.fingerprint(),"sceneId":scene.id,"locale":player.locale(),
        "status":player.status(),"flags":player.flags(),"values":player.values(),
        "available":player.available(),"lines":lines,"choices":choices
    });
    if !player.taken().is_empty() {
        result["taken"] = json!(player.taken());
    }
    if !story.objectives().is_empty() {
        result["journal"] = json!(player.journal());
    }
    Ok(result)
}

fn run() -> Result<()> {
    let mut args = std::env::args_os().skip(1);
    let command = args.next().ok_or("Expected a command. See --help.")?;
    let command = command.to_str().ok_or("Invalid command")?;
    match command {
        "--help" | "-h" => return Ok(writeln!(io::stdout(), "{HELP}")?),
        "--version" | "-V" => {
            return Ok(writeln!(
                io::stdout(),
                "plotema-runtime {}",
                env!("CARGO_PKG_VERSION")
            )?);
        }
        "diff" | "apply" => {
            let base = args.next().ok_or("Missing base package")?;
            let other = args.next().ok_or("Missing target package or update")?;
            if args.next().as_deref() != Some(std::ffi::OsStr::new("--output")) {
                return Err("Expected --output FILE".into());
            }
            let path = args.next().ok_or("Missing output path")?;
            if args.next().is_some() {
                return Err("Unexpected option for story update".into());
            }
            let base = read(Path::new(&base))?;
            let other = read(Path::new(&other))?;
            let (data, story) = if command == "diff" {
                let patch = plotema_runtime::update::create(&base, &other)?
                    .ok_or("Update exceeds format limits. Use the full export.")?;
                (patch, Story::from_json(&other)?)
            } else {
                plotema_runtime::update::apply(&base, &other)?
            };
            let mut file = File::create_new(&path)?;
            if let Err(error) = file.write_all(&data).and_then(|_| file.sync_all()) {
                drop(file);
                let _ = std::fs::remove_file(path);
                return Err(error.into());
            }
            let report = json!({"projectId":story.project_id(),"revision":story.revision(),
                "sha256":story.fingerprint(),"outputBytes":data.len()});
            return Ok(writeln!(io::stdout(), "{report}")?);
        }
        "responses" => {
            let bank = args.next().ok_or("Missing response package path")?;
            let mode = args.next().ok_or("Expected --trace, --tests or --stream")?;
            if mode == "--stream" {
                let seed = args
                    .next()
                    .and_then(|s| s.to_str()?.parse::<u32>().ok())
                    .ok_or("Expected a 32-bit unsigned seed")?;
                let path = match args.next() {
                    None => None,
                    Some(key) if key == "--capture" => {
                        Some(PathBuf::from(args.next().ok_or("Missing capture path")?))
                    }
                    _ => return Err("Unexpected stream option".into()),
                };
                if args.next().is_some() {
                    return Err("Unexpected stream option".into());
                }
                let bank = plotema_runtime::responses::Bank::from_json(&read(Path::new(&bank))?)?;
                return Ok(plotema_runtime::responses::live::serve(
                    &bank,
                    seed,
                    io::stdin().lock(),
                    io::stdout().lock(),
                    path.as_deref(),
                )?);
            }
            if mode != "--trace" && mode != "--tests" {
                return Err("Expected --trace, --tests or --stream".into());
            }
            let trace = args.next().ok_or("Missing response input path")?;
            if args.next().is_some() {
                return Err("Unexpected option for responses".into());
            }
            let bank = plotema_runtime::responses::Bank::from_json(&read(Path::new(&bank))?)?;
            let input = read(Path::new(&trace))?;
            let mut out = io::stdout().lock();
            if mode == "--tests" {
                let suite = plotema_runtime::responses::regression::Suite::from_json(&input)?;
                let report = suite.run(&bank)?;
                serde_json::to_writer(&mut out, &report)?;
                writeln!(out)?;
                if !report.passed {
                    return Err("Response tests changed or blocked".into());
                }
                return Ok(());
            }
            let result = bank.trace_json(&input)?;
            out.write_all(&result)?;
            return Ok(writeln!(out)?);
        }
        "validate" | "play" => {}
        _ => return Err("Unknown command. See --help.".into()),
    }
    let path = args.next().ok_or("Missing package path")?;
    let story = Story::from_json(&read(Path::new(&path))?)?;
    let output = if command == "validate" {
        if args.next().is_some() {
            return Err("Unexpected option for validate".into());
        }
        let mut result = json!({
            "valid":true,"format":FORMAT,"sha256":story.fingerprint(),
            "projectId":story.project_id(),"revision":story.revision(),"title":story.title(),
            "startSceneId":story.start_scene_id(),"locales":story.locales().collect::<Vec<_>>(),
            "scenes":story.scenes().len(),"characters":story.characters().len(),
            "variables":story.variables().len(),
            "lines":story.scenes().iter().map(|s|s.lines.len()).sum::<usize>(),
            "choices":story.scenes().iter().map(|s|s.choices.len()).sum::<usize>()
        });
        if !story.objectives().is_empty() {
            result["objectives"] = json!(story.objectives().len());
            result["stages"] = json!(
                story
                    .objectives()
                    .iter()
                    .map(|o| o.stages.len())
                    .sum::<usize>()
            );
        }
        result
    } else {
        let args = args
            .map(|arg| arg.into_string().map_err(|_| "Options require UTF-8 text"))
            .collect::<std::result::Result<Vec<_>, _>>()?;
        play(&story, options(args.into_iter())?)?
    };
    let mut out = io::stdout().lock();
    serde_json::to_writer(&mut out, &output)?;
    writeln!(out)?;
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{}", json!({"error":error.to_string()}));
            ExitCode::FAILURE
        }
    }
}
