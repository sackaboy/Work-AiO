//! What the user may do with a single uncommitted file: drop its changes, or
//! have git ignore it.

use std::{
    fs::{self, OpenOptions},
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    time::Duration,
};

use crate::{
    files::move_to_trash,
    git_branches::{finish, is_merging, output_with, succeeds},
    git_changes::{FileStatus, changed_files, commit_or_empty, git},
    spaces::repository_root,
};

const TIMEOUT: Duration = Duration::from_secs(60);
const NO_REPOSITORY: &str = "this folder is not a git repository";

/// Puts a file back as it is in the last commit. What is on disk goes to the
/// Trash first; returns where it is there.
pub fn discard(directory: &Path, path: &str, status: FileStatus) -> Result<Vec<PathBuf>, String> {
    let root = repository_root(directory).ok_or(NO_REPOSITORY)?;
    if status == FileStatus::Conflicted || is_merging(&root) {
        return Err("A merge is not finished: commit or abort it first.".to_owned());
    }
    // Read again: the list on screen may be some seconds old.
    let file = changed_files(&root)?
        .into_iter()
        .find(|file| file.path == path && file.status == status)
        .ok_or("this file has no such changes any more")?;
    let names: Vec<&str> = file
        .old_path
        .iter()
        .chain([&file.path])
        .map(String::as_str)
        .collect();
    let is_folder = |name: &&str| {
        let found = root.join(name).symlink_metadata();
        found.is_ok_and(|found| found.is_dir())
    };
    if names.iter().any(is_folder) {
        return Err("This is a folder with a repository of its own.".to_owned());
    }
    let mut committed = Vec::new();
    if status != FileStatus::Untracked {
        committed.extend(names.iter().copied().filter(|name| {
            let object = format!("HEAD:{name}");
            succeeds(git(&root).args(["rev-parse", "--verify", "--quiet", &object]))
        }));
        // The index comes first: while git cannot write it, every file stays as it is.
        let source = format!("--source={}", commit_or_empty(&root, "HEAD")?);
        restore(&root, &["--staged", &source], &names)?;
    }
    let mut trashed = Vec::new();
    // Something new can be where a renamed file was before.
    for name in names {
        let place = root.join(name);
        if place.symlink_metadata().is_ok() {
            trashed.push(move_to_trash(&place)?);
        }
    }
    if !committed.is_empty() {
        restore(&root, &["--worktree"], &committed)?;
    }
    Ok(trashed)
}

fn restore(root: &Path, options: &[&str], names: &[&str]) -> Result<(), String> {
    let paths = names
        .iter()
        .map(|name| format!(":(top,literal){name}\0"))
        .collect();
    let mut command = git(root);
    command
        .arg("restore")
        .args(options)
        .args(["--pathspec-from-file=-", "--pathspec-file-nul"]);
    finish(output_with(&mut command, Some(paths), TIMEOUT)?)
}

/// Has git ignore a file, or a folder when the path ends with a slash.
pub fn ignore_path(directory: &Path, path: &str) -> Result<(), String> {
    if path.trim_matches('/').is_empty() {
        return Err("there is nothing to ignore".to_owned());
    }
    // With a slash in front only this one is meant.
    add_rule(directory, &format!("/{}", escaped(path)))
}

pub fn ignore_extension(directory: &Path, extension: &str) -> Result<(), String> {
    if extension.is_empty() || extension.contains('/') {
        return Err("this is not a file extension".to_owned());
    }
    add_rule(directory, &format!("*.{}", escaped(extension)))
}

/// Git would read these characters as a pattern, and drop a space at the end.
fn escaped(name: &str) -> String {
    let mut text = String::new();
    for character in name.chars() {
        if matches!(character, '\\' | '*' | '?' | '[') {
            text.push('\\');
        }
        text.push(character);
    }
    if text.ends_with(' ') {
        text.insert(text.len() - 1, '\\');
    }
    text
}

fn add_rule(directory: &Path, rule: &str) -> Result<(), String> {
    if rule.contains(['\n', '\r']) {
        return Err("git cannot ignore a name with a line break in it".to_owned());
    }
    let file = repository_root(directory)
        .ok_or(NO_REPOSITORY)?
        .join(".gitignore");
    if file.is_symlink() {
        return Err("The .gitignore file is a link, which git does not follow.".to_owned());
    }
    let before = match fs::read(&file) {
        Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
        Err(error) if error.kind() == ErrorKind::NotFound => String::new(),
        Err(error) => return Err(error.to_string()),
    };
    if before.lines().any(|line| line == rule) {
        return Ok(());
    }
    let end = if before.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let gap = if before.is_empty() || before.ends_with('\n') {
        ""
    } else {
        end
    };
    OpenOptions::new()
        .append(true)
        .create(true)
        .open(&file)
        .and_then(|mut file| file.write_all(format!("{gap}{rule}{end}").as_bytes()))
        .map_err(|error| error.to_string())
}
