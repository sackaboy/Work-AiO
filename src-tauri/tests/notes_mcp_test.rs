//! The MCP server as Claude Code and Codex use it, and how they are told about it.

use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

use rusqlite::Connection;
use serde_json::{Value, json};
use work_noti::{
    mcp::{
        client::{ChildTransport, McpSession, Transport},
        server::serve,
    },
    notes::agents::{SERVER_ARGUMENT, Setup},
    repository::Repository,
};

struct Home {
    path: PathBuf,
    database: PathBuf,
    repository: Repository,
}

impl Home {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("carson-mcp-{}", uuid::Uuid::new_v4()));
        let data = path.join("Library/Application Support/net.carson.worknoti");
        fs::create_dir_all(&data).unwrap();
        let database = data.join("work-noti.sqlite");
        let repository = Repository::new(Connection::open(&database).unwrap()).unwrap();
        Self {
            path: path.canonicalize().unwrap(),
            database,
            repository,
        }
    }

    fn vault(&self, name: &str, files: &[(&str, &str)]) -> PathBuf {
        let vault = self.path.join(name);
        fs::create_dir_all(&vault).unwrap();
        for (path, text) in files {
            fs::write(vault.join(path), text).unwrap();
        }
        self.repository.add_vault(&vault).unwrap();
        vault
    }

    fn send(&self, messages: &[Value]) -> Vec<Value> {
        let input: String = messages
            .iter()
            .map(|message| format!("{message}\n"))
            .collect();
        let mut output = Vec::new();
        serve(&self.database, input.as_bytes(), &mut output).unwrap();
        String::from_utf8(output)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    fn call(&self, tool: &str, arguments: Value) -> Result<Vec<String>, String> {
        let answers = self.send(&[json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": tool, "arguments": arguments},
        })]);
        let result = &answers[0]["result"];
        let texts: Vec<String> = result["content"]
            .as_array()
            .unwrap()
            .iter()
            .map(|part| part["text"].as_str().unwrap().to_owned())
            .collect();
        if result["isError"] == json!(true) {
            Err(texts.concat())
        } else {
            Ok(texts)
        }
    }

    fn json(&self, tool: &str, arguments: Value) -> Value {
        serde_json::from_str(&self.call(tool, arguments).unwrap()[0]).unwrap()
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[test]
fn speaks_the_protocol() {
    let home = Home::new();
    let answers = home.send(&[
        json!({"jsonrpc": "2.0", "id": 0, "method": "initialize",
               "params": {"protocolVersion": "2025-06-18"}}),
        json!({"jsonrpc": "2.0", "method": "notifications/initialized"}),
        json!({"jsonrpc": "2.0", "id": "a", "method": "ping"}),
        json!({"jsonrpc": "2.0", "id": 2, "method": "resources/list"}),
        json!({"jsonrpc": "2.0", "id": 3, "method": "tools/list"}),
        json!({"jsonrpc": "2.0", "id": 4, "method": "initialize",
               "params": {"protocolVersion": "1999-01-01"}}),
    ]);
    assert_eq!(answers.len(), 5);
    assert_eq!(answers[0]["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(
        answers[1],
        json!({"jsonrpc": "2.0", "id": "a", "result": {}})
    );
    assert_eq!(answers[2]["error"]["code"], -32601);
    let tools = answers[3]["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 8);
    assert!(
        tools
            .iter()
            .all(|tool| tool["inputSchema"]["type"] == "object")
    );
    assert!(
        !tools
            .iter()
            .any(|tool| tool["name"].to_string().contains("delete"))
    );
    assert_ne!(answers[4]["result"]["protocolVersion"], "1999-01-01");

    let mut output = Vec::new();
    serve(
        &home.database,
        &b"{ broken\n{\"id\":1,\"method\":\"ping\"}\n"[..],
        &mut output,
    )
    .unwrap();
    assert_eq!(String::from_utf8(output).unwrap().lines().count(), 2);
}

#[test]
fn answers_only_while_access_is_on() {
    let home = Home::new();
    home.vault("Notes", &[("a.md", "secret")]);
    for tool in ["list_vaults", "search_notes", "read_note", "create_note"] {
        let arguments = json!({"query": "secret", "path": "a.md", "text": "x"});
        let error = home.call(tool, arguments).unwrap_err();
        assert!(error.contains("AI access is turned off"), "{error}");
    }
    home.repository.set_notes_access(true).unwrap();
    assert!(home.call("read_note", json!({"path": "a"})).is_ok());
    home.repository.set_notes_access(false).unwrap();
    assert!(home.call("read_note", json!({"path": "a"})).is_err());

    fs::remove_file(&home.database).unwrap();
    let error = home.call("list_vaults", json!({})).unwrap_err();
    assert!(error.contains("AI access is turned off"), "{error}");
}

#[test]
fn reads_finds_and_writes() {
    let home = Home::new();
    let vault = home.vault(
        "Notes",
        &[
            ("Đơn hàng.md", "Hủy đơn"),
            ("b.md", "xem [[Đơn hàng]] #work"),
        ],
    );
    home.repository.set_notes_access(true).unwrap();

    assert_eq!(
        home.json("list_vaults", json!({})),
        json!([{"name": "Notes", "notes": 2}])
    );
    assert_eq!(
        home.json("list_notes", json!({"tag": "work"})),
        json!({"total": 1, "notes": ["b.md"]})
    );
    let found = home.json("search_notes", json!({"query": "don hang"}));
    assert_eq!(found["total"], 2);
    assert_eq!(found["notes"][0]["path"], "Đơn hàng.md");
    let backlinks = home.json("get_backlinks", json!({"path": "Đơn hàng"}));
    assert_eq!(backlinks["backlinks"][0]["path"], "b.md");

    let note = home.call("read_note", json!({"path": "đơn hàng"})).unwrap();
    let version = serde_json::from_str::<Value>(&note[0]).unwrap()["version"].clone();
    assert_eq!(note[1], "Hủy đơn");
    let change = json!({"path": "Đơn hàng", "text": "mới", "version": version});
    home.call("update_note", change.clone()).unwrap();
    let late = home.call("update_note", change).unwrap_err();
    assert!(late.contains("changed since"), "{late}");
    let blind = home.call("update_note", json!({"path": "b.md", "text": "x"}));
    assert!(blind.unwrap_err().contains("version"));
    home.call(
        "append_note",
        json!({"path": "Đơn hàng.md", "text": "thêm"}),
    )
    .unwrap();
    assert_eq!(
        fs::read_to_string(vault.join("Đơn hàng.md")).unwrap(),
        "mới\nthêm"
    );

    home.call("create_note", json!({"path": "New/c", "text": "c"}))
        .unwrap();
    assert_eq!(fs::read_to_string(vault.join("New/c.md")).unwrap(), "c");
    assert!(
        home.call("create_note", json!({"path": "b", "text": "x"}))
            .is_err()
    );
    home.call("create_note", json!({"path": "empty", "text": ""}))
        .unwrap();
    // Lines end as they do in the note.
    fs::write(vault.join("w.md"), "a\r\nb").unwrap();
    home.call("append_note", json!({"path": "w", "text": "c\nd"}))
        .unwrap();
    assert_eq!(
        fs::read_to_string(vault.join("w.md")).unwrap(),
        "a\r\nb\r\nc\r\nd"
    );
    let note = home.call("read_note", json!({"path": "w"})).unwrap();
    let version = serde_json::from_str::<Value>(&note[0]).unwrap()["version"].clone();
    home.call(
        "update_note",
        json!({"path": "w", "text": "x\ny\r\nz\n", "version": version}),
    )
    .unwrap();
    assert_eq!(
        fs::read_to_string(vault.join("w.md")).unwrap(),
        "x\r\ny\r\nz\r\n"
    );
    // Writing goes to the path that is named, and not to a note of that name elsewhere.
    assert!(
        home.call("append_note", json!({"path": "c", "text": "x"}))
            .is_err()
    );
    for path in ["../out.md", "/tmp/out.md", ".obsidian/x.md"] {
        let arguments = json!({"path": path, "text": "x", "version": "y"});
        for tool in ["create_note", "update_note", "append_note", "read_note"] {
            assert!(home.call(tool, arguments.clone()).is_err(), "{tool} {path}");
        }
    }
}

#[test]
fn asks_which_vault_when_there_are_several() {
    let home = Home::new();
    home.vault("One", &[("a.md", "word")]);
    home.vault("Two", &[("a.md", "word")]);
    home.repository.set_notes_access(true).unwrap();
    let error = home.call("read_note", json!({"path": "a.md"})).unwrap_err();
    assert!(error.contains("One, Two"), "{error}");
    assert!(
        home.call("read_note", json!({"path": "a.md", "vault": "two"}))
            .is_ok()
    );
    let found = home.json("search_notes", json!({"query": "word"}));
    assert_eq!(found["total"], 2);

    // Many hits in one vault do not push out the best of another.
    fs::write(home.path.join("One/b.md"), "word").unwrap();
    let found = home.json("search_notes", json!({"query": "word", "limit": 2}));
    let vaults: Vec<&Value> = found["notes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|hit| &hit["vault"])
        .collect();
    assert_eq!(vaults, ["One", "Two"]);

    fs::remove_dir_all(home.path.join("One")).unwrap();
    let found = home.json("search_notes", json!({"query": "word"}));
    assert_eq!(found["total"], 1);
}

#[test]
fn the_app_itself_is_the_server() {
    let home = Home::new();
    home.vault("Notes", &[]);
    home.repository.set_notes_access(true).unwrap();
    let mut command = Command::new(env!("CARGO_BIN_EXE_work-noti"));
    command.arg(SERVER_ARGUMENT).env("HOME", &home.path);
    let mut transport = ChildTransport::spawn(command).unwrap();
    transport
        .send(&json!({"jsonrpc": "2.0", "id": 9, "method": "tools/call",
                      "params": {"name": "list_vaults", "arguments": {}}}))
        .unwrap();
    let answer = transport.recv(Duration::from_secs(20)).ok().unwrap();
    assert!(
        answer["result"]["content"][0]["text"]
            .to_string()
            .contains("Notes")
    );
    let mut session = McpSession::new(transport, Duration::from_secs(20));
    session.initialize().unwrap();
    assert_eq!(session.list_tools().unwrap().len(), 8);
}

// ---------- telling the agents ----------

/// Stands in for both programs. Keeps its servers where the real ones do, so far as
/// they are read here.
const AGENT: &str = r#"#!/usr/bin/python3
import json, os, sys
name = os.path.basename(sys.argv[0])
place = os.path.join(os.environ["HOME"], ".claude.json" if name == "claude" else "codex.json")
try: servers = json.load(open(place))["mcpServers"]
except FileNotFoundError: servers = {}
action, rest = sys.argv[2], [a for a in sys.argv[3:] if a not in ("--scope", "user", "--json")]
if os.path.exists(os.path.join(os.environ["HOME"], name + "-fails")): sys.exit("no luck")
if action == "add":
    if rest[0] in servers: sys.exit("already exists")
    servers[rest[0]] = {"command": rest[2], "args": rest[3:]}
elif rest[0] not in servers: sys.exit(f"Error: No MCP server named '{rest[0]}' found.")
elif action == "remove": del servers[rest[0]]
else: print(json.dumps({"transport": servers[rest[0]]}))
json.dump({"mcpServers": servers, "other": "kept"}, open(place, "w"))
"#;

fn setup(home: &Path, agents: &[&str]) -> Setup {
    let programs = home.join("bin");
    fs::create_dir_all(&programs).unwrap();
    for agent in agents {
        let program = programs.join(agent);
        fs::write(&program, AGENT).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
    }
    Setup {
        home: home.to_owned(),
        search_path: programs.to_str().unwrap().to_owned(),
        program: PathBuf::from("/Applications/Carson.app/Contents/MacOS/work-noti"),
    }
}

fn servers(home: &Path, file: &str) -> Value {
    let text = fs::read(home.join(file)).unwrap_or(b"{}".to_vec());
    serde_json::from_slice::<Value>(&text).unwrap()["mcpServers"]["carson-notes"].clone()
}

#[test]
fn connects_and_disconnects_both_agents() {
    let home = Home::new();
    let setup = setup(&home.path, &["claude", "codex"]);
    // Twice: the second time finds everything there already.
    for _ in 0..2 {
        let reports = setup.connect();
        assert_eq!(reports.len(), 2);
        assert!(
            reports.iter().all(|report| report.error.is_none()),
            "{reports:?}"
        );
    }
    for file in [".claude.json", "codex.json"] {
        assert_eq!(
            servers(&home.path, file),
            json!({"command": setup.program, "args": ["notes-mcp"]})
        );
    }
    for skill in [".claude/skills/carson-notes", ".codex/skills/carson-notes"] {
        let text = fs::read_to_string(home.path.join(skill).join("SKILL.md")).unwrap();
        assert!(text.starts_with("---\nname: carson-notes\n"));
    }

    assert!(
        setup
            .disconnect()
            .iter()
            .all(|report| report.error.is_none())
    );
    assert_eq!(servers(&home.path, ".claude.json"), Value::Null);
    assert_eq!(servers(&home.path, "codex.json"), Value::Null);
    assert!(!home.path.join(".claude/skills/carson-notes").exists());
    assert!(home.path.join(".claude/skills").exists());
    // Nothing left to take away.
    assert!(
        setup
            .disconnect()
            .iter()
            .all(|report| report.error.is_none())
    );
}

#[test]
fn leaves_what_the_user_made_alone() {
    let home = Home::new();
    let setup = setup(&home.path, &["claude", "codex"]);
    let skill = home.path.join(".claude/skills/carson-notes/SKILL.md");
    fs::create_dir_all(skill.parent().unwrap()).unwrap();
    fs::write(&skill, "mine").unwrap();
    let other = json!({"mcpServers": {"carson-notes": {"command": "x", "args": ["y"]}}});
    fs::write(home.path.join("codex.json"), other.to_string()).unwrap();

    let reports = setup.connect();
    assert!(
        reports.iter().all(|report| report.error.is_some()),
        "{reports:?}"
    );
    setup.disconnect();
    assert_eq!(fs::read_to_string(&skill).unwrap(), "mine");
    assert_eq!(servers(&home.path, ".claude.json"), Value::Null);
    assert_eq!(servers(&home.path, "codex.json")["command"], "x");
}

#[test]
fn reports_what_failed_and_what_is_missing() {
    let home = Home::new();
    assert_eq!(setup(&home.path, &[]).connect(), []);
    let setup = setup(&home.path, &["claude"]);
    fs::write(home.path.join("claude-fails"), "").unwrap();
    let reports = setup.connect();
    assert_eq!(reports.len(), 1);
    assert_eq!(reports[0].error.as_deref(), Some("no luck"));
    assert!(!home.path.join(".claude/skills/carson-notes").exists());
}

#[test]
fn does_not_take_a_failure_of_codex_for_a_missing_server() {
    let home = Home::new();
    let setup = setup(&home.path, &["codex"]);
    assert_eq!(setup.connect()[0].error, None);
    let program = home.path.join("bin/codex");
    fs::write(
        &program,
        "#!/bin/sh\necho 'unexpected argument --json' >&2\nexit 2\n",
    )
    .unwrap();
    for reports in [setup.connect(), setup.disconnect()] {
        assert_eq!(
            reports[0].error.as_deref(),
            Some("unexpected argument --json")
        );
    }
}
