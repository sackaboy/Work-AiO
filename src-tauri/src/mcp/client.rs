use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc,
    time::{Duration, Instant},
};

use serde_json::{Value, json};

use crate::{
    credentials::{ConnectionKind, ConnectionProfile},
    mcp::protocol::{FramedJsonParser, encode_line_message},
};

/// Pinned so the transport behaviour verified in development is the one shipped.
pub const MCP_REMOTE_PACKAGE: &str = "mcp-remote@0.17.2";
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);
const STARTUP_TIMEOUT: Duration = Duration::from_secs(90);

/// Only these tools may ever be invoked. Matching is exact on purpose: guessing
/// from substrings of names could let a mutating tool through.
pub const READ_TOOLS: [&str; 8] = [
    "myself",
    "jql_search",
    "get_issue",
    "issue_get_comments",
    "cql_search",
    "get_page_by_id",
    "get_page_comments",
    "get_page_user_mentions",
];

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ToolDescriptor {
    pub name: String,
    pub input_schema: Value,
}

impl ToolDescriptor {
    pub fn named(name: &str) -> Self {
        Self {
            name: name.to_owned(),
            input_schema: json!({}),
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ServerCapabilities {
    pub readable_tools: Vec<ToolDescriptor>,
}

impl ServerCapabilities {
    pub fn tool(&self, name: &str) -> Option<&ToolDescriptor> {
        self.readable_tools.iter().find(|tool| tool.name == name)
    }

    pub fn accepts_param(&self, tool: &str, param: &str) -> bool {
        self.tool(tool)
            .is_some_and(|tool| tool.input_schema["properties"].get(param).is_some())
    }
}

#[derive(Debug)]
pub enum TransportError {
    Timeout,
    Closed(String),
}

pub trait Transport {
    fn send(&mut self, message: &Value) -> Result<(), String>;
    fn recv(&mut self, timeout: Duration) -> Result<Value, TransportError>;
}

/// Invokes whitelisted read-only tools and returns the parsed JSON result.
pub trait ReadTools {
    fn call_read_tool(&mut self, name: &str, arguments: Value) -> Result<Value, String>;
}

pub struct McpSession<T: Transport> {
    transport: T,
    next_id: i64,
    timeout: Duration,
    secrets: Vec<String>,
}

impl<T: Transport> McpSession<T> {
    pub fn new(transport: T, timeout: Duration) -> Self {
        Self {
            transport,
            next_id: 1,
            timeout,
            secrets: Vec::new(),
        }
    }

    /// Values removed from every error message before it leaves this module.
    pub fn with_secrets(mut self, secrets: impl IntoIterator<Item = String>) -> Self {
        self.secrets = secrets
            .into_iter()
            .filter(|secret| !secret.is_empty())
            .collect();
        self
    }

    pub fn set_timeout(&mut self, timeout: Duration) {
        self.timeout = timeout;
    }

    pub fn initialize(&mut self) -> Result<(), String> {
        self.request(
            "initialize",
            json!({
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": { "name": "work-noti", "version": env!("CARGO_PKG_VERSION") }
            }),
        )?;
        self.transport
            .send(&json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
    }

    pub fn list_tools(&mut self) -> Result<Vec<ToolDescriptor>, String> {
        let mut tools = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let params = match &cursor {
                Some(cursor) => json!({ "cursor": cursor }),
                None => json!({}),
            };
            let result = self.request("tools/list", params)?;
            for tool in result["tools"].as_array().into_iter().flatten() {
                if let Some(name) = tool["name"].as_str() {
                    tools.push(ToolDescriptor {
                        name: name.to_owned(),
                        input_schema: tool["inputSchema"].clone(),
                    });
                }
            }
            match result["nextCursor"].as_str() {
                Some(next) if !next.is_empty() => cursor = Some(next.to_owned()),
                _ => return Ok(tools),
            }
        }
    }

    fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id;
        self.next_id += 1;
        self.transport.send(&json!({
            "jsonrpc": "2.0", "id": id, "method": method, "params": params
        }))?;

        // One deadline for the whole request: unrelated traffic cannot extend it.
        let deadline = Instant::now() + self.timeout;
        let timed_out = || {
            format!(
                "MCP server did not respond within {} seconds",
                self.timeout.as_secs().max(1)
            )
        };
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(timed_out());
            }
            let message = match self.transport.recv(remaining) {
                Ok(message) => message,
                Err(TransportError::Timeout) => return Err(timed_out()),
                Err(TransportError::Closed(reason)) => return Err(self.redact(&reason)),
            };
            if message["id"].as_i64() != Some(id) || message.get("method").is_some() {
                continue;
            }
            if let Some(error) = message.get("error") {
                return Err(self.redact(&format!("MCP request failed: {error}")));
            }
            return message
                .get("result")
                .cloned()
                .ok_or_else(|| "MCP response omitted result".to_owned());
        }
    }

    fn redact(&self, text: &str) -> String {
        self.secrets.iter().fold(text.to_owned(), |text, secret| {
            text.replace(secret.as_str(), "[redacted]")
        })
    }
}

impl<T: Transport> ReadTools for McpSession<T> {
    fn call_read_tool(&mut self, name: &str, arguments: Value) -> Result<Value, String> {
        if !READ_TOOLS.contains(&name) {
            return Err(format!(
                "tool `{name}` is not allowed: only read tools may be called"
            ));
        }
        let result = self.request("tools/call", json!({"name": name, "arguments": arguments}))?;
        if let Some(structured) = result.get("structuredContent").filter(|v| !v.is_null()) {
            return Ok(structured.clone());
        }
        let text = result["content"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|part| part["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n");
        if result["isError"].as_bool() == Some(true) {
            return Err(self.redact(&text));
        }
        Ok(serde_json::from_str(&text).unwrap_or(Value::String(text)))
    }
}

/// Talks to a child process over newline-delimited JSON. The child is always
/// killed and reaped on drop, whichever path ended the session.
pub struct ChildTransport {
    child: Child,
    stdin: Option<ChildStdin>,
    receiver: mpsc::Receiver<Result<Value, String>>,
}

impl ChildTransport {
    pub fn spawn(mut command: Command) -> Result<Self, String> {
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("could not start MCP process: {error}"))?;
        let stdin = child.stdin.take();
        let mut stdout = child
            .stdout
            .take()
            .ok_or_else(|| "MCP stdout unavailable".to_owned())?;
        let (sender, receiver) = mpsc::channel();

        std::thread::spawn(move || {
            let mut parser = FramedJsonParser::default();
            let mut buffer = [0_u8; 4096];
            loop {
                match stdout.read(&mut buffer) {
                    Ok(0) => {
                        let _ = sender.send(Err("MCP server closed the connection".to_owned()));
                        return;
                    }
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

        Ok(Self {
            child,
            stdin,
            receiver,
        })
    }

    pub fn pid(&self) -> u32 {
        self.child.id()
    }
}

impl Transport for ChildTransport {
    fn send(&mut self, message: &Value) -> Result<(), String> {
        let stdin = self
            .stdin
            .as_mut()
            .ok_or_else(|| "MCP stdin unavailable".to_owned())?;
        stdin
            .write_all(&encode_line_message(message))
            .and_then(|()| stdin.flush())
            .map_err(|error| format!("MCP server closed the connection: {error}"))
    }

    fn recv(&mut self, timeout: Duration) -> Result<Value, TransportError> {
        match self.receiver.recv_timeout(timeout) {
            Ok(Ok(message)) => Ok(message),
            Ok(Err(reason)) => Err(TransportError::Closed(reason)),
            Err(mpsc::RecvTimeoutError::Timeout) => Err(TransportError::Timeout),
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(TransportError::Closed(
                "MCP server closed the connection".to_owned(),
            )),
        }
    }
}

impl Drop for ChildTransport {
    fn drop(&mut self) {
        self.stdin.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub struct McpClient;

impl McpClient {
    pub fn read_only_tools(tools: impl IntoIterator<Item = ToolDescriptor>) -> ServerCapabilities {
        let mut readable_tools = tools
            .into_iter()
            .filter(|tool| READ_TOOLS.contains(&tool.name.as_str()))
            .collect::<Vec<_>>();
        readable_tools.sort_by(|a, b| a.name.cmp(&b.name));
        ServerCapabilities { readable_tools }
    }

    /// Starts `mcp-remote` and completes the MCP handshake. Credentials reach the
    /// child through environment variables that `mcp-remote` expands into its
    /// headers, so they never appear in the process arguments.
    pub fn connect(
        profile: &ConnectionProfile,
        token: &str,
    ) -> Result<McpSession<ChildTransport>, String> {
        let npx = resolve_npx()?;
        let prefix = match profile.kind {
            ConnectionKind::Jira => "x-confluence-jira",
            ConnectionKind::Confluence => "x-confluence-wiki",
        };
        let mut command = Command::new(&npx);
        command.args(["--yes", MCP_REMOTE_PACKAGE, profile.endpoint.trim()]);
        if profile.endpoint.trim().starts_with("http://") {
            command.arg("--allow-http");
        }
        command
            .arg("--header")
            .arg(format!("{prefix}-username:${{WORK_NOTI_MCP_USER}}"))
            .arg("--header")
            .arg(format!("{prefix}-token:${{WORK_NOTI_MCP_TOKEN}}"))
            .env("WORK_NOTI_MCP_USER", profile.username.trim())
            .env("WORK_NOTI_MCP_TOKEN", token)
            .env("PATH", child_path(&npx));

        let transport = ChildTransport::spawn(command)?;
        let mut session =
            McpSession::new(transport, STARTUP_TIMEOUT).with_secrets([token.to_owned()]);
        session.initialize()?;
        session.set_timeout(DEFAULT_TIMEOUT);
        Ok(session)
    }

    pub fn probe(profile: &ConnectionProfile, token: &str) -> Result<ServerCapabilities, String> {
        let mut session = Self::connect(profile, token)?;
        let tools = session.list_tools()?;
        Ok(Self::read_only_tools(tools))
    }
}

/// Finds `npx` for apps launched from Finder, whose PATH is minimal.
pub fn resolve_npx() -> Result<PathBuf, String> {
    if let Some(explicit) = std::env::var_os("WORK_NOTI_NPX") {
        return Ok(PathBuf::from(explicit));
    }
    let path_dirs = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect::<Vec<_>>())
        .unwrap_or_default();
    let home = std::env::var_os("HOME").map(PathBuf::from);
    find_npx(&path_dirs, home.as_deref()).ok_or_else(|| {
        "could not find npx; install Node.js or set WORK_NOTI_NPX to its path".to_owned()
    })
}

pub fn find_npx(path_dirs: &[PathBuf], home: Option<&Path>) -> Option<PathBuf> {
    let mut directories = path_dirs.to_vec();
    directories.push(PathBuf::from("/opt/homebrew/bin"));
    directories.push(PathBuf::from("/usr/local/bin"));
    if let Some(home) = home {
        directories.push(home.join(".volta/bin"));
        if let Ok(entries) = std::fs::read_dir(home.join(".nvm/versions/node")) {
            let mut versions = entries
                .filter_map(Result::ok)
                .map(|entry| entry.path().join("bin"))
                .collect::<Vec<_>>();
            versions.sort_by_key(|folder| std::cmp::Reverse(node_version(folder)));
            directories.extend(versions);
        }
    }
    directories
        .into_iter()
        .map(|directory| directory.join("npx"))
        .find(|candidate| candidate.is_file())
}

/// `…/v20.10.0/bin` as numbers, since as text 9 comes after 20.
fn node_version(folder: &Path) -> Vec<u32> {
    let name = folder.parent().and_then(Path::file_name);
    let name = name.unwrap_or_default().to_string_lossy();
    let parts = name.trim_start_matches('v').split('.');
    parts.map(|part| part.parse().unwrap_or(0)).collect()
}

/// `npx` is a `#!/usr/bin/env node` script, so its directory must be on PATH.
fn child_path(npx: &Path) -> std::ffi::OsString {
    let mut paths = npx
        .parent()
        .map(|parent| vec![parent.to_path_buf()])
        .unwrap_or_default();
    if let Some(existing) = std::env::var_os("PATH") {
        paths.extend(std::env::split_paths(&existing));
    }
    paths.extend(["/usr/bin", "/bin"].map(PathBuf::from));
    std::env::join_paths(paths).unwrap_or_default()
}
