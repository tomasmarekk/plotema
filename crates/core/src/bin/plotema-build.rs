//! Offline compiler for checked-in snapshots and automated builds.
use serde_json::{Value, json};
use std::env;
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

const HELP: &str = "plotema-build PROJECT [--options OPTIONS.json] [--check | --output FILE]

PROJECT is an editable JSON export, a .plotema project or - for stdin.
The default build follows all links from the project start, exports dialogue
and choice text in the source language, and excludes audio references.
--options uses the JSON settings exported from Delivery.
--check prints a JSON report to stdout without writing a package.
Otherwise the report goes to stderr and the exact package bytes go to
stdout or to a new file. Existing files are never replaced.
Exit codes: 0 success, 1 blocked by delivery checks, 2 invalid input or I/O error.";

fn read_json(reader: impl Read, limit: u64) -> Result<Value, String> {
    let mut buffer = Vec::new();
    reader
        .take(limit + 1)
        .read_to_end(&mut buffer)
        .map_err(|e| e.to_string())?;
    if buffer.len() as u64 > limit {
        return Err("Input exceeds the size limit".into());
    }
    serde_json::from_slice(buffer.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&buffer))
        .map_err(|e| format!("Invalid JSON at line {}, column {}", e.line(), e.column()))
}

fn open(path: &Path) -> Result<File, String> {
    File::open(path).map_err(|e| e.to_string())
}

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
    let mut check = false;
    let mut destination = None;
    let mut settings = None;
    while let Some(arg) = args.next() {
        match arg.to_str() {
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
    let limit = 190 * 1024 * 1024;
    let mut project = if source == "-" {
        read_json(io::stdin().lock(), limit)?
    } else {
        read_json(open(Path::new(&source))?, limit)?
    };
    if project["format"] == "plotema-1" {
        if !project["project"].is_object() {
            return Err("Missing portable project".into());
        }
        project = project["project"].take();
    }
    let options = if let Some(path) = settings {
        read_json(open(&path)?, 65_536)?
    } else {
        json!({"startSceneId":"","reachableOnly":true,"directions":false,"audio":false,
          "locales":[],"requireFinal":true,"allowFallback":false})
    };
    let mut payload = json!({});
    payload["project"] = project;
    payload["options"] = options;
    payload["emit"] = Value::Bool(!check);
    let result = plotema_core::build_runtime(payload).map_err(|e| e.to_string())?;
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
