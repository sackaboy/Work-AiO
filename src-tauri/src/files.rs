//! Text files of a project, opened and saved in the editor of Carson CLI.

use std::{
    fs,
    io::{self, Write},
    os::unix::fs::{MetadataExt, symlink},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

use objc2_foundation::{NSFileManager, NSString, NSURL};
use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::{spaces::repository_root, terminal::image_extension};

/// Larger files are data rather than code, and would make the editor slow.
pub(crate) const MAX_BYTES: u64 = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES: u64 = 30 * 1024 * 1024;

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
    /// Several names for folders that hold nothing but the next one, such as
    /// `com.example.app`; `path` is then the last of them.
    pub name: String,
    /// Relative to the top folder of the repository, like all paths here.
    pub path: String,
    pub folder: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Folder {
    /// Where it is itself; empty for the top folder of the repository.
    pub path: String,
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
    for entry in entries.iter_mut().filter(|entry| entry.folder) {
        join_single_folders(&folder.join(&entry.name), entry);
    }
    Ok(Folder {
        path: prefix.to_string_lossy().into_owned(),
        entries,
        total,
    })
}

/// Like IntelliJ: a click opens the first folder with something to choose from.
fn join_single_folders(place: &Path, entry: &mut Entry) {
    let mut place = place.to_owned();
    let mut path = PathBuf::from(&entry.path);
    let separator = if path.parent().is_some_and(is_in_sources) {
        '.'
    } else {
        '/'
    };
    // The folder that packages start in keeps a row of its own.
    while !is_source_root(&path) {
        let Some(name) = only_folder(&place) else {
            break;
        };
        place.push(&name);
        path.push(&name);
        entry.name.push(separator);
        entry.name.push_str(&name);
    }
    if let Some(path) = path.to_str() {
        entry.path = path.to_owned();
    }
}

/// The folder in `folder` when there is nothing else. Links are not followed:
/// they may lead back up.
fn only_folder(folder: &Path) -> Option<String> {
    if folder.is_symlink() {
        return None;
    }
    let mut entries = std::fs::read_dir(folder)
        .ok()?
        .flatten()
        // Finder leaves these everywhere.
        .filter(|entry| entry.file_name() != ".DS_Store");
    let only = entries.next()?;
    let is_folder = only.file_type().is_ok_and(|kind| kind.is_dir());
    if entries.next().is_some() || !is_folder || only.file_name() == ".git" {
        return None;
    }
    only.file_name().into_string().ok()
}

/// `src/main/java`, `src/test/kotlin` and the like, where folders are packages.
fn is_source_root(path: &Path) -> bool {
    let mut names = path.iter().rev().filter_map(|name| name.to_str());
    let language = names.next();
    names.next();
    matches!(language, Some("java" | "kotlin" | "scala" | "groovy")) && names.next() == Some("src")
}

fn is_in_sources(path: &Path) -> bool {
    path.ancestors().any(is_source_root)
}

/// `path` is relative to the top folder of the repository, as in the list of changes.
pub fn read_file(directory: &Path, path: &str) -> Result<FileContent, String> {
    let bytes = read(&locate(directory, path)?)?;
    let version = version_of(&bytes);
    Ok(FileContent {
        text: text_of(bytes)?,
        version,
    })
}

/// A file that a text in a terminal names.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct FoundFile {
    /// From the top of the disk.
    pub path: String,
    /// Where it is in the project, when it is a file that can be opened there.
    pub inside: Option<String>,
    /// In milliseconds since 1970.
    pub modified: u64,
}

/// Looks for files by paths that start at the disk, at `home` (`~/`), at the
/// folder of the terminal or at the top folder of the repository.
pub fn find_files(directory: &Path, home: &Path, paths: &[String]) -> Vec<Option<FoundFile>> {
    let root = project_root(directory).ok();
    let find = |path: &String| {
        let places = match path.strip_prefix("~/") {
            Some(path) => vec![home.join(path)],
            None => [Some(directory), root.as_deref()]
                .into_iter()
                .flatten()
                .map(|folder| folder.join(path))
                .collect(),
        };
        let (file, metadata) = places.iter().find_map(|place| {
            let file = place.canonicalize().ok()?;
            let metadata = file.metadata().ok().filter(fs::Metadata::is_file)?;
            Some((file, metadata))
        })?;
        let path = path_text(&file).ok()?;
        let modified = metadata.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
        Some(FoundFile {
            inside: place_of(directory, &path)
                .ok()
                .and_then(|(_, inside)| path_text(&inside).ok()),
            path,
            modified: modified.as_millis() as u64,
        })
    };
    paths.iter().map(find).collect()
}

/// Reads an image, wherever it is. Nothing but images: the content decides.
pub fn read_image(file: &Path) -> Result<Vec<u8>, String> {
    let metadata = file.metadata().map_err(|error| error.to_string())?;
    if !metadata.is_file() || metadata.len() > MAX_IMAGE_BYTES {
        return Err("this is not a file, or it is too large to show".to_owned());
    }
    let bytes = fs::read(file).map_err(|error| error.to_string())?;
    image_extension(&bytes).ok_or("this is not a known image")?;
    Ok(bytes)
}

pub(crate) fn text_of(bytes: Vec<u8>) -> Result<String, String> {
    match String::from_utf8(bytes) {
        Ok(text) if !text.contains('\0') => Ok(text),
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

/// Copies a file or a folder into `folder` of the project in `to`, and returns the
/// path there. What is already there stays: the copy gets a name of its own.
pub fn copy_entry(directory: &Path, path: &str, to: &Path, folder: &str) -> Result<String, String> {
    let source = locate_entry(directory, path)?;
    let place = locate(to, folder)?;
    if !place.is_dir() {
        return Err("this is not a folder".to_owned());
    }
    let is_folder = !source.is_symlink() && source.is_dir();
    if is_folder && place.starts_with(source.canonicalize().map_err(|error| error.to_string())?) {
        return Err("a folder cannot be copied into itself".to_owned());
    }
    let name = source
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("this name cannot be read")?;
    let name = free_name(&place, name, is_folder);
    copy_all(&source, &place.join(&name))?;
    path_text(&Path::new(folder).join(name))
}

/// Creates a file with `text`, or a folder, in `folder` of the project and returns its path.
/// The folders `above` lie between the two, and are created when they are not there.
pub fn create_entry(
    directory: &Path,
    folder: &str,
    above: &[String],
    name: &str,
    is_folder: bool,
    text: &str,
) -> Result<String, String> {
    let locate_folder = |path: &Path| {
        let place = locate(directory, &path_text(path)?)?;
        if place.is_dir() {
            Ok(place)
        } else {
            Err("this is not a folder".to_owned())
        }
    };
    let mut path = PathBuf::from(folder);
    let mut place = locate_folder(&path)?;
    // All of them first, so that a wrong name leaves nothing behind.
    for part in above {
        check_name(part)?;
    }
    check_name(name)?;
    for part in above {
        match fs::create_dir(place.join(part)) {
            Err(error) if error.kind() != io::ErrorKind::AlreadyExists => {
                return Err(error.to_string());
            }
            _ => path.push(part),
        }
        // It can be a link that was there, and lead anywhere.
        place = locate_folder(&path)?;
    }
    let target = place.join(name);
    // Neither replaces what is already there.
    let created = if is_folder {
        fs::create_dir(&target)
    } else {
        fs::File::create_new(&target).and_then(|mut file| file.write_all(text.as_bytes()))
    };
    created.map_err(|error| match error.kind() {
        io::ErrorKind::AlreadyExists => format!("“{name}” already exists here"),
        _ => error.to_string(),
    })?;
    path_text(&path.join(name))
}

fn check_name(name: &str) -> Result<(), String> {
    if name.trim().is_empty() || name == "." || name == ".." || name.contains('/') {
        return Err("this is not a valid name".to_owned());
    }
    if name.eq_ignore_ascii_case(".git") {
        return Err("this name belongs to git".to_owned());
    }
    Ok(())
}

/// Gives a file or a folder another name in the same place and returns its new path.
pub fn rename_entry(directory: &Path, path: &str, name: &str) -> Result<String, String> {
    let source = locate_entry(directory, path)?;
    check_name(name)?;
    let target = source.with_file_name(name);
    // Where case does not matter, `a.ts` is already there when it becomes `A.ts`.
    let same_file = |found: &fs::Metadata| {
        source
            .symlink_metadata()
            .is_ok_and(|old| (old.dev(), old.ino()) == (found.dev(), found.ino()))
    };
    if target
        .symlink_metadata()
        .is_ok_and(|found| !same_file(&found))
    {
        return Err(format!("“{name}” already exists here"));
    }
    fs::rename(&source, &target).map_err(|error| error.to_string())?;
    path_text(&Path::new(path).with_file_name(name))
}

/// Moves a file or a folder to the Trash and returns where it is there.
pub fn trash_entry(directory: &Path, path: &str) -> Result<PathBuf, String> {
    move_to_trash(&locate_entry(directory, path)?)
}

pub(crate) fn move_to_trash(place: &Path) -> Result<PathBuf, String> {
    let url = NSURL::fileURLWithPath(&NSString::from_str(&path_text(place)?));
    let mut trashed = None;
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, Some(&mut trashed))
        .map_err(|error| error.localizedDescription().to_string())?;
    let trashed = trashed.and_then(|url| url.path());
    Ok(trashed
        .map(|path| PathBuf::from(path.to_string()))
        .unwrap_or_default())
}

/// Like `locate`, but a link is meant itself and not what it leads to. Never the
/// top folder.
pub fn locate_entry(directory: &Path, path: &str) -> Result<PathBuf, String> {
    let path = Path::new(path);
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Err("choose a file or a folder of the project".to_owned());
    };
    if name.eq_ignore_ascii_case(".git") {
        return Err("files of git itself cannot be changed".to_owned());
    }
    let place = locate(directory, &path_text(parent)?)?.join(name);
    place
        .symlink_metadata()
        .map_err(|_| "this file no longer exists".to_owned())?;
    Ok(place)
}

/// `a.ts`, or else `a copy.ts`, `a copy 2.ts` and so on.
fn free_name(place: &Path, name: &str, is_folder: bool) -> String {
    let (stem, extension) = match name.rfind('.') {
        Some(dot) if dot > 0 && !is_folder => name.split_at(dot),
        _ => (name, ""),
    };
    let mut free = name.to_owned();
    let mut copies = 0;
    while place.join(&free).symlink_metadata().is_ok() {
        copies += 1;
        free = match copies {
            1 => format!("{stem} copy{extension}"),
            _ => format!("{stem} copy {copies}{extension}"),
        };
    }
    free
}

/// Links are copied as links: what they lead to may be anywhere.
fn copy_all(from: &Path, to: &Path) -> Result<(), String> {
    let failed = |error: io::Error| format!("copying stopped at {}: {error}", from.display());
    let metadata = from.symlink_metadata().map_err(failed)?;
    if metadata.is_symlink() {
        let target = fs::read_link(from).map_err(failed)?;
        return symlink(target, to).map_err(failed);
    }
    if metadata.is_dir() {
        fs::create_dir(to).map_err(failed)?;
        for entry in fs::read_dir(from).map_err(failed)? {
            let entry = entry.map_err(failed)?;
            copy_all(&entry.path(), &to.join(entry.file_name()))?;
        }
        // Last, as the folder may be one that cannot be written to.
        return fs::set_permissions(to, metadata.permissions()).map_err(failed);
    }
    // Reading a pipe would wait forever.
    if !metadata.is_file() {
        return Err(format!(
            "copying stopped at {}: this is not a file",
            from.display()
        ));
    }
    fs::copy(from, to).map(drop).map_err(failed)
}

fn path_text(path: &Path) -> Result<String, String> {
    let text = path.to_str().ok_or("this name cannot be read")?;
    Ok(text.to_owned())
}

pub(crate) fn read(file: &Path) -> Result<Vec<u8>, String> {
    let metadata = file.metadata().map_err(|error| error.to_string())?;
    if !metadata.is_file() {
        return Err("this is not a file".to_owned());
    }
    if metadata.len() > MAX_BYTES {
        return Err("this file is too large to edit here".to_owned());
    }
    std::fs::read(file).map_err(|error| error.to_string())
}

pub(crate) fn version_of(bytes: &[u8]) -> String {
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

/// The top of the project, and where a file is in it.
pub fn place_of(directory: &Path, path: &str) -> Result<(PathBuf, PathBuf), String> {
    let root = project_root(directory)?;
    let file = locate(directory, path)?;
    let inside = file
        .strip_prefix(&root)
        .map_err(|error| error.to_string())?
        .to_owned();
    Ok((root, inside))
}

/// What the paths of files in the window begin at.
pub(crate) fn project_root(directory: &Path) -> Result<PathBuf, String> {
    repository_root(directory)
        .unwrap_or_else(|| directory.to_owned())
        .canonicalize()
        .map_err(|error| error.to_string())
}
