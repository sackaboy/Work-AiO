use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BookmarkKind {
    JiraIssue,
    JiraJql,
    ConfluencePage,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EventKind {
    NewAssignment,
    DelegatedTicketProgress,
    NewComment,
    ConfluenceMention,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct DomainEvent {
    pub kind: EventKind,
    pub source_id: String,
    pub title: String,
    pub url: String,
    pub actor: Option<String>,
    pub occurred_at: String,
}

impl DomainEvent {
    pub fn fingerprint(&self) -> String {
        let identity = format!(
            "{:?}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}",
            self.kind,
            self.source_id,
            self.url,
            self.actor.as_deref().unwrap_or_default(),
            self.occurred_at
        );
        format!("{:x}", Sha256::digest(identity.as_bytes()))
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncHealth {
    Available,
    Degraded,
    Failed,
}
