use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::repository::Repository;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionKind {
    Jira,
    Confluence,
}

impl ConnectionKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Jira => "jira",
            Self::Confluence => "confluence",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "jira" => Some(Self::Jira),
            "confluence" => Some(Self::Confluence),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct ConnectionProfile {
    pub kind: ConnectionKind,
    pub endpoint: String,
    pub username: String,
}

impl ConnectionProfile {
    pub fn new(
        kind: ConnectionKind,
        endpoint: impl Into<String>,
        username: impl Into<String>,
    ) -> Self {
        Self {
            kind,
            endpoint: endpoint.into(),
            username: username.into(),
        }
    }

    pub fn view(&self, configured: bool) -> ConnectionView {
        ConnectionView {
            kind: self.kind,
            endpoint: self.endpoint.clone(),
            username: self.username.clone(),
            configured,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct ConnectionView {
    pub kind: ConnectionKind,
    pub endpoint: String,
    pub username: String,
    pub configured: bool,
}

pub trait CredentialStore {
    fn save(&mut self, kind: ConnectionKind, secret: &str) -> Result<(), String>;
    fn load(&self, kind: ConnectionKind) -> Result<Option<String>, String>;
    fn delete(&mut self, kind: ConnectionKind) -> Result<(), String>;

    fn has_secret(&self, kind: ConnectionKind) -> Result<bool, String> {
        Ok(self.load(kind)?.is_some())
    }
}

/// Keeps one token for each connection in the app's database. A token belongs to
/// the username it was saved for.
pub struct SqliteCredentialStore<'a> {
    repository: &'a Repository,
    username: String,
}

impl<'a> SqliteCredentialStore<'a> {
    pub fn new(repository: &'a Repository, username: &str) -> Self {
        Self {
            repository,
            username: username.trim().to_owned(),
        }
    }
}

impl CredentialStore for SqliteCredentialStore<'_> {
    fn save(&mut self, kind: ConnectionKind, secret: &str) -> Result<(), String> {
        self.repository
            .lock()?
            .execute(
                "INSERT OR REPLACE INTO connection_tokens (kind, username, token) VALUES (?1, ?2, ?3)",
                params![kind.as_str(), self.username, secret],
            )
            .map(|_| ())
            .map_err(|error| error.to_string())
    }

    fn load(&self, kind: ConnectionKind) -> Result<Option<String>, String> {
        self.repository
            .lock()?
            .query_row(
                "SELECT token FROM connection_tokens WHERE kind = ?1 AND username = ?2",
                params![kind.as_str(), self.username],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())
    }

    fn delete(&mut self, kind: ConnectionKind) -> Result<(), String> {
        self.repository
            .lock()?
            .execute(
                "DELETE FROM connection_tokens WHERE kind = ?1 AND username = ?2",
                params![kind.as_str(), self.username],
            )
            .map(|_| ())
            .map_err(|error| error.to_string())
    }
}

#[derive(Default)]
pub struct MemoryCredentialStore {
    jira: Option<String>,
    confluence: Option<String>,
}

impl CredentialStore for MemoryCredentialStore {
    fn save(&mut self, kind: ConnectionKind, secret: &str) -> Result<(), String> {
        *self.slot_mut(kind) = Some(secret.to_owned());
        Ok(())
    }

    fn load(&self, kind: ConnectionKind) -> Result<Option<String>, String> {
        Ok(self.slot(kind).clone())
    }

    fn delete(&mut self, kind: ConnectionKind) -> Result<(), String> {
        *self.slot_mut(kind) = None;
        Ok(())
    }
}

impl MemoryCredentialStore {
    fn slot(&self, kind: ConnectionKind) -> &Option<String> {
        match kind {
            ConnectionKind::Jira => &self.jira,
            ConnectionKind::Confluence => &self.confluence,
        }
    }

    fn slot_mut(&mut self, kind: ConnectionKind) -> &mut Option<String> {
        match kind {
            ConnectionKind::Jira => &mut self.jira,
            ConnectionKind::Confluence => &mut self.confluence,
        }
    }
}
