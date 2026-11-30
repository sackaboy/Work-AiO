use keyring::Entry;
use serde::{Deserialize, Serialize};

pub const JIRA_SERVICE: &str = "work-noti/jira";
pub const CONFLUENCE_SERVICE: &str = "work-noti/confluence";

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

    pub fn service(self) -> &'static str {
        match self {
            Self::Jira => JIRA_SERVICE,
            Self::Confluence => CONFLUENCE_SERVICE,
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

pub struct KeychainCredentialStore {
    account: String,
}

impl KeychainCredentialStore {
    pub fn new(account: impl Into<String>) -> Self {
        Self {
            account: account.into(),
        }
    }

    fn entry(&self, kind: ConnectionKind) -> Result<Entry, String> {
        Entry::new(kind.service(), &self.account).map_err(|error| error.to_string())
    }
}

impl CredentialStore for KeychainCredentialStore {
    fn save(&mut self, kind: ConnectionKind, secret: &str) -> Result<(), String> {
        self.entry(kind)?
            .set_password(secret)
            .map_err(|error| error.to_string())
    }

    fn load(&self, kind: ConnectionKind) -> Result<Option<String>, String> {
        match self.entry(kind)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    fn delete(&mut self, kind: ConnectionKind) -> Result<(), String> {
        match self.entry(kind)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(error.to_string()),
        }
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
