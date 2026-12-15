//! Operator access to the full workspace. No HTTP session or credentials.
use plotema_core::backup;
use std::{
    env,
    ffi::{OsStr, OsString},
    io::{self, Write},
    path::Path,
    process::ExitCode,
};

const HELP: &str = "plotema-backup create --database DB --output FILE.plotema-backup
plotema-backup verify FILE.plotema-backup
plotema-backup restore FILE.plotema-backup --database NEW_DB [--expect-sha256 HEX]

Create takes a snapshot of a saved SQLite workspace. Verify checks the archive.
Restore writes a new database, preserving managed project permissions. Existing
destinations are never replaced. Create the private parent directories first.
Use ./ before a relative filename beginning with '-'.

Success prints a JSON report. Use the sha256 field from a trusted report for
--expect-sha256. The archive is unencrypted and excludes server credentials.
Exit codes are 0 for success, 1 for an operation failure and 2 for usage errors.";

enum Command<'a> {
    Create(&'a Path, &'a Path),
    Verify(&'a Path),
    Restore(&'a Path, &'a Path, Option<&'a str>),
}

fn path(value: &OsStr) -> Result<&Path, &'static str> {
    if value.is_empty() || value.as_encoded_bytes().starts_with(b"-") {
        return Err("Expected a file path");
    }
    Ok(Path::new(value))
}

fn parse(args: &[OsString]) -> Result<Command<'_>, &'static str> {
    let mut args = args.iter();
    let action = args.next().and_then(|s| s.to_str());
    let archive = match action {
        Some("verify" | "restore") => Some(path(args.next().ok_or("Missing archive path")?)?),
        Some("create") => None,
        _ => return Err("Expected create, verify or restore"),
    };
    let mut database = None;
    let mut output = None;
    let mut expected = None;
    while let Some(flag) = args.next() {
        let value = args.next().ok_or("Expected an option and its value")?;
        match flag.to_str() {
            Some("--database") if database.is_none() => database = Some(path(value)?),
            Some("--output") if output.is_none() => output = Some(path(value)?),
            Some("--expect-sha256") if expected.is_none() => {
                expected = Some(
                    value
                        .to_str()
                        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
                        .ok_or("Expected a 64-digit hexadecimal SHA-256 digest")?,
                );
            }
            _ => return Err("Unknown or repeated option"),
        }
    }
    match (action, archive, database, output, expected) {
        (Some("create"), None, Some(db), Some(out), None) => Ok(Command::Create(db, out)),
        (Some("verify"), Some(file), None, None, None) => Ok(Command::Verify(file)),
        (Some("restore"), Some(file), Some(db), None, sha) => Ok(Command::Restore(file, db, sha)),
        _ => Err("Missing or incompatible options"),
    }
}

fn write_line(text: &str) -> ExitCode {
    let mut out = io::stdout().lock();
    if writeln!(out, "{text}").and_then(|_| out.flush()).is_err() {
        let _ = writeln!(
            io::stderr(),
            "plotema-backup: Cannot write output. Check the destination before retrying."
        );
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

fn main() -> ExitCode {
    let args: Vec<_> = env::args_os().skip(1).collect();
    if matches!(args.as_slice(), [flag] | [_, flag] if flag == "--help" || flag == "-h") {
        return write_line(HELP);
    }
    if matches!(args.as_slice(), [flag] if flag == "--version") {
        return write_line(concat!("plotema-backup ", env!("CARGO_PKG_VERSION")));
    }
    // Validate the entire command before opening any file. The diagnostics
    // deliberately omit operator arguments and OS paths.
    let result = match parse(&args) {
        Ok(Command::Create(db, out)) => backup::create(db, out),
        Ok(Command::Verify(file)) => backup::verify(file),
        Ok(Command::Restore(file, db, digest)) => backup::restore(file, db, digest, true),
        Err(reason) => {
            let _ = writeln!(io::stderr(), "plotema-backup: {reason}. See --help.");
            return ExitCode::from(2);
        }
    };
    match result {
        Ok(report) => match serde_json::to_string(&report) {
            Ok(text) => write_line(&text),
            Err(_) => {
                let _ = writeln!(
                    io::stderr(),
                    "plotema-backup: Operation completed but the report could not be encoded."
                );
                ExitCode::FAILURE
            }
        },
        Err(error) => {
            let _ = writeln!(io::stderr(), "plotema-backup: {}: {error}", error.code());
            ExitCode::FAILURE
        }
    }
}
