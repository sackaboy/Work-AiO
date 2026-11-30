use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BookmarkKind {
    JiraIssue,
    JiraJql,
    ConfluencePage,
    WebPage,
}

impl BookmarkKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::JiraIssue => "jira_issue",
            Self::JiraJql => "jira_jql",
            Self::ConfluencePage => "confluence_page",
            Self::WebPage => "web_page",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "jira_issue" => Some(Self::JiraIssue),
            "jira_jql" => Some(Self::JiraJql),
            "confluence_page" => Some(Self::ConfluencePage),
            "web_page" => Some(Self::WebPage),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Folder {
    pub id: i64,
    pub name: String,
    pub parent_id: Option<i64>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Bookmark {
    pub id: i64,
    pub folder_id: Option<i64>,
    pub kind: BookmarkKind,
    pub title: String,
    pub target: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EventKind {
    NewAssignment,
    DelegatedTicketProgress,
    NewComment,
    ConfluenceMention,
}

impl EventKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::NewAssignment => "new_assignment",
            Self::DelegatedTicketProgress => "delegated_ticket_progress",
            Self::NewComment => "new_comment",
            Self::ConfluenceMention => "confluence_mention",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.as_str() == value)
    }

    /// Notification title for a single event of this kind.
    pub fn label(&self) -> &'static str {
        match self {
            Self::NewAssignment => "New assignment",
            Self::DelegatedTicketProgress => "Ticket progress",
            Self::NewComment => "New comment",
            Self::ConfluenceMention => "Wiki mention",
        }
    }

    pub const ALL: [EventKind; 4] = [
        EventKind::NewAssignment,
        EventKind::DelegatedTicketProgress,
        EventKind::NewComment,
        EventKind::ConfluenceMention,
    ];
}

/// Identifies one data source of one account, so checkpoints never leak
/// between accounts or endpoints.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct SourceScope {
    pub account: String,
    pub endpoint: String,
    pub source: String,
}

impl SourceScope {
    pub fn new(
        account: impl Into<String>,
        endpoint: impl Into<String>,
        source: impl Into<String>,
    ) -> Self {
        Self {
            account: account.into(),
            endpoint: endpoint.into(),
            source: source.into(),
        }
    }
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
