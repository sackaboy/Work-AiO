//! Text files of a project, opened and saved in the editor of Carson CLI.

use std::path::{Path, PathBuf};

use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::spaces::repository_root;

/// Larger files are data rather than code, and would make the editor slow.
const MAX_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct FileContent {
    pub text: String,
    /// Changes whenever the content does.
    pub version: String,
}

/// More would only slow the window down; the list says how many there are.
const MAX_ENTRIES: usize = 2000;

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Entry {
    pub name: String,
    /// Relative to the top folder of the repository, like all paths here.
    pub path: String,
    pub folder: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Folder {
    /// Folders first, then files, by name. Hidden ones are included.
    pub entries: Vec<Entry>,
    /// Can be more than `entries` holds.
    pub total: usize,
}

/// Lists one folder; without `path`, the project itself.
pub fn list_directory(directory: &Path, path: Option<&str>) -> Result<Folder, String> {
    let (folder, prefix) = match path {
        // Paths go on from the one that was asked for: below a link that leads up,
        // the real ones would name a folder further up again.
        Some(path) => (locate(directory, path)?, PathBuf::from(path)),
        None => {
            let folder = directory
                .canonicalize()
                .map_err(|error| error.to_string())?;
            let prefix = folder
                .strip_prefix(project_root(directory)?)
                .map_err(|error| error.to_string())?
                .to_owned();
            (folder, prefix)
        }
    };
    let mut entries: Vec<Entry> = std::fs::read_dir(&folder)
        .map_err(|error| error.to_string())?
        .flatten()
        .filter(|entry| !entry.file_name().eq_ignore_ascii_case(".git"))
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            Some(Entry {
                path: prefix.join(&name).to_str()?.to_owned(),
                name,
                folder: entry.path().is_dir(),
            })
        })
        .collect();
    entries.sort_by_key(|entry| (!entry.folder, entry.name.to_lowercase()));
    let total = entries.len();
    entries.truncate(MAX_ENTRIES);
    Ok(Folder { entries, total })
}

/// `path` is relative to the top folder of the repository, as in the list of changes.
pub fn read_file(directory: &Path, path: &str) -> Result<FileContent, String> {
    let bytes = read(&locate(directory, path)?)?;
    let version = version_of(&bytes);
    match String::from_utf8(bytes) {
        Ok(text) if !text.contains('\0') => Ok(FileContent { text, version }),
        _ => Err("this is not a text file".to_owned()),
    }
}

/// Saves and returns the new version. When the file is no longer the one that was
/// read as `expected`, nothing is written and the result is `None`. Without
/// `expected` it is written in any case.
pub fn write_file(
    directory: &Path,
    path: &str,
    text: &str,
    expected: Option<&str>,
) -> Result<Option<String>, String> {
    let file = locate(directory, path)?;
    if let Some(expected) = expected
        && version_of(&read(&file)?) != expected
    {
        return Ok(None);
    }
    // Written in place, which keeps the file's permissions.
    std::fs::write(&file, text).map_err(|error| error.to_string())?;
    Ok(Some(version_of(text.as_bytes())))
}

fn read(file: &Path) -> Result<Vec<u8>, String> {
    let metadata = file.metadata().map_err(|error| error.to_string())?;
    if !metadata.is_file() {
        return Err("this is not a file".to_owned());
    }
    if metadata.len() > MAX_BYTES {
        return Err("this file is too large to edit here".to_owned());
    }
    std::fs::read(file).map_err(|error| error.to_string())
}

fn version_of(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// Only what exists in the repository, also after following links, and never
/// git's own: a changed hook or setting there would run programs.
fn locate(directory: &Path, path: &str) -> Result<PathBuf, String> {
    let root = project_root(directory)?;
    let file = root
        .join(path)
        .canonicalize()
        .map_err(|_| "this file no longer exists".to_owned())?;
    let inside = file
        .strip_prefix(&root)
        .map_err(|_| "this file is outside of the project".to_owned())?;
    if inside
        .components()
        .any(|part| part.as_os_str().eq_ignore_ascii_case(".git"))
    {
        return Err("files of git itself cannot be opened".to_owned());
    }
    Ok(file)
}

fn project_root(directory: &Path) -> Result<PathBuf, String> {
    repository_root(directory)
        .unwrap_or_else(|| directory.to_owned())
        .canonicalize()
        .map_err(|error| error.to_string())
}
