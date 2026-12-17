use std::{
    env,
    error::Error,
    ffi::OsString,
    fs,
    io::Read,
    net::SocketAddr,
    path::{Path, PathBuf},
};

use axum::http::Uri;

use crate::auth::{self, Credentials};

pub struct Config {
    pub bind: SocketAddr,
    pub origin: String,
    pub database: PathBuf,
    pub dist: PathBuf,
    pub source: Option<PathBuf>,
    pub credentials: Credentials,
    pub queue_metrics: bool,
}

impl Config {
    pub fn load() -> Result<Self, Box<dyn Error>> {
        let bind = env::var("PLOTEMA_BIND")
            .unwrap_or_else(|_| "127.0.0.1:8787".into())
            .parse()?;
        let origin = validate_origin(bind, env::var("PLOTEMA_ORIGIN").ok())?;
        let dist = path("PLOTEMA_DIST", "dist");
        if !dist.join("index.html").is_file() {
            return Err("Missing built web UI. Run npm run build or set PLOTEMA_DIST".into());
        }
        let dist = dist.canonicalize()?;
        let database = path("PLOTEMA_DB", "data/plotema.sqlite3");
        let directory = database.parent().ok_or("PLOTEMA_DB must name a file")?;
        fs::create_dir_all(directory)?;
        let directory = if directory.as_os_str().is_empty() {
            Path::new(".")
        } else {
            directory
        };
        if directory.canonicalize()?.starts_with(&dist)
            || (database.exists() && database.canonicalize()?.starts_with(&dist))
        {
            return Err("Keep PLOTEMA_DB outside the public directory".into());
        }
        let credentials = credentials(
            &dist,
            env::var_os("PLOTEMA_ACCOUNTS"),
            env::var_os("PLOTEMA_PASSWORD_HASH_FILE"),
            env::var_os("PLOTEMA_PASSWORD"),
        )?;
        let source = if let Some(file) = env::var_os("PLOTEMA_SOURCE") {
            let archive = PathBuf::from(file);
            if !archive.is_file() {
                return Err("PLOTEMA_SOURCE must name an existing source archive".into());
            }
            // Catch accidental references to the database or verifier before
            // publishing this unauthenticated download.
            let mut magic = [0; 3];
            fs::File::open(&archive)?.read_exact(&mut magic)?;
            if magic != [0x1f, 0x8b, 8] {
                return Err("PLOTEMA_SOURCE must be a gzip-compressed source archive".into());
            }
            Some(archive.canonicalize()?)
        } else {
            eprintln!(
                "Source archive unavailable. Set PLOTEMA_SOURCE before sharing a modified build."
            );
            None
        };
        let queue_metrics = match env::var_os("PLOTEMA_QUEUE_METRICS").as_deref() {
            None => false,
            Some(v) if v == "1" => true,
            Some(v) if v == "0" => false,
            _ => return Err("PLOTEMA_QUEUE_METRICS must be 0 or 1".into()),
        };
        Ok(Self {
            queue_metrics,
            bind,
            origin,
            database,
            dist,
            source,
            credentials,
        })
    }
}

pub fn credentials(
    dist: &Path,
    accounts: Option<OsString>,
    hash_file: Option<OsString>,
    password: Option<OsString>,
) -> Result<Credentials, Box<dyn Error>> {
    let read_private = |path: OsString| -> Result<String, Box<dyn Error>> {
        let file = PathBuf::from(path).canonicalize()?;
        if !file.is_file() || file.starts_with(dist) {
            return Err("Use a credentials file outside the public directory".into());
        }
        Ok(fs::read_to_string(file)?)
    };
    match (accounts, hash_file, password) {
        (Some(path), None, None) => Ok(Credentials::accounts(&read_private(path)?)?),
        (None, Some(path), None) => {
            let hash = read_private(path)?.trim().to_owned();
            auth::check_hash(&hash)?;
            Ok(Credentials::Shared(hash))
        }
        (None, None, Some(password)) => {
            let password = password
                .to_str()
                .ok_or("PLOTEMA_PASSWORD must be valid UTF-8")?;
            Ok(Credentials::Shared(auth::hash_password(password)?))
        }
        _ => Err(
            "Set exactly one of PLOTEMA_ACCOUNTS, PLOTEMA_PASSWORD_HASH_FILE or PLOTEMA_PASSWORD"
                .into(),
        ),
    }
}

fn path(key: &str, default: &str) -> PathBuf {
    env::var_os(key).unwrap_or_else(|| default.into()).into()
}

pub fn validate_origin(bind: SocketAddr, value: Option<String>) -> Result<String, &'static str> {
    const INVALID: &str = "Use an HTTPS PLOTEMA_ORIGIN with host and optional port, or the exact HTTP loopback address";
    let address = bind.to_string();
    let local = format!("http://{}", address.strip_suffix(":80").unwrap_or(&address));
    let origin = value.unwrap_or_else(|| local.clone());
    let origin = origin.strip_suffix('/').unwrap_or(&origin);
    let origin = origin.to_ascii_lowercase();
    let uri: Uri = origin.parse().map_err(|_| INVALID)?;
    let host = uri.host().filter(|h| !h.is_empty()).ok_or(INVALID)?;
    if bind.port() == 0 {
        return Err(INVALID);
    }
    if bind.ip().is_loopback() && origin == local {
        return Ok(origin);
    }
    let authority = match uri.port_u16() {
        Some(0) => return Err(INVALID),
        Some(port) => format!("{host}:{port}"),
        None => host.to_owned(),
    };
    if origin != format!("https://{authority}") {
        return Err(INVALID);
    }
    if uri.port_u16() == Some(443) {
        return Ok(format!("https://{host}"));
    }
    Ok(origin)
}
