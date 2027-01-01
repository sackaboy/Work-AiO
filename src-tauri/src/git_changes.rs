//! Uncommitted changes of a project, read with git. Nothing here writes to the
//! repository: git is even told not to refresh its index.

use std::{
    fs,
    io::Read,
    path::Path,
    process::{Command, Stdio},
};

use serde::{Deserialize, Serialize};

use crate::{
    files,
    spaces::{current_branch, repository_root},
    tools::search_path,
};

/// More would only slow the window down; the list says how many there are.
pub(crate) const MAX_FILES: usize = 500;
const MAX_LINES: usize = 3000;
const MAX_LINE_LENGTH: usize = 2000;
const MAX_DIFF_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FileStatus {
    Modified,
    Added,
    Deleted,
    Renamed,
    Untracked,
    Conflicted,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct ChangedFile {
    /// Relative to the top folder of the repository.
    pub path: String,
    /// Where a renamed file was before.
    pub old_path: Option<String>,
    pub status: FileStatus,
    pub staged: bool,
    pub unstaged: bool,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub struct Changes {
    /// `false` when the project is not in a git repository.
    pub repository: bool,
    /// The top folder of the repository.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root: Option<String>,
    pub branch: Option<String>,
    pub files: Vec<ChangedFile>,
    /// Can be more than `files` holds.
    pub total: usize,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LineKind {
    /// Start of a changed part; the text is what git shows as its context.
    Hunk,
    Context,
    Added,
    Removed,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct DiffLine {
    pub kind: LineKind,
    /// Line number in the new file, or in the old one for a removed line.
    pub number: Option<u32>,
    pub text: String,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub struct FileDiff {
    pub binary: bool,
    pub truncated: bool,
    pub lines: Vec<DiffLine>,
}

/// `None` where there is no such file.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct FileVersions {
    pub before: Option<String>,
    pub after: Option<String>,
}

pub fn read_changes(directory: &Path) -> Result<Changes, String> {
    let Some(root) = repository_root(directory) else {
        return Ok(Changes::default());
    };
    let mut files = changed_files(&root)?;
    let total = files.len();
    files.truncate(MAX_FILES);
    Ok(Changes {
        repository: true,
        root: root.to_str().map(str::to_owned),
        branch: current_branch(&root),
        files,
        total,
    })
}

/// Difference between the last commit and the file on disk, staged or not. Only
/// for a file that is in the list of changes, so no other file can be read.
pub fn read_diff(directory: &Path, path: &str, status: FileStatus) -> Result<FileDiff, String> {
    let root = repository_root(directory).ok_or("this folder is not a git repository")?;
    let Some(file) = changed_files(&root)?
        .into_iter()
        .find(|file| file.path == path && file.status == status)
    else {
        return Ok(FileDiff::default());
    };
    let mut command = diff_command(&root);
    if file.status == FileStatus::Untracked {
        // A folder is listed only when it is a repository of its own.
        if path.ends_with('/') {
            return Ok(FileDiff::default());
        }
        command.args(["--no-index", "--", "/dev/null", path]);
    } else {
        command.args(["-M", &commit_or_empty(&root, "HEAD")?, "--"]);
        command.args(&file.old_path).arg(path);
    }
    limited_diff(command)
}

/// The whole file in the last commit, where it may have had the name `old_path`, and on disk.
pub fn read_versions(
    directory: &Path,
    path: &str,
    old_path: Option<&str>,
) -> Result<FileVersions, String> {
    let root = repository_root(directory).ok_or("this folder is not a git repository")?;
    let after = match root.join(path).symlink_metadata() {
        Err(_) => None,
        // Like git, which keeps where a link leads and not what is there.
        Ok(found) if found.is_symlink() => {
            let link = files::locate_entry(directory, path)?;
            let target = fs::read_link(link).map_err(|error| error.to_string())?;
            Some(target.to_string_lossy().into_owned())
        }
        Ok(_) => Some(files::read_file(directory, path)?.text),
    };
    let mut before = committed_text(&root, "HEAD", old_path.unwrap_or(path))?;
    // Once a rename is committed, only the new name is there.
    if before.is_none() && old_path.is_some() {
        before = committed_text(&root, "HEAD", path)?;
    }
    Ok(FileVersions { before, after })
}

/// The whole file in a commit or tree; `None` when it is not in there.
pub(crate) fn committed_text(
    root: &Path,
    commit: &str,
    path: &str,
) -> Result<Option<String>, String> {
    let found = git(root)
        .args(["rev-parse", "--verify", "--quiet"])
        .arg(format!("{commit}:{path}"))
        .output()
        .map_err(|error| error.to_string())?;
    if !found.status.success() {
        return Ok(None);
    }
    let mut command = git(root);
    command
        .args(["cat-file", "blob"])
        .arg(String::from_utf8_lossy(&found.stdout).trim());
    let (bytes, _) = limited_output(command)?;
    if bytes.len() as u64 > files::MAX_BYTES {
        return Err("the committed file is too large to show here".to_owned());
    }
    files::text_of(bytes).map(Some)
}

pub(crate) fn diff_command(root: &Path) -> Command {
    let mut command = git(root);
    command.args([
        // Only here: git hands this on to the hooks of other commands.
        "--literal-pathspecs",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--submodule=short",
    ]);
    command
}

pub(crate) fn limited_diff(command: Command) -> Result<FileDiff, String> {
    let (output, cut) = limited_output(command)?;
    let mut diff = parse_diff(&String::from_utf8_lossy(&output));
    diff.truncated |= cut;
    Ok(diff)
}

pub(crate) fn commit_exists(root: &Path, name: &str) -> Result<bool, String> {
    let output = git(root)
        .args(["rev-parse", "--verify", "--quiet"])
        .arg(format!("{name}^{{commit}}"))
        .output()
        .map_err(|error| error.to_string())?;
    Ok(output.status.success())
}

/// The commit, or git's empty tree when there is none, such as before the first one.
pub(crate) fn commit_or_empty(root: &Path, name: &str) -> Result<String, String> {
    if commit_exists(root, name)? {
        return Ok(name.to_owned());
    }
    let mut empty_tree = git(root);
    empty_tree.args(["hash-object", "-t", "tree", "/dev/null"]);
    Ok(String::from_utf8_lossy(&checked_output(empty_tree)?)
        .trim()
        .to_owned())
}

pub(crate) fn git(root: &Path) -> Command {
    let mut command = Command::new("git");
    command
        .arg("--no-optional-locks")
        // Would start a program that the repository chooses.
        .args(["-c", "core.fsmonitor=false"])
        .current_dir(root)
        // English messages, and UTF-8 for the hooks that git may run.
        .env("LC_ALL", "en_US.UTF-8")
        .stdin(Stdio::null());
    command.env("PATH", search_path());
    command
}

pub(crate) fn checked_output(mut command: Command) -> Result<Vec<u8>, String> {
    let output = command.output().map_err(|error| error.to_string())?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(git_error(&output.stderr))
    }
}

pub(crate) fn git_error(stderr: &[u8]) -> String {
    match String::from_utf8_lossy(stderr).trim() {
        "" => "git failed".to_owned(),
        message => message.to_owned(),
    }
}

/// Reads at most `MAX_DIFF_BYTES`; the flag tells whether there was more.
fn limited_output(mut command: Command) -> Result<(Vec<u8>, bool), String> {
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| error.to_string())?;
    let mut output = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        stdout
            .take(MAX_DIFF_BYTES + 1)
            .read_to_end(&mut output)
            .map_err(|error| error.to_string())?;
    }
    // Reading stopped, so git ends by itself if it had more to say.
    let result = child
        .wait_with_output()
        .map_err(|error| error.to_string())?;
    if output.len() as u64 > MAX_DIFF_BYTES {
        return Ok((output, true));
    }
    // With --no-index, 1 means that the files differ.
    match result.status.code() {
        Some(0 | 1) => Ok((output, false)),
        _ => Err(git_error(&result.stderr)),
    }
}

pub(crate) fn changed_files(root: &Path) -> Result<Vec<ChangedFile>, String> {
    let mut command = git(root);
    command.args([
        "status",
        "--porcelain=v2",
        "-z",
        "--untracked-files=all",
        "--renames",
    ]);
    Ok(parse_status(&String::from_utf8_lossy(&checked_output(
        command,
    )?)))
}

/// Entries end with NUL, so names keep their spaces and accents.
fn parse_status(output: &str) -> Vec<ChangedFile> {
    let mut files = Vec::new();
    let mut entries = output.split('\0');
    while let Some(entry) = entries.next() {
        // Fields before the path: 8 for a change, 9 for a rename, 10 for a conflict.
        let (skipped, conflicted) = match entry.split(' ').next() {
            Some("1") => (8, false),
            Some("2") => (9, false),
            Some("u") => (10, true),
            Some("?") => (1, false),
            _ => continue,
        };
        let fields: Vec<&str> = entry.splitn(skipped + 1, ' ').collect();
        let Some(path) = fields.get(skipped) else {
            continue;
        };
        let mut file = ChangedFile {
            path: (*path).to_owned(),
            old_path: None,
            status: FileStatus::Untracked,
            staged: false,
            unstaged: true,
        };
        if skipped > 1 {
            let (index, worktree) = fields[1].split_at(1);
            file.staged = index != ".";
            file.unstaged = worktree != ".";
            file.status = match (index, worktree) {
                _ if conflicted => FileStatus::Conflicted,
                ("D", _) | (_, "D") => FileStatus::Deleted,
                ("R", _) | (_, "R") => FileStatus::Renamed,
                ("A" | "C", _) | (_, "A" | "C") => FileStatus::Added,
                _ => FileStatus::Modified,
            };
        }
        if skipped == 9 {
            // The old name is an entry of its own.
            file.old_path = entries.next().map(str::to_owned);
        }
        files.push(file);
    }
    files
}

fn parse_diff(output: &str) -> FileDiff {
    let mut diff = FileDiff::default();
    // Next line numbers in the old and new file; `None` outside of a changed part.
    let mut numbers: Option<(u32, u32)> = None;
    for line in output.split('\n') {
        if diff.lines.len() == MAX_LINES {
            diff.truncated = true;
            break;
        }
        if let Some((start, context)) = line
            .strip_prefix("@@ ")
            .and_then(|rest| rest.split_once(" @@"))
        {
            numbers = hunk_start(start);
            diff.lines.push(DiffLine {
                kind: LineKind::Hunk,
                number: None,
                text: context.trim().to_owned(),
            });
            continue;
        }
        let Some((old, new)) = numbers.as_mut() else {
            diff.binary |= line.starts_with("Binary files ");
            continue;
        };
        let (kind, number) = match line.as_bytes().first() {
            Some(b' ') => (LineKind::Context, *new),
            Some(b'+') => (LineKind::Added, *new),
            Some(b'-') => (LineKind::Removed, *old),
            // "\ No newline at end of file"
            Some(b'\\') => continue,
            _ => {
                numbers = None;
                continue;
            }
        };
        *old += u32::from(kind != LineKind::Added);
        *new += u32::from(kind != LineKind::Removed);
        diff.lines.push(DiffLine {
            kind,
            number: Some(number),
            text: line[1..]
                .trim_end_matches('\r')
                .chars()
                .take(MAX_LINE_LENGTH)
                .collect(),
        });
    }
    diff
}

/// Reads `-12,3 +14,5` as `(12, 14)`.
fn hunk_start(text: &str) -> Option<(u32, u32)> {
    let mut starts = text
        .split(' ')
        .filter_map(|part| part[1..].split(',').next()?.parse().ok());
    Some((starts.next()?, starts.next()?))
}
