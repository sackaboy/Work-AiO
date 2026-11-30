use serde_json::json;
use work_noti::mcp::client::McpClient;
use work_noti::mcp::protocol::{FramedJsonParser, encode_message};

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
fn capability_filter_keeps_only_read_only_tools() {
    let capabilities = McpClient::read_only_tools([
        "search_issues".to_owned(),
        "create_issue".to_owned(),
        "get_page".to_owned(),
        "add_comment".to_owned(),
    ]);

    assert_eq!(
        capabilities.readable_tools,
        vec!["get_page", "search_issues"]
    );
}
