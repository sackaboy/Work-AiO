//! Commits of the current branch and what they changed, read with git. Nothing
//! here writes to the repository.

use std::path::Path;

use serde::Serialize;

use crate::{
    git_changes::{
        FileDiff, FileStatus, MAX_FILES, checked_output, commit_exists, commit_or_empty,
        diff_command, git, limited_diff,
    },
    spaces::repository_root,
};

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Commit {
    pub id: String,
    pub short: String,
    pub author: String,
    pub date: String,
    /// First line of the message.
    pub subject: String,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub struct CommitLog {
    /// Newest first.
    pub commits: Vec<Commit>,
    /// There are older ones.
    pub more: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct CommitFile {
    /// Relative to the top folder of the repository.
    pub path: String,
    /// Where a renamed file was before.
    pub old_path: Option<String>,
    pub status: FileStatus,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct CommitDetails {
    pub message: String,
    pub files: Vec<CommitFile>,
    /// Can be more than `files` holds.
    pub total: usize,
}

/// The last `limit` commits of what is checked out.
pub fn read_commits(directory: &Path, limit: u32) -> Result<CommitLog, String> {
    let Some(root) = repository_root(directory) else {
        return Ok(CommitLog::default());
    };
    if !commit_exists(&root, "HEAD")? {
        return Ok(CommitLog::default());
    }
    // One more than asked for tells whether there are older ones.
    let count = format!("--max-count={}", limit.saturating_add(1));
    let output = log(
        &root,
        &[&count, "--format=%H%x00%h%x00%an%x00%cI%x00%s", "HEAD"],
    )?;
    let mut commits: Vec<Commit> = output.lines().filter_map(parse_commit).collect();
    let more = commits.len() > limit as usize;
    commits.truncate(limit as usize);
    Ok(CommitLog { commits, more })
}

pub fn read_commit(directory: &Path, id: &str) -> Result<CommitDetails, String> {
    let root = checked_root(directory, id)?;
    let message = log(&root, &["--max-count=1", "--format=%B", id])?;
    let mut files = commit_files(&root, id)?;
    let total = files.len();
    files.truncate(MAX_FILES);
    Ok(CommitDetails {
        message: message.trim_end().to_owned(),
        files,
        total,
    })
}

/// What a commit changed in one of its files.
pub fn read_commit_diff(directory: &Path, id: &str, path: &str) -> Result<FileDiff, String> {
    let root = checked_root(directory, id)?;
    let Some(file) = commit_files(&root, id)?
        .into_iter()
        .find(|file| file.path == path)
    else {
        return Ok(FileDiff::default());
    };
    let mut command = diff_command(&root);
    command.args(["-M", &parent(&root, id)?, id, "--"]);
    command.args(&file.old_path).arg(path);
    limited_diff(command)
}

/// Only a full id is taken: a name could be an option for git.
fn checked_root(directory: &Path, id: &str) -> Result<std::path::PathBuf, String> {
    let root = repository_root(directory).ok_or("this folder is not a git repository")?;
    let is_id = matches!(id.len(), 40 | 64) && id.bytes().all(|byte| byte.is_ascii_hexdigit());
    if !is_id || !commit_exists(&root, id)? {
        return Err("this commit does not exist".to_owned());
    }
    Ok(root)
}

/// The first parent, so that a merge shows what it brought into its branch.
fn parent(root: &Path, id: &str) -> Result<String, String> {
    commit_or_empty(root, &format!("{id}^1"))
}

fn log(root: &Path, arguments: &[&str]) -> Result<String, String> {
    let mut command = git(root);
    command
        .args(["log", "--no-show-signature", "--no-color"])
        .arg("--encoding=UTF-8")
        .args(arguments)
        .arg("--");
    Ok(String::from_utf8_lossy(&checked_output(command)?).into_owned())
}

fn parse_commit(line: &str) -> Option<Commit> {
    let mut fields = line.splitn(5, '\0').map(str::to_owned);
    Some(Commit {
        id: fields.next()?,
        short: fields.next()?,
        author: fields.next()?,
        date: fields.next()?,
        subject: fields.next()?,
    })
}

fn commit_files(root: &Path, id: &str) -> Result<Vec<CommitFile>, String> {
    let mut command = diff_command(root);
    command.args(["-M", "--name-status", "-z", &parent(root, id)?, id, "--"]);
    let output = checked_output(command)?;
    let output = String::from_utf8_lossy(&output);
    // Entries end with NUL: the status, then one path, or two for a rename.
    let mut entries = output.split('\0').map(str::to_owned);
    let mut files = Vec::new();
    while let Some(letter) = entries.next().and_then(|entry| entry.chars().next()) {
        let status = match letter {
            'A' => FileStatus::Added,
            'D' => FileStatus::Deleted,
            'R' => FileStatus::Renamed,
            _ => FileStatus::Modified,
        };
        let old_path = (letter == 'R').then(|| entries.next()).flatten();
        let Some(path) = entries.next() else { break };
        files.push(CommitFile {
            path,
            old_path,
            status,
        });
    }
    Ok(files)
}
