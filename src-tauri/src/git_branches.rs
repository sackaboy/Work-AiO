//! Branches of a project and what the user may do with them. Everything runs
//! the user's own git, so its settings and hooks apply.

use std::{
    collections::BTreeMap,
    io::{Read, Write},
    path::Path,
    process::{Command, Output, Stdio},
    sync::{
        Arc, Mutex, PoisonError,
        mpsc::{Receiver, channel},
    },
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};

use crate::{
    git_changes::{ChangedFile, FileStatus, changed_files, git},
    git_host::{Account, Remote},
    git_worktree,
    spaces::{current_branch, repository_root},
};

const TIMEOUT: Duration = Duration::from_secs(180);
/// Before a commit or a push, hooks may run the tests of the project.
const HOOKS_TIMEOUT: Duration = Duration::from_secs(1800);

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Branch {
    pub name: String,
    /// Set when the branch is only on this remote, not on this computer yet.
    pub remote: Option<String>,
    /// Time of its last commit.
    pub updated: String,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub struct Branches {
    pub repository: bool,
    /// Nothing when a commit is checked out instead of a branch.
    pub current: Option<String>,
    pub default: Option<String>,
    /// Newest first.
    pub branches: Vec<Branch>,
    pub has_remote: bool,
    /// The current branch exists on the remote.
    pub published: bool,
    /// Commits to push and to pull.
    pub ahead: u32,
    pub behind: u32,
    /// A merge stopped at conflicts.
    pub merging: bool,
    /// A rebase stopped at conflicts, or where the user wanted it to.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub rebasing: bool,
    /// Files with uncommitted changes.
    pub changed: usize,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum GitAction {
    Fetch,
    Pull,
    Push,
    /// `remote` is set for a branch that is not on this computer yet.
    Switch {
        name: String,
        remote: Option<String>,
    },
    Create {
        name: String,
    },
    Merge {
        name: String,
        remote: Option<String>,
    },
    AbortMerge,
    /// Goes on with a rebase once its conflicts are resolved.
    ContinueRebase,
    AbortRebase,
    /// Commits the current content of the chosen files, and of no others.
    Commit {
        /// Every change when it is missing.
        paths: Option<Vec<String>>,
        summary: String,
        description: String,
    },
    /// Like `Commit` with every change but these.
    CommitAllBut {
        except: Vec<String>,
        summary: String,
        description: String,
    },
    /// Gets the branch of a pull request; one from a fork becomes `pr/<number>`.
    CheckoutPull {
        number: u64,
        branch: String,
        fork: bool,
    },
    /// Puts a file back as it is in the last commit.
    Discard {
        path: String,
        status: FileStatus,
    },
    /// A path that ends with a slash is a folder.
    IgnorePath {
        path: String,
    },
    IgnoreExtension {
        extension: String,
    },
}

pub fn read_branches(directory: &Path) -> Result<Branches, String> {
    let Some(root) = repository_root(directory) else {
        return Ok(Branches::default());
    };
    let remotes = remotes(&root)?;
    let mut branches: Vec<Branch> = Vec::new();
    let refs = text(git(&root).args([
        "for-each-ref",
        "--sort=-committerdate",
        "--format=%(refname)%00%(committerdate:iso-strict)",
        "refs/heads",
        "refs/remotes",
    ]))?;
    for line in refs.lines() {
        let Some((reference, updated)) = line.split_once('\0') else {
            continue;
        };
        let (name, remote) = if let Some(name) = reference.strip_prefix("refs/heads/") {
            (name, None)
        } else if let Some((remote, name)) = remotes.iter().find_map(|remote| {
            let name = reference
                .strip_prefix("refs/remotes/")?
                .strip_prefix(remote.as_str())?
                .strip_prefix('/')?;
            (name != "HEAD").then_some((remote, name))
        }) {
            (name, Some(remote.clone()))
        } else {
            continue;
        };
        branches.push(Branch {
            name: name.to_owned(),
            remote,
            updated: updated.to_owned(),
        });
    }
    let local: Vec<String> = branches
        .iter()
        .filter(|branch| branch.remote.is_none())
        .map(|branch| branch.name.clone())
        .collect();
    branches.retain(|branch| branch.remote.is_none() || !local.contains(&branch.name));

    // Also right before the first commit, when the branch has no commit to list.
    let on_branch = succeeds(git(&root).args(["symbolic-ref", "--quiet", "HEAD"]));
    let counts = text(git(&root).args([
        "rev-list",
        "--left-right",
        "--count",
        "@{upstream}...HEAD",
        "--",
    ]))
    .ok();
    let mut numbers = counts
        .iter()
        .flat_map(|counts| counts.split_whitespace())
        .map(|number| number.parse().unwrap_or(0));
    let (behind, ahead) = (numbers.next().unwrap_or(0), numbers.next().unwrap_or(0));
    Ok(Branches {
        repository: true,
        current: on_branch.then(|| current_branch(&root)).flatten(),
        default: default_branch(&root, &remotes, &branches),
        has_remote: !remotes.is_empty(),
        published: counts.is_some(),
        ahead,
        behind,
        merging: is_merging(&root),
        rebasing: is_rebasing(&root),
        changed: changed_files(&root)?.len(),
        branches,
    })
}

pub fn run_action(directory: &Path, action: &GitAction, account: Account) -> Result<(), String> {
    let root = repository_root(directory).ok_or("this folder is not a git repository")?;
    match action {
        GitAction::Fetch => run(online(&root, account).args(["fetch", "--all", "--prune"])),
        GitAction::Pull => {
            let mut command = online(&root, account);
            command.arg("pull");
            // Git refuses to choose by itself; merging is what GitHub Desktop does.
            let of_branch = current_branch(&root).map(|name| format!("branch.{name}.rebase"));
            let chosen = ["pull.rebase", "pull.ff"]
                .into_iter()
                .chain(of_branch.as_deref())
                .any(|key| succeeds(git(&root).args(["config", "--get", key])));
            if !chosen {
                command.arg("--no-rebase");
            }
            explain_conflicts(&root, run(&mut command))
        }
        GitAction::Push => {
            let published =
                succeeds(git(&root).args(["rev-parse", "--verify", "--quiet", "@{upstream}"]));
            let mut command = online(&root, account);
            command.arg("push");
            if !published {
                command.args(["--set-upstream", &main_remote(&root)?, "HEAD"]);
            }
            finish(output_with(&mut command, None, HOOKS_TIMEOUT)?)
        }
        GitAction::Switch { name, remote } => {
            check_name(&root, name)?;
            let mut command = git(&root);
            command.arg("switch");
            if let Some(remote) = remote {
                command.args([
                    "--create",
                    name,
                    "--track",
                    &remote_branch(&root, remote, name)?,
                ]);
            } else {
                command.arg(name);
            }
            run(&mut command)
        }
        GitAction::Create { name } => {
            check_name(&root, name)?;
            run(git(&root).args(["switch", "--create", name]))
        }
        GitAction::Merge { name, remote } => {
            check_name(&root, name)?;
            let source = match remote {
                Some(remote) => remote_branch(&root, remote, name)?,
                None => name.clone(),
            };
            explain_conflicts(&root, run(git(&root).args(["merge", "--no-edit", &source])))
        }
        GitAction::Commit {
            paths,
            summary,
            description,
        } => {
            let is_chosen = |path: &String| paths.as_ref().is_none_or(|paths| paths.contains(path));
            commit(&root, &is_chosen, summary, description)
        }
        GitAction::CommitAllBut {
            except,
            summary,
            description,
        } => commit(&root, &|path| !except.contains(path), summary, description),
        GitAction::AbortMerge => run(git(&root).args(["merge", "--abort"])),
        GitAction::ContinueRebase => {
            let mut files = changed_files(&root)?;
            files.retain(|file| file.staged && !file.path.ends_with('/'));
            check_conflicts(&root, &files)?;
            stage(&root, files.iter())?;
            let mut command = git(&root);
            // The message of the commit stays as it is.
            command
                .env("GIT_EDITOR", "true")
                .args(["rebase", "--continue"]);
            let result = output_with(&mut command, None, HOOKS_TIMEOUT).and_then(finish);
            explain_conflicts(&root, result)
        }
        GitAction::AbortRebase => run(git(&root).args(["rebase", "--abort"])),
        GitAction::CheckoutPull {
            number,
            branch,
            fork,
        } => {
            check_name(&root, branch)?;
            let remote = main_remote(&root)?;
            if !fork {
                // Named in full, as a clone may be set up to follow one branch only.
                let refs = format!("+refs/heads/{branch}:refs/remotes/{remote}/{branch}");
                run(online(&root, account).args(["fetch", &remote, &refs]))?;
                let source = remote_branch(&root, &remote, branch)?;
                let local = format!("refs/heads/{branch}");
                if succeeds(git(&root).args(["show-ref", "--verify", "--quiet", &local])) {
                    run(git(&root).args(["switch", branch]))?;
                    // Newer commits of the author; own commits on it are kept.
                    return run(git(&root).args(["merge", "--ff-only", &source]));
                }
                return run(git(&root).args(["switch", "--create", branch, "--track", &source]));
            }
            let source = Remote::of(&root)?.pull_reference(*number);
            let local = format!("pr/{number}");
            run(online(&root, account).args(["fetch", &remote, &source]))?;
            // An existing copy is moved forward only; own commits on it are kept.
            let reference = format!("refs/heads/{local}");
            if succeeds(git(&root).args(["show-ref", "--verify", "--quiet", &reference])) {
                run(git(&root).args(["switch", &local]))?;
                return run(git(&root).args(["merge", "--ff-only", "FETCH_HEAD"]));
            }
            run(git(&root).args(["switch", "--create", &local, "FETCH_HEAD"]))
        }
        GitAction::Discard { path, status } => {
            git_worktree::discard(&root, path, *status).map(drop)
        }
        GitAction::IgnorePath { path } => git_worktree::ignore_path(&root, path),
        GitAction::IgnoreExtension { extension } => {
            git_worktree::ignore_extension(&root, extension)
        }
    }
}

/// Like GitHub Desktop, commits whole files. What else is staged stays staged.
fn commit(
    root: &Path,
    is_chosen: &dyn Fn(&String) -> bool,
    summary: &str,
    description: &str,
) -> Result<(), String> {
    if summary.trim().is_empty() {
        return Err("a summary is required".to_owned());
    }
    let merging = is_merging(root);
    // Read again: the list on screen may be some seconds old.
    let files: Vec<ChangedFile> = changed_files(root)?
        .into_iter()
        // A path that ends with a slash is a repository of its own.
        .filter(|file| !file.path.ends_with('/'))
        .filter(|file| {
            if merging {
                // Git begins a merge only when nothing is staged, so this is what it brought.
                file.staged
            } else {
                is_chosen(&file.path)
            }
        })
        .collect();
    if files.is_empty() && !merging {
        return Err("the chosen files have no changes any more".to_owned());
    }
    let has_conflict = files
        .iter()
        .any(|file| file.status == FileStatus::Conflicted);
    if has_conflict && is_rebasing(root) {
        return Err("A rebase is not finished: continue or abort it.".to_owned());
    }
    check_conflicts(root, &files)?;

    let mut command = git(root);
    command.args(["commit", "--message", summary]);
    if !description.trim().is_empty() {
        command.args(["--message", description]);
    }
    if merging {
        // Git takes a merge only as a whole.
        stage(root, files.iter())?;
        return finish(output_with(&mut command, None, HOOKS_TIMEOUT)?);
    }
    if files.iter().any(only_changes_case) {
        // Both names are one file on disk, so git cannot commit it on its own.
        let others: Vec<String> = changed_files(root)?
            .into_iter()
            .filter(|file| file.staged && !files.contains(file))
            .map(|file| file.path)
            .collect();
        if !others.is_empty() {
            return Err(format!(
                "A rename that only changes case goes with everything that is staged. Choose these too: {}",
                others.join(", ")
            ));
        }
        stage(root, files.iter())?;
        return finish(output_with(&mut command, None, HOOKS_TIMEOUT)?);
    }
    // Git must know a new file before it can be named in a commit.
    let is_new = |file: &&ChangedFile| file.status == FileStatus::Untracked;
    stage(root, files.iter().filter(is_new))?;
    command.args(["--only", "--pathspec-from-file=-", "--pathspec-file-nul"]);
    finish(output_with(
        &mut command,
        Some(path_list(files.iter())),
        HOOKS_TIMEOUT,
    )?)
}

fn only_changes_case(file: &ChangedFile) -> bool {
    let old = file.old_path.as_ref();
    old.is_some_and(|old| old.to_lowercase() == file.path.to_lowercase())
}

/// Stages files as they are on disk.
fn stage<'a>(root: &Path, files: impl Iterator<Item = &'a ChangedFile>) -> Result<(), String> {
    let paths = path_list(files);
    if paths.is_empty() {
        return Ok(());
    }
    let mut command = git(root);
    command.args([
        "add",
        "--all",
        "--pathspec-from-file=-",
        "--pathspec-file-nul",
    ]);
    finish(output_with(&mut command, Some(paths), TIMEOUT)?)
}

/// Fails while a conflict is left that the user has not settled.
fn check_conflicts(root: &Path, files: &[ChangedFile]) -> Result<(), String> {
    let unresolved: Vec<&str> = files
        .iter()
        .filter(|file| file.status == FileStatus::Conflicted && has_markers(&root.join(&file.path)))
        .map(|file| file.path.as_str())
        .collect();
    if !unresolved.is_empty() {
        return Err(format!(
            "Still has conflict markers: {}",
            unresolved.join(", ")
        ));
    }
    let undecided = undecided(root)?;
    if !undecided.is_empty() {
        return Err(format!(
            "Git cannot join both sides of: {}. Choose what to keep, then run “git add” or “git rm” for it in a terminal.",
            undecided.join(", ")
        ));
    }
    Ok(())
}

/// Marked as literal one by one. A setting for all of git would reach the hooks.
fn path_list<'a>(files: impl Iterator<Item = &'a ChangedFile>) -> String {
    files
        .flat_map(|file| {
            let old = file.old_path.iter().filter(|_| !only_changes_case(file));
            old.chain([&file.path])
        })
        .map(|path| format!(":(top,literal){path}\0"))
        .collect()
}

/// Files with a conflict that shows no markers, as one side deleted the file or it is
/// not text. One that is gone from the disk was decided on.
fn undecided(root: &Path) -> Result<Vec<String>, String> {
    let entries = text(git(root).args(["ls-files", "--unmerged", "-z"]))?;
    let mut sides: BTreeMap<&str, usize> = BTreeMap::new();
    for entry in entries.split('\0') {
        // `100644 <hash> 2<tab>path`, where 1 is what both sides began with.
        if let Some((about, path)) = entry.split_once('\t') {
            *sides.entry(path).or_default() += usize::from(!about.ends_with(" 1"));
        }
    }
    Ok(sides
        .into_iter()
        .filter(|(path, sides)| {
            let file = root.join(path);
            file.symlink_metadata().is_ok()
                && (*sides < 2 || std::fs::read(file).is_ok_and(|bytes| bytes.contains(&0)))
        })
        .map(|(path, _)| path.to_owned())
        .collect())
}

fn has_markers(file: &Path) -> bool {
    std::fs::read(file).is_ok_and(|bytes| {
        bytes
            .split(|byte| *byte == b'\n')
            .any(|line| line.starts_with(b"<<<<<<< ") || line.starts_with(b">>>>>>> "))
    })
}

pub(crate) fn remotes(root: &Path) -> Result<Vec<String>, String> {
    Ok(text(git(root).arg("remote"))?
        .lines()
        .map(str::to_owned)
        .collect())
}

pub(crate) fn main_remote(root: &Path) -> Result<String, String> {
    let remotes = remotes(root)?;
    remotes
        .iter()
        .find(|remote| *remote == "origin")
        .or_else(|| remotes.first())
        .cloned()
        .ok_or_else(|| "this repository has no remote".to_owned())
}

fn default_branch(root: &Path, remotes: &[String], branches: &[Branch]) -> Option<String> {
    remotes
        .iter()
        .find_map(|remote| {
            let head = format!("refs/remotes/{remote}/HEAD");
            let target = text(git(root).args(["symbolic-ref", "--quiet", &head])).ok()?;
            let prefix = format!("refs/remotes/{remote}/");
            target.trim().strip_prefix(&prefix).map(str::to_owned)
        })
        .or_else(|| {
            ["main", "master"]
                .iter()
                .find(|name| branches.iter().any(|branch| branch.name == **name))
                .map(|name| (*name).to_owned())
        })
}

pub(crate) fn is_merging(root: &Path) -> bool {
    succeeds(git(root).args(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]))
}

fn is_rebasing(root: &Path) -> bool {
    ["rebase-merge", "rebase-apply"].iter().any(|folder| {
        text(git(root).args(["rev-parse", "--git-path", folder]))
            .is_ok_and(|path| root.join(path.trim()).is_dir())
    })
}

/// Also keeps a name that starts with `-` from being read as an option.
fn check_name(root: &Path, name: &str) -> Result<(), String> {
    if succeeds(git(root).args(["check-ref-format", "--branch", name])) && !name.contains("@{") {
        Ok(())
    } else {
        Err(format!("“{name}” is not a valid branch name"))
    }
}

fn remote_branch(root: &Path, remote: &str, name: &str) -> Result<String, String> {
    if remotes(root)?.iter().any(|known| known == remote) {
        Ok(format!("{remote}/{name}"))
    } else {
        Err(format!("there is no remote “{remote}”"))
    }
}

fn explain_conflicts(root: &Path, result: Result<(), String>) -> Result<(), String> {
    result.map_err(|error| {
        let files: Vec<String> = changed_files(root)
            .unwrap_or_default()
            .into_iter()
            .filter(|file| file.status == FileStatus::Conflicted)
            .map(|file| file.path)
            .collect();
        if files.is_empty() {
            error
        } else {
            let next = if is_rebasing(root) {
                "continue the rebase, or abort it"
            } else {
                "commit, or abort the merge"
            };
            format!(
                "Both sides changed: {}. Resolve them and {next}.",
                files.join(", ")
            )
        }
    })
}

/// Git that may sign in to the server, but never waits for typed input.
fn online(root: &Path, account: Account) -> Command {
    let mut command = git(root);
    if let Ok(remote) = Remote::of(root)
        && let Some(setting) = account.credential_setting(&remote)
    {
        // Asked only after the helpers that git is already set up with.
        command.args(["-c", &setting]);
    }
    command
}

pub(crate) fn succeeds(command: &mut Command) -> bool {
    output_of(command).is_ok_and(|output| output.status.success())
}

pub(crate) fn text(command: &mut Command) -> Result<String, String> {
    let output = output_of(command)?;
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    finish(output).map(|()| text)
}

pub(crate) fn finish(output: Output) -> Result<(), String> {
    if output.status.success() {
        Ok(())
    } else {
        Err(failure(&output))
    }
}

fn run(command: &mut Command) -> Result<(), String> {
    text(command).map(|_| ())
}

/// What git says about a failure: on stderr, but for a merge on stdout.
fn failure(output: &Output) -> String {
    [&output.stderr, &output.stdout]
        .iter()
        .map(|bytes| String::from_utf8_lossy(bytes).trim().to_owned())
        .find(|message| !message.is_empty())
        .unwrap_or_else(|| "git failed".to_owned())
}

/// Runs a command to its end, or stops it after `TIMEOUT`.
pub(crate) fn output_of(command: &mut Command) -> Result<Output, String> {
    output_with(command, None, TIMEOUT)
}

/// Like `output_of`, with something to read for the program.
pub(crate) fn output_with(
    command: &mut Command,
    input: Option<String>,
    timeout: Duration,
) -> Result<Output, String> {
    if input.is_some() {
        command.stdin(Stdio::piped());
    }
    let mut child = command
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("SSH_ASKPASS_REQUIRE", "never")
        .env("GIT_EDITOR", "true")
        .env("GIT_MERGE_AUTOEDIT", "no")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| error.to_string())?;
    if let (Some(input), Some(mut stdin)) = (input, child.stdin.take()) {
        // Aside, because the program may print before it has read everything.
        std::thread::spawn(move || {
            let _ = stdin.write_all(input.as_bytes());
        });
    }
    // Read while it runs: a full pipe would stop it.
    let stdout = child.stdout.take().map(Reader::start);
    let stderr = child.stderr.take().map(Reader::start);
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|error| error.to_string())? {
            break status;
        }
        if started.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            return Err("git did not finish in time".to_owned());
        }
        std::thread::sleep(Duration::from_millis(5));
    };
    Ok(Output {
        status,
        stdout: stdout.map(Reader::finish).unwrap_or_default(),
        stderr: stderr.map(Reader::finish).unwrap_or_default(),
    })
}

/// Collects what a program prints.
pub(crate) struct Reader {
    bytes: Arc<Mutex<Vec<u8>>>,
    ended: Receiver<()>,
}

impl Reader {
    pub(crate) fn start(stream: impl Read + Send + 'static) -> Self {
        Self::limited(stream, usize::MAX)
    }

    /// Keeps only the start of what is printed, but reads all of it.
    pub(crate) fn limited(stream: impl Read + Send + 'static, limit: usize) -> Self {
        Self::collect(stream, move |kept, next| {
            let room = limit.saturating_sub(kept.len());
            kept.extend_from_slice(&next[..next.len().min(room)]);
        })
    }

    /// Keeps only the end of what is printed.
    pub(crate) fn last(stream: impl Read + Send + 'static, limit: usize) -> Self {
        Self::collect(stream, move |kept, next| {
            kept.extend_from_slice(next);
            kept.drain(..kept.len().saturating_sub(limit));
        })
    }

    fn collect(
        mut stream: impl Read + Send + 'static,
        keep: impl Fn(&mut Vec<u8>, &[u8]) + Send + 'static,
    ) -> Self {
        let bytes = Arc::new(Mutex::new(Vec::new()));
        let (end, ended) = channel();
        let target = bytes.clone();
        std::thread::spawn(move || {
            let mut buffer = [0; 16 * 1024];
            while let Ok(count @ 1..) = stream.read(&mut buffer) {
                let mut target = target.lock().unwrap_or_else(PoisonError::into_inner);
                keep(&mut target, &buffer[..count]);
            }
            let _ = end.send(());
        });
        Self { bytes, ended }
    }

    /// Call once the program has ended. Something that a git hook left running
    /// may still hold the pipe, so this does not wait for its end for long.
    pub(crate) fn finish(self) -> Vec<u8> {
        let _ = self.ended.recv_timeout(Duration::from_secs(1));
        std::mem::take(&mut *self.bytes.lock().unwrap_or_else(PoisonError::into_inner))
    }
}
