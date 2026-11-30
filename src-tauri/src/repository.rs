use std::{collections::HashSet, sync::Mutex};

use rusqlite::{Connection, OptionalExtension, params};

use crate::models::BookmarkKind;

pub struct Repository {
    connection: Mutex<Connection>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BookmarkDraft {
    pub folder_id: Option<i64>,
    pub kind: BookmarkKind,
    pub title: String,
    pub target: String,
}

impl Repository {
    pub fn in_memory() -> Result<Self, String> {
        Self::new(Connection::open_in_memory().map_err(|error| error.to_string())?)
    }

    pub fn new(connection: Connection) -> Result<Self, String> {
        connection
            .execute_batch(include_str!("../migrations/001_initial.sql"))
            .map_err(|error| error.to_string())?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    pub fn save_bookmark(&self, draft: BookmarkDraft) -> Result<i64, String> {
        validate_bookmark(&draft)?;
        let connection = self
            .connection
            .lock()
            .map_err(|_| "database lock poisoned".to_owned())?;
        connection
            .execute(
                "INSERT INTO bookmarks (folder_id, kind, title, target) VALUES (?1, ?2, ?3, ?4)",
                params![
                    draft.folder_id,
                    bookmark_kind(&draft.kind),
                    draft.title.trim(),
                    draft.target.trim()
                ],
            )
            .map_err(|error| error.to_string())?;
        Ok(connection.last_insert_rowid())
    }

    pub fn read_snapshot(&self) -> Result<HashSet<String>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "database lock poisoned".to_owned())?;
        let mut statement = connection
            .prepare("SELECT fingerprint FROM sync_snapshot")
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<HashSet<_>, _>>()
            .map_err(|error| error.to_string())
    }

    pub fn write_snapshot(
        &self,
        fingerprints: impl IntoIterator<Item = String>,
    ) -> Result<(), String> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "database lock poisoned".to_owned())?;
        let transaction = connection
            .transaction()
            .map_err(|error| error.to_string())?;
        transaction
            .execute("DELETE FROM sync_snapshot", [])
            .map_err(|error| error.to_string())?;
        {
            let mut statement = transaction
                .prepare("INSERT INTO sync_snapshot (fingerprint) VALUES (?1)")
                .map_err(|error| error.to_string())?;
            for fingerprint in fingerprints {
                statement
                    .execute([fingerprint])
                    .map_err(|error| error.to_string())?;
            }
        }
        transaction.commit().map_err(|error| error.to_string())
    }

    pub fn is_sync_initialized(&self) -> Result<bool, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "database lock poisoned".to_owned())?;
        let value = connection
            .query_row(
                "SELECT value FROM app_settings WHERE key = 'sync_initialized'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|error| error.to_string())?;
        Ok(value.as_deref() == Some("true"))
    }

    pub fn mark_sync_initialized(&self) -> Result<(), String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "database lock poisoned".to_owned())?;
        connection.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('sync_initialized', 'true')", []).map_err(|error| error.to_string())?;
        Ok(())
    }
}

fn validate_bookmark(draft: &BookmarkDraft) -> Result<(), String> {
    if draft.title.trim().is_empty() {
        return Err("bookmark title is required".to_owned());
    }
    match draft.kind {
        BookmarkKind::JiraJql if draft.target.trim().is_empty() => {
            Err("JQL bookmark cannot be empty".to_owned())
        }
        BookmarkKind::JiraIssue if !is_issue_key(draft.target.trim()) => {
            Err("Jira issue bookmark must use an issue key".to_owned())
        }
        BookmarkKind::ConfluencePage
            if !(draft.target.starts_with("http://") || draft.target.starts_with("https://")) =>
        {
            Err("Confluence bookmark must use an HTTP(S) URL".to_owned())
        }
        _ => Ok(()),
    }
}

fn is_issue_key(value: &str) -> bool {
    let Some((project, number)) = value.split_once('-') else {
        return false;
    };
    !project.is_empty()
        && project
            .chars()
            .all(|character| character.is_ascii_uppercase())
        && !number.is_empty()
        && number.chars().all(|character| character.is_ascii_digit())
}

fn bookmark_kind(kind: &BookmarkKind) -> &'static str {
    match kind {
        BookmarkKind::JiraIssue => "jira_issue",
        BookmarkKind::JiraJql => "jira_jql",
        BookmarkKind::ConfluencePage => "confluence_page",
    }
}
