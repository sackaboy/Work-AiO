//! The folders and requests that the user keeps. They are shown in all projects.

use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

use super::CurlRequest;
use crate::{models::Folder, repository::Repository};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct SavedRequest {
    /// Nothing for a new one.
    pub id: Option<i64>,
    pub folder_id: Option<i64>,
    pub name: String,
    pub request: CurlRequest,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Saved {
    pub folders: Vec<Folder>,
    pub requests: Vec<SavedRequest>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct FolderInput {
    /// Nothing for a new one.
    pub id: Option<i64>,
    pub parent_id: Option<i64>,
    pub name: String,
}

/// A folder of a file that is imported, with all that is in it.
#[derive(Clone, Debug, Deserialize)]
pub struct ImportFolder {
    pub name: String,
    pub folders: Vec<ImportFolder>,
    pub requests: Vec<ImportRequest>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ImportRequest {
    pub name: String,
    pub request: CurlRequest,
}

fn add_folder(
    transaction: &Transaction,
    folder: &ImportFolder,
    parent: Option<i64>,
) -> Result<(), String> {
    transaction
        .execute(
            "INSERT INTO curl_folders (name, parent_id) VALUES (?1, ?2)",
            params![required(&folder.name)?, parent],
        )
        .map_err(text)?;
    let id = transaction.last_insert_rowid();
    for item in &folder.requests {
        let request = serde_json::to_string(&item.request).map_err(|error| error.to_string())?;
        transaction
            .execute(
                "INSERT INTO curl_requests (folder_id, name, request) VALUES (?1, ?2, ?3)",
                params![id, required(&item.name)?, request],
            )
            .map_err(text)?;
    }
    folder
        .folders
        .iter()
        .try_for_each(|inner| add_folder(transaction, inner, Some(id)))
}

fn text(error: rusqlite::Error) -> String {
    error.to_string()
}

fn required(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Name is required".to_owned());
    }
    Ok(name)
}

fn exists(changed: usize, id: i64) -> Result<i64, String> {
    if changed == 0 {
        return Err("this was removed meanwhile".to_owned());
    }
    Ok(id)
}

impl Repository {
    pub fn list_curl(&self) -> Result<Saved, String> {
        let connection = self.lock()?;
        let folders = connection
            .prepare(
                "SELECT id, name, parent_id FROM curl_folders ORDER BY name COLLATE NOCASE, id",
            )
            .map_err(text)?
            .query_map([], |row| {
                Ok(Folder {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    parent_id: row.get(2)?,
                })
            })
            .and_then(Iterator::collect)
            .map_err(text)?;
        let rows: Vec<(i64, Option<i64>, String, String)> = connection
            .prepare(
                "SELECT id, folder_id, name, request FROM curl_requests ORDER BY name COLLATE NOCASE, id",
            )
            .map_err(text)?
            .query_map([], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .and_then(Iterator::collect)
            .map_err(text)?;
        let requests = rows
            .into_iter()
            .map(|(id, folder_id, name, request)| {
                Ok(SavedRequest {
                    id: Some(id),
                    folder_id,
                    name,
                    request: serde_json::from_str(&request).map_err(|error| error.to_string())?,
                })
            })
            .collect::<Result<_, String>>()?;
        Ok(Saved { folders, requests })
    }

    /// Adds a request, or changes its name, its folder and what it sends.
    pub fn save_curl_request(&self, input: &SavedRequest) -> Result<i64, String> {
        let name = required(&input.name)?;
        let request = serde_json::to_string(&input.request).map_err(|error| error.to_string())?;
        let connection = self.lock()?;
        if let Some(id) = input.id {
            let changed = connection
                .execute(
                    "UPDATE curl_requests SET folder_id = ?1, name = ?2, request = ?3 WHERE id = ?4",
                    params![input.folder_id, name, request, id],
                )
                .map_err(text)?;
            return exists(changed, id);
        }
        connection
            .execute(
                "INSERT INTO curl_requests (folder_id, name, request) VALUES (?1, ?2, ?3)",
                params![input.folder_id, name, request],
            )
            .map_err(text)?;
        Ok(connection.last_insert_rowid())
    }

    /// Adds all of an imported file, or nothing when a part of it cannot be kept.
    pub fn import_curl(&self, folders: &[ImportFolder]) -> Result<(), String> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction().map_err(text)?;
        for folder in folders {
            add_folder(&transaction, folder, None)?;
        }
        transaction.commit().map_err(text)
    }

    pub fn delete_curl_request(&self, id: i64) -> Result<(), String> {
        self.lock()?
            .execute("DELETE FROM curl_requests WHERE id = ?1", [id])
            .map(|_| ())
            .map_err(text)
    }

    /// Adds a folder, or changes its name and the folder it is in.
    pub fn save_curl_folder(&self, input: &FolderInput) -> Result<i64, String> {
        let name = required(&input.name)?;
        let connection = self.lock()?;
        let Some(id) = input.id else {
            connection
                .execute(
                    "INSERT INTO curl_folders (name, parent_id) VALUES (?1, ?2)",
                    params![name, input.parent_id],
                )
                .map_err(text)?;
            return Ok(connection.last_insert_rowid());
        };
        let inside: bool = connection
            .query_row(
                "WITH RECURSIVE above(id) AS (
                   SELECT ?1 UNION SELECT parent_id FROM curl_folders JOIN above USING (id)
                 ) SELECT EXISTS (SELECT 1 FROM above WHERE id = ?2)",
                params![input.parent_id, id],
                |row| row.get(0),
            )
            .map_err(text)?;
        if inside {
            return Err("a folder cannot be moved into itself or its own subfolder".to_owned());
        }
        let changed = connection
            .execute(
                "UPDATE curl_folders SET name = ?1, parent_id = ?2 WHERE id = ?3",
                params![name, input.parent_id, id],
            )
            .map_err(text)?;
        exists(changed, id)
    }

    /// What is in the folder moves up, so that nothing is lost.
    pub fn delete_curl_folder(&self, id: i64) -> Result<(), String> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction().map_err(text)?;
        let parent: Option<i64> = transaction
            .query_row(
                "SELECT parent_id FROM curl_folders WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()
            .map_err(text)?
            .flatten();
        for statement in [
            "UPDATE curl_folders SET parent_id = ?1 WHERE parent_id = ?2",
            "UPDATE curl_requests SET folder_id = ?1 WHERE folder_id = ?2",
        ] {
            transaction
                .execute(statement, params![parent, id])
                .map_err(text)?;
        }
        transaction
            .execute("DELETE FROM curl_folders WHERE id = ?1", [id])
            .map_err(text)?;
        transaction.commit().map_err(text)
    }
}
