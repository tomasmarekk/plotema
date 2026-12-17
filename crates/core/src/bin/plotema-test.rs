//! Replay a portable story-test suite without opening a workspace.
mod common;

use std::env;
use std::fs::File;
use std::io::{self, BufReader, Write};
use std::path::Path;
use std::process::ExitCode;

const HELP: &str = "plotema-test PROJECT --suite FILE [--paged] [--continuity]

PROJECT is an editable JSON export, a .plotema project, a paged .jsonl script or - for stdin.
--paged reads a paged script from stdin or a file with another extension.
FILE is a JSON story-test suite exported from the same project.
--continuity also checks current arc arrivals, character knowledge and world states.
Unreached rules are counted separately. Failed checks and incomplete readings exit 1.
The JSON report goes to stdout. Invalid inputs are reported on stderr.
Exit codes are 0 for success, 1 for failed tests and 2 for invalid input or I/O errors.";

fn run() -> Result<bool, String> {
    let mut args = env::args_os().skip(1);
    let Some(source) = args.next() else {
        return Err(HELP.into());
    };
    if source == "--help" || source == "-h" {
        println!("{HELP}");
        return Ok(true);
    }
    if source == "--version" {
        println!("plotema-test {}", env!("CARGO_PKG_VERSION"));
        return Ok(true);
    }
    let (Some(option), Some(file)) = (args.next(), args.next()) else {
        return Err(HELP.into());
    };
    if option != "--suite" {
        return Err(HELP.into());
    }
    let mut continuity = false;
    let mut paged = false;
    for flag in args {
        match flag.to_str() {
            Some("--continuity") if !continuity => continuity = true,
            Some("--paged") if !paged => paged = true,
            _ => return Err(HELP.into()),
        }
    }
    let source = Path::new(&source);
    let report = if paged
        || source
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("jsonl"))
    {
        let suite = File::open(file).map_err(|e| e.to_string())?;
        if source == Path::new("-") {
            plotema_core::run_paged_story_tests(io::stdin().lock(), suite, continuity)
        } else {
            let input = File::open(source).map_err(|e| e.to_string())?;
            plotema_core::run_paged_story_tests(BufReader::new(input), suite, continuity)
        }
    } else {
        let project = common::project(source)?;
        let suite = common::file(Path::new(&file), 16 * 1024 * 1024)?;
        let runner = if continuity {
            plotema_core::audit_story_tests
        } else {
            plotema_core::run_story_tests
        };
        runner(project, suite)
    }
    .map_err(|e| e.to_string())?;
    let mut output = io::stdout().lock();
    serde_json::to_writer(&mut output, &report).map_err(|e| e.to_string())?;
    writeln!(output)
        .and_then(|_| output.flush())
        .map_err(|e| e.to_string())?;
    Ok(report["failed"] == 0
        && (!continuity
            || (report["continuity"]["complete"] == true && report["continuity"]["failed"] == 0)))
}

fn main() -> ExitCode {
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(message) => {
            eprintln!("plotema-test: {message}");
            ExitCode::from(2)
        }
    }
}
