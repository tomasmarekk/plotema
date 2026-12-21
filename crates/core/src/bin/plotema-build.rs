//! Offline compiler for checked-in snapshots and automated builds.
mod common;

use serde_json::{Value, json};
use std::env;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

const HELP: &str =
    "plotema-build PROJECT [--paged] [--revision N] [--responses] [--options OPTIONS.json] [--check | --output FILE]

PROJECT is an editable JSON export, a .plotema project, a paged .jsonl script or - for stdin.
--paged reads a paged script from stdin or a file with another extension.
--revision supplies the original positive workspace revision for paged input only.
Paged transfers otherwise build as revision 0. Verify the digest against Delivery.
The default build follows all links from the project start, exports dialogue
and choice text in the source language, and excludes audio references.
--options uses the JSON settings exported from Delivery.
--responses requires --options with the settings from Reactive dialogue.
--check prints a JSON report to stdout without writing a package.
Otherwise the report goes to stderr and the exact package bytes go to
stdout or to a new file. Existing files are never replaced.
Exit codes: 0 success, 1 blocked by delivery checks, 2 invalid input or I/O error.";

fn output(path: Option<PathBuf>, data: &str) -> io::Result<()> {
    if let Some(path) = path {
        let mut file = File::create_new(&path)?;
        if let Err(error) = file
            .write_all(data.as_bytes())
            .and_then(|_| file.sync_all())
        {
            drop(file);
            let _ = std::fs::remove_file(path);
            return Err(error);
        }
    } else {
        let mut stdout = io::stdout().lock();
        stdout.write_all(data.as_bytes())?;
        stdout.flush()?;
    }
    Ok(())
}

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
        println!("plotema-build {}", env!("CARGO_PKG_VERSION"));
        return Ok(true);
    }
    let mut paged = false;
    let mut revision = None;
    let mut responses = false;
    let mut check = false;
    let mut destination = None;
    let mut settings = None;
    while let Some(arg) = args.next() {
        match arg.to_str() {
            Some("--paged") if !paged => paged = true,
            Some("--revision") if revision.is_none() => {
                let number = args
                    .next()
                    .and_then(|v| v.to_str()?.parse::<i64>().ok())
                    .filter(|&n| n > 0)
                    .ok_or("Expected a positive source revision")?;
                revision = Some(number);
            }
            Some("--responses") if !responses => responses = true,
            Some("--check") if !check && destination.is_none() => check = true,
            Some("--output") if !check && destination.is_none() => {
                destination = Some(PathBuf::from(args.next().ok_or("Missing output path")?))
            }
            Some("--options") if settings.is_none() => {
                settings = Some(PathBuf::from(args.next().ok_or("Missing settings path")?))
            }
            _ => return Err(HELP.into()),
        }
    }
    let source = Path::new(&source);
    paged |= source
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("jsonl"));
    if revision.is_some() && !paged {
        return Err("--revision is only valid for a paged script".into());
    }
    let options = if let Some(path) = settings {
        common::file(&path, if responses { 256 * 1024 } else { 65_536 })?
    } else if responses {
        return Err("Select response events using --options".into());
    } else {
        json!({"startSceneId":"","reachableOnly":true,"directions":false,"audio":false,
          "locales":[],"requireFinal":true,"allowFallback":false})
    };
    let result = if paged {
        let input: Box<dyn BufRead> = if source == Path::new("-") {
            Box::new(io::stdin().lock())
        } else {
            Box::new(BufReader::new(
                File::open(source).map_err(|e| e.to_string())?,
            ))
        };
        if responses {
            plotema_core::build_paged_responses(input, revision, options, !check)
        } else {
            plotema_core::build_paged_runtime(input, revision, options, !check)
        }
    } else {
        let mut payload = json!({});
        payload["project"] = common::project(source)?;
        payload["options"] = options;
        payload["emit"] = Value::Bool(!check);
        if responses {
            plotema_core::build_responses(payload)
        } else {
            plotema_core::build_runtime(payload)
        }
    }
    .map_err(|e| e.to_string())?;
    let report = &result["report"];
    if check {
        println!("{report}")
    } else {
        eprintln!("{report}")
    }
    if report["blocked"].as_bool().ok_or("Missing build report")? {
        return Ok(false);
    }
    if !check {
        output(
            destination,
            result["content"].as_str().ok_or("Missing package")?,
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(true)
}

fn main() -> ExitCode {
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(message) => {
            eprintln!("plotema-build: {message}");
            ExitCode::from(2)
        }
    }
}
