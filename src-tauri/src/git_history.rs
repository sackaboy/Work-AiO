//! Commits of the current branch and what they changed, read with git. Nothing
//! here writes to the repository.

use std::{collections::HashSet, path::Path};

use serde::Serialize;

use crate::{
    git_branches::remotes,
    git_changes::{
        FileDiff, FileStatus, FileVersions, MAX_FILES, checked_output, commit_exists,
        commit_or_empty, committed_text, diff_command, git, limited_diff,
    },
    git_host::Remote,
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
    /// Address of the author's picture.
    pub avatar: Option<String>,
    /// From `Co-Authored-By` in the message, without the author.
    pub co_authors: Vec<Person>,
    pub tags: Vec<String>,
    /// No remote has it, as far as the last fetch or push tells.
    pub unpushed: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Person {
    pub name: String,
    pub avatar: Option<String>,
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

const LOG_FORMAT: &str = "--format=%H%x00%h%x00%an%x00%ae%x00%cI%x00%D%x00\
    %(trailers:key=Co-Authored-By,valueonly,unfold,separator=%x01)%x00%s";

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
        &[
            &count,
            "--decorate=short",
            "--decorate-refs=refs/tags/",
            LOG_FORMAT,
            "HEAD",
        ],
    )?;
    let unpushed = unpushed(&root, &count)?;
    let remote = Remote::of(&root).ok();
    let mut commits: Vec<Commit> = output
        .lines()
        .filter_map(|line| parse_commit(line, remote.as_ref(), &unpushed))
        .collect();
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

/// One of the files of a commit, whole: before the commit and after it.
pub fn read_commit_versions(
    directory: &Path,
    id: &str,
    path: &str,
) -> Result<FileVersions, String> {
    let root = checked_root(directory, id)?;
    let file = commit_files(&root, id)?
        .into_iter()
        .find(|file| file.path == path)
        .ok_or("this file is not in the commit")?;
    let old_path = file.old_path.as_deref().unwrap_or(path);
    Ok(FileVersions {
        before: committed_text(&root, &parent(&root, id)?, old_path)?,
        after: committed_text(&root, id, path)?,
    })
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

/// Ids of the newest commits that are only on this computer. None without a
/// remote, as there is nowhere to push to.
fn unpushed(root: &Path, count: &str) -> Result<HashSet<String>, String> {
    if remotes(root)?.is_empty() {
        return Ok(HashSet::new());
    }
    let output = log(root, &[count, "--format=%H", "HEAD", "--not", "--remotes"])?;
    Ok(output.lines().map(str::to_owned).collect())
}

fn parse_commit(line: &str, remote: Option<&Remote>, unpushed: &HashSet<String>) -> Option<Commit> {
    let mut fields = line.splitn(8, '\0');
    let mut next = || fields.next();
    let id = next()?.to_owned();
    let short = next()?.to_owned();
    let author = next()?.to_owned();
    let email = next()?;
    let date = next()?.to_owned();
    // Names of tags have no spaces, but can have commas.
    let tags = next()?
        .split(", ")
        .filter_map(|name| name.strip_prefix("tag: "))
        .map(str::to_owned)
        .collect();
    let co_authors = next()?;
    let subject = next()?.to_owned();
    let avatar = |email: &str| remote?.avatar_url(email);
    // A squashed pull request can name the same person many times.
    let mut seen = HashSet::from([email.to_lowercase()]);
    let co_authors = co_authors
        .split('\u{1}')
        .map(split_address)
        .filter(|(name, email)| {
            let key = if email.is_empty() { name } else { email };
            !name.is_empty() && seen.insert(key.to_lowercase())
        })
        .map(|(name, email)| Person {
            name: name.to_owned(),
            avatar: avatar(email),
        })
        .collect();
    Some(Commit {
        unpushed: unpushed.contains(&id),
        id,
        short,
        author,
        date,
        subject,
        avatar: avatar(email),
        co_authors,
        tags,
    })
}

/// Splits `Name <email>`; either can be missing.
fn split_address(text: &str) -> (&str, &str) {
    let (name, email) = text.split_once('<').unwrap_or((text, ""));
    let email = email.trim().trim_end_matches('>');
    let name = name.trim();
    (if name.is_empty() { email } else { name }, email)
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
