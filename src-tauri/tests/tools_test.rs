use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::mpsc::channel,
    time::{Duration, Instant},
};

use portable_pty::CommandBuilder;
use work_noti::{
    terminal::{Size, TerminalEvent, Terminals},
    tools::{Tool, installed_tools, path_probe},
};

const SIZE: Size = Size { rows: 24, cols: 80 };
const TIMEOUT: Duration = Duration::from_secs(5);

/// A home folder whose profile puts its own `bin` on PATH, like a real one does.
struct Home(PathBuf);

impl Home {
    fn new(name: &str, profile: &str) -> Self {
        let home = std::env::temp_dir().join(format!("carson-tools-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        fs::create_dir_all(home.join("bin")).unwrap();
        let profile = format!(
            "{profile}\nexport PATH=\"{}:/usr/bin:/bin\"\n",
            home.join("bin").display()
        );
        for file in [".zshrc", ".bash_profile"] {
            fs::write(home.join(file), &profile).unwrap();
        }
        Self(home)
    }

    fn program(&self, name: &str, script: &str, mode: u32) {
        let path = self.0.join("bin").join(name);
        fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(mode)).unwrap();
    }

    fn apply(&self, mut command: CommandBuilder) -> CommandBuilder {
        command.env("HOME", &self.0);
        command.env("ZDOTDIR", &self.0);
        command
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn offers_only_installed_agents() {
    let home = Home::new("found", "echo 'Welcome back!'");
    home.program("claude", "", 0o755);
    home.program("opencode", "", 0o755);
    home.program("codex", "", 0o644);

    let tools = installed_tools(&Terminals::default(), home.apply(path_probe())).unwrap();

    assert_eq!(
        tools,
        [Tool::Shell, Tool::Claude, Tool::ClaudeAsk, Tool::OpenCode]
    );
    // The window knows them by these names.
    assert_eq!(
        serde_json::to_string(&tools).unwrap(),
        r#"["shell","claude","claudeask","opencode"]"#
    );
}

#[test]
fn offers_the_shell_when_the_profile_fails() {
    let home = Home::new("broken", "exit 1");
    home.program("claude", "", 0o755);

    let tools = installed_tools(&Terminals::default(), home.apply(path_probe())).unwrap();

    assert_eq!(tools, [Tool::Shell]);
}

#[test]
fn starts_the_agent_in_the_project_with_the_users_profile() {
    let home = Home::new("start", "export AGENT_KEY=from-profile");
    home.program(
        "claude",
        "echo \"$AGENT_KEY in $PWD tty:$(test -t 0 && echo yes) args:$*.\"; exit 4",
        0o755,
    );
    let project = home.0.join("Dự án");
    fs::create_dir(&project).unwrap();
    for (tool, args) in [
        (Tool::Claude, "--dangerously-skip-permissions"),
        (Tool::ClaudeAsk, ""),
    ] {
        let (sender, events) = channel();

        Terminals::default()
            .open(home.apply(tool.command(&project)), SIZE, move |event| {
                let _ = sender.send(event);
            })
            .unwrap();

        let mut output = Vec::new();
        let code = loop {
            match events.recv_timeout(TIMEOUT).unwrap() {
                TerminalEvent::Output(bytes) => output.extend(bytes),
                TerminalEvent::Exit(code) => break code,
            }
        };
        let output = String::from_utf8_lossy(&output).replace("\r\n", "");
        assert!(output.contains("from-profile in "), "{output:?}");
        assert!(
            output.contains(&format!("Dự án tty:yes args:{args}.")),
            "{output:?}"
        );
        assert_eq!(code, 4);
    }
}

#[test]
fn goes_on_with_a_chat() {
    let id = "01a27775-fbbc-7153-b266-5ac8346c2743";
    let script = |tool: Tool, chat| {
        let command = tool.resume(chat, Path::new("/")).ok()?;
        command.get_argv().last()?.to_str().map(str::to_owned)
    };

    assert_eq!(
        script(Tool::Claude, id).unwrap(),
        format!("claude --dangerously-skip-permissions --resume {id}")
    );
    assert_eq!(
        script(Tool::Codex, id).unwrap(),
        format!("codex resume {id}")
    );
    assert_eq!(
        script(Tool::ClaudeAsk, id).unwrap(),
        format!("claude --resume {id}")
    );
    assert_eq!(script(Tool::Shell, id), None);
    assert_eq!(script(Tool::Codex, "--last; rm -rf ~"), None);
}

#[test]
fn a_shell_is_busy_only_while_a_command_runs() {
    let home = Home::new("busy", "PS1='ready> '; PROMPT='ready> '");
    let terminals = Terminals::default();
    let (sender, events) = channel();
    let id = terminals
        .open(
            home.apply(Tool::Shell.command(Path::new("/"))),
            SIZE,
            move |event| {
                let _ = sender.send(event);
            },
        )
        .unwrap();
    let wait_for_prompt = || {
        let mut output = Vec::new();
        while !String::from_utf8_lossy(&output).contains("ready> ") {
            match events.recv_timeout(TIMEOUT).unwrap() {
                TerminalEvent::Output(bytes) => output.extend(bytes),
                other => panic!("{other:?}"),
            }
        }
    };
    let wait_until = |busy: bool| {
        let started = Instant::now();
        while terminals.is_busy(id) != busy {
            assert!(started.elapsed() < TIMEOUT, "never became busy={busy}");
            std::thread::sleep(Duration::from_millis(20));
        }
    };

    wait_for_prompt();
    wait_until(false);
    terminals.write(id, b"sleep 30\n").unwrap();
    wait_until(true);
    terminals.write(id, b"\x03").unwrap();
    wait_until(false);

    terminals.close(id);
    assert!(!terminals.is_busy(id));
}
