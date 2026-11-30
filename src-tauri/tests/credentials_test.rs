use work_noti::credentials::{
    ConnectionKind, ConnectionProfile, CredentialStore, MemoryCredentialStore,
};

#[test]
fn configuration_view_never_contains_token() {
    let mut store = MemoryCredentialStore::default();
    store
        .save(ConnectionKind::Jira, "highly-sensitive-token")
        .unwrap();

    let profile = ConnectionProfile::new(
        ConnectionKind::Jira,
        "http://mcp.example.test/jira",
        "carson",
    );
    let view = profile.view(store.has_secret(ConnectionKind::Jira).unwrap());
    let serialized = serde_json::to_string(&view).unwrap();

    assert!(view.configured);
    assert!(!serialized.contains("highly-sensitive-token"));
    assert!(!serialized.contains("token"));
}
