use serde_json::json;
use work_noti::mcp::client::{McpClient, ToolDescriptor};
use work_noti::mcp::protocol::{FramedJsonParser, encode_line_message, encode_message};

#[test]
fn parser_decodes_two_concatenated_json_rpc_messages() {
    let first = encode_message(&json!({"jsonrpc": "2.0", "id": 1, "result": {}}));
    let second = encode_message(&json!({"jsonrpc": "2.0", "id": 2, "result": ["read"]}));
    let mut parser = FramedJsonParser::default();

    let messages = parser.push(&[first, second].concat()).unwrap();

    assert_eq!(messages.len(), 2);
    assert_eq!(messages[0]["id"], 1);
    assert_eq!(messages[1]["result"][0], "read");
}

#[test]
fn parser_keeps_incomplete_frame_until_remaining_bytes_arrive() {
    let frame = encode_message(&json!({"jsonrpc": "2.0", "id": 7, "result": true}));
    let split_at = frame.len() - 4;
    let mut parser = FramedJsonParser::default();

    assert!(parser.push(&frame[..split_at]).unwrap().is_empty());
    assert_eq!(parser.push(&frame[split_at..]).unwrap()[0]["id"], 7);
}

#[test]
fn parser_decodes_newline_delimited_messages_used_by_stdio_servers() {
    let first = encode_line_message(&json!({"jsonrpc": "2.0", "id": 1, "result": {}}));
    let second = encode_line_message(&json!({"jsonrpc": "2.0", "id": 2, "result": ["read"]}));
    let mut parser = FramedJsonParser::default();

    let messages = parser.push(&[first, second].concat()).unwrap();

    assert_eq!(messages.len(), 2);
    assert_eq!(messages[1]["result"][0], "read");
}

#[test]
fn line_encoding_is_single_line_json_with_trailing_newline() {
    let encoded = encode_line_message(&json!({"jsonrpc": "2.0", "id": 3, "params": {"a": "x\ny"}}));
    let text = String::from_utf8(encoded).unwrap();

    assert!(text.ends_with('\n'));
    assert_eq!(
        text.matches('\n').count(),
        1,
        "embedded newlines must be escaped"
    );
}

#[test]
fn line_parser_waits_for_newline_and_skips_non_json_log_lines() {
    let mut parser = FramedJsonParser::default();

    assert!(
        parser
            .push(br#"{"jsonrpc":"2.0","id":4,"result":"#)
            .unwrap()
            .is_empty()
    );
    let messages = parser
        .push(b"true}\n[mcp-remote] connected\n{\"jsonrpc\":\"2.0\",\"id\":5}\n")
        .unwrap();

    assert_eq!(messages.len(), 2);
    assert_eq!(messages[0]["id"], 4);
    assert_eq!(messages[1]["id"], 5);
}

#[test]
fn parser_handles_mixed_stream_split_in_small_chunks() {
    let mut stream = encode_line_message(&json!({"id": 1}));
    stream.extend(encode_message(&json!({"id": 2})));
    let mut parser = FramedJsonParser::default();
    let mut ids = Vec::new();

    for chunk in stream.chunks(3) {
        for message in parser.push(chunk).unwrap() {
            ids.push(message["id"].as_i64().unwrap());
        }
    }

    assert_eq!(ids, vec![1, 2]);
}

#[test]
fn capability_filter_keeps_only_whitelisted_read_tools() {
    let capabilities = McpClient::read_only_tools(
        [
            "jql_search",
            "create_issue",
            "get_issue",
            "issue_add_comment",
            "get_page",
        ]
        .map(ToolDescriptor::named),
    );

    let names = capabilities
        .readable_tools
        .iter()
        .map(|tool| tool.name.as_str())
        .collect::<Vec<_>>();
    assert_eq!(names, vec!["get_issue", "jql_search"]);
}
