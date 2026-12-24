//! Vaults of Markdown notes: plain folders, as Obsidian has them.

pub mod agents;
pub mod index;
pub mod obsidian;
pub mod vault;

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Serialize;

use crate::repository::Repository;

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Vault {
    pub id: i64,
    /// Unique, as Claude Code and Codex name a vault by it.
    pub name: String,
    pub path: PathBuf,
}

fn read_vault(row: &Row<'_>) -> rusqlite::Result<Vault> {
    Ok(Vault {
        id: row.get(0)?,
        name: row.get(1)?,
        path: PathBuf::from(row.get::<_, String>(2)?),
    })
}

pub fn read_vaults(connection: &Connection) -> rusqlite::Result<Vec<Vault>> {
    connection
        .prepare("SELECT id, name, path FROM note_vaults ORDER BY name")?
        .query_map([], read_vault)?
        .collect()
}

pub fn read_access(connection: &Connection) -> rusqlite::Result<bool> {
    connection.query_row("SELECT enabled FROM note_access", [], |row| row.get(0))
}

/// Where new and imported vaults go unless the user chooses another place. Not in
/// Documents, which macOS lets every program ask for again.
pub fn default_place(home: &Path) -> PathBuf {
    home.join("Carson Notes")
}

/// Makes the folder of a new vault.
pub fn create_folder(parent: &Path, name: &str) -> Result<PathBuf, String> {
    let name = vault::valid_name(name)?;
    let path = parent.join(name);
    std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    std::fs::create_dir(&path).map_err(|error| match error.kind() {
        std::io::ErrorKind::AlreadyExists => {
            format!("there is already a folder {}", path.display())
        }
        _ => error.to_string(),
    })?;
    Ok(path)
}

impl Repository {
    /// Adding the same folder again returns the vault that is already there. Another
    /// vault with that name keeps it; the new one gets a number.
    pub fn add_vault(&self, path: &Path) -> Result<Vault, String> {
        if !path.is_dir() {
            return Err("choose a folder".to_owned());
        }
        let path = path.canonicalize().map_err(|error| error.to_string())?;
        let folder = path.file_name().unwrap_or(path.as_os_str());
        let folder = folder.to_string_lossy().into_owned();
        let path = path.to_str().ok_or("this folder name is not supported")?;
        let connection = self.lock()?;
        let find = || {
            connection
                .query_row(
                    "SELECT id, name, path FROM note_vaults WHERE path = ?1",
                    [path],
                    read_vault,
                )
                .optional()
                .map_err(|error| error.to_string())
        };
        let mut name = folder.clone();
        for number in 2.. {
            if let Some(vault) = find()? {
                return Ok(vault);
            }
            connection
                .execute(
                    "INSERT OR IGNORE INTO note_vaults (name, path) VALUES (?1, ?2)",
                    params![name, path],
                )
                .map_err(|error| error.to_string())?;
            name = format!("{folder} {number}");
        }
        unreachable!("a free number is always found")
    }

    pub fn list_vaults(&self) -> Result<Vec<Vault>, String> {
        read_vaults(&*self.lock()?).map_err(|error| error.to_string())
    }

    pub fn vault(&self, id: i64) -> Result<Vault, String> {
        self.lock()?
            .query_row(
                "SELECT id, name, path FROM note_vaults WHERE id = ?1",
                [id],
                read_vault,
            )
            .optional()
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "this vault was removed".to_owned())
    }

    /// Only takes it off the list; nothing on disk changes.
    pub fn remove_vault(&self, id: i64) -> Result<(), String> {
        self.lock()?
            .execute("DELETE FROM note_vaults WHERE id = ?1", [id])
            .map(|_| ())
            .map_err(|error| error.to_string())
    }

    pub fn notes_access(&self) -> Result<bool, String> {
        read_access(&*self.lock()?).map_err(|error| error.to_string())
    }

    pub fn set_notes_access(&self, enabled: bool) -> Result<(), String> {
        self.lock()?
            .execute("UPDATE note_access SET enabled = ?1", [enabled])
            .map(|_| ())
            .map_err(|error| error.to_string())
    }
}
