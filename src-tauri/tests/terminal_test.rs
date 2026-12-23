use std::{
    path::Path,
    sync::mpsc::{Receiver, channel},
    time::{Duration, Instant},
};

use portable_pty::CommandBuilder;
use work_noti::terminal::{Size, TerminalEvent, Terminals, login_shell, save_pasted_image};

const SIZE: Size = Size { rows: 24, cols: 80 };
const TIMEOUT: Duration = Duration::from_secs(5);

fn sh(script: &str) -> CommandBuilder {
    let mut command = CommandBuilder::new("/bin/sh");
    command.args(["-c", script]);
    command
}

fn start(terminals: &Terminals, command: CommandBuilder) -> (u32, Receiver<TerminalEvent>) {
    let (sender, events) = channel();
    let id = terminals
        .open(command, SIZE, move |event| {
            let _ = sender.send(event);
        })
        .unwrap();
    (id, events)
}

/// Everything printed until `done` is true for it.
fn read_until(events: &Receiver<TerminalEvent>, done: impl Fn(&str) -> bool) -> String {
    let mut bytes = Vec::new();
    loop {
        match events.recv_timeout(TIMEOUT) {
            Ok(TerminalEvent::Output(chunk)) => bytes.extend(chunk),
            other => panic!("got {other:?} after {:?}", String::from_utf8_lossy(&bytes)),
        }
        let text = String::from_utf8_lossy(&bytes).into_owned();
        if done(&text) {
            return text;
        }
    }
}

fn exit_code(events: &Receiver<TerminalEvent>) -> u32 {
    loop {
        if let TerminalEvent::Exit(code) = events.recv_timeout(TIMEOUT).unwrap() {
            return code;
        }
    }
}

fn is_running(pid: &str) -> bool {
    std::process::Command::new("/bin/kill")
        .args(["-0", pid])
        .stderr(std::process::Stdio::null())
        .status()
        .unwrap()
        .success()
}

#[test]
fn reports_output_and_exit_code() {
    let terminals = Terminals::default();
    let (id, events) = start(
        &terminals,
        sh("echo 'Xin chào Việt Nam'; stty size; exit 3"),
    );

    let text = read_until(&events, |text| text.contains("24 80"));

    assert!(text.contains("Xin chào Việt Nam"), "{text:?}");
    assert_eq!(exit_code(&events), 3);
    assert!(terminals.write(id, b"x").is_err());
}

#[test]
fn passes_input_and_new_size_to_the_program() {
    let terminals = Terminals::default();
    let (id, events) = start(&terminals, sh("read line; echo \"got:$line\"; stty size"));

    let size = Size {
        rows: 40,
        cols: 120,
    };
    terminals.resize(id, size).unwrap();
    terminals.write(id, "đường phố\n".as_bytes()).unwrap();

    let text = read_until(&events, |text| text.contains("40 120"));
    assert!(text.contains("got:đường phố"), "{text:?}");
}

#[test]
fn closing_stops_the_shell_and_what_it_runs() {
    let terminals = Terminals::default();
    let (id, events) = start(&terminals, sh("sleep 60 & echo \"pid:$!:\"; wait"));
    let text = read_until(&events, |text| text.matches(':').count() >= 2);
    let pid = text.split(':').nth(1).unwrap().to_owned();
    assert!(is_running(&pid));

    terminals.close(id);

    exit_code(&events);
    let started = Instant::now();
    while is_running(&pid) {
        assert!(started.elapsed() < TIMEOUT, "sleep is still running");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn waits_for_the_window_to_draw_endless_output() {
    let terminals = Terminals::default();
    let (id, events) = start(&terminals, sh("yes"));
    let received = |quiet: Duration| {
        let mut total = 0;
        while let Ok(TerminalEvent::Output(chunk)) = events.recv_timeout(quiet) {
            total += chunk.len();
        }
        total
    };

    let first = received(Duration::from_millis(500));
    assert!(first > 1024 * 1024 && first < 2 * 1024 * 1024, "{first}");

    terminals.drawn(id, first);
    assert!(received(Duration::from_millis(500)) > 0);

    // A paused session must still be closable.
    terminals.close_all();
    exit_code(&events);
}

#[test]
fn login_shell_has_colours_and_utf8() {
    let command = login_shell(Path::new("/tmp"));

    assert_eq!(command.get_env("COLORTERM").unwrap(), "truecolor");
    assert_eq!(command.get_cwd().unwrap(), "/tmp");
    let locale = ["LC_ALL", "LC_CTYPE", "LANG"]
        .iter()
        .find_map(|name| command.get_env(name))
        .unwrap();
    assert!(locale.to_string_lossy().contains("UTF-8"), "{locale:?}");
}

#[test]
fn saves_pasted_images_only() {
    let directory = std::env::temp_dir().join(format!("carson-cli-test-{}", std::process::id()));
    let png = b"\x89PNG\r\n\x1a\nrest";

    let path = save_pasted_image(&directory, png).unwrap();

    assert_eq!(path.extension().unwrap(), "png");
    assert_eq!(std::fs::read(&path).unwrap(), png);
    assert!(save_pasted_image(&directory, b"#!/bin/sh").is_err());
    std::fs::remove_dir_all(&directory).unwrap();
}
