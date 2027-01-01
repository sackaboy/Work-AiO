//! Runs what a plugin declares. The page only names a command; what that starts is read from the
//! plugin, and its arguments are never put together to a line for a shell.

use std::{
    collections::HashMap,
    io::Write,
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};

use regex::Regex;
use serde::Serialize;

use super::manifest::{Check, VARIABLE};
use crate::{git_branches::Reader, tools::search_path};

const TIMEOUT: Duration = Duration::from_secs(120);
/// Of what a program prints; the rest is left out.
const MAX_OUTPUT: usize = 4 * 1024 * 1024;
const MAX_PROBLEMS: usize = 500;
const MAX_REASON: usize = 400;

/// What the variables of a command stand for.
pub struct Values<'a> {
    pub project: &'a Path,
    pub plugin: &'a Path,
    pub file: Option<&'a Path>,
    pub line: Option<usize>,
    /// What a panel sends along. Empty for menus and checks.
    pub input: &'a str,
    /// The file with the breakpoints of the project.
    pub breakpoints: Option<&'a Path>,
}

impl Values<'_> {
    /// The program and its arguments. What is filled in is not looked at again.
    pub fn fill(&self, run: &[String]) -> Result<Vec<String>, String> {
        let mut missing = None;
        let filled = run
            .iter()
            .map(|part| {
                let value = |found: &regex::Captures<'_>| {
                    let value = match &found[1] {
                        "project" => Some(self.project.to_string_lossy().into_owned()),
                        "plugin" => Some(self.plugin.to_string_lossy().into_owned()),
                        "file" => self.file.map(|file| file.to_string_lossy().into_owned()),
                        "line" => self.line.map(|line| line.to_string()),
                        "input" => Some(self.input.to_owned()),
                        "breakpoints" => self
                            .breakpoints
                            .map(|file| file.to_string_lossy().into_owned()),
                        _ => None,
                    };
                    value.unwrap_or_else(|| {
                        missing = Some(found[0].to_owned());
                        String::new()
                    })
                };
                VARIABLE.replace_all(part, value).into_owned()
            })
            .collect();
        match missing {
            Some(name) => Err(format!("this command needs {name}")),
            None => Ok(filled),
        }
    }
}

/// What a program did that ran in the background.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Done {
    /// Nothing when it was stopped.
    pub code: Option<i32>,
    pub output: String,
    pub error: String,
}

/// Programs of plugins that run in the background: their process, the plugin, and whether they
/// were stopped. Their exit code does not tell: a shell can still have one of its own.
#[derive(Default)]
pub struct Runs(Mutex<HashMap<u32, (String, bool)>>);

impl Runs {
    fn lock(&self) -> MutexGuard<'_, HashMap<u32, (String, bool)>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Runs a program to its end, or until its plugin is turned off. `is_on` tells whether it
    /// still is: that can have changed before there was a program to stop.
    pub fn run(
        &self,
        plugin: &str,
        arguments: &[String],
        directory: &Path,
        input: Option<String>,
        is_on: impl Fn() -> bool,
    ) -> Result<Done, String> {
        let mut child = prepared(arguments, directory)?
            .stdin(if input.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| format!("{} could not be started: {error}", arguments[0]))?;
        let id = child.id();
        self.lock().insert(id, (plugin.to_owned(), false));
        if !is_on() {
            self.stop(Some(plugin));
        }
        if let (Some(input), Some(mut stdin)) = (input, child.stdin.take()) {
            // Aside, because the program may print before it has read everything.
            std::thread::spawn(move || {
                let _ = stdin.write_all(input.as_bytes());
            });
        }
        let output = child
            .stdout
            .take()
            .map(|pipe| Reader::limited(pipe, MAX_OUTPUT));
        let error = child
            .stderr
            .take()
            .map(|pipe| Reader::limited(pipe, MAX_OUTPUT));
        let started = Instant::now();
        let mut late = false;
        let status = loop {
            match child.try_wait() {
                Ok(None) => {}
                ended => break ended,
            }
            if !late && started.elapsed() > TIMEOUT {
                late = true;
                stop(id);
            }
            std::thread::sleep(Duration::from_millis(10));
        };
        // What it left running would go on when the plugin is turned off.
        stop(id);
        let stopped = self.lock().remove(&id).is_some_and(|(_, stopped)| stopped);
        let status = status.map_err(|error| error.to_string())?;
        if late {
            return Err(format!("{} did not finish in time", arguments[0]));
        }
        let text = |reader: Option<Reader>| {
            let bytes = reader.map(Reader::finish).unwrap_or_default();
            String::from_utf8_lossy(&bytes).into_owned()
        };
        Ok(Done {
            code: status.filter(|_| !stopped).and_then(|status| status.code()),
            output: text(output),
            error: text(error),
        })
    }

    /// Stops what runs for one plugin, or for all of them.
    pub fn stop(&self, plugin: Option<&str>) {
        for (id, (owner, stopped)) in self.lock().iter_mut() {
            if plugin.is_none_or(|plugin| plugin == owner) {
                *stopped = true;
                stop(*id);
            }
        }
    }
}

/// A program of a plugin with its arguments, ready to be started in the background.
pub(super) fn prepared(arguments: &[String], directory: &Path) -> Result<Command, String> {
    let [program, rest @ ..] = arguments else {
        return Err("a command without a program".to_owned());
    };
    // Such as `./gradlew`, which is meant to be in the project.
    let place = if program.contains('/') {
        directory.join(program)
    } else {
        PathBuf::from(program)
    };
    let mut command = Command::new(place);
    command
        .args(rest)
        .current_dir(directory)
        .env("PATH", search_path())
        .env("LC_ALL", "en_US.UTF-8")
        .env("NO_COLOR", "1")
        // Of its own, to be able to stop also what it starts.
        .process_group(0);
    Ok(command)
}

/// A program and what it started.
pub(super) fn stop(group: u32) {
    let _ = Command::new("/bin/kill")
        .args(["-KILL", &format!("-{group}")])
        .stderr(Stdio::null())
        .status();
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Error,
    Warning,
    Info,
}

/// Something wrong in the file that was checked.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Problem {
    /// From 1, like the column.
    pub line: usize,
    pub column: Option<usize>,
    pub severity: Severity,
    pub message: String,
}

/// The problems of `file`. Other files can be named too; those are left out.
pub fn problems(
    check: &Check,
    done: &Done,
    directory: &Path,
    file: &Path,
) -> Result<Vec<Problem>, String> {
    let Some(code) = done.code else {
        return Err("it was stopped".to_owned());
    };
    let pattern = Regex::new(&check.pattern).map_err(|error| error.to_string())?;
    let mut found = Vec::new();
    let mut understood = false;
    for line in done.output.lines().chain(done.error.lines()) {
        let Some(parts) = pattern.captures(line) else {
            continue;
        };
        let part = |name| parts.name(name).map(|part| part.as_str());
        let number = |name| part(name).and_then(|text| text.parse::<usize>().ok());
        let (Some(at), Some(message)) = (number("line"), part("message")) else {
            continue;
        };
        understood = true;
        let is_other = part("file").is_some_and(|name| {
            // An absolute one stays as it is.
            let named = directory.join(name).canonicalize();
            named.map_or(true, |named| named != file)
        });
        if is_other || found.len() == MAX_PROBLEMS {
            continue;
        }
        let severity = part("severity").unwrap_or_default().to_lowercase();
        found.push(Problem {
            line: at,
            column: number("column"),
            severity: if severity.starts_with("warn") {
                Severity::Warning
            } else if severity.starts_with("info") || severity.starts_with("note") {
                Severity::Info
            } else {
                Severity::Error
            },
            message: message.trim().to_owned(),
        });
    }
    // It failed for another reason than what is in the code.
    if code != 0 && !understood {
        let said = [&done.error, &done.output]
            .into_iter()
            .map(|text| text.trim())
            .find(|text| !text.is_empty());
        return Err(match said {
            Some(said) => said.chars().take(MAX_REASON).collect(),
            None => format!("it ended with code {code}"),
        });
    }
    Ok(found)
}
