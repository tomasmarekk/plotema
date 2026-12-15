//! Bounded JSON input shared by the offline compiler and test runner.
use serde_json::Value;
use std::fs::File;
use std::io::{self, Read};
use std::path::Path;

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

pub fn file(path: &Path, limit: u64) -> Result<Value, String> {
    read_json(File::open(path).map_err(|e| e.to_string())?, limit)
}

pub fn project(source: &Path) -> Result<Value, String> {
    let limit = 190 * 1024 * 1024;
    let mut project = if source == Path::new("-") {
        read_json(io::stdin().lock(), limit)?
    } else {
        file(source, limit)?
    };
    if project["format"] == "plotema-1" {
        if !project["project"].is_object() {
            return Err("Missing portable project".into());
        }
        project = project["project"].take();
    }
    Ok(project)
}
