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
use plotema_core::{Account, Role};
use serde::Deserialize;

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

fn verify(password: &str, hash: &str) -> bool {
    Argon2::default()
        .verify_password(password.as_bytes(), hash)
        .is_ok()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LoginRecord {
    username: String,
    display_name: String,
    role: Role,
    password_hash: String,
}

impl LoginRecord {
    // Keep verifiers out of sessions and the project membership directory.
    fn identity(&self) -> Account {
        Account {
            username: self.username.clone(),
            display_name: self.display_name.clone(),
            role: self.role,
        }
    }
}

pub enum Credentials {
    Shared(String),
    Named(HashMap<String, LoginRecord>),
}

#[derive(Clone)]
pub enum Actor {
    Shared,
    Named(Account),
}

impl Actor {
    pub fn matches(&self, expected: Option<&str>) -> bool {
        match self {
            Self::Shared => expected.unwrap_or_default().is_empty(),
            Self::Named(user) => expected == Some(&user.username),
        }
    }
}

impl Credentials {
    pub fn accounts(source: &str) -> Result<Self, &'static str> {
        // Avoid exposing account file contents in diagnostics, even on malformed input.
        let rows: Vec<LoginRecord> = serde_json::from_str(source).map_err(|_| {
            "Expected PLOTEMA_ACCOUNTS to contain username, displayName, role and passwordHash for each account"
        })?;
        if rows.is_empty() {
            return Err("PLOTEMA_ACCOUNTS requires at least one account");
        }
        let mut accounts = HashMap::with_capacity(rows.len());
        for row in rows {
            if !(1..=64).contains(&row.username.len())
                || !row
                    .username
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            {
                return Err("Invalid username in PLOTEMA_ACCOUNTS");
            }
            if row.display_name.is_empty()
                || row.display_name.trim() != row.display_name
                || row.display_name.len() > 128
                || row
                    .display_name
                    .chars()
                    .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
            {
                return Err("Invalid display name in PLOTEMA_ACCOUNTS");
            }
            check_hash(&row.password_hash)?;
            if accounts
                .insert(row.username.to_ascii_lowercase(), row)
                .is_some()
            {
                return Err("Duplicate username in PLOTEMA_ACCOUNTS");
            }
        }
        Ok(Self::Named(accounts))
    }

    pub fn managed_directory(&self) -> Option<Vec<Account>> {
        let Self::Named(accounts) = self else {
            return None;
        };
        if !accounts.values().any(|account| account.role == Role::Admin) {
            return None;
        }
        let mut directory: Vec<_> = accounts.values().map(LoginRecord::identity).collect();
        directory.sort_unstable_by(|a, b| a.username.cmp(&b.username));
        Some(directory)
    }

    pub fn authenticate(&self, username: Option<&str>, password: &str) -> Option<Actor> {
        match self {
            Self::Shared(hash) => verify(password, hash).then_some(Actor::Shared),
            Self::Named(accounts) => {
                let account = username.and_then(|name| accounts.get(&name.to_ascii_lowercase()));
                // Always do one Argon2 verification, even for an unknown username.
                // A fallback hash can consume work but can never issue a session.
                let hash = &account.or_else(|| accounts.values().next())?.password_hash;
                if !verify(password, hash) {
                    return None;
                }
                Some(Actor::Named(account?.identity()))
            }
        }
    }
}

#[derive(Default)]
pub struct Sessions {
    writing: crate::writing::Rooms,
    pub(crate) uploads: crate::http::script_import::Uploads,
    attempts: VecDeque<Instant>,
    tokens: HashMap<String, (Instant, Actor, crate::activity::Visits)>,
}

impl Sessions {
    // Count before expensive password verification, across clients and usernames.
    pub fn reserve_login(&mut self, now: Instant) -> bool {
        self.attempts
            .retain(|start| now.duration_since(*start) < LOGIN_WINDOW);
        if self.attempts.len() >= LOGIN_LIMIT {
            return false;
        }
        self.attempts.push_back(now);
        true
    }

    pub fn issue(&mut self, now: Instant, actor: Actor) -> Result<String, getrandom::Error> {
        let mut bytes = [0; 32];
        getrandom::fill(&mut bytes)?;
        let mut token = String::with_capacity(64);
        for byte in bytes {
            write!(token, "{byte:02x}").unwrap();
        }
        self.tokens.retain(|_, (expiry, _, _)| *expiry > now);
        if self.tokens.len() >= MAX_SESSIONS
            && let Some((oldest, _)) = self.tokens.iter().min_by_key(|(_, (expiry, _, _))| *expiry)
        {
            self.tokens.remove(&oldest.clone());
        }
        self.tokens
            .insert(token.clone(), (now + LIFETIME, actor, Default::default()));
        self.expire_temporary(now);
        Ok(token)
    }

    pub fn actor(&self, token: &str, now: Instant) -> Option<&Actor> {
        let (expiry, actor, _) = self.tokens.get(token)?;
        (*expiry > now).then_some(actor)
    }

    pub fn scene_activity(
        &mut self,
        token: &str,
        actor: &Account,
        request: crate::activity::Request,
        head: (i64, i64),
    ) -> Result<serde_json::Value, plotema_core::Error> {
        let now = Instant::now();
        let Some((expiry, Actor::Named(current), visits)) = self.tokens.get_mut(token) else {
            return Err(plotema_core::Error::Forbidden);
        };
        if *expiry <= now || current != actor {
            return Err(plotema_core::Error::Forbidden);
        }
        let selected = visits.update(&request, head, now)?;
        let peers = self
            .tokens
            .values_mut()
            .filter_map(|(expiry, who, visits)| {
                visits.expire(now);
                match who {
                    Actor::Named(user) if *expiry > now && user.username != actor.username => {
                        Some((&*user, &*visits))
                    }
                    _ => None,
                }
            });
        Ok(crate::activity::snapshot(
            &request.id,
            selected,
            head,
            peers,
        ))
    }

    pub fn write_together(
        &mut self,
        token: &str,
        user: &Account,
        request: crate::writing::Request,
        head: (i64, i64),
        opening: Option<String>,
    ) -> Result<serde_json::Value, plotema_core::Error> {
        let now = Instant::now();
        if !matches!(self.actor(token, now),Some(Actor::Named(current)) if current==user) {
            return Err(plotema_core::Error::Forbidden);
        }
        self.expire_temporary(now);
        self.writing.apply(token, user, request, head, opening, now)
    }

    pub fn expire_temporary(&mut self, now: Instant) {
        let valid = |key: &str| {
            self.tokens
                .get(key)
                .is_some_and(|(expires, ..)| *expires > now)
        };
        self.writing.retain(now, valid);
        self.uploads.retain(now, valid);
    }

    pub fn revoke(&mut self, token: &str) {
        self.tokens.remove(token);
        self.uploads.revoke(token);
        self.writing.retain(Instant::now(), |key| key != token);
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
