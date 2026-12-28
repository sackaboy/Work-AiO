use std::{
    collections::HashSet,
    sync::{Mutex, MutexGuard},
};

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, params};

use crate::{
    bookmarks::is_http_url,
    credentials::{ConnectionKind, ConnectionProfile},
    models::{Bookmark, BookmarkKind, Folder, SourceScope},
    settings::{NotificationSettings, OpenTarget, SettingsInput},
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
    if version < 3 {
        connection
            .execute_batch(include_str!("../migrations/003_sync.sql"))
            .map_err(db_error)?;
        connection
            .pragma_update(None, "user_version", 3)
            .map_err(db_error)?;
    }
    if version < 4 {
        connection
            .execute_batch(include_str!("../migrations/004_notification_target.sql"))
            .map_err(db_error)?;
        connection
            .pragma_update(None, "user_version", 4)
            .map_err(db_error)?;
    }
    if version < 5 {
        connection
            .execute_batch(include_str!("../migrations/005_spaces.sql"))
            .map_err(db_error)?;
        connection
            .pragma_update(None, "user_version", 5)
            .map_err(db_error)?;
    }
    if version < 6 {
        connection
            .execute_batch(include_str!("../migrations/006_tokens.sql"))
            .map_err(db_error)?;
        connection
            .pragma_update(None, "user_version", 6)
            .map_err(db_error)?;
    }
    if version < 7 {
        connection
            .execute_batch(include_str!("../migrations/007_pins.sql"))
            .map_err(db_error)?;
        connection
            .pragma_update(None, "user_version", 7)
            .map_err(db_error)?;
    }
    if version < 8 {
        connection
            .execute_batch(include_str!("../migrations/008_pin_order.sql"))
            .map_err(db_error)?;
        connection
            .pragma_update(None, "user_version", 8)
            .map_err(db_error)?;
    }
    if version < 9 {
        connection
            .execute_batch(include_str!("../migrations/009_databases.sql"))
            .map_err(db_error)?;
        connection
            .pragma_update(None, "user_version", 9)
            .map_err(db_error)?;
    }
    if version < 10 {
        connection
            .execute_batch(include_str!("../migrations/010_database_changes.sql"))
            .map_err(db_error)?;
        connection
            .pragma_update(None, "user_version", 10)
            .map_err(db_error)?;
    }
    if version < 11 {
        connection
            .execute_batch(include_str!("../migrations/011_database_revision.sql"))
            .map_err(db_error)?;
        connection
            .pragma_update(None, "user_version", 11)
            .map_err(db_error)?;
    }
    if version < 12 {
        connection
            .execute_batch(include_str!("../migrations/012_notes.sql"))
            .map_err(db_error)?;
        connection
            .pragma_update(None, "user_version", 12)
            .map_err(db_error)?;
    }
    if version < 13 {
        connection
            .execute_batch(include_str!("../migrations/013_curl.sql"))
            .map_err(db_error)?;
        connection
            .pragma_update(None, "user_version", 13)
            .map_err(db_error)?;
    }
    if version < 14 {
        connection
            .execute_batch(include_str!("../migrations/014_plugins.sql"))
            .map_err(db_error)?;
        connection
            .pragma_update(None, "user_version", 14)
            .map_err(db_error)?;
    }
    if version < 15 {
        connection
            .execute_batch(include_str!("../migrations/015_installed_plugins.sql"))
            .map_err(db_error)?;
        connection
            .pragma_update(None, "user_version", 15)
            .map_err(db_error)?;
    }
    if version < 16 {
        connection
            .execute_batch(include_str!("../migrations/016_curl_history.sql"))
            .map_err(db_error)?;
        connection
            .pragma_update(None, "user_version", 16)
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

    pub(crate) fn lock(&self) -> Result<MutexGuard<'_, Connection>, String> {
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

    pub fn create_folder(&self, name: &str, parent_id: Option<i64>) -> Result<i64, String> {
        let name = validate_folder_name(name)?;
        let connection = self.lock()?;
        ensure_folder_exists(&connection, parent_id)?;
        connection
            .execute(
                "INSERT INTO bookmark_folders (name, parent_id) VALUES (?1, ?2)",
                params![name, parent_id],
            )
            .map_err(|error| error.to_string())?;
        Ok(connection.last_insert_rowid())
    }

    pub fn rename_folder(&self, id: i64, name: &str) -> Result<(), String> {
        let name = validate_folder_name(name)?;
        let changed = self
            .lock()?
            .execute(
                "UPDATE bookmark_folders SET name = ?1 WHERE id = ?2",
                params![name, id],
            )
            .map_err(|error| error.to_string())?;
        if changed == 0 {
            return Err("folder not found".to_owned());
        }
        Ok(())
    }

    /// Moves a folder under `new_parent` (or to the root), refusing any move that
    /// would put a folder inside itself or one of its descendants.
    pub fn move_folder(&self, id: i64, new_parent: Option<i64>) -> Result<(), String> {
        let connection = self.lock()?;
        ensure_folder_exists(&connection, Some(id))?;
        ensure_folder_exists(&connection, new_parent)?;
        let mut cursor = new_parent;
        while let Some(current) = cursor {
            if current == id {
                return Err("a folder cannot be moved into itself or its own subfolder".to_owned());
            }
            cursor = connection
                .query_row(
                    "SELECT parent_id FROM bookmark_folders WHERE id = ?1",
                    [current],
                    |row| row.get::<_, Option<i64>>(0),
                )
                .map_err(|error| error.to_string())?;
        }
        connection
            .execute(
                "UPDATE bookmark_folders SET parent_id = ?1 WHERE id = ?2",
                params![new_parent, id],
            )
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    /// Deletes a folder; its subfolders and bookmarks move up to its parent so
    /// nothing the user saved is silently lost.
    pub fn delete_folder(&self, id: i64) -> Result<(), String> {
        let mut connection = self.lock()?;
        let transaction = connection
            .transaction()
            .map_err(|error| error.to_string())?;
        let parent: Option<i64> = transaction
            .query_row(
                "SELECT parent_id FROM bookmark_folders WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "folder not found".to_owned())?;
        for sql in [
            "UPDATE bookmark_folders SET parent_id = ?1 WHERE parent_id = ?2",
            "UPDATE bookmarks SET folder_id = ?1 WHERE folder_id = ?2",
        ] {
            transaction
                .execute(sql, params![parent, id])
                .map_err(|error| error.to_string())?;
        }
        transaction
            .execute("DELETE FROM bookmark_folders WHERE id = ?1", [id])
            .map_err(|error| error.to_string())?;
        transaction.commit().map_err(|error| error.to_string())
    }

    pub fn list_folders(&self) -> Result<Vec<Folder>, String> {
        let connection = self.lock()?;
        let mut statement = connection
            .prepare(
                "SELECT id, name, parent_id FROM bookmark_folders ORDER BY name COLLATE NOCASE, id",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| {
                Ok(Folder {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    parent_id: row.get(2)?,
                })
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())
    }

    pub fn list_bookmarks(&self) -> Result<Vec<Bookmark>, String> {
        let connection = self.lock()?;
        let mut statement = connection
            .prepare(
                "SELECT id, folder_id, kind, title, target FROM bookmarks ORDER BY title COLLATE NOCASE, id",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], bookmark_from_row)
            .map_err(|error| error.to_string())?;
        // Rows with an unknown kind (written by a newer version) are skipped.
        Ok(rows
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
            .into_iter()
            .flatten()
            .collect())
    }

    pub fn get_bookmark(&self, id: i64) -> Result<Option<Bookmark>, String> {
        let connection = self.lock()?;
        let found = connection
            .query_row(
                "SELECT id, folder_id, kind, title, target FROM bookmarks WHERE id = ?1",
                [id],
                bookmark_from_row,
            )
            .optional()
            .map_err(|error| error.to_string())?;
        Ok(found.flatten())
    }

    pub fn update_bookmark(&self, id: i64, draft: BookmarkDraft) -> Result<(), String> {
        validate_bookmark(&draft)?;
        let connection = self.lock()?;
        ensure_folder_exists(&connection, draft.folder_id)?;
        let changed = connection
            .execute(
                "UPDATE bookmarks SET folder_id = ?1, kind = ?2, title = ?3, target = ?4, updated_at = CURRENT_TIMESTAMP WHERE id = ?5",
                params![
                    draft.folder_id,
                    bookmark_kind(&draft.kind),
                    draft.title.trim(),
                    draft.target.trim(),
                    id
                ],
            )
            .map_err(|error| error.to_string())?;
        if changed == 0 {
            return Err("bookmark not found".to_owned());
        }
        Ok(())
    }

    pub fn move_bookmark(&self, id: i64, folder_id: Option<i64>) -> Result<(), String> {
        let connection = self.lock()?;
        ensure_folder_exists(&connection, folder_id)?;
        let changed = connection
            .execute(
                "UPDATE bookmarks SET folder_id = ?1, updated_at = CURRENT_TIMESTAMP WHERE id = ?2",
                params![folder_id, id],
            )
            .map_err(|error| error.to_string())?;
        if changed == 0 {
            return Err("bookmark not found".to_owned());
        }
        Ok(())
    }

    pub fn delete_bookmark(&self, id: i64) -> Result<(), String> {
        let changed = self
            .lock()?
            .execute("DELETE FROM bookmarks WHERE id = ?1", [id])
            .map_err(|error| error.to_string())?;
        if changed == 0 {
            return Err("bookmark not found".to_owned());
        }
        Ok(())
    }

    /// Browser base URL (e.g. `https://jira.example.com`) used to build links,
    /// kept separate from the MCP endpoint which is not a web address.
    pub fn set_web_url(&self, kind: ConnectionKind, url: &str) -> Result<(), String> {
        if !is_http_url(url) {
            return Err("web URL must be an HTTP(S) URL".to_owned());
        }
        self.lock()?
            .execute(
                "INSERT OR REPLACE INTO app_settings (key, value) VALUES (?1, ?2)",
                params![
                    format!("web_url:{}", kind.as_str()),
                    url.trim().trim_end_matches('/')
                ],
            )
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    pub fn web_url(&self, kind: ConnectionKind) -> Result<Option<String>, String> {
        self.lock()?
            .query_row(
                "SELECT value FROM app_settings WHERE key = ?1",
                [format!("web_url:{}", kind.as_str())],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())
    }

    /// Where tickets and wiki pages open; the app unless the user chose the browser.
    pub fn open_target(&self) -> Result<OpenTarget, String> {
        let stored: Option<String> = self
            .lock()?
            .query_row(
                "SELECT value FROM app_settings WHERE key = 'open_target'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())?;
        Ok(match stored.as_deref() {
            Some("browser") => OpenTarget::Browser,
            _ => OpenTarget::App,
        })
    }

    pub fn set_open_target(&self, target: OpenTarget) -> Result<(), String> {
        self.lock()?
            .execute(
                "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('open_target', ?1)",
                [target.as_str()],
            )
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    pub fn save_bookmark(&self, draft: BookmarkDraft) -> Result<i64, String> {
        validate_bookmark(&draft)?;
        let connection = self.lock()?;
        ensure_folder_exists(&connection, draft.folder_id)?;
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
        BookmarkKind::ConfluencePage if !is_http_url(&draft.target) => {
            Err("Confluence bookmark must use an HTTP(S) URL".to_owned())
        }
        BookmarkKind::WebPage if !is_http_url(&draft.target) => {
            Err("Web page bookmark must use an HTTP(S) URL".to_owned())
        }
        _ => Ok(()),
    }
}

fn validate_folder_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("folder name is required".to_owned());
    }
    Ok(name)
}

fn ensure_folder_exists(connection: &Connection, id: Option<i64>) -> Result<(), String> {
    let Some(id) = id else {
        return Ok(());
    };
    let exists = connection
        .query_row("SELECT 1 FROM bookmark_folders WHERE id = ?1", [id], |_| {
            Ok(())
        })
        .optional()
        .map_err(|error| error.to_string())?
        .is_some();
    if exists {
        Ok(())
    } else {
        Err("folder not found".to_owned())
    }
}

/// `None` inside the Ok means the stored kind is unknown to this version.
fn bookmark_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Option<Bookmark>> {
    let id = row.get(0)?;
    let folder_id = row.get(1)?;
    let kind: String = row.get(2)?;
    let title = row.get(3)?;
    let target = row.get(4)?;
    Ok(BookmarkKind::parse(&kind).map(|kind| Bookmark {
        id,
        folder_id,
        kind,
        title,
        target,
    }))
}

fn is_issue_key(value: &str) -> bool {
    let Some((project, number)) = value.split_once('-') else {
        return false;
    };
    let mut characters = project.chars();
    characters
        .next()
        .is_some_and(|first| first.is_ascii_uppercase())
        && characters.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
        && !number.is_empty()
        && number.chars().all(|character| character.is_ascii_digit())
}

fn bookmark_kind(kind: &BookmarkKind) -> &'static str {
    kind.as_str()
}
