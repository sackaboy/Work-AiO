use std::collections::HashMap;

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::{
    models::{DomainEvent, EventKind, SourceScope},
    repository::Repository,
};

/// An event to record. `event_key` is the identity used for de-duplication and
/// already includes the account, so two accounts never collide.
#[derive(Clone, Debug)]
pub struct NewActivity {
    pub event_key: String,
    pub event: DomainEvent,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum NotifyPlan {
    /// One notification per newly recorded event.
    Each,
    /// A single notification standing in for all newly recorded events.
    Summary {
        title: String,
        body: String,
    },
    None,
}

/// Everything one source produced in one run, applied atomically.
#[derive(Clone, Debug)]
pub struct SectionCommit {
    pub scope: SourceScope,
    pub events: Vec<NewActivity>,
    pub notify: NotifyPlan,
    pub checkpoint: Option<String>,
    pub snapshot: Option<Vec<(String, String)>>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct ActivityEntry {
    pub id: i64,
    pub event: DomainEvent,
    pub is_read: bool,
    pub created_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct ActivityPage {
    pub items: Vec<ActivityEntry>,
    pub next_cursor: Option<i64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OutboxItem {
    pub id: i64,
    pub event_kind: EventKind,
    pub occurred_at: String,
    pub title: String,
    pub body: String,
    pub url: String,
    pub source_id: String,
}

pub fn scope_key(scope: &SourceScope) -> String {
    format!(
        "{}\u{1f}{}\u{1f}{}",
        scope.account, scope.endpoint, scope.source
    )
}

fn db_error(error: rusqlite::Error) -> String {
    error.to_string()
}

impl Repository {
    pub fn has_activity(&self, event_key: &str) -> Result<bool, String> {
        Ok(self
            .lock()?
            .query_row(
                "SELECT 1 FROM activity_log WHERE fingerprint = ?1",
                [event_key],
                |_| Ok(()),
            )
            .optional()
            .map_err(db_error)?
            .is_some())
    }

    /// Lets a source begin anew, as if it had never been followed.
    pub fn forget_source(&self, scope: &SourceScope) -> Result<(), String> {
        let connection = self.lock()?;
        connection
            .execute(
                "DELETE FROM source_checkpoints WHERE account = ?1 AND endpoint = ?2 AND source = ?3",
                params![scope.account, scope.endpoint, scope.source],
            )
            .map_err(db_error)?;
        connection
            .execute(
                "DELETE FROM source_snapshot WHERE scope_key = ?1",
                [scope_key(scope)],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Records events, queues notifications, advances the checkpoint and replaces
    /// the snapshot in one transaction. Returns how many events were new.
    pub fn commit_section(&self, commit: SectionCommit) -> Result<u32, String> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let key = scope_key(&commit.scope);

        let mut recorded = Vec::new();
        for item in &commit.events {
            let inserted = transaction
                .execute(
                    "INSERT OR IGNORE INTO activity_log (fingerprint, event_json, scope, kind, occurred_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        item.event_key,
                        serde_json::to_string(&item.event).map_err(|error| error.to_string())?,
                        key,
                        item.event.kind.as_str(),
                        item.event.occurred_at
                    ],
                )
                .map_err(db_error)?;
            if inserted == 1 {
                recorded.push(&item.event);
            }
        }

        let queue = |event_kind: &EventKind,
                     occurred_at: &str,
                     title: &str,
                     body: &str,
                     url: &str,
                     source_id: &str| {
            transaction
                .execute(
                    "INSERT INTO notification_outbox (event_kind, occurred_at, title, body, url, source_id)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![event_kind.as_str(), occurred_at, title, body, url, source_id],
                )
                .map(|_| ())
                .map_err(db_error)
        };
        match &commit.notify {
            NotifyPlan::Each => {
                for event in &recorded {
                    queue(
                        &event.kind,
                        &event.occurred_at,
                        event.kind.label(),
                        &event.title,
                        &event.url,
                        &event.source_id,
                    )?;
                }
            }
            NotifyPlan::Summary { title, body } => {
                if let Some(latest) = recorded.iter().max_by_key(|event| &event.occurred_at) {
                    queue(&latest.kind, &latest.occurred_at, title, body, "", "")?;
                }
            }
            NotifyPlan::None => {}
        }

        if let Some(checkpoint) = &commit.checkpoint {
            transaction
                .execute(
                    "INSERT INTO source_checkpoints (account, endpoint, source, checkpoint) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(account, endpoint, source) DO UPDATE SET checkpoint = excluded.checkpoint, updated_at = CURRENT_TIMESTAMP",
                    params![
                        commit.scope.account,
                        commit.scope.endpoint,
                        commit.scope.source,
                        checkpoint
                    ],
                )
                .map_err(db_error)?;
        }
        if let Some(snapshot) = &commit.snapshot {
            transaction
                .execute("DELETE FROM source_snapshot WHERE scope_key = ?1", [&key])
                .map_err(db_error)?;
            for (item, value) in snapshot {
                transaction
                    .execute(
                        "INSERT OR REPLACE INTO source_snapshot (scope_key, item, value) VALUES (?1, ?2, ?3)",
                        params![key, item, value],
                    )
                    .map_err(db_error)?;
            }
        }
        transaction.commit().map_err(db_error)?;
        Ok(recorded.len() as u32)
    }

    pub fn snapshot(&self, scope: &SourceScope) -> Result<HashMap<String, String>, String> {
        let connection = self.lock()?;
        let mut statement = connection
            .prepare("SELECT item, value FROM source_snapshot WHERE scope_key = ?1")
            .map_err(db_error)?;
        let rows = statement
            .query_map([scope_key(scope)], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(db_error)?;
        rows.collect::<Result<HashMap<_, _>, _>>().map_err(db_error)
    }

    pub fn pending_outbox(&self) -> Result<Vec<OutboxItem>, String> {
        let connection = self.lock()?;
        let mut statement = connection
            .prepare(
                "SELECT id, event_kind, occurred_at, title, body, url, source_id
                 FROM notification_outbox WHERE state = 'pending' ORDER BY id",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, String>(6)?,
                ))
            })
            .map_err(db_error)?;
        let mut items = Vec::new();
        for row in rows {
            let (id, kind, occurred_at, title, body, url, source_id) = row.map_err(db_error)?;
            if let Some(event_kind) = EventKind::parse(&kind) {
                items.push(OutboxItem {
                    id,
                    event_kind,
                    occurred_at,
                    title,
                    body,
                    url,
                    source_id,
                });
            }
        }
        Ok(items)
    }

    /// `state` is `sent`, `skipped` or `failed`; anything but `pending` is final.
    pub fn mark_outbox(&self, id: i64, state: &str, error: Option<&str>) -> Result<(), String> {
        self.lock()?
            .execute(
                "UPDATE notification_outbox
                 SET state = ?1, error = ?2, sent_at = CASE WHEN ?1 = 'sent' THEN CURRENT_TIMESTAMP ELSE sent_at END
                 WHERE id = ?3",
                params![state, error, id],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Newest first. The cursor is an offset into that ordering.
    pub fn list_activity(&self, cursor: Option<i64>, limit: u32) -> Result<ActivityPage, String> {
        let connection = self.lock()?;
        let offset = cursor.unwrap_or(0).max(0);
        let mut statement = connection
            .prepare(
                "SELECT id, event_json, is_read, created_at FROM activity_log
                 ORDER BY occurred_at DESC, id DESC LIMIT ?1 OFFSET ?2",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![limit as i64 + 1, offset], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, bool>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .map_err(db_error)?;
        let mut items = Vec::new();
        for row in rows {
            let (id, json, is_read, created_at) = row.map_err(db_error)?;
            // Rows written by a newer version may not parse; skip rather than fail.
            if let Ok(event) = serde_json::from_str::<DomainEvent>(&json) {
                items.push(ActivityEntry {
                    id,
                    event,
                    is_read,
                    created_at,
                });
            }
        }
        let has_more = items.len() > limit as usize;
        items.truncate(limit as usize);
        Ok(ActivityPage {
            next_cursor: has_more.then(|| offset + limit as i64),
            items,
        })
    }

    pub fn mark_activity_read(&self, ids: &[i64]) -> Result<(), String> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction().map_err(db_error)?;
        for id in ids {
            transaction
                .execute("UPDATE activity_log SET is_read = 1 WHERE id = ?1", [id])
                .map_err(db_error)?;
        }
        transaction.commit().map_err(db_error)
    }

    pub fn unread_count(&self) -> Result<u32, String> {
        self.lock()?
            .query_row(
                "SELECT COUNT(*) FROM activity_log WHERE is_read = 0",
                [],
                |row| row.get(0),
            )
            .map_err(db_error)
    }

    pub fn store_last_sync(&self, json: &str) -> Result<(), String> {
        self.lock()?
            .execute(
                "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('last_sync', ?1)",
                [json],
            )
            .map_err(db_error)?;
        Ok(())
    }

    pub fn last_sync(&self) -> Result<Option<String>, String> {
        self.lock()?
            .query_row(
                "SELECT value FROM app_settings WHERE key = 'last_sync'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }
}
