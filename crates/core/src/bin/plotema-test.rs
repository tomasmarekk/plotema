//! Replay a portable story-test suite without opening a workspace.
mod common;

use std::env;
use std::io::{self, Write};
use std::path::Path;
use std::process::ExitCode;

const HELP: &str = "plotema-test PROJECT --suite FILE [--continuity]

PROJECT is an editable JSON export, a .plotema project or - for stdin.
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
    let continuity = match args.next() {
        Some(flag) if flag == "--continuity" => true,
        None => false,
        _ => return Err(HELP.into()),
    };
    if option != "--suite" || args.next().is_some() {
        return Err(HELP.into());
    }
    let project = common::project(Path::new(&source))?;
    let suite = common::file(Path::new(&file), 16 * 1024 * 1024)?;
    let runner = if continuity {
        plotema_core::audit_story_tests
    } else {
        plotema_core::run_story_tests
    };
    let report = runner(project, suite).map_err(|e| e.to_string())?;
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
