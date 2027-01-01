//! The requests that were sent, so that the user can go back to one of them.

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::CurlRequest;
use crate::repository::Repository;

/// Older ones are removed.
const LIMIT: i64 = 500;

/// Without the request itself, which can be long.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Sent {
    pub id: i64,
    pub name: String,
    pub method: String,
    /// With everything filled in.
    pub url: String,
    /// Nothing when there was no answer.
    pub status: Option<u16>,
    /// In UTC, as in `2026-12-28T09:30:00.000Z`.
    pub sent_at: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct SentInput {
    pub name: String,
    pub sent_at: String,
    pub request: CurlRequest,
}

impl Repository {
    /// The last one comes first.
    pub fn list_curl_history(&self) -> Result<Vec<Sent>, String> {
        self.lock()?
            .prepare(
                "SELECT id, name, method, url, status, sent_at FROM curl_history
                 ORDER BY sent_at DESC, id DESC",
            )
            .and_then(|mut statement| {
                statement
                    .query_map([], |row| {
                        Ok(Sent {
                            id: row.get(0)?,
                            name: row.get(1)?,
                            method: row.get(2)?,
                            url: row.get(3)?,
                            status: row.get(4)?,
                            sent_at: row.get(5)?,
                        })
                    })?
                    .collect()
            })
            .map_err(|error| error.to_string())
    }

    /// Keeps a request that goes to `url`, before its answer is there. Returns its id.
    pub fn add_curl_history(&self, input: &SentInput, url: &str) -> Result<i64, String> {
        let request = serde_json::to_string(&input.request).map_err(|error| error.to_string())?;
        let connection = self.lock()?;
        connection
            .execute(
                "INSERT INTO curl_history (name, method, url, sent_at, request)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    input.name,
                    input.request.method,
                    url,
                    input.sent_at,
                    request
                ],
            )
            .and_then(|_| {
                connection.execute(
                    "DELETE FROM curl_history WHERE id NOT IN (
                       SELECT id FROM curl_history ORDER BY sent_at DESC, id DESC LIMIT ?1
                     )",
                    [LIMIT],
                )
            })
            .map(|_| connection.last_insert_rowid())
            .map_err(|error| error.to_string())
    }

    pub fn set_curl_history_status(&self, id: i64, status: u16) -> Result<(), String> {
        self.lock()?
            .execute(
                "UPDATE curl_history SET status = ?1 WHERE id = ?2",
                params![status, id],
            )
            .map(|_| ())
            .map_err(|error| error.to_string())
    }

    /// The request as it was sent.
    pub fn read_curl_history(&self, id: i64) -> Result<CurlRequest, String> {
        let request: Option<String> = self
            .lock()?
            .query_row(
                "SELECT request FROM curl_history WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())?;
        let request = request.ok_or("this was removed meanwhile")?;
        serde_json::from_str(&request).map_err(|error| error.to_string())
    }

    /// Without an id, all of them are removed.
    pub fn delete_curl_history(&self, id: Option<i64>) -> Result<(), String> {
        self.lock()?
            .execute("DELETE FROM curl_history WHERE ?1 IS NULL OR id = ?1", [id])
            .map(|_| ())
            .map_err(|error| error.to_string())
    }
}
