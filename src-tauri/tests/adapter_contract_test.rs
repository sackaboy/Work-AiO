use work_noti::{
    adapters::{confluence::ConfluenceAdapter, jira::JiraAdapter},
    mcp::client::ServerCapabilities,
    models::SyncHealth,
};

#[test]
fn jira_adapter_is_available_when_issue_search_is_exposed() {
    let adapter = JiraAdapter::from_capabilities(ServerCapabilities {
        readable_tools: vec!["search_issues".into()],
    });
    assert_eq!(adapter.health(), SyncHealth::Available);
}

#[test]
fn confluence_adapter_is_degraded_when_mentions_are_unavailable() {
    let adapter = ConfluenceAdapter::from_capabilities(ServerCapabilities {
        readable_tools: vec!["search_pages".into()],
    });
    assert_eq!(adapter.health(), SyncHealth::Degraded);
}
