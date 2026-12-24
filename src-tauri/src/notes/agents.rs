//! Tells Claude Code and Codex about the notes: an MCP server, which is this program
//! itself, and a skill that says when and how to use it. Their own commands change
//! their settings, so nothing else in there is touched.

use std::{
    fs,
    io::{ErrorKind, Read},
    path::PathBuf,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

use serde::Serialize;
use serde_json::{Value, json};

/// Starts this program as the MCP server.
pub const SERVER_ARGUMENT: &str = "notes-mcp";
const NAME: &str = "carson-notes";
const SKILL: &str = include_str!("skill.md");
/// Tells a skill of ours from one that the user wrote.
const MARK: &str = "<!-- Written by Carson.";
const TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Agent {
    Claude,
    Codex,
}

/// What came of one agent that is installed.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Report {
    pub agent: &'static str,
    pub error: Option<String>,
}

pub struct Setup {
    pub home: PathBuf,
    /// Where to look for the agents.
    pub search_path: String,
    /// This program.
    pub program: PathBuf,
}

impl Agent {
    const ALL: [Agent; 2] = [Agent::Claude, Agent::Codex];

    fn program(self) -> &'static str {
        match self {
            Agent::Claude => "claude",
            Agent::Codex => "codex",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Agent::Claude => "Claude Code",
            Agent::Codex => "Codex",
        }
    }
}

impl Setup {
    pub fn connect(&self) -> Vec<Report> {
        self.for_each(|agent, program| self.add(agent, program))
    }

    /// Takes away only what `connect` made.
    pub fn disconnect(&self) -> Vec<Report> {
        self.for_each(|agent, program| self.remove(agent, program))
    }

    fn for_each(&self, action: impl Fn(Agent, &PathBuf) -> Result<(), String>) -> Vec<Report> {
        Agent::ALL
            .into_iter()
            .filter_map(|agent| {
                let program = std::env::split_paths(&self.search_path)
                    .map(|folder| folder.join(agent.program()))
                    .find(|program| program.is_file())?;
                Some(Report {
                    agent: agent.label(),
                    error: action(agent, &program).err(),
                })
            })
            .collect()
    }

    fn add(&self, agent: Agent, program: &PathBuf) -> Result<(), String> {
        let skill = self.skill(agent);
        if self.has_skill(agent)? == Some(false) {
            return Err(format!(
                "there is already another skill in {}",
                skill.display()
            ));
        }
        match self.has_server(agent, program)? {
            Some(false) => {
                return Err(format!("another MCP server is already called {NAME}"));
            }
            // The app may have been moved since.
            Some(true) => self.remove_server(agent, program)?,
            None => {}
        }
        let server = self.program.to_str().ok_or("this app cannot be started")?;
        let scope: &[&str] = match agent {
            Agent::Claude => &["--scope", "user"],
            Agent::Codex => &[],
        };
        let arguments = [
            &["mcp", "add"],
            scope,
            &[NAME, "--", server, SERVER_ARGUMENT],
        ];
        self.run(program, &arguments.concat())?;
        let written = fs::create_dir_all(skill.parent().unwrap_or(&skill))
            .and_then(|()| fs::write(&skill, SKILL));
        if let Err(error) = written {
            let _ = self.remove_server(agent, program);
            return Err(format!("the skill cannot be written: {error}"));
        }
        Ok(())
    }

    fn remove(&self, agent: Agent, program: &PathBuf) -> Result<(), String> {
        if self.has_skill(agent)? == Some(true) {
            let skill = self.skill(agent);
            fs::remove_file(&skill).map_err(|error| error.to_string())?;
            // Only when the user put nothing else there.
            if let Some(folder) = skill.parent() {
                let _ = fs::remove_dir(folder);
            }
        }
        if self.has_server(agent, program)? == Some(true) {
            self.remove_server(agent, program)?;
        }
        Ok(())
    }

    fn skill(&self, agent: Agent) -> PathBuf {
        let folder = format!(".{}/skills/{NAME}/SKILL.md", agent.program());
        self.home.join(folder)
    }

    /// Whether the skill that is there is ours; nothing when there is none.
    fn has_skill(&self, agent: Agent) -> Result<Option<bool>, String> {
        match fs::read_to_string(self.skill(agent)) {
            Ok(text) => Ok(Some(text.contains(MARK))),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(format!("the skill cannot be read: {error}")),
        }
    }

    /// Whether the server of that name is ours; nothing when there is none.
    fn has_server(&self, agent: Agent, program: &PathBuf) -> Result<Option<bool>, String> {
        let arguments = match agent {
            Agent::Claude => {
                // `claude mcp get` would start the server to see whether it works.
                let settings = match fs::read(self.home.join(".claude.json")) {
                    Ok(settings) => settings,
                    Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
                    Err(error) => return Err(error.to_string()),
                };
                let settings: Value = serde_json::from_slice(&settings)
                    .map_err(|error| format!("its settings cannot be read: {error}"))?;
                match settings["mcpServers"].get(NAME) {
                    Some(server) => server["args"].clone(),
                    None => return Ok(None),
                }
            }
            Agent::Codex => match self.run(program, &["mcp", "get", NAME, "--json"]) {
                Ok(server) => {
                    let server: Value = serde_json::from_str(&server).unwrap_or_default();
                    server["transport"]["args"].clone()
                }
                // `No MCP server named 'carson-notes' found.` Anything else does not say that.
                Err(error) if error.contains("No MCP server named") => return Ok(None),
                Err(error) => return Err(error),
            },
        };
        Ok(Some(arguments == json!([SERVER_ARGUMENT])))
    }

    fn remove_server(&self, agent: Agent, program: &PathBuf) -> Result<(), String> {
        let scope: &[&str] = match agent {
            Agent::Claude => &["--scope", "user"],
            Agent::Codex => &[],
        };
        let arguments = [&["mcp", "remove"], scope, &[NAME]];
        self.run(program, &arguments.concat()).map(drop)
    }

    /// Runs a command of an agent and returns what it printed.
    fn run(&self, program: &PathBuf, arguments: &[&str]) -> Result<String, String> {
        let mut child = Command::new(program)
            .args(arguments)
            .current_dir(&self.home)
            .env("HOME", &self.home)
            .env("PATH", &self.search_path)
            // Settings are looked for in the home folder, so they have to be there.
            .env_remove("CLAUDE_CONFIG_DIR")
            .env_remove("CODEX_HOME")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| error.to_string())?;
        // Read on the side: a program that prints a lot would wait for it.
        let read = |mut source: Box<dyn Read + Send>| {
            std::thread::spawn(move || {
                let mut bytes = Vec::new();
                let _ = source.read_to_end(&mut bytes);
                String::from_utf8_lossy(&bytes).trim().to_owned()
            })
        };
        let output = child.stdout.take().map(|pipe| read(Box::new(pipe)));
        let errors = child.stderr.take().map(|pipe| read(Box::new(pipe)));
        let started = Instant::now();
        let status = loop {
            match child.try_wait().map_err(|error| error.to_string())? {
                Some(status) => break status,
                None if started.elapsed() > TIMEOUT => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("it did not answer in time".to_owned());
                }
                None => std::thread::sleep(Duration::from_millis(20)),
            }
        };
        let text = |reader: Option<std::thread::JoinHandle<String>>| {
            reader
                .and_then(|reader| reader.join().ok())
                .unwrap_or_default()
        };
        let (output, errors) = (text(output), text(errors));
        if status.success() {
            Ok(output)
        } else {
            Err(if errors.is_empty() { output } else { errors })
        }
    }
}
