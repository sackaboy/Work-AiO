use serde_json::Value;

#[derive(Default)]
pub struct FramedJsonParser {
    buffer: Vec<u8>,
}

impl FramedJsonParser {
    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<Value>, String> {
        self.buffer.extend_from_slice(bytes);
        let mut messages = Vec::new();

        loop {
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

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}
