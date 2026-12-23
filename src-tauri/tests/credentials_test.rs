use work_noti::{
    credentials::{
        ConnectionKind, ConnectionProfile, CredentialStore, MemoryCredentialStore,
        SqliteCredentialStore,
    },
    repository::Repository,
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

#[test]
fn tokens_are_kept_in_the_database_for_their_username() {
    let path = std::env::temp_dir().join(format!("work-noti-tokens-{}", std::process::id()));
    let _ = std::fs::remove_file(&path);
    let open = || Repository::new(rusqlite::Connection::open(&path).unwrap()).unwrap();
    let load = |repository: &Repository, username, kind| {
        SqliteCredentialStore::new(repository, username)
            .load(kind)
            .unwrap()
    };
    let repository = open();
    let mut carson = SqliteCredentialStore::new(&repository, " carson ");
    carson.save(ConnectionKind::Jira, "first").unwrap();
    carson.save(ConnectionKind::Jira, "second").unwrap();
    carson.save(ConnectionKind::Confluence, "wiki").unwrap();
    carson.delete(ConnectionKind::Confluence).unwrap();

    let repository = open();
    let jira = load(&repository, "carson", ConnectionKind::Jira);
    assert_eq!(jira.as_deref(), Some("second"));
    assert_eq!(load(&repository, "alex", ConnectionKind::Jira), None);
    assert_eq!(
        load(&repository, "carson", ConnectionKind::Confluence),
        None
    );
    std::fs::remove_file(&path).unwrap();
}
