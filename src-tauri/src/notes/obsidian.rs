//! Finds the vaults of Obsidian on this Mac and copies them. The originals are only read.

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde::Serialize;
use serde_json::Value;

use super::vault;

/// Settings worth taking along. Those of plugins can hold keys and passwords.
const SETTINGS: [&str; 6] = [
    "app.json",
    "appearance.json",
    "core-plugins.json",
    "daily-notes.json",
    "graph.json",
    "templates.json",
];

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct FoundVault {
    /// The one Obsidian gave it.
    pub id: String,
    pub name: String,
    pub path: PathBuf,
    pub notes: usize,
    /// Why it cannot be imported.
    pub problem: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Copied {
    pub path: PathBuf,
    /// Links to other places, which are not copied.
    pub skipped: Vec<String>,
}

/// The vaults that Obsidian knows and that still exist.
pub fn find_vaults(home: &Path) -> Result<Vec<FoundVault>, String> {
    let list = home.join("Library/Application Support/obsidian/obsidian.json");
    let text = match fs::read(&list) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("the vaults of Obsidian cannot be read: {error}")),
    };
    let list: Value = serde_json::from_slice(&text)
        .map_err(|error| format!("the vaults of Obsidian cannot be read: {error}"))?;
    let mut vaults: Vec<FoundVault> = list["vaults"]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(id, vault)| {
            let path = PathBuf::from(vault["path"].as_str()?);
            let name = path.file_name()?.to_string_lossy().into_owned();
            // Obsidian keeps those that were deleted in its list.
            if !path.is_dir() {
                return None;
            }
            let (notes, problem) = match vault::list(&path) {
                Ok(entries) => {
                    let notes = entries.iter().filter(|entry| vault::is_note(&entry.path));
                    (notes.count(), None)
                }
                Err(error) => (0, Some(error)),
            };
            Some(FoundVault {
                id: id.clone(),
                name,
                path,
                notes,
                problem,
            })
        })
        .collect();
    vaults.sort_by_key(|vault| vault.name.to_lowercase());
    Ok(vaults)
}

/// Copies the vault into a new folder in `place`. When something cannot be copied,
/// nothing is left behind.
pub fn import(from: &Path, place: &Path) -> Result<Copied, String> {
    let failed = |error: std::io::Error| error.to_string();
    let from = from.canonicalize().map_err(failed)?;
    fs::create_dir_all(place).map_err(failed)?;
    let place = place.canonicalize().map_err(failed)?;
    if place.starts_with(&from) {
        return Err("a vault cannot be copied into itself".to_owned());
    }
    let name = from.file_name().ok_or("this folder has no name")?;
    let name = name.to_string_lossy().into_owned();
    let unfinished = place.join(format!(".importing-{}", uuid::Uuid::new_v4()));

    let mut skipped = Vec::new();
    let copied = copy_folder(&from, &unfinished, Path::new(""), &mut skipped)
        .and_then(|()| copy_settings(&from, &unfinished))
        .and_then(|()| {
            let mut free = place.join(&name);
            for number in 2.. {
                if free.symlink_metadata().is_err() {
                    break;
                }
                free = place.join(format!("{name} {number}"));
            }
            fs::rename(&unfinished, &free).map_err(failed)?;
            Ok(free)
        });
    match copied {
        Ok(path) => Ok(Copied { path, skipped }),
        Err(error) => {
            let _ = fs::remove_dir_all(&unfinished);
            Err(error)
        }
    }
}

fn copy_folder(
    from: &Path,
    to: &Path,
    path: &Path,
    skipped: &mut Vec<String>,
) -> Result<(), String> {
    let failed = |error: std::io::Error| {
        format!("copying stopped at {}: {error}", from.join(path).display())
    };
    fs::create_dir(to.join(path)).map_err(failed)?;
    for entry in fs::read_dir(from.join(path)).map_err(failed)? {
        let entry = entry.map_err(failed)?;
        let name = entry.file_name();
        let path = path.join(&name);
        let kind = entry.file_type().map_err(failed)?;
        if name.to_string_lossy().starts_with('.') {
            continue;
        }
        if kind.is_dir() {
            copy_folder(from, to, &path, skipped)?;
        } else if kind.is_file() {
            copy_file(&entry.path(), &to.join(&path))?;
        } else {
            skipped.push(path.to_string_lossy().into_owned());
        }
    }
    Ok(())
}

/// Keeps the time of the last change, by which notes are sorted.
fn copy_file(from: &Path, to: &Path) -> Result<(), String> {
    let copy = || {
        fs::copy(from, to)?;
        let modified = from.metadata()?.modified()?;
        // A read-only file stays read-only and keeps the time it got.
        if let Ok(file) = fs::OpenOptions::new().write(true).open(to) {
            file.set_modified(modified)?;
        }
        Ok(())
    };
    copy()
        .map_err(|error: std::io::Error| format!("copying stopped at {}: {error}", from.display()))
}

fn copy_settings(from: &Path, to: &Path) -> Result<(), String> {
    let (from, to) = (from.join(".obsidian"), to.join(".obsidian"));
    let is_file = |name: &&str| {
        from.join(name)
            .symlink_metadata()
            .is_ok_and(|found| found.is_file())
    };
    let names: Vec<&str> = SETTINGS.into_iter().filter(|name| is_file(name)).collect();
    if names.is_empty() {
        return Ok(());
    }
    fs::create_dir(&to).map_err(|error| error.to_string())?;
    for name in names {
        copy_file(&from.join(name), &to.join(name))?;
    }
    Ok(())
}
