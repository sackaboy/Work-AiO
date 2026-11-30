use std::{
    collections::HashSet,
    sync::{Mutex, MutexGuard},
};

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, params};

use crate::{
    credentials::{ConnectionKind, ConnectionProfile},
    models::{BookmarkKind, SourceScope},
    settings::{NotificationSettings, SettingsInput},
};

const SETTINGS_KEY: &str = "notification_settings";

fn migrate(connection: &Connection) -> Result<(), String> {
    let db_error = |error: rusqlite::Error| error.to_string();
    // Foreign keys are a per-connection setting, so enable them on every open.
    connection
        .pragma_update(None, "foreign_keys", true)
        .map_err(db_error)?;
    let version: i64 = connection
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(db_error)?;
    if version < 1 {
        connection
            .execute_batch(include_str!("../migrations/001_initial.sql"))
            .map_err(db_error)?;
    }
    if version < 2 {
        connection
            .execute_batch(include_str!("../migrations/002_dashboard.sql"))
            .map_err(db_error)?;
        connection
            .pragma_update(None, "user_version", 2)
            .map_err(db_error)?;
    }
    Ok(())
}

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
        migrate(&connection)?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    fn lock(&self) -> Result<MutexGuard<'_, Connection>, String> {
        self.connection
            .lock()
            .map_err(|_| "database lock poisoned".to_owned())
    }

    /// Returns stored settings; the first call persists the defaults so the
    /// assignment cutoff defaults to the moment settings were first loaded.
    pub fn get_settings_at(&self, now: DateTime<Utc>) -> Result<NotificationSettings, String> {
        let connection = self.lock()?;
        connection
            .execute(
                "INSERT OR IGNORE INTO app_settings (key, value) VALUES (?1, ?2)",
                params![
                    SETTINGS_KEY,
                    serde_json::to_string(&NotificationSettings::defaults_at(now))
                        .map_err(|error| error.to_string())?
                ],
            )
            .map_err(|error| error.to_string())?;
        let stored: String = connection
            .query_row(
                "SELECT value FROM app_settings WHERE key = ?1",
                [SETTINGS_KEY],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        serde_json::from_str(&stored)
            .map_err(|error| format!("stored settings are invalid: {error}"))
    }

    pub fn save_settings(&self, input: SettingsInput) -> Result<NotificationSettings, String> {
        let settings = input.validate()?;
        self.lock()?
            .execute(
                "INSERT OR REPLACE INTO app_settings (key, value) VALUES (?1, ?2)",
                params![
                    SETTINGS_KEY,
                    serde_json::to_string(&settings).map_err(|error| error.to_string())?
                ],
            )
            .map_err(|error| error.to_string())?;
        Ok(settings)
    }

    pub fn save_profile(&self, profile: &ConnectionProfile) -> Result<(), String> {
        self.lock()?
            .execute(
                "INSERT OR REPLACE INTO connection_profiles (kind, endpoint, username) VALUES (?1, ?2, ?3)",
                params![
                    profile.kind.as_str(),
                    profile.endpoint.trim(),
                    profile.username.trim()
                ],
            )
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    pub fn list_profiles(&self) -> Result<Vec<ConnectionProfile>, String> {
        let connection = self.lock()?;
        let mut statement = connection
            .prepare("SELECT kind, endpoint, username FROM connection_profiles ORDER BY kind")
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|error| error.to_string())?;
        let mut profiles = Vec::new();
        for row in rows {
            let (kind, endpoint, username) = row.map_err(|error| error.to_string())?;
            if let Some(kind) = ConnectionKind::parse(&kind) {
                profiles.push(ConnectionProfile::new(kind, endpoint, username));
            }
        }
        Ok(profiles)
    }

    pub fn checkpoint(&self, scope: &SourceScope) -> Result<Option<String>, String> {
        self.lock()?
            .query_row(
                "SELECT checkpoint FROM source_checkpoints WHERE account = ?1 AND endpoint = ?2 AND source = ?3",
                params![scope.account, scope.endpoint, scope.source],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())
    }

    pub fn set_checkpoint(&self, scope: &SourceScope, checkpoint: &str) -> Result<(), String> {
        self.lock()?
            .execute(
                "INSERT INTO source_checkpoints (account, endpoint, source, checkpoint) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(account, endpoint, source) DO UPDATE SET checkpoint = excluded.checkpoint, updated_at = CURRENT_TIMESTAMP",
                params![scope.account, scope.endpoint, scope.source, checkpoint],
            )
            .map_err(|error| error.to_string())?;
        Ok(())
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
