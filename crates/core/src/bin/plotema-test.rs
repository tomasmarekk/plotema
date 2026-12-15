//! Replay a portable story-test suite without opening a workspace.
mod common;

use std::env;
use std::io::{self, Write};
use std::path::Path;
use std::process::ExitCode;

const HELP: &str = "plotema-test PROJECT --suite FILE

PROJECT is an editable JSON export, a .plotema project or - for stdin.
FILE is a JSON story-test suite exported from the same project.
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
    let (Some(option), Some(file), None) = (args.next(), args.next(), args.next()) else {
        return Err(HELP.into());
    };
    if option != "--suite" {
        return Err(HELP.into());
    }
    let project = common::project(Path::new(&source))?;
    let suite = common::file(Path::new(&file), 16 * 1024 * 1024)?;
    let report = plotema_core::run_story_tests(project, suite).map_err(|e| e.to_string())?;
    let mut output = io::stdout().lock();
    serde_json::to_writer(&mut output, &report).map_err(|e| e.to_string())?;
    writeln!(output)
        .and_then(|_| output.flush())
        .map_err(|e| e.to_string())?;
    Ok(report["failed"] == 0)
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
