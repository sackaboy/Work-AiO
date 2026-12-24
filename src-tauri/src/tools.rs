//! Programs a tab can start: the shell, or a coding agent installed by the user.

use std::{
    os::unix::fs::PermissionsExt,
    path::Path,
    sync::{OnceLock, mpsc::channel},
    time::{Duration, Instant},
};

use portable_pty::CommandBuilder;
use serde::{Deserialize, Serialize};

use crate::{
    chats::is_id,
    terminal::{Size, TerminalEvent, Terminals, login_shell, shell_command},
};

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Tool {
    Shell,
    Claude,
    /// Claude Code with its permission prompts, for projects the user does not trust.
    ClaudeAsk,
    Codex,
    Gemini,
    OpenCode,
}

const AGENTS: [(Tool, &str); 5] = [
    (Tool::Claude, "claude"),
    (Tool::ClaudeAsk, "claude"),
    (Tool::Codex, "codex"),
    (Tool::Gemini, "gemini"),
    (Tool::OpenCode, "opencode"),
];

/// The user wants Claude Code to work without asking before each command or edit.
const CLAUDE_COMMAND: &str = "claude --dangerously-skip-permissions";

/// Printed before PATH, to find it among whatever the user's profile prints.
const PATH_MARK: &str = "carson-path:";
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);

/// PATH of the user's terminals, once it has been read.
static USER_PATH: OnceLock<String> = OnceLock::new();

/// Where to find programs such as glab, git-lfs and what git hooks run: the PATH
/// of an app started by Finder has none of them.
pub fn search_path() -> String {
    USER_PATH.get().cloned().unwrap_or_else(|| {
        let path = std::env::var("PATH").unwrap_or_default();
        format!("{path}:/usr/bin:/opt/homebrew/bin:/usr/local/bin")
    })
}

impl Tool {
    /// Agents are started by the user's shell too: only its profile knows where
    /// they are installed and which keys and settings they need.
    pub fn command(self, directory: &Path) -> CommandBuilder {
        match AGENTS.iter().find(|(tool, _)| *tool == self) {
            Some((Tool::Claude, _)) => shell_command(CLAUDE_COMMAND, directory),
            Some((_, program)) => shell_command(program, directory),
            None => login_shell(directory),
        }
    }

    /// Goes on with an earlier chat, in the folder where it took place.
    pub fn resume(self, chat: &str, directory: &Path) -> Result<CommandBuilder, String> {
        if !is_id(chat) {
            return Err("this is not a chat".to_owned());
        }
        let script = match self {
            Tool::Claude => format!("{CLAUDE_COMMAND} --resume {chat}"),
            Tool::ClaudeAsk => format!("claude --resume {chat}"),
            Tool::Codex => format!("codex resume {chat}"),
            _ => return Err("only Claude Code and Codex can go on with a chat".to_owned()),
        };
        Ok(shell_command(&script, directory))
    }
}

/// Prints the PATH that the user has in a terminal.
pub fn path_probe() -> CommandBuilder {
    let script = format!("printf '\\n{PATH_MARK}%s\\n' \"$PATH\"");
    shell_command(&script, Path::new("/"))
}

/// The shell and the agents found on the PATH that `probe` prints. Only the
/// shell when the profile takes too long or fails.
pub fn installed_tools(terminals: &Terminals, probe: CommandBuilder) -> Result<Vec<Tool>, String> {
    let (sender, events) = channel();
    // The profile may refuse to run without a terminal, so it gets one.
    let id = terminals.open(probe, Size { rows: 24, cols: 80 }, move |event| {
        let _ = sender.send(event);
    })?;
    let started = Instant::now();
    let mut output = Vec::new();
    while let Ok(TerminalEvent::Output(bytes)) =
        events.recv_timeout(PROBE_TIMEOUT.saturating_sub(started.elapsed()))
    {
        output.extend(bytes);
    }
    terminals.close(id);

    let output = String::from_utf8_lossy(&output);
    let path = output
        .lines()
        .find_map(|line| line.strip_prefix(PATH_MARK))
        .unwrap_or_default();
    if !path.is_empty() {
        let _ = USER_PATH.set(path.to_owned());
    }
    let found = AGENTS
        .iter()
        .filter(|(_, program)| {
            std::env::split_paths(path).any(|dir| is_program(&dir.join(program)))
        })
        .map(|(tool, _)| *tool);
    Ok(std::iter::once(Tool::Shell).chain(found).collect())
}

fn is_program(path: &Path) -> bool {
    path.metadata()
        .is_ok_and(|file| file.is_file() && file.permissions().mode() & 0o111 != 0)
}
