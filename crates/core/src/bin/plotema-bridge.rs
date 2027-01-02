//! The Node SDK owns both pipes. No workspace path is accepted on the wire.
use plotema_core::{Error, Store, stdio};
use serde_json::json;
use std::{env, io, path::PathBuf};

fn open() -> Result<(Store, bool), Error> {
    const USAGE: Error =
        Error::Invalid("Usage: plotema-bridge ABSOLUTE_WORKSPACE [--write | --create]");
    let mut args = env::args_os().skip(1);
    let dir = PathBuf::from(args.next().ok_or(USAGE)?);
    let mode = args.next();
    if !dir.is_absolute() || args.next().is_some() {
        return Err(USAGE);
    }
    let file = dir.join("workspace.sqlite3");
    let write = match mode.as_deref() {
        None => false,
        Some(arg) if arg == "--write" => true,
        Some(arg) if arg == "--create" => {
            std::fs::create_dir_all(&dir).map_err(|_| Error::Invalid("Cannot create workspace"))?;
            true
        }
        _ => return Err(USAGE),
    };
    if !file.is_file() && mode.as_deref() != Some(std::ffi::OsStr::new("--create")) {
        return Err(Error::Invalid(
            "Expected an existing Plotema workspace directory",
        ));
    }
    let store = if write {
        Store::open(file)?
    } else {
        Store::open_read_only(file)?
    };
    if store.is_managed()? {
        return Err(Error::Forbidden);
    }
    Ok((store, write))
}

fn main() -> io::Result<()> {
    let (mut store, write) = match open() {
        Ok(value) => value,
        Err(e) => {
            return stdio::serve(
                io::stdin().lock(),
                io::stdout().lock(),
                Err(e),
                |_, _| unreachable!(),
            );
        }
    };
    let mut session = stdio::Session::new(write);
    stdio::serve(
        io::stdin().lock(),
        io::stdout().lock(),
        Ok(json!({"protocol":1,"desktop":false,"write":write})),
        |action, payload| {
            session
                .call(action, payload, |op| op.run(&mut store))
                .map_err(Into::into)
        },
    )
}
