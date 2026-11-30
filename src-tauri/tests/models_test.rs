use work_noti::models::{BookmarkKind, DomainEvent, EventKind};

fn assignment_event() -> DomainEvent {
    DomainEvent {
        kind: EventKind::NewAssignment,
        source_id: "PROJ-42".to_owned(),
        title: "Review release checklist".to_owned(),
        url: "https://jira.example.test/browse/PROJ-42".to_owned(),
        actor: Some("teammate".to_owned()),
        occurred_at: "2026-11-30T10:00:00Z".to_owned(),
    }
}

#[test]
fn bookmark_kind_serializes_to_stable_wire_value() {
    assert_eq!(
        serde_json::to_string(&BookmarkKind::JiraJql).unwrap(),
        "\"jira_jql\""
    );
}

#[test]
fn event_fingerprint_is_stable_for_same_payload() {
    assert_eq!(
        assignment_event().fingerprint(),
        assignment_event().fingerprint()
    );
}

#[test]
fn event_fingerprint_changes_when_event_identity_changes() {
    let mut different = assignment_event();
    different.source_id = "PROJ-43".to_owned();

    assert_ne!(assignment_event().fingerprint(), different.fingerprint());
}
