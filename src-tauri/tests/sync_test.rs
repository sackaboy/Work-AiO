use std::sync::Arc;

use work_noti::{
    adapters::FetchResult,
    models::{DomainEvent, EventKind, SyncHealth},
    repository::Repository,
    sync::SyncService,
};

fn assigned_event() -> DomainEvent {
    DomainEvent {
        kind: EventKind::NewAssignment,
        source_id: "WORK-1".into(),
        title: "Assigned".into(),
        url: "https://jira.test/WORK-1".into(),
        actor: Some("alex".into()),
        occurred_at: "2026-11-30T00:00:00Z".into(),
    }
}

#[test]
fn first_run_writes_snapshot_without_notifications() {
    let repository = Arc::new(Repository::in_memory().unwrap());
    let service = SyncService::new(repository.clone());

    let run = service
        .run_once(vec![FetchResult::available(vec![assigned_event()])])
        .unwrap();

    assert!(run.events.is_empty());
    assert!(
        repository
            .read_snapshot()
            .unwrap()
            .contains(&assigned_event().fingerprint())
    );
}

#[test]
fn assigned_issue_absent_from_old_snapshot_is_new_assignment() {
    let repository = Arc::new(Repository::in_memory().unwrap());
    let service = SyncService::new(repository);
    service
        .run_once(vec![FetchResult::available(vec![])])
        .unwrap();

    let run = service
        .run_once(vec![FetchResult::available(vec![assigned_event()])])
        .unwrap();

    assert_eq!(run.events, vec![assigned_event()]);
}

#[test]
fn missing_mentions_tool_marks_confluence_degraded() {
    let repository = Arc::new(Repository::in_memory().unwrap());
    let service = SyncService::new(repository);

    let run = service
        .run_once(vec![FetchResult::degraded("mentions capability missing")])
        .unwrap();

    assert_eq!(run.health, SyncHealth::Degraded);
}
