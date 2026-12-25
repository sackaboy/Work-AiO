use std::{
    collections::HashSet,
    sync::{Arc, Mutex, mpsc},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use chrono::{DateTime, TimeZone, Utc};
use rusqlite::Connection;
use work_noti::{
    activity::{NewActivity, NotifyPlan, SectionCommit},
    adapters::{
        Capability,
        confluence::MentionHit,
        jira::{AssignmentChange, AssignmentScan, CommentEntry, CurrentUser, Ticket},
    },
    models::{DomainEvent, EventKind, SourceScope, SyncHealth},
    notify::{Notification, Notifier},
    repository::Repository,
    settings::{SettingsInput, format_utc},
    sync::{ConfluenceSource, JiraSource, SyncEngine, SyncSources},
};

fn at(hour: u32, minute: u32, second: u32) -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 11, 30, hour, minute, second)
        .unwrap()
}

// ---------- fakes ----------

#[derive(Default)]
struct RecordingNotifier {
    sent: Mutex<Vec<Notification>>,
    fail: bool,
    attempts: Mutex<u32>,
}

impl Notifier for RecordingNotifier {
    fn notify(&self, notification: &Notification) -> Result<(), String> {
        *self.attempts.lock().unwrap() += 1;
        if self.fail {
            return Err("notification permission denied".to_owned());
        }
        self.sent.lock().unwrap().push(notification.clone());
        Ok(())
    }
}

#[derive(Default)]
struct JiraState {
    changes: Vec<AssignmentChange>,
    complete: bool,
    assigned_open: Vec<Ticket>,
    delegated: Vec<Ticket>,
    comments: Vec<CommentEntry>,
    failing: HashSet<&'static str>,
    calls: Vec<String>,
}

#[derive(Clone)]
struct FakeJira {
    state: Arc<Mutex<JiraState>>,
    history: Capability,
    username: String,
}

impl FakeJira {
    fn new(username: &str) -> Self {
        Self {
            state: Arc::new(Mutex::new(JiraState {
                complete: true,
                ..JiraState::default()
            })),
            history: Capability::yes(),
            username: username.to_owned(),
        }
    }

    fn call(&self, name: &'static str) -> Result<(), String> {
        let mut state = self.state.lock().unwrap();
        state.calls.push(name.to_owned());
        if state.failing.contains(name) {
            return Err(format!("{name} failed: 503"));
        }
        Ok(())
    }

    fn calls_named(&self, prefix: &str) -> Vec<String> {
        self.state
            .lock()
            .unwrap()
            .calls
            .iter()
            .filter(|call| call.starts_with(prefix))
            .cloned()
            .collect()
    }
}

impl JiraSource for FakeJira {
    fn endpoint(&self) -> String {
        "https://jira.example.test/mcp".to_owned()
    }
    fn username(&self) -> String {
        self.username.clone()
    }
    fn history(&self) -> Capability {
        self.history.clone()
    }
    fn current_user(&mut self) -> Result<CurrentUser, String> {
        Ok(CurrentUser {
            identifiers: vec!["JIRAUSER1".to_owned()],
            display_name: "Carson Example".to_owned(),
        })
    }
    fn assignments_since(
        &mut self,
        _user: &CurrentUser,
        since: DateTime<Utc>,
    ) -> Result<AssignmentScan, String> {
        let mut state = self.state.lock().unwrap();
        state
            .calls
            .push(format!("assignments_since {}", format_utc(since)));
        if state.failing.contains("assignments_since") {
            return Err("assignments_since failed: 503".to_owned());
        }
        // Behave like a server that returns everything it knows; the engine must
        // apply the exact cutoff itself.
        Ok(AssignmentScan {
            changes: state.changes.clone(),
            complete: state.complete,
        })
    }
    fn assigned_open(&mut self) -> Result<Vec<Ticket>, String> {
        self.call("assigned_open")?;
        Ok(self.state.lock().unwrap().assigned_open.clone())
    }
    fn delegated(&mut self) -> Result<Vec<Ticket>, String> {
        self.call("delegated")?;
        Ok(self.state.lock().unwrap().delegated.clone())
    }
    fn comments_since(
        &mut self,
        _user: &CurrentUser,
        since: DateTime<Utc>,
    ) -> Result<Vec<CommentEntry>, String> {
        let mut state = self.state.lock().unwrap();
        state
            .calls
            .push(format!("comments_since {}", format_utc(since)));
        Ok(state.comments.clone())
    }
}

#[derive(Clone, Default)]
struct FakeWiki {
    hits: Arc<Mutex<Vec<MentionHit>>>,
    calls: Arc<Mutex<Vec<String>>>,
}

impl ConfluenceSource for FakeWiki {
    fn endpoint(&self) -> String {
        "https://wiki.example.test/mcp".to_owned()
    }
    fn username(&self) -> String {
        "carson".to_owned()
    }
    fn mentions(&self) -> Capability {
        Capability::yes()
    }
    fn mentions_since(&mut self, since: DateTime<Utc>) -> Result<Vec<MentionHit>, String> {
        self.calls.lock().unwrap().push(format_utc(since));
        Ok(self.hits.lock().unwrap().clone())
    }
}

struct Sources {
    jira: Option<FakeJira>,
    wiki: Option<FakeWiki>,
    jira_error: Option<String>,
}

impl SyncSources for Sources {
    fn jira(&mut self) -> Result<Option<&mut dyn JiraSource>, String> {
        if let Some(error) = &self.jira_error {
            return Err(error.clone());
        }
        Ok(self.jira.as_mut().map(|jira| jira as &mut dyn JiraSource))
    }
    fn confluence(&mut self) -> Result<Option<&mut dyn ConfluenceSource>, String> {
        Ok(self
            .wiki
            .as_mut()
            .map(|wiki| wiki as &mut dyn ConfluenceSource))
    }
}

fn jira_only(jira: &FakeJira) -> Sources {
    Sources {
        jira: Some(jira.clone()),
        wiki: None,
        jira_error: None,
    }
}

// ---------- helpers ----------

fn change(history_id: &str, issue: &str, when: DateTime<Utc>) -> AssignmentChange {
    AssignmentChange {
        history_id: history_id.to_owned(),
        issue_key: issue.to_owned(),
        assignee_id: "JIRAUSER1".to_owned(),
        assigned_at_utc: format_utc(when),
        summary: format!("Summary of {issue}"),
    }
}

fn ticket(key: &str, status: &str) -> Ticket {
    Ticket {
        key: key.to_owned(),
        summary: format!("Summary of {key}"),
        status: status.to_owned(),
        priority: None,
        assignee: Some("Alex".to_owned()),
        reporter: None,
        updated_utc: Some(format_utc(at(3, 0, 0))),
    }
}

fn set_settings(repository: &Repository, since: &str, types: &[EventKind]) {
    repository
        .save_settings(SettingsInput {
            assignment_since: since.to_owned(),
            poll_interval_seconds: 300,
            enabled_types: types.to_vec(),
        })
        .unwrap();
}

fn assignments_only(repository: &Repository, since: &str) {
    set_settings(repository, since, &[EventKind::NewAssignment]);
}

fn setup() -> (Arc<Repository>, Arc<RecordingNotifier>, SyncEngine) {
    let repository = Arc::new(Repository::in_memory().unwrap());
    let notifier = Arc::new(RecordingNotifier::default());
    let engine = SyncEngine::new(repository.clone(), notifier.clone());
    (repository, notifier, engine)
}

fn sent(notifier: &RecordingNotifier) -> Vec<Notification> {
    notifier.sent.lock().unwrap().clone()
}

// ---------- assignment cutoff ----------

#[test]
fn only_assignments_at_or_after_the_cutoff_become_events() {
    let (repository, notifier, engine) = setup();
    assignments_only(&repository, "2026-11-30T02:00:00Z");
    let jira = FakeJira::new("carson");
    jira.state.lock().unwrap().changes = vec![
        change("h1", "OLD-1", at(1, 59, 59)),
        change("h2", "EDGE-2", at(2, 0, 0)),
        change("h3", "NEW-3", at(3, 0, 0)),
    ];

    let summary = engine.run(&mut jira_only(&jira), at(4, 0, 0)).unwrap();

    assert_eq!(summary.new_events, 2);
    let titles = repository
        .list_activity(None, 50)
        .unwrap()
        .items
        .into_iter()
        .map(|entry| entry.event.source_id)
        .collect::<Vec<_>>();
    assert!(titles.contains(&"EDGE-2".to_owned()));
    assert!(titles.contains(&"NEW-3".to_owned()));
    assert!(!titles.contains(&"OLD-1".to_owned()));
    assert!(!sent(&notifier).is_empty());
}

#[test]
fn reassigning_the_same_ticket_creates_a_second_event_per_history_id() {
    let (repository, notifier, engine) = setup();
    assignments_only(&repository, "2026-11-30T02:00:00Z");
    let jira = FakeJira::new("carson");
    engine.run(&mut jira_only(&jira), at(4, 0, 0)).unwrap();

    jira.state.lock().unwrap().changes = vec![
        change("h10", "SAME-1", at(4, 1, 0)),
        change("h11", "SAME-1", at(4, 5, 0)),
    ];
    let summary = engine.run(&mut jira_only(&jira), at(4, 10, 0)).unwrap();

    assert_eq!(summary.new_events, 2);
    assert_eq!(
        sent(&notifier).len(),
        2,
        "steady-state events notify individually"
    );
}

#[test]
fn past_cutoff_backfill_notifies_each_assignment() {
    let (repository, notifier, engine) = setup();
    assignments_only(&repository, "2026-11-29T00:00:00Z");
    let jira = FakeJira::new("carson");
    jira.state.lock().unwrap().changes = vec![
        change("h1", "A-1", at(1, 0, 0)),
        change("h2", "A-2", at(2, 0, 0)),
        change("h3", "A-3", at(3, 0, 0)),
    ];

    let summary = engine.run(&mut jira_only(&jira), at(4, 0, 0)).unwrap();

    assert_eq!(summary.new_events, 3);
    assert_eq!(repository.list_activity(None, 50).unwrap().items.len(), 3);
    let mut bodies = sent(&notifier)
        .into_iter()
        .map(|notification| notification.body)
        .collect::<Vec<_>>();
    bodies.sort();
    assert_eq!(
        bodies,
        vec![
            "A-1: Summary of A-1",
            "A-2: Summary of A-2",
            "A-3: Summary of A-3"
        ]
    );
}

#[test]
fn a_large_backfill_is_summarised_in_one_notification_but_every_event_is_recorded() {
    let (repository, notifier, engine) = setup();
    assignments_only(&repository, "2026-11-29T00:00:00Z");
    let jira = FakeJira::new("carson");
    jira.state.lock().unwrap().changes = (1..=6)
        .map(|n| change(&format!("h{n}"), &format!("A-{n}"), at(1, n, 0)))
        .collect();

    let summary = engine.run(&mut jira_only(&jira), at(4, 0, 0)).unwrap();

    assert_eq!(summary.new_events, 6);
    assert_eq!(repository.list_activity(None, 50).unwrap().items.len(), 6);
    let notifications = sent(&notifier);
    assert_eq!(notifications.len(), 1);
    assert!(
        notifications[0].title.contains('6'),
        "{:?}",
        notifications[0]
    );
}

#[test]
fn a_checkpoint_from_an_older_scan_is_rescanned_from_the_cutoff() {
    let (repository, notifier, engine) = setup();
    assignments_only(&repository, "2026-11-29T00:00:00Z");
    // Written by a build that could not see tickets created already assigned to me.
    repository
        .set_checkpoint(
            &SourceScope::new(
                "carson",
                "https://jira.example.test/mcp",
                "jira_assignments",
            ),
            r#"{"from":"2026-11-29T00:00:00Z","to":"2026-11-30T03:00:00Z"}"#,
        )
        .unwrap();
    let jira = FakeJira::new("carson");
    jira.state.lock().unwrap().changes = vec![change("created-A-1", "A-1", at(1, 0, 0))];

    let summary = engine.run(&mut jira_only(&jira), at(4, 0, 0)).unwrap();

    assert_eq!(summary.new_events, 1);
    assert_eq!(sent(&notifier).len(), 1);
    assert_eq!(
        jira.calls_named("assignments_since"),
        vec!["assignments_since 2026-11-29T00:00:00Z".to_owned()]
    );
}

#[test]
fn rerunning_after_a_restart_does_not_notify_again() {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let path = std::env::temp_dir().join(format!("work-noti-sync-{nanos}.sqlite"));
    let jira = FakeJira::new("carson");
    jira.state.lock().unwrap().changes = vec![change("h1", "A-1", at(3, 0, 0))];

    {
        let repository = Arc::new(Repository::new(Connection::open(&path).unwrap()).unwrap());
        assignments_only(&repository, "2026-11-30T02:00:00Z");
        let notifier = Arc::new(RecordingNotifier::default());
        SyncEngine::new(repository, notifier.clone())
            .run(&mut jira_only(&jira), at(4, 0, 0))
            .unwrap();
        assert_eq!(sent(&notifier).len(), 1);
    }

    let repository = Arc::new(Repository::new(Connection::open(&path).unwrap()).unwrap());
    let notifier = Arc::new(RecordingNotifier::default());
    let summary = SyncEngine::new(repository, notifier.clone())
        .run(&mut jira_only(&jira), at(4, 5, 0))
        .unwrap();
    let _ = std::fs::remove_file(&path);

    assert_eq!(summary.new_events, 0);
    assert!(sent(&notifier).is_empty());
}

#[test]
fn moving_the_cutoff_earlier_scans_again_without_resending_known_events() {
    let (repository, notifier, engine) = setup();
    assignments_only(&repository, "2026-11-30T02:00:00Z");
    let jira = FakeJira::new("carson");
    jira.state.lock().unwrap().changes = vec![change("h3", "A-3", at(3, 0, 0))];
    engine.run(&mut jira_only(&jira), at(4, 0, 0)).unwrap();
    assert_eq!(sent(&notifier).len(), 1);

    assignments_only(&repository, "2026-11-30T00:00:00Z");
    jira.state.lock().unwrap().changes = vec![
        change("h1", "A-1", at(1, 0, 0)),
        change("h3", "A-3", at(3, 0, 0)),
    ];
    let summary = engine.run(&mut jira_only(&jira), at(4, 10, 0)).unwrap();

    assert_eq!(summary.new_events, 1);
    assert_eq!(sent(&notifier).len(), 2);
    assert!(
        jira.calls_named("assignments_since")
            .last()
            .unwrap()
            .ends_with("2026-11-30T00:00:00Z"),
        "the new, earlier cutoff must drive the scan"
    );
    assert_eq!(repository.list_activity(None, 50).unwrap().items.len(), 2);
}

#[test]
fn moving_the_cutoff_later_drops_unsent_older_events_but_keeps_activity() {
    let (repository, notifier, engine) = setup();
    assignments_only(&repository, "2026-11-30T02:00:00Z");
    let scope = SourceScope::new(
        "carson",
        "https://jira.example.test/mcp",
        "jira_assignments",
    );
    let event = DomainEvent {
        kind: EventKind::NewAssignment,
        source_id: "A-1".to_owned(),
        title: "A-1: Pending".to_owned(),
        url: String::new(),
        actor: None,
        occurred_at: format_utc(at(3, 0, 0)),
    };
    // An event stored but not yet delivered, e.g. the app quit before notifying.
    repository
        .commit_section(SectionCommit {
            scope,
            events: vec![NewActivity {
                event_key: "pending-1".to_owned(),
                event,
            }],
            notify: NotifyPlan::Each,
            checkpoint: None,
            snapshot: None,
        })
        .unwrap();

    assignments_only(&repository, "2026-11-30T05:00:00Z");
    let jira = FakeJira::new("carson");
    engine.run(&mut jira_only(&jira), at(6, 0, 0)).unwrap();

    assert!(sent(&notifier).is_empty());
    assert_eq!(repository.list_activity(None, 50).unwrap().items.len(), 1);
}

#[test]
fn a_future_cutoff_is_scheduled_and_nothing_is_fetched() {
    let (repository, notifier, engine) = setup();
    assignments_only(&repository, "2026-12-01T00:00:00Z");
    let jira = FakeJira::new("carson");

    let summary = engine.run(&mut jira_only(&jira), at(4, 0, 0)).unwrap();

    assert!(jira.calls_named("assignments_since").is_empty());
    assert_eq!(summary.new_events, 0);
    assert!(sent(&notifier).is_empty());
    let status = summary
        .sources
        .iter()
        .find(|source| source.source == "jira_assignments")
        .unwrap();
    assert!(status.message.as_deref().unwrap().contains("Scheduled"));
}

// ---------- failures, isolation, concurrency ----------

#[test]
fn a_failing_source_keeps_its_checkpoint_and_does_not_block_the_others() {
    let (repository, _notifier, engine) = setup();
    set_settings(
        &repository,
        "2026-11-30T02:00:00Z",
        &[EventKind::NewAssignment, EventKind::ConfluenceMention],
    );
    let jira = FakeJira::new("carson");
    jira.state
        .lock()
        .unwrap()
        .failing
        .insert("assignments_since");
    let mut sources = Sources {
        jira: Some(jira.clone()),
        wiki: Some(FakeWiki::default()),
        jira_error: None,
    };

    let summary = engine.run(&mut sources, at(4, 0, 0)).unwrap();

    assert_eq!(summary.health, SyncHealth::Failed);
    let jira_scope = SourceScope::new(
        "carson",
        "https://jira.example.test/mcp",
        "jira_assignments",
    );
    let wiki_scope = SourceScope::new("carson", "https://wiki.example.test/mcp", "wiki_mentions");
    assert_eq!(repository.checkpoint(&jira_scope).unwrap(), None);
    assert!(repository.checkpoint(&wiki_scope).unwrap().is_some());

    jira.state.lock().unwrap().failing.clear();
    engine.run(&mut jira_only(&jira), at(4, 10, 0)).unwrap();
    assert!(
        jira.calls_named("assignments_since")
            .last()
            .unwrap()
            .ends_with("2026-11-30T02:00:00Z"),
        "after a failure the scan still starts from the cutoff"
    );
}

#[test]
fn a_connection_failure_is_reported_as_a_failed_source() {
    let (repository, _notifier, engine) = setup();
    assignments_only(&repository, "2026-11-30T02:00:00Z");
    let mut sources = Sources {
        jira: None,
        wiki: None,
        jira_error: Some("could not start mcp-remote".to_owned()),
    };

    let summary = engine.run(&mut sources, at(4, 0, 0)).unwrap();

    assert_eq!(summary.health, SyncHealth::Failed);
    assert!(
        summary.sources[0]
            .message
            .as_deref()
            .unwrap()
            .contains("mcp-remote")
    );
}

#[test]
fn without_history_support_the_first_run_seeds_silently_and_only_new_keys_notify() {
    let (repository, notifier, engine) = setup();
    assignments_only(&repository, "2026-11-30T02:00:00Z");
    let mut jira = FakeJira::new("carson");
    jira.history = Capability::no("the server's get_issue tool cannot expand the changelog");
    jira.state.lock().unwrap().assigned_open = vec![ticket("A-1", "To Do")];

    let first = engine.run(&mut jira_only(&jira), at(4, 0, 0)).unwrap();
    assert_eq!(first.new_events, 0);
    assert!(sent(&notifier).is_empty());
    assert_eq!(first.health, SyncHealth::Degraded);
    assert!(
        first.sources[0]
            .message
            .as_deref()
            .unwrap()
            .contains("Historical assignments unavailable")
    );
    assert!(jira.calls_named("assignments_since").is_empty());

    jira.state.lock().unwrap().assigned_open = vec![ticket("A-1", "To Do"), ticket("A-2", "To Do")];
    let second = engine.run(&mut jira_only(&jira), at(4, 10, 0)).unwrap();
    assert_eq!(second.new_events, 1);
    assert_eq!(sent(&notifier).len(), 1);

    let third = engine.run(&mut jira_only(&jira), at(4, 20, 0)).unwrap();
    assert_eq!(third.new_events, 0);
}

#[test]
fn a_different_account_does_not_inherit_checkpoints() {
    let (repository, _notifier, engine) = setup();
    assignments_only(&repository, "2026-11-30T02:00:00Z");
    let carson = FakeJira::new("carson");
    engine.run(&mut jira_only(&carson), at(4, 0, 0)).unwrap();

    let alex = FakeJira::new("alex");
    engine.run(&mut jira_only(&alex), at(5, 0, 0)).unwrap();

    assert!(
        alex.calls_named("assignments_since")
            .last()
            .unwrap()
            .ends_with("2026-11-30T02:00:00Z"),
        "a new account scans from the cutoff, not from carson's checkpoint"
    );
}

struct BlockingJira {
    started: mpsc::Sender<()>,
    release: mpsc::Receiver<()>,
}

impl JiraSource for BlockingJira {
    fn endpoint(&self) -> String {
        "https://jira.example.test/mcp".to_owned()
    }
    fn username(&self) -> String {
        "carson".to_owned()
    }
    fn history(&self) -> Capability {
        Capability::yes()
    }
    fn current_user(&mut self) -> Result<CurrentUser, String> {
        self.started.send(()).unwrap();
        self.release.recv().unwrap();
        Ok(CurrentUser {
            identifiers: vec!["JIRAUSER1".to_owned()],
            display_name: String::new(),
        })
    }
    fn assignments_since(
        &mut self,
        _: &CurrentUser,
        _: DateTime<Utc>,
    ) -> Result<AssignmentScan, String> {
        Ok(AssignmentScan {
            changes: vec![],
            complete: true,
        })
    }
    fn assigned_open(&mut self) -> Result<Vec<Ticket>, String> {
        Ok(vec![])
    }
    fn delegated(&mut self) -> Result<Vec<Ticket>, String> {
        Ok(vec![])
    }
    fn comments_since(
        &mut self,
        _: &CurrentUser,
        _: DateTime<Utc>,
    ) -> Result<Vec<CommentEntry>, String> {
        Ok(vec![])
    }
}

struct BlockingSources(BlockingJira);

impl SyncSources for BlockingSources {
    fn jira(&mut self) -> Result<Option<&mut dyn JiraSource>, String> {
        Ok(Some(&mut self.0))
    }
    fn confluence(&mut self) -> Result<Option<&mut dyn ConfluenceSource>, String> {
        Ok(None)
    }
}

#[test]
fn a_second_sync_started_during_a_run_is_skipped() {
    let repository = Arc::new(Repository::in_memory().unwrap());
    assignments_only(&repository, "2026-11-30T02:00:00Z");
    let engine = Arc::new(SyncEngine::new(
        repository,
        Arc::new(RecordingNotifier::default()),
    ));
    let (started_tx, started_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();

    let background = {
        let engine = engine.clone();
        thread::spawn(move || {
            let mut sources = BlockingSources(BlockingJira {
                started: started_tx,
                release: release_rx,
            });
            engine.run(&mut sources, at(4, 0, 0)).unwrap()
        })
    };
    started_rx.recv_timeout(Duration::from_secs(5)).unwrap();

    let concurrent = engine
        .run(
            &mut Sources {
                jira: None,
                wiki: None,
                jira_error: None,
            },
            at(4, 0, 1),
        )
        .unwrap();
    release_tx.send(()).unwrap();
    let first = background.join().unwrap();

    assert!(concurrent.skipped);
    assert!(!first.skipped);
}

// ---------- notification delivery ----------

#[test]
fn denied_notification_permission_keeps_activity_and_is_not_retried() {
    let repository = Arc::new(Repository::in_memory().unwrap());
    assignments_only(&repository, "2026-11-30T02:00:00Z");
    let notifier = Arc::new(RecordingNotifier {
        fail: true,
        ..RecordingNotifier::default()
    });
    let engine = SyncEngine::new(repository.clone(), notifier.clone());
    let jira = FakeJira::new("carson");
    jira.state.lock().unwrap().changes = vec![change("h1", "A-1", at(3, 0, 0))];

    let first = engine.run(&mut jira_only(&jira), at(4, 0, 0)).unwrap();
    let second = engine.run(&mut jira_only(&jira), at(4, 5, 0)).unwrap();

    assert_eq!(first.new_events, 1);
    assert_eq!(first.notification_failures, 1);
    assert_eq!(second.notification_failures, 0);
    assert_eq!(*notifier.attempts.lock().unwrap(), 1);
    assert_eq!(repository.list_activity(None, 50).unwrap().items.len(), 1);
}

// ---------- other event types ----------

#[test]
fn disabled_event_types_are_not_fetched() {
    let (repository, _notifier, engine) = setup();
    set_settings(
        &repository,
        "2026-11-30T02:00:00Z",
        &[EventKind::NewAssignment],
    );
    let jira = FakeJira::new("carson");
    let wiki = FakeWiki::default();
    let mut sources = Sources {
        jira: Some(jira.clone()),
        wiki: Some(wiki.clone()),
        jira_error: None,
    };

    engine.run(&mut sources, at(4, 0, 0)).unwrap();

    assert!(jira.calls_named("comments_since").is_empty());
    assert!(jira.calls_named("delegated").is_empty());
    assert!(wiki.calls.lock().unwrap().is_empty());
}

#[test]
fn comments_are_seeded_silently_then_notified() {
    let (repository, notifier, engine) = setup();
    set_settings(
        &repository,
        "2026-11-30T02:00:00Z",
        &[EventKind::NewComment],
    );
    let jira = FakeJira::new("carson");
    jira.state.lock().unwrap().comments = vec![CommentEntry {
        id: "c1".to_owned(),
        issue_key: "A-1".to_owned(),
        summary: "Fix login".to_owned(),
        author: "Alex".to_owned(),
        created_utc: format_utc(at(4, 5, 0)),
    }];

    let first = engine.run(&mut jira_only(&jira), at(4, 0, 0)).unwrap();
    assert_eq!(
        first.new_events, 0,
        "the first run only records a starting point"
    );

    let second = engine.run(&mut jira_only(&jira), at(4, 10, 0)).unwrap();
    assert_eq!(second.new_events, 1);
    assert_eq!(sent(&notifier).len(), 1);

    let third = engine.run(&mut jira_only(&jira), at(4, 20, 0)).unwrap();
    assert_eq!(
        third.new_events, 0,
        "the same comment is never reported twice"
    );
}

#[test]
fn delegated_ticket_status_changes_notify_after_the_first_snapshot() {
    let (repository, notifier, engine) = setup();
    set_settings(
        &repository,
        "2026-11-30T02:00:00Z",
        &[EventKind::DelegatedTicketProgress],
    );
    let jira = FakeJira::new("carson");
    jira.state.lock().unwrap().delegated = vec![ticket("D-1", "To Do")];

    let first = engine.run(&mut jira_only(&jira), at(4, 0, 0)).unwrap();
    assert_eq!(first.new_events, 0);

    jira.state.lock().unwrap().delegated =
        vec![ticket("D-1", "In Progress"), ticket("D-2", "To Do")];
    let second = engine.run(&mut jira_only(&jira), at(4, 10, 0)).unwrap();
    assert_eq!(
        second.new_events, 1,
        "a newly delegated ticket is not a progress event"
    );
    let notifications = sent(&notifier);
    assert!(notifications[0].body.contains("To Do"));
    assert!(notifications[0].body.contains("In Progress"));

    let third = engine.run(&mut jira_only(&jira), at(4, 20, 0)).unwrap();
    assert_eq!(third.new_events, 0);
}

#[test]
fn a_delegated_ticket_is_still_known_after_it_was_quiet_for_long() {
    let (repository, notifier, engine) = setup();
    set_settings(
        &repository,
        "2026-11-30T02:00:00Z",
        &[EventKind::DelegatedTicketProgress],
    );
    let jira = FakeJira::new("carson");
    let delegated = |tickets: Vec<Ticket>| jira.state.lock().unwrap().delegated = tickets;
    delegated(vec![ticket("D-1", "To Do"), ticket("D-2", "To Do")]);
    engine.run(&mut jira_only(&jira), at(4, 0, 0)).unwrap();

    // Nothing happened to it for more than a month, so the server leaves it out.
    delegated(vec![ticket("D-2", "To Do")]);
    engine.run(&mut jira_only(&jira), at(4, 10, 0)).unwrap();
    delegated(vec![ticket("D-1", "Done"), ticket("D-2", "To Do")]);
    let last = engine.run(&mut jira_only(&jira), at(4, 20, 0)).unwrap();

    assert_eq!(last.new_events, 1);
    assert!(sent(&notifier)[0].body.contains("To Do → Done"));
}

#[test]
fn a_type_that_is_turned_on_again_begins_from_then() {
    let (repository, _notifier, engine) = setup();
    let cutoff = "2026-11-30T02:00:00Z";
    let types = [
        EventKind::DelegatedTicketProgress,
        EventKind::NewComment,
        EventKind::ConfluenceMention,
    ];
    set_settings(&repository, cutoff, &types);
    let jira = FakeJira::new("carson");
    let wiki = FakeWiki::default();
    let mut sources = Sources {
        jira: Some(jira.clone()),
        wiki: Some(wiki.clone()),
        jira_error: None,
    };
    jira.state.lock().unwrap().delegated = vec![ticket("D-1", "To Do")];
    engine.run(&mut sources, at(4, 0, 0)).unwrap();

    set_settings(&repository, cutoff, &[]);
    engine.run(&mut sources, at(5, 0, 0)).unwrap();
    // While nobody wanted to know.
    jira.state.lock().unwrap().delegated = vec![ticket("D-1", "Done")];
    jira.state.lock().unwrap().comments = vec![CommentEntry {
        id: "c1".to_owned(),
        issue_key: "A-1".to_owned(),
        summary: "x".to_owned(),
        author: "Alex".to_owned(),
        created_utc: format_utc(at(5, 30, 0)),
    }];
    *wiki.hits.lock().unwrap() = vec![MentionHit {
        page_id: "42".to_owned(),
        title: "Planning".to_owned(),
        web_path: String::new(),
        modified_utc: format_utc(at(5, 30, 0)),
    }];

    set_settings(&repository, cutoff, &types);
    assert_eq!(engine.run(&mut sources, at(6, 0, 0)).unwrap().new_events, 0);
    jira.state.lock().unwrap().delegated = vec![ticket("D-1", "Reopened")];
    assert_eq!(
        engine.run(&mut sources, at(6, 10, 0)).unwrap().new_events,
        1
    );
}

#[test]
fn wiki_mentions_are_seeded_silently_then_notified_once() {
    let (repository, notifier, engine) = setup();
    set_settings(
        &repository,
        "2026-11-30T02:00:00Z",
        &[EventKind::ConfluenceMention],
    );
    let wiki = FakeWiki::default();
    *wiki.hits.lock().unwrap() = vec![MentionHit {
        page_id: "42".to_owned(),
        title: "Planning".to_owned(),
        web_path: "/pages/viewpage.action?pageId=42".to_owned(),
        modified_utc: format_utc(at(4, 5, 0)),
    }];
    let mut sources = Sources {
        jira: None,
        wiki: Some(wiki.clone()),
        jira_error: None,
    };

    assert_eq!(engine.run(&mut sources, at(4, 0, 0)).unwrap().new_events, 0);
    assert_eq!(
        engine.run(&mut sources, at(4, 10, 0)).unwrap().new_events,
        1
    );
    assert_eq!(
        engine.run(&mut sources, at(4, 20, 0)).unwrap().new_events,
        0
    );
    assert_eq!(sent(&notifier).len(), 1);
}

// ---------- activity feed ----------

#[test]
fn activity_is_listed_newest_first_and_can_be_marked_read() {
    let (repository, _notifier, engine) = setup();
    assignments_only(&repository, "2026-11-30T02:00:00Z");
    let jira = FakeJira::new("carson");
    engine.run(&mut jira_only(&jira), at(4, 0, 0)).unwrap();
    jira.state.lock().unwrap().changes = vec![
        change("h1", "A-1", at(4, 1, 0)),
        change("h2", "A-2", at(4, 2, 0)),
    ];
    engine.run(&mut jira_only(&jira), at(4, 10, 0)).unwrap();

    let page = repository.list_activity(None, 1).unwrap();
    assert_eq!(page.items.len(), 1);
    assert!(page.next_cursor.is_some());
    assert_eq!(repository.unread_count().unwrap(), 2);

    let everything = repository.list_activity(None, 50).unwrap().items;
    assert_eq!(everything[0].event.source_id, "A-2");
    repository.mark_activity_read(&[everything[0].id]).unwrap();
    assert_eq!(repository.unread_count().unwrap(), 1);
}
