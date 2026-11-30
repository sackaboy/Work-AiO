#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ServerCapabilities {
    pub readable_tools: Vec<String>,
}

pub struct McpClient;
use std::{
    io::{Read, Write},
    process::{Command, Stdio},
    sync::mpsc,
    time::Duration,
};

use serde_json::{Value, json};

use crate::{
    credentials::{ConnectionKind, ConnectionProfile},
    mcp::protocol::{FramedJsonParser, encode_message},
};

impl McpClient {
    pub fn read_only_tools(tool_names: impl IntoIterator<Item = String>) -> ServerCapabilities {
        let mut readable_tools = tool_names
            .into_iter()
            .filter(|name| is_read_only_tool(name))
            .collect::<Vec<_>>();
        readable_tools.sort();
        ServerCapabilities { readable_tools }
    }

    pub fn probe(profile: &ConnectionProfile, token: &str) -> Result<ServerCapabilities, String> {
        let headers = Self::headers(profile, token);
        let mut child = Command::new("npx")
            .args(["mcp-remote", &profile.endpoint, "--allow-http", "--header"])
            .arg(&headers[0])
            .arg("--header")
            .arg(&headers[1])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("could not start mcp-remote: {error}"))?;

        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| "MCP stdin unavailable".to_owned())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "MCP stdout unavailable".to_owned())?;
        let (sender, receiver) = mpsc::channel();

        std::thread::spawn(move || {
            let mut stdout = stdout;
            let mut parser = FramedJsonParser::default();
            let mut buffer = [0_u8; 4096];
            loop {
                match stdout.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(read) => match parser.push(&buffer[..read]) {
                        Ok(messages) => {
                            for message in messages {
                                if sender.send(Ok(message)).is_err() {
                                    return;
                                }
                            }
                        }
                        Err(error) => {
                            let _ = sender.send(Err(error));
                            return;
                        }
                    },
                    Err(error) => {
                        let _ = sender.send(Err(error.to_string()));
                        return;
                    }
                }
            }
        });

        write_message(
            &mut stdin,
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": {},
                    "clientInfo": { "name": "work-noti", "version": "0.1.0" }
                }
            }),
        )?;
        wait_for_result(&receiver, 1)?;

        write_message(
            &mut stdin,
            json!({"jsonrpc": "2.0", "method": "notifications/initialized"}),
        )?;
        write_message(
            &mut stdin,
            json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}),
        )?;

        let result = wait_for_result(&receiver, 2)?;
        let tool_names = result["tools"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|tool| tool["name"].as_str())
            .map(str::to_owned);
        let capabilities = Self::read_only_tools(tool_names);
        let _ = child.kill();
        let _ = child.wait();
        Ok(capabilities)
    }

    fn headers(profile: &ConnectionProfile, token: &str) -> [String; 2] {
        let prefix = match profile.kind {
            ConnectionKind::Jira => "x-confluence-jira",
            ConnectionKind::Confluence => "x-confluence-wiki",
        };
        [
            format!("{prefix}-username:{}", profile.username),
            format!("{prefix}-token:{token}"),
        ]
    }
}

fn write_message(stdin: &mut impl Write, message: Value) -> Result<(), String> {
    stdin
        .write_all(&encode_message(&message))
        .and_then(|()| stdin.flush())
        .map_err(|error| error.to_string())
}

fn wait_for_result(
    receiver: &mpsc::Receiver<Result<Value, String>>,
    id: i64,
) -> Result<Value, String> {
    loop {
        let message = receiver
            .recv_timeout(Duration::from_secs(15))
            .map_err(|_| "MCP server did not respond within 15 seconds".to_owned())??;
        if message["id"].as_i64() == Some(id) {
            if let Some(error) = message.get("error") {
                return Err(format!("MCP request failed: {error}"));
            }
            return message
                .get("result")
                .cloned()
                .ok_or_else(|| "MCP response omitted result".to_owned());
        }
    }
}

fn is_read_only_tool(name: &str) -> bool {
    let normalized = name.to_ascii_lowercase();
    let mutation = [
        "create",
        "update",
        "delete",
        "assign",
        "transition",
        "comment",
    ];
    let read_hint = ["get", "list", "search", "find", "read", "view"];
    !mutation.iter().any(|word| normalized.contains(word))
        && read_hint.iter().any(|word| normalized.contains(word))
}
