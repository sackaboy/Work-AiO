use serde::{Deserialize, Serialize};

use crate::models::{Bookmark, BookmarkKind};

/// What the UI should do when a bookmark is opened. The backend never runs the
/// target itself: URLs go to the system opener, JQL to the Jira adapter.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "type", content = "value", rename_all = "snake_case")]
pub enum BookmarkAction {
    OpenUrl(String),
    RunJql(String),
    ShowIssue {
        key: String,
        web_url: Option<String>,
    },
}

pub fn resolve_action(bookmark: &Bookmark, jira_web_url: Option<&str>) -> BookmarkAction {
    match bookmark.kind {
        BookmarkKind::WebPage | BookmarkKind::ConfluencePage => {
            BookmarkAction::OpenUrl(bookmark.target.clone())
        }
        BookmarkKind::JiraJql => BookmarkAction::RunJql(bookmark.target.clone()),
        BookmarkKind::JiraIssue => BookmarkAction::ShowIssue {
            key: bookmark.target.clone(),
            web_url: jira_web_url.map(|base| issue_url(base, &bookmark.target)),
        },
    }
}

pub fn issue_url(base: &str, key: &str) -> String {
    format!("{}/browse/{key}", base.trim_end_matches('/'))
}

/// True only for absolute `http`/`https` URLs that have a host.
pub fn is_http_url(value: &str) -> bool {
    url::Url::parse(value.trim())
        .is_ok_and(|parsed| matches!(parsed.scheme(), "http" | "https") && parsed.has_host())
}
