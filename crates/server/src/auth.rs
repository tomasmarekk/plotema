use std::{
    collections::{HashMap, VecDeque},
    fmt::Write,
    time::{Duration, Instant},
};

use argon2::{
    Argon2, Params,
    password_hash::{PasswordHasher, PasswordVerifier, phc::PasswordHash},
};
use axum::http::{HeaderMap, header::COOKIE};

pub const LIFETIME: Duration = Duration::from_secs(12 * 60 * 60);
const MAX_SESSIONS: usize = 128;
const LOGIN_WINDOW: Duration = Duration::from_secs(60);
const LOGIN_LIMIT: usize = 10;

pub fn hash_password(password: &str) -> Result<String, &'static str> {
    if password.chars().count() < 16 || password.len() > 512 || password.trim().is_empty() {
        return Err("Use a workspace password of at least 16 characters, up to 512 UTF-8 bytes");
    }
    Argon2::default()
        .hash_password(password.as_bytes())
        .map(|phc| phc.to_string())
        .map_err(|_| "Failed to hash password")
}

pub fn check_hash(encoded: &str) -> Result<(), &'static str> {
    const INVALID: &str = "Invalid workspace hash. Generate it with plotema-server hash-password";
    let hash = PasswordHash::new(encoded).map_err(|_| INVALID)?;
    let params = Params::try_from(&hash).map_err(|_| INVALID)?;
    if !encoded.starts_with("$argon2id$v=19$")
        || hash.salt.is_none()
        || params.output_len().unwrap_or(0) < 16
        || params.m_cost() < 19 * 1024
        || params.t_cost() < 2
    {
        return Err(INVALID);
    }
    Ok(())
}

pub fn verify(password: &str, hash: &str) -> bool {
    Argon2::default()
        .verify_password(password.as_bytes(), hash)
        .is_ok()
}

#[derive(Default)]
pub struct Sessions {
    attempts: VecDeque<Instant>,
    tokens: HashMap<String, Instant>,
}

impl Sessions {
    // Count before expensive password verification. There is one shared account,
    // so the limit also applies across clients and untrusted proxy headers.
    pub fn reserve_login(&mut self, now: Instant) -> bool {
        self.attempts
            .retain(|start| now.duration_since(*start) < LOGIN_WINDOW);
        if self.attempts.len() >= LOGIN_LIMIT {
            return false;
        }
        self.attempts.push_back(now);
        true
    }

    pub fn issue(&mut self, now: Instant) -> Result<String, getrandom::Error> {
        let mut bytes = [0; 32];
        getrandom::fill(&mut bytes)?;
        let mut token = String::with_capacity(64);
        for byte in bytes {
            write!(token, "{byte:02x}").unwrap();
        }
        self.tokens.retain(|_, expiry| *expiry > now);
        if self.tokens.len() >= MAX_SESSIONS
            && let Some((oldest, _)) = self.tokens.iter().min_by_key(|(_, expiry)| **expiry)
        {
            self.tokens.remove(&oldest.clone());
        }
        self.tokens.insert(token.clone(), now + LIFETIME);
        Ok(token)
    }

    pub fn valid(&self, token: &str, now: Instant) -> bool {
        self.tokens.get(token).is_some_and(|expiry| *expiry > now)
    }

    pub fn revoke(&mut self, token: &str) {
        self.tokens.remove(token);
    }
}

pub struct Cookie {
    pub secure: bool,
}

impl Cookie {
    fn name(&self) -> &'static str {
        if self.secure {
            "__Host-plotema"
        } else {
            "plotema-local"
        }
    }

    pub fn read<'a>(&self, headers: &'a HeaderMap) -> &'a str {
        headers
            .get_all(COOKIE)
            .iter()
            .filter_map(|line| line.to_str().ok())
            .flat_map(|line| line.split(';'))
            .filter_map(|part| part.trim().split_once('='))
            .find_map(|(name, token)| (name == self.name()).then_some(token))
            .unwrap_or_default()
    }

    pub fn set(&self, token: &str) -> String {
        let lifetime = if token.is_empty() {
            0
        } else {
            LIFETIME.as_secs()
        };
        let secure = if self.secure { "; Secure" } else { "" };
        format!(
            "{}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={lifetime}{secure}",
            self.name()
        )
    }
}
