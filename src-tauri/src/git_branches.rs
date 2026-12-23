//! Branches of a project and what the user may do with them. Everything runs
//! the user's own git, so its settings and hooks apply.

use std::{
    io::Read,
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
    git_changes::{FileStatus, changed_files, git},
    git_host::{Account, Remote},
    spaces::{current_branch, repository_root},
};

const TIMEOUT: Duration = Duration::from_secs(180);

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
    /// Gets the branch of a pull request; one from a fork becomes `pr/<number>`.
    CheckoutPull {
        number: u64,
        branch: String,
        fork: bool,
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
            let chosen = ["pull.rebase", "pull.ff"]
                .iter()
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
            run(&mut command)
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
        GitAction::AbortMerge => run(git(&root).args(["merge", "--abort"])),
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
            if succeeds(git(&root).args(["switch", &local])) {
                return run(git(&root).args(["merge", "--ff-only", "FETCH_HEAD"]));
            }
            run(git(&root).args(["switch", "--create", &local, "FETCH_HEAD"]))
        }
    }
}

fn remotes(root: &Path) -> Result<Vec<String>, String> {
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

fn is_merging(root: &Path) -> bool {
    succeeds(git(root).args(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]))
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
            format!(
                "Both sides changed: {}. Resolve them and commit, or abort the merge.",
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

fn succeeds(command: &mut Command) -> bool {
    output_of(command).is_ok_and(|output| output.status.success())
}

fn text(command: &mut Command) -> Result<String, String> {
    let output = output_of(command)?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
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
    let mut child = command
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("SSH_ASKPASS_REQUIRE", "never")
        .env("GIT_EDITOR", "true")
        .env("GIT_MERGE_AUTOEDIT", "no")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| error.to_string())?;
    // Read while it runs: a full pipe would stop it.
    let stdout = child.stdout.take().map(Reader::start);
    let stderr = child.stderr.take().map(Reader::start);
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|error| error.to_string())? {
            break status;
        }
        if started.elapsed() > TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            return Err("the server did not answer in time".to_owned());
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
struct Reader {
    bytes: Arc<Mutex<Vec<u8>>>,
    ended: Receiver<()>,
}

impl Reader {
    fn start(mut stream: impl Read + Send + 'static) -> Self {
        let bytes = Arc::new(Mutex::new(Vec::new()));
        let (end, ended) = channel();
        let target = bytes.clone();
        std::thread::spawn(move || {
            let mut buffer = [0; 16 * 1024];
            while let Ok(count @ 1..) = stream.read(&mut buffer) {
                let mut target = target.lock().unwrap_or_else(PoisonError::into_inner);
                target.extend_from_slice(&buffer[..count]);
            }
            let _ = end.send(());
        });
        Self { bytes, ended }
    }

    /// Call once the program has ended. Something that a git hook left running
    /// may still hold the pipe, so this does not wait for its end for long.
    fn finish(self) -> Vec<u8> {
        let _ = self.ended.recv_timeout(Duration::from_secs(1));
        std::mem::take(&mut *self.bytes.lock().unwrap_or_else(PoisonError::into_inner))
    }
}
