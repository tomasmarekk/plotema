mod activity;
mod auth;
mod config;
mod http;
#[cfg(test)]
mod tests;
mod writing;

use std::{env, error::Error};

use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    match env::args().nth(1).as_deref() {
        Some("hash-password") => {
            let password = rpassword::prompt_password("Workspace password (16+ characters) > ")?;
            if password != rpassword::prompt_password("Confirm password > ")? {
                return Err("Passwords differ".into());
            }
            println!("{}", auth::hash_password(&password)?);
            return Ok(());
        }
        Some(_) => return Err("Usage: plotema-server [hash-password]".into()),
        None => (),
    }

    let config = config::Config::load()?;
    let store = plotema_core::Store::open(&config.database)?;
    let listener = TcpListener::bind(config.bind).await?;
    let address = format!("{} for {}", config.bind, config.origin);
    let router = http::router(config, store)?;
    eprintln!("Plotema listening on {address}");
    axum::serve(listener, router)
        .with_graceful_shutdown(shutdown())
        .await?;
    Ok(())
}

async fn shutdown() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut term = signal(SignalKind::terminate()).expect("SIGTERM handler");
        tokio::select! {
            _ = term.recv() => (),
            _ = tokio::signal::ctrl_c() => (),
        }
    }
    #[cfg(not(unix))]
    let _ = tokio::signal::ctrl_c().await;
}
