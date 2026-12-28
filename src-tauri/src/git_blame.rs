//! Who wrote each line of a file, read with git. Nothing here writes to the repository.

use std::{collections::HashMap, path::Path, time::Duration};

use serde::Serialize;

use crate::{
    files::place_of,
    git_branches::output_with,
    git_changes::{git, git_error},
    spaces::repository_root,
};

/// The history of a file can be long, but nobody waits for its authors forever.
const TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct BlameCommit {
    pub id: String,
    pub author: String,
    /// Seconds since 1970.
    pub time: i64,
    /// First line of the message.
    pub subject: String,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub struct Blame {
    pub commits: Vec<BlameCommit>,
    /// From the first line on: how many lines come from a commit, by its place in `commits`.
    /// Without one they are not committed yet.
    pub runs: Vec<(usize, Option<usize>)>,
}

/// Nothing for a file that git does not know. `text` is the file as it is on screen, which can
/// have edits that are not saved.
pub fn read_blame(directory: &Path, path: &str, text: String) -> Result<Option<Blame>, String> {
    if repository_root(directory).is_none() {
        return Ok(None);
    }
    let (root, file) = place_of(directory, path)?;
    let mut known = git(&root);
    known.args(["ls-files", "--error-unmatch", "--"]).arg(&file);
    if !known
        .output()
        .map_err(|error| error.to_string())?
        .status
        .success()
    {
        return Ok(None);
    }
    let mut command = git(&root);
    command
        .args([
            "blame",
            "--porcelain",
            "--encoding=UTF-8",
            "--contents",
            "-",
            "--",
        ])
        .arg(&file);
    let output = output_with(&mut command, Some(text), TIMEOUT)?;
    if !output.status.success() {
        return Err(git_error(&output.stderr));
    }
    Ok(Some(parse(&String::from_utf8_lossy(&output.stdout))))
}

/// Each line of the file begins with the id of its commit. What is known about a commit only
/// comes the first time, and the code itself after a tab.
fn parse(output: &str) -> Blame {
    let mut blame = Blame::default();
    let mut places: HashMap<&str, usize> = HashMap::new();
    let mut lines = output.split('\n');
    while let Some(head) = lines.next() {
        let Some(id) = head.split(' ').next().filter(|id| !id.is_empty()) else {
            continue;
        };
        let is_committed = id.bytes().any(|byte| byte != b'0');
        let mut commit = BlameCommit {
            id: id.to_owned(),
            author: String::new(),
            time: 0,
            subject: String::new(),
        };
        for line in lines.by_ref().take_while(|line| !line.starts_with('\t')) {
            match line.split_once(' ') {
                Some(("author", name)) => name.clone_into(&mut commit.author),
                Some(("author-time", time)) => commit.time = time.parse().unwrap_or_default(),
                Some(("summary", subject)) => subject.clone_into(&mut commit.subject),
                _ => {}
            }
        }
        let commit = is_committed.then(|| {
            *places.entry(id).or_insert_with(|| {
                blame.commits.push(commit);
                blame.commits.len() - 1
            })
        });
        match blame.runs.last_mut() {
            Some((count, last)) if *last == commit => *count += 1,
            _ => blame.runs.push((1, commit)),
        }
    }
    blame
}
