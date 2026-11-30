use work_noti::{
    models::{BookmarkKind, DomainEvent, EventKind},
    repository::{BookmarkDraft, Repository},
};

#[test]
fn rejects_empty_jql_bookmark() {
    let repository = Repository::in_memory().unwrap();
    let result = repository.save_bookmark(BookmarkDraft {
        folder_id: None,
        kind: BookmarkKind::JiraJql,
        title: "Empty query".to_owned(),
        target: "   ".to_owned(),
    });

    assert_eq!(result.unwrap_err(), "JQL bookmark cannot be empty");
}

#[test]
fn snapshot_round_trips_event_fingerprints() {
    let repository = Repository::in_memory().unwrap();
    let event = DomainEvent {
        kind: EventKind::NewAssignment,
        source_id: "PROJ-42".to_owned(),
        title: "Review".to_owned(),
        url: "https://jira.example.test/browse/PROJ-42".to_owned(),
        actor: None,
        occurred_at: "2026-11-30T10:00:00Z".to_owned(),
    };

    repository.write_snapshot([event.fingerprint()]).unwrap();

    assert!(
        repository
            .read_snapshot()
            .unwrap()
            .contains(&event.fingerprint())
    );
}
