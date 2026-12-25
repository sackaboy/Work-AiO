//! The files of one vault. Paths are relative to its folder. Nothing outside of it
//! is reached, also not through links, and hidden files are left alone: they hold the
//! settings of Obsidian, of git and of other programs.

use std::{
    fs,
    io::{ErrorKind, Write},
    os::unix::fs::MetadataExt,
    path::{Component, Path, PathBuf},
};

use serde::Serialize;
use uuid::Uuid;

use crate::files::{FileContent, MAX_BYTES, move_to_trash, read, version_of};

/// Somebody who opens their home folder as a vault should not wait forever.
const MAX_ENTRIES: usize = 50_000;
const MAX_ATTACHMENT_BYTES: u64 = 30 * 1024 * 1024;

/// Changes whenever a file does.
pub(super) type Stamp = (i64, i64, u64);

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Entry {
    pub path: String,
    pub folder: bool,
    /// In seconds since 1970.
    pub modified: i64,
    #[serde(skip)]
    pub(super) stamp: Stamp,
}

pub fn is_note(path: &str) -> bool {
    path.len() > 3
        && path
            .get(path.len() - 3..)
            .is_some_and(|end| end.eq_ignore_ascii_case(".md"))
}

/// Everything in the vault, sorted by path. Links are left out: they may lead
/// anywhere, or back up.
pub fn list(root: &Path) -> Result<Vec<Entry>, String> {
    let mut entries = Vec::new();
    let mut folders = vec![PathBuf::new()];
    while let Some(folder) = folders.pop() {
        let found = match fs::read_dir(root.join(&folder)) {
            Ok(found) => found,
            Err(error) if folder.as_os_str().is_empty() => {
                return Err(format!("the vault cannot be read: {error}"));
            }
            // One folder that cannot be read must not hide all others.
            Err(_) => continue,
        };
        for entry in found.flatten() {
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let Ok(metadata) = entry.metadata() else {
                continue;
            };
            let is_folder = metadata.is_dir();
            if name.starts_with('.') || !(is_folder || metadata.is_file()) {
                continue;
            }
            let path = folder.join(name);
            let Some(text) = path.to_str().map(str::to_owned) else {
                continue;
            };
            if entries.len() == MAX_ENTRIES {
                return Err(format!("a vault can hold up to {MAX_ENTRIES} files"));
            }
            entries.push(Entry {
                path: text,
                folder: is_folder,
                modified: metadata.mtime(),
                stamp: (metadata.mtime(), metadata.mtime_nsec(), metadata.len()),
            });
            if is_folder {
                folders.push(path);
            }
        }
    }
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(entries)
}

pub fn read_note(root: &Path, path: &str) -> Result<FileContent, String> {
    let bytes = read(&locate_note(root, path)?)?;
    let version = version_of(&bytes);
    match String::from_utf8(bytes) {
        Ok(text) => Ok(FileContent { text, version }),
        Err(_) => Err("this is not a text file".to_owned()),
    }
}

/// One that is larger could be written, but never be read again.
fn check_size(text: &str) -> Result<(), String> {
    if text.len() as u64 > MAX_BYTES {
        return Err("a note cannot be larger than 2 MB".to_owned());
    }
    Ok(())
}

/// Saves and returns the new version. When the note is no longer the one that was
/// read as `expected`, nothing is written and the result is `None`. Without
/// `expected` it is written in any case.
pub fn write_note(
    root: &Path,
    path: &str,
    text: &str,
    expected: Option<&str>,
) -> Result<Option<String>, String> {
    check_size(text)?;
    let file = locate_note(root, path)?;
    let old = read(&file)?;
    if expected.is_some_and(|expected| version_of(&old) != expected) {
        return Ok(None);
    }
    // One that is locked stays as it is, and a copy of it could not even be removed again.
    fs::OpenOptions::new()
        .write(true)
        .open(&file)
        .map_err(|error| error.to_string())?;
    // Written next to it first: whenever the app goes down, one of both texts is there as a whole.
    let unfinished = file.with_file_name(format!(".{}.tmp", Uuid::new_v4()));
    // Begun as a copy, which keeps permissions, tags and the date it was made.
    let written = fs::copy(&file, &unfinished)
        .and_then(|_| {
            let mut new = fs::OpenOptions::new()
                .write(true)
                .truncate(true)
                .open(&unfinished)?;
            new.write_all(text.as_bytes())?;
            new.sync_all()
        })
        .and_then(|()| fs::rename(&unfinished, &file));
    if let Err(error) = written {
        let _ = fs::remove_file(&unfinished);
        return Err(error.to_string());
    }
    Ok(Some(version_of(text.as_bytes())))
}

/// Makes the note, and the folders it is in, and returns its version. Never replaces one.
pub fn create_note(root: &Path, path: &str, text: &str) -> Result<String, String> {
    if !is_note(path) {
        return Err("the name of a note ends with .md".to_owned());
    }
    check_size(text)?;
    let place = new_place(root, path)?;
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(place)
        .map_err(|error| taken(error, path))?;
    file.write_all(text.as_bytes())
        .map_err(|error| error.to_string())?;
    Ok(version_of(text.as_bytes()))
}

pub fn create_folder(root: &Path, path: &str) -> Result<(), String> {
    fs::create_dir(new_place(root, path)?).map_err(|error| taken(error, path))
}

/// Moves or renames a file or a folder. Never replaces anything.
pub fn move_entry(root: &Path, from: &str, to: &str) -> Result<(), String> {
    let source = locate_entry(root, from)?;
    if Path::new(to).starts_with(from) && from != to {
        return Err("a folder cannot be moved into itself".to_owned());
    }
    if is_note(from) && !source.is_dir() && !is_note(to) {
        return Err("the name of a note ends with .md".to_owned());
    }
    // A name that is there already may have signs that new ones cannot.
    let target = if Path::new(from).file_name() == Path::new(to).file_name() {
        make_place(root, to)?
    } else {
        new_place(root, to)?
    };
    let id = |place: &Path| {
        place
            .symlink_metadata()
            .ok()
            .map(|found| (found.dev(), found.ino()))
    };
    // Where case does not matter, `a.md` is already there when it becomes `A.md`.
    if id(&target).is_some_and(|found| Some(found) != id(&source)) {
        return Err(format!("“{to}” already exists"));
    }
    fs::rename(source, target).map_err(|error| error.to_string())
}

/// Moves a file or a folder to the Trash and returns where it is there.
pub fn trash(root: &Path, path: &str) -> Result<PathBuf, String> {
    move_to_trash(&locate_entry(root, path)?)
}

/// A picture or another file that notes show.
pub fn read_attachment(root: &Path, path: &str) -> Result<Vec<u8>, String> {
    let file = locate(root, path)?;
    let metadata = file.metadata().map_err(|error| error.to_string())?;
    if !metadata.is_file() {
        return Err("this is not a file".to_owned());
    }
    if metadata.len() > MAX_ATTACHMENT_BYTES {
        return Err("this file is too large to show here".to_owned());
    }
    fs::read(file).map_err(|error| error.to_string())
}

/// A file or a folder itself, and not what a link leads to. Never the vault.
pub fn locate_entry(root: &Path, path: &str) -> Result<PathBuf, String> {
    visible(Path::new(path))?;
    let path = Path::new(path);
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Err("choose a file or a folder of the vault".to_owned());
    };
    let place = locate(root, &parent.to_string_lossy())?.join(name);
    place
        .symlink_metadata()
        .map_err(|_| "this file no longer exists".to_owned())?;
    Ok(place)
}

/// Settings that Obsidian keeps in the vault, such as `daily-notes.json`. The only
/// hidden files that are read, by name.
pub fn read_obsidian_setting(root: &Path, name: &str) -> Option<serde_json::Value> {
    let text = fs::read(root.join(".obsidian").join(name)).ok()?;
    serde_json::from_slice(&text).ok()
}

/// A name for a file, a folder or a vault. Links could not name the ones refused here.
pub(crate) fn valid_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    let stem = name.strip_suffix(".md").unwrap_or(name).trim();
    if stem.is_empty() || name.starts_with('.') {
        return Err("enter a name that does not start with a dot".to_owned());
    }
    if let Some(sign) = name.chars().find(|sign| "/\\:[]#^|".contains(*sign)) {
        return Err(format!("a name cannot contain {sign}"));
    }
    if name.chars().any(char::is_control) {
        return Err("a name is a single line".to_owned());
    }
    Ok(name)
}

fn locate_note(root: &Path, path: &str) -> Result<PathBuf, String> {
    if !is_note(path) {
        return Err("this is not a note".to_owned());
    }
    locate(root, path)
}

fn visible(path: &Path) -> Result<(), String> {
    let fine = path.components().all(|part| match part {
        Component::Normal(name) => !name.to_string_lossy().starts_with('.'),
        _ => false,
    });
    if fine {
        Ok(())
    } else {
        Err("this file is hidden or outside of the vault".to_owned())
    }
}

/// Checks a real place, after links were followed.
fn inside(root: &Path, place: &Path) -> Result<(), String> {
    let path = place
        .strip_prefix(root)
        .map_err(|_| "this file is hidden or outside of the vault".to_owned())?;
    visible(path)
}

fn locate(root: &Path, path: &str) -> Result<PathBuf, String> {
    visible(Path::new(path))?;
    let root = real(root)?;
    let place = root
        .join(path)
        .canonicalize()
        .map_err(|_| "this file no longer exists".to_owned())?;
    inside(&root, &place)?;
    Ok(place)
}

/// Where something new goes.
fn new_place(root: &Path, path: &str) -> Result<PathBuf, String> {
    let path = Path::new(path);
    visible(path)?;
    let name = path.file_name().and_then(|name| name.to_str());
    let name = name.ok_or("enter a name")?;
    if valid_name(name)? != name {
        return Err("a name cannot start or end with a space".to_owned());
    }
    make_place(root, &path.to_string_lossy())
}

/// Makes the folders that `path` is in.
fn make_place(root: &Path, path: &str) -> Result<PathBuf, String> {
    let path = Path::new(path);
    visible(path)?;
    let name = path.file_name().ok_or("enter a name")?;
    let root = real(root)?;
    let mut folder = root.clone();
    for part in path.parent().into_iter().flat_map(Path::components) {
        folder.push(part);
        if let Err(error) = fs::create_dir(&folder)
            && error.kind() != ErrorKind::AlreadyExists
        {
            return Err(error.to_string());
        }
        // What was there may be a link that leads out.
        folder = real(&folder)?;
        inside(&root, &folder)?;
    }
    Ok(folder.join(name))
}

fn real(path: &Path) -> Result<PathBuf, String> {
    path.canonicalize()
        .map_err(|error| format!("{} cannot be opened: {error}", path.display()))
}

fn taken(error: std::io::Error, path: &str) -> String {
    match error.kind() {
        ErrorKind::AlreadyExists => format!("“{path}” already exists"),
        _ => error.to_string(),
    }
}
