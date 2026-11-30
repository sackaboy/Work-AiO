use std::{
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

use chrono::{TimeZone, Utc};
use rusqlite::Connection;
use work_noti::{
    credentials::{ConnectionKind, ConnectionProfile},
    models::{EventKind, SourceScope},
    repository::Repository,
    settings::SettingsInput,
};

fn input(since: &str, interval: u32) -> SettingsInput {
    SettingsInput {
        assignment_since: since.to_owned(),
        poll_interval_seconds: interval,
        enabled_types: vec![EventKind::NewAssignment, EventKind::NewComment],
    }
}

fn temp_db(name: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    std::env::temp_dir().join(format!("work-noti-{name}-{nanos}.sqlite"))
}

#[test]
fn defaults_start_at_first_load_and_stay_stable() {
    let repository = Repository::in_memory().unwrap();
    let first_load = Utc.with_ymd_and_hms(2026, 11, 30, 2, 0, 0).unwrap();
    let later = Utc.with_ymd_and_hms(2026, 12, 5, 2, 0, 0).unwrap();

    let defaults = repository.get_settings_at(first_load).unwrap();
    assert_eq!(defaults.assignment_since_utc, "2026-11-30T02:00:00Z");
    assert_eq!(defaults.poll_interval_seconds, 300);
    assert_eq!(defaults.enabled_types.len(), 4);

    let again = repository.get_settings_at(later).unwrap();
    assert_eq!(again.assignment_since_utc, "2026-11-30T02:00:00Z");
}

#[test]
fn settings_round_trip_after_reopening_sqlite() {
    let path = temp_db("round-trip");
    {
        let repository = Repository::new(Connection::open(&path).unwrap()).unwrap();
        repository
            .save_settings(input("2026-11-30T09:00:00+07:00", 600))
            .unwrap();
    }

    let reopened = Repository::new(Connection::open(&path).unwrap()).unwrap();
    let settings = reopened.get_settings_at(Utc::now()).unwrap();
    let _ = std::fs::remove_file(&path);

    assert_eq!(settings.assignment_since_utc, "2026-11-30T02:00:00Z");
    assert_eq!(settings.poll_interval_seconds, 600);
    assert_eq!(
        settings.enabled_types,
        vec![EventKind::NewAssignment, EventKind::NewComment]
    );
}

#[test]
fn equivalent_timezones_store_the_same_utc_cutoff() {
    let repository = Repository::in_memory().unwrap();
    let from_vietnam = repository
        .save_settings(input("2026-11-30T09:00:00+07:00", 300))
        .unwrap();
    let from_utc = repository
        .save_settings(input("2026-11-30T02:00:00Z", 300))
        .unwrap();
    let from_new_york = repository
        .save_settings(input("2026-11-29T21:00:00-05:00", 300))
        .unwrap();

    assert_eq!(from_vietnam.assignment_since_utc, "2026-11-30T02:00:00Z");
    assert_eq!(from_utc.assignment_since_utc, "2026-11-30T02:00:00Z");
    assert_eq!(from_new_york.assignment_since_utc, "2026-11-30T02:00:00Z");
}

#[test]
fn rejects_invalid_dates_and_intervals() {
    let repository = Repository::in_memory().unwrap();

    assert!(repository.save_settings(input("not-a-date", 300)).is_err());
    assert!(
        repository
            .save_settings(input("2026-11-30T09:00:00", 300))
            .is_err(),
        "a cutoff without timezone offset is ambiguous"
    );
    assert!(
        repository
            .save_settings(input("2026-11-30T02:00:00Z", 59))
            .is_err()
    );
    assert!(
        repository
            .save_settings(input("2026-11-30T02:00:00Z", 3601))
            .is_err()
    );
    assert!(
        repository
            .save_settings(input("2026-11-30T02:00:00Z", 60))
            .is_ok()
    );
    assert!(
        repository
            .save_settings(input("2026-11-30T02:00:00Z", 3600))
            .is_ok()
    );
}

#[test]
fn rejected_save_keeps_previous_settings() {
    let repository = Repository::in_memory().unwrap();
    repository
        .save_settings(input("2026-11-30T02:00:00Z", 600))
        .unwrap();

    assert!(repository.save_settings(input("garbage", 120)).is_err());

    let settings = repository.get_settings_at(Utc::now()).unwrap();
    assert_eq!(settings.poll_interval_seconds, 600);
}

#[test]
fn duplicate_event_types_are_collapsed() {
    let repository = Repository::in_memory().unwrap();
    let saved = repository
        .save_settings(SettingsInput {
            assignment_since: "2026-11-30T02:00:00Z".to_owned(),
            poll_interval_seconds: 300,
            enabled_types: vec![EventKind::NewComment, EventKind::NewComment],
        })
        .unwrap();

    assert_eq!(saved.enabled_types, vec![EventKind::NewComment]);
}

#[test]
fn profiles_persist_without_any_token_field() {
    let path = temp_db("profiles");
    {
        let repository = Repository::new(Connection::open(&path).unwrap()).unwrap();
        repository
            .save_profile(&ConnectionProfile::new(
                ConnectionKind::Jira,
                "https://jira.example.test/mcp",
                "carson",
            ))
            .unwrap();
    }

    let reopened = Repository::new(Connection::open(&path).unwrap()).unwrap();
    let profiles = reopened.list_profiles().unwrap();
    let _ = std::fs::remove_file(&path);

    assert_eq!(profiles.len(), 1);
    assert_eq!(profiles[0].username, "carson");
    assert_eq!(profiles[0].endpoint, "https://jira.example.test/mcp");
}

#[test]
fn checkpoints_are_isolated_per_account_and_source() {
    let repository = Repository::in_memory().unwrap();
    let carson_jira = SourceScope::new("carson", "https://jira.example.test", "jira_assignments");
    let alex_jira = SourceScope::new("alex", "https://jira.example.test", "jira_assignments");
    let carson_wiki = SourceScope::new("carson", "https://wiki.example.test", "wiki_mentions");

    repository
        .set_checkpoint(&carson_jira, "2026-11-30T03:00:00Z")
        .unwrap();

    assert_eq!(
        repository.checkpoint(&carson_jira).unwrap().as_deref(),
        Some("2026-11-30T03:00:00Z")
    );
    assert_eq!(repository.checkpoint(&alex_jira).unwrap(), None);
    assert_eq!(repository.checkpoint(&carson_wiki).unwrap(), None);
}

#[test]
fn future_cutoff_is_reported_as_scheduled() {
    use work_noti::settings::{AssignmentStatus, SettingsView};

    let repository = Repository::in_memory().unwrap();
    let now = Utc.with_ymd_and_hms(2026, 11, 30, 2, 0, 0).unwrap();
    let future = repository
        .save_settings(input("2026-12-01T09:00:00+07:00", 300))
        .unwrap();
    let past = repository
        .save_settings(input("2026-11-29T09:00:00+07:00", 300))
        .unwrap();

    let scheduled = SettingsView::build(future, vec![], now, |_| false).unwrap();
    let active = SettingsView::build(past, vec![], now, |_| false).unwrap();

    assert_eq!(scheduled.assignment_status, AssignmentStatus::Scheduled);
    assert_eq!(active.assignment_status, AssignmentStatus::Active);
}

#[test]
fn upgrading_a_version_one_database_keeps_existing_data() {
    let path = temp_db("upgrade");
    {
        let connection = Connection::open(&path).unwrap();
        connection
            .execute_batch(include_str!("../migrations/001_initial.sql"))
            .unwrap();
        connection
            .execute(
                "INSERT INTO app_settings (key, value) VALUES ('sync_initialized', 'true')",
                [],
            )
            .unwrap();
    }

    let repository = Repository::new(Connection::open(&path).unwrap()).unwrap();
    let initialized = repository.is_sync_initialized().unwrap();
    let defaults = repository.get_settings_at(Utc::now()).unwrap();
    let _ = std::fs::remove_file(&path);

    assert!(initialized);
    assert_eq!(defaults.poll_interval_seconds, 300);
}
