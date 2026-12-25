use std::{
    collections::VecDeque,
    process::Command,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use serde_json::{Value, json};
use work_noti::mcp::client::{
    ChildTransport, McpSession, ReadTools, Transport, TransportError, find_npx,
};

type Handler = Box<dyn FnMut(&Value) -> Vec<Value>>;

struct FakeTransport {
    handler: Handler,
    queue: VecDeque<Value>,
    sent: Arc<Mutex<Vec<Value>>>,
    chatty: bool,
}

impl FakeTransport {
    fn new(handler: impl FnMut(&Value) -> Vec<Value> + 'static) -> (Self, Arc<Mutex<Vec<Value>>>) {
        let sent = Arc::new(Mutex::new(Vec::new()));
        (
            Self {
                handler: Box::new(handler),
                queue: VecDeque::new(),
                sent: sent.clone(),
                chatty: false,
            },
            sent,
        )
    }
}

impl Transport for FakeTransport {
    fn send(&mut self, message: &Value) -> Result<(), String> {
        self.sent.lock().unwrap().push(message.clone());
        let replies = (self.handler)(message);
        self.queue.extend(replies);
        Ok(())
    }

    fn recv(&mut self, _timeout: Duration) -> Result<Value, TransportError> {
        if let Some(message) = self.queue.pop_front() {
            return Ok(message);
        }
        if self.chatty {
            std::thread::sleep(Duration::from_millis(5));
            return Ok(json!({"jsonrpc": "2.0", "method": "notifications/message"}));
        }
        Err(TransportError::Timeout)
    }
}

fn reply(request: &Value, result: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": request["id"], "result": result})
}

fn session(
    handler: impl FnMut(&Value) -> Vec<Value> + 'static,
) -> (McpSession<FakeTransport>, Arc<Mutex<Vec<Value>>>) {
    let (transport, sent) = FakeTransport::new(handler);
    (McpSession::new(transport, Duration::from_millis(200)), sent)
}

#[test]
fn initialize_announces_client_then_list_tools_follows_pagination() {
    let (mut session, sent) = session(|request| match request["method"].as_str() {
        Some("initialize") => vec![reply(request, json!({"protocolVersion": "2024-11-05"}))],
        Some("tools/list") if request["params"]["cursor"].is_null() => vec![reply(
            request,
            json!({"tools": [{"name": "jql_search", "inputSchema": {"type": "object"}}], "nextCursor": "page-2"}),
        )],
        Some("tools/list") => vec![reply(
            request,
            json!({"tools": [{"name": "get_issue", "inputSchema": {"properties": {"expand": {}}}}]}),
        )],
        _ => vec![],
    });

    session.initialize().unwrap();
    let tools = session.list_tools().unwrap();

    let names = tools
        .iter()
        .map(|tool| tool.name.as_str())
        .collect::<Vec<_>>();
    assert_eq!(names, vec!["jql_search", "get_issue"]);
    assert!(tools[1].input_schema["properties"].get("expand").is_some());
    let methods = sent
        .lock()
        .unwrap()
        .iter()
        .map(|message| message["method"].as_str().unwrap().to_owned())
        .collect::<Vec<_>>();
    assert_eq!(
        methods,
        vec![
            "initialize",
            "notifications/initialized",
            "tools/list",
            "tools/list"
        ]
    );
}

#[test]
fn responses_are_correlated_by_id_and_unrelated_messages_are_ignored() {
    let (mut session, _) = session(|request| {
        vec![
            json!({"jsonrpc": "2.0", "method": "notifications/message", "params": {}}),
            json!({"jsonrpc": "2.0", "id": 999, "result": {"tools": [{"name": "wrong"}]}}),
            reply(request, json!({"tools": [{"name": "jql_search"}]})),
        ]
    });

    let tools = session.list_tools().unwrap();

    assert_eq!(tools.len(), 1);
    assert_eq!(tools[0].name, "jql_search");
}

#[test]
fn silent_server_times_out() {
    let (mut session, _) = session(|_| vec![]);

    let error = session.list_tools().unwrap_err();

    assert!(error.contains("did not respond"), "{error}");
}

#[test]
fn chatty_server_cannot_extend_the_request_deadline() {
    let (mut transport, _) = FakeTransport::new(|_| vec![]);
    transport.chatty = true;
    let mut session = McpSession::new(transport, Duration::from_millis(80));
    let started = Instant::now();

    let error = session.list_tools().unwrap_err();

    assert!(error.contains("did not respond"), "{error}");
    assert!(started.elapsed() < Duration::from_secs(2));
}

#[test]
fn json_rpc_error_is_reported() {
    let (mut session, _) = session(|request| {
        vec![
            json!({"jsonrpc": "2.0", "id": request["id"], "error": {"code": -32601, "message": "nope"}}),
        ]
    });

    let error = session.list_tools().unwrap_err();

    assert!(error.contains("nope"), "{error}");
}

fn tool_session(
    text: &'static str,
    is_error: bool,
) -> (McpSession<FakeTransport>, Arc<Mutex<Vec<Value>>>) {
    session(move |request| {
        vec![reply(
            request,
            json!({"content": [{"type": "text", "text": text}], "isError": is_error}),
        )]
    })
}

#[test]
fn read_tool_result_text_is_parsed_as_json() {
    let (mut session, sent) = tool_session(r#"{"total": 1, "issues": []}"#, false);

    let value = session
        .call_read_tool("jql_search", json!({"jql_request": "x"}))
        .unwrap();

    assert_eq!(value["total"], 1);
    let request = sent.lock().unwrap()[0].clone();
    assert_eq!(request["method"], "tools/call");
    assert_eq!(request["params"]["name"], "jql_search");
    assert_eq!(request["params"]["arguments"]["jql_request"], "x");
}

#[test]
fn tool_errors_are_returned_with_secrets_redacted() {
    let (session, _) = tool_session("401 for token SECRET-123", true);
    let mut session = session.with_secrets(["SECRET-123".to_owned()]);

    let error = session.call_read_tool("get_issue", json!({})).unwrap_err();

    assert!(error.contains("[redacted]"), "{error}");
    assert!(!error.contains("SECRET-123"));
}

#[test]
fn write_tools_are_refused_without_contacting_the_server() {
    let (mut session, sent) = tool_session("{}", false);

    let error = session
        .call_read_tool("issue_add_comment", json!({"issue_key": "A-1"}))
        .unwrap_err();

    assert!(error.contains("not allowed"), "{error}");
    assert!(sent.lock().unwrap().is_empty());
}

#[test]
fn child_transport_round_trips_lines_and_kills_the_child_on_drop() {
    let mut transport = ChildTransport::spawn(Command::new("cat")).unwrap();
    let pid = transport.pid();

    transport.send(&json!({"jsonrpc": "2.0", "id": 1})).unwrap();
    let echoed = transport.recv(Duration::from_secs(5)).unwrap();
    assert_eq!(echoed["id"], 1);

    drop(transport);

    let still_running = Command::new("kill")
        .args(["-0", &pid.to_string()])
        .output()
        .unwrap()
        .status
        .success();
    assert!(!still_running, "child process leaked after drop");
}

#[test]
fn child_transport_reports_closed_stream_when_child_exits() {
    let mut command = Command::new("sh");
    command.args(["-c", "exit 0"]);
    let mut transport = ChildTransport::spawn(command).unwrap();

    let error = transport.recv(Duration::from_secs(5)).unwrap_err();

    assert!(matches!(error, TransportError::Closed(_)), "{error:?}");
}

/// By these words a connection is known to be of no use any more, and is made anew.
#[test]
fn child_transport_says_that_the_connection_is_gone_when_it_cannot_write() {
    let mut command = Command::new("sh");
    command.args(["-c", "exit 0"]);
    let mut transport = ChildTransport::spawn(command).unwrap();
    transport.recv(Duration::from_secs(5)).unwrap_err();

    let error = (0..50)
        .find_map(|_| {
            std::thread::sleep(Duration::from_millis(20));
            transport.send(&json!({"jsonrpc": "2.0", "id": 1})).err()
        })
        .expect("nobody reads any more");
    assert!(error.contains("MCP server closed"), "{error}");
}

#[test]
fn find_npx_searches_given_directories_then_nvm_installs() {
    let root = std::env::temp_dir().join(format!("work-noti-npx-{}", std::process::id()));
    let path_dir = root.join("bin");
    let nvm_dir = root.join(".nvm/versions/node/v20.1.0/bin");
    std::fs::create_dir_all(&path_dir).unwrap();
    std::fs::create_dir_all(&nvm_dir).unwrap();

    assert_eq!(find_npx(&[path_dir.clone()], Some(&root)), None);

    std::fs::write(nvm_dir.join("npx"), "#!/bin/sh\n").unwrap();
    assert_eq!(
        find_npx(&[path_dir.clone()], Some(&root)),
        Some(nvm_dir.join("npx"))
    );

    std::fs::write(path_dir.join("npx"), "#!/bin/sh\n").unwrap();
    assert_eq!(
        find_npx(&[path_dir.clone()], Some(&root)),
        Some(path_dir.join("npx"))
    );
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn find_npx_takes_the_newest_node_of_nvm() {
    let root = std::env::temp_dir().join(format!("work-noti-nvm-{}", std::process::id()));
    let folder = |version: &str| root.join(".nvm/versions/node").join(version).join("bin");
    for version in ["v9.11.2", "v20.9.0", "v20.10.0", "v8.17.0"] {
        std::fs::create_dir_all(folder(version)).unwrap();
        std::fs::write(folder(version).join("npx"), "#!/bin/sh\n").unwrap();
    }
    let found = find_npx(&[], Some(&root));
    let _ = std::fs::remove_dir_all(&root);
    // One that Homebrew installed comes first.
    if !["/opt/homebrew/bin/npx", "/usr/local/bin/npx"]
        .iter()
        .any(|npx| std::path::Path::new(npx).is_file())
    {
        assert_eq!(found, Some(folder("v20.10.0").join("npx")));
    }
}
