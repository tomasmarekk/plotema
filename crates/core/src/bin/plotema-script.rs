//! Local transfer of scripts larger than a single editor request.
use plotema_core::Store;
use std::{
    env,
    ffi::OsStr,
    fs::File,
    io::{BufReader, BufWriter, Write},
    path::Path,
    process::ExitCode,
};
use tempfile::NamedTempFile;

const HELP: &str = "plotema-script import FILE.jsonl --database DB
plotema-script export PROJECT_ID --database DB --output FILE.jsonl [--include-media]

Import creates a new paged project. Export reads the active head of a regular
or paged project. Neither command replaces an existing project or output file.
These commands are local to unmanaged workspaces. Without --include-media,
referenced files must already exist in the receiving workspace. With it,
export includes the current project's media library. Import detects either
format automatically. Use plotema-backup for a complete backup.";

fn import(path: &Path, database: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let input = BufReader::new(File::open(path)?);
    let mut store = Store::open(database)?;
    let id = store.import_paged(input)?;
    println!("Imported {id} at revision 1");
    Ok(())
}

fn export(
    id: &OsStr,
    database: &Path,
    path: &Path,
    include_media: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let id = id.to_str().ok_or("Invalid project ID")?;
    if !database.is_file() {
        return Err("Workspace not found".into());
    }
    if path.try_exists()? {
        return Err("Output already exists".into());
    }
    let store = Store::open(database)?;
    let mut file = NamedTempFile::new_in(path.parent().ok_or("Invalid output path")?)?;
    let count = {
        let mut output = BufWriter::new(file.as_file_mut());
        let count = if include_media {
            store.export_paged_with_media(id, None, &mut output)?
        } else {
            store.export_paged(id, None, &mut output)?
        };
        output.flush()?;
        count
    };
    file.as_file().sync_all()?;
    file.persist_noclobber(path)?;
    println!("Exported {count} scenes from {id}");
    Ok(())
}

fn main() -> ExitCode {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let result = match args.as_slice() {
        [cmd, file, flag, db] if cmd == "import" && flag == "--database" => {
            import(file.as_ref(), db.as_ref())
        }
        [cmd, id, flag, db, out, file, options @ ..]
            if cmd == "export"
                && flag == "--database"
                && out == "--output"
                && (options.is_empty() || matches!(options, [arg] if arg == "--include-media")) =>
        {
            export(id, db.as_ref(), file.as_ref(), !options.is_empty())
        }
        [cmd] if cmd == "--help" => {
            println!("{HELP}");
            return ExitCode::SUCCESS;
        }
        _ => {
            eprintln!("{HELP}");
            return ExitCode::from(2);
        }
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
