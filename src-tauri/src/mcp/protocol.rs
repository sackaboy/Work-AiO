use serde_json::Value;

/// Incremental JSON-RPC stream parser. MCP stdio servers (including
/// `mcp-remote`) send one JSON message per line; some servers use LSP-style
/// `Content-Length` frames, so both are accepted and may be mixed.
#[derive(Default)]
pub struct FramedJsonParser {
    buffer: Vec<u8>,
}

impl FramedJsonParser {
    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<Value>, String> {
        self.buffer.extend_from_slice(bytes);
        let mut messages = Vec::new();

        loop {
            let leading_whitespace = self
                .buffer
                .iter()
                .take_while(|byte| byte.is_ascii_whitespace())
                .count();
            self.buffer.drain(..leading_whitespace);
            if self.buffer.is_empty() {
                break;
            }

            if starts_with_ignore_case(&self.buffer, b"content-length") {
                let Some(header_end) = find_bytes(&self.buffer, b"\r\n\r\n") else {
                    break;
                };
                let header = std::str::from_utf8(&self.buffer[..header_end])
                    .map_err(|error| format!("invalid MCP header: {error}"))?;
                let content_length = header
                    .lines()
                    .find_map(|line| line.split_once(':'))
                    .filter(|(name, _)| name.eq_ignore_ascii_case("content-length"))
                    .map(|(_, value)| value.trim().parse::<usize>())
                    .transpose()
                    .map_err(|error| format!("invalid Content-Length: {error}"))?
                    .ok_or_else(|| "MCP message missing Content-Length".to_owned())?;
                let body_start = header_end + 4;
                let frame_end = body_start + content_length;

                if self.buffer.len() < frame_end {
                    break;
                }

                let body = self.buffer[body_start..frame_end].to_vec();
                self.buffer.drain(..frame_end);
                messages.push(serde_json::from_slice(&body).map_err(|error| error.to_string())?);
            } else {
                let Some(newline) = self.buffer.iter().position(|byte| *byte == b'\n') else {
                    break;
                };
                let line: Vec<u8> = self.buffer.drain(..=newline).collect();
                let line = line.trim_ascii();
                // Anything that is not a JSON object is log output, not protocol.
                if line.first() == Some(&b'{') {
                    messages.push(serde_json::from_slice(line).map_err(|error| error.to_string())?);
                }
            }
        }

        Ok(messages)
    }
}

pub fn encode_message(message: &Value) -> Vec<u8> {
    let body = serde_json::to_vec(message).expect("JSON-RPC messages must serialize");
    let mut framed = format!("Content-Length: {}\r\n\r\n", body.len()).into_bytes();
    framed.extend(body);
    framed
}

/// Newline-delimited encoding used by the MCP stdio transport.
pub fn encode_line_message(message: &Value) -> Vec<u8> {
    let mut line = serde_json::to_vec(message).expect("JSON-RPC messages must serialize");
    line.push(b'\n');
    line
}

fn starts_with_ignore_case(haystack: &[u8], prefix: &[u8]) -> bool {
    haystack.len() >= prefix.len() && haystack[..prefix.len()].eq_ignore_ascii_case(prefix)
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}
