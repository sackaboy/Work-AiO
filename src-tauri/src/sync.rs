use std::sync::{Arc, Mutex};

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};

use crate::{
    activity::{NewActivity, NotifyPlan, SectionCommit},
    adapters::{
        Capability,
        confluence::MentionHit,
        jira::{AssignmentScan, CommentEntry, CurrentUser, Ticket},
    },
    bookmarks::issue_url,
    credentials::ConnectionKind,
    models::{DomainEvent, EventKind, SourceScope, SyncHealth},
    notify::{Notification, Notifier},
    repository::Repository,
    settings::{NotificationSettings, format_utc, parse_cutoff},
};

/// Re-scan this far behind the last checkpoint so timestamps that land slightly
/// out of order are never missed; de-duplication makes the overlap harmless.
const OVERLAP: i64 = 10;
/// Bump when the assignment scan starts finding events an older scan missed.
/// 2: tickets created already assigned to me.
const SCAN_VERSION: u32 = 2;
/// A backfill of up to this many assignments is notified one by one; more become one summary.
const MAX_INDIVIDUAL_BACKFILL: usize = 5;

pub trait JiraSource {
    fn endpoint(&self) -> String;
    fn username(&self) -> String;
    fn history(&self) -> Capability;
    fn current_user(&mut self) -> Result<CurrentUser, String>;
    fn assignments_since(
        &mut self,
        user: &CurrentUser,
        since: DateTime<Utc>,
    ) -> Result<AssignmentScan, String>;
    fn assigned_open(&mut self) -> Result<Vec<Ticket>, String>;
    fn delegated(&mut self) -> Result<Vec<Ticket>, String>;
    fn comments_since(
        &mut self,
        user: &CurrentUser,
        since: DateTime<Utc>,
    ) -> Result<Vec<CommentEntry>, String>;
}

pub trait ConfluenceSource {
    fn endpoint(&self) -> String;
    fn username(&self) -> String;
    fn mentions(&self) -> Capability;
    fn mentions_since(&mut self, since: DateTime<Utc>) -> Result<Vec<MentionHit>, String>;
}

/// `Ok(None)` means the connection is not configured; `Err` means it is but
/// could not be established, which is reported as a failed source.
pub trait SyncSources {
    fn jira(&mut self) -> Result<Option<&mut dyn JiraSource>, String>;
    fn confluence(&mut self) -> Result<Option<&mut dyn ConfluenceSource>, String>;
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct SourceStatus {
    pub source: String,
    pub health: SyncHealth,
    pub message: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct SyncSummary {
    /// True when another sync was already running and this call did nothing.
    pub skipped: bool,
    pub new_events: u32,
    pub notifications_sent: u32,
    pub notification_failures: u32,
    pub health: SyncHealth,
    pub sources: Vec<SourceStatus>,
    pub finished_at: String,
}

impl SyncSummary {
    pub fn skipped(now: DateTime<Utc>) -> Self {
        Self {
            skipped: true,
            new_events: 0,
            notifications_sent: 0,
            notification_failures: 0,
            health: SyncHealth::Available,
            sources: vec![],
            finished_at: format_utc(now),
        }
    }
}

pub struct SyncEngine {
    repository: Arc<Repository>,
    notifier: Arc<dyn Notifier>,
    running: Mutex<()>,
}

struct Run {
    settings: NotificationSettings,
    cutoff: DateTime<Utc>,
    now: DateTime<Utc>,
    jira_web: Option<String>,
    wiki_web: Option<String>,
    new_events: u32,
    sources: Vec<SourceStatus>,
}

#[derive(PartialEq)]
enum Plan {
    Each,
    SummaryWhenMany,
}

struct Output {
    events: Vec<NewActivity>,
    plan: Plan,
    checkpoint: Option<String>,
    snapshot: Option<Vec<(String, String)>>,
    health: SyncHealth,
    message: Option<String>,
}

impl Output {
    fn quiet(health: SyncHealth, message: Option<String>) -> Self {
        Self {
            events: vec![],
            plan: Plan::Each,
            checkpoint: None,
            snapshot: None,
            health,
            message,
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Coverage {
    from: String,
    to: String,
    /// Which scan logic produced this window; an older one is rescanned from the cutoff.
    #[serde(default)]
    scan: u32,
}

impl SyncEngine {
    pub fn new(repository: Arc<Repository>, notifier: Arc<dyn Notifier>) -> Self {
        Self {
            repository,
            notifier,
            running: Mutex::new(()),
        }
    }

    pub fn is_running(&self) -> bool {
        self.running.try_lock().is_err()
    }

    /// One full cycle: fetch each enabled source, record events atomically with
    /// their checkpoint and queued notifications, then deliver the outbox.
    pub fn run(
        &self,
        sources: &mut dyn SyncSources,
        now: DateTime<Utc>,
    ) -> Result<SyncSummary, String> {
        let Ok(_running) = self.running.try_lock() else {
            return Ok(SyncSummary::skipped(now));
        };

        let settings = self.repository.get_settings_at(now)?;
        let mut run = Run {
            cutoff: settings.assignment_since()?,
            settings,
            now,
            jira_web: self.repository.web_url(ConnectionKind::Jira)?,
            wiki_web: self.repository.web_url(ConnectionKind::Confluence)?,
            new_events: 0,
            sources: vec![],
        };

        match sources.jira() {
            Ok(Some(jira)) => self.sync_jira(&mut run, jira)?,
            Ok(None) => {}
            Err(error) => run.fail("jira", error),
        }
        match sources.confluence() {
            Ok(Some(wiki)) => self.sync_confluence(&mut run, wiki)?,
            Ok(None) => {}
            Err(error) => run.fail("confluence", error),
        }

        let (notifications_sent, notification_failures) = self.deliver(&run)?;
        let health = run
            .sources
            .iter()
            .map(|source| &source.health)
            .fold(SyncHealth::Available, worst);
        let summary = SyncSummary {
            skipped: false,
            new_events: run.new_events,
            notifications_sent,
            notification_failures,
            health,
            sources: run.sources,
            finished_at: format_utc(now),
        };
        self.repository.store_last_sync(
            &serde_json::to_string(&summary).map_err(|error| error.to_string())?,
        )?;
        Ok(summary)
    }

    fn sync_jira(&self, run: &mut Run, jira: &mut dyn JiraSource) -> Result<(), String> {
        let (account, endpoint) = (jira.username(), jira.endpoint());
        let scope = |source: &str| SourceScope::new(&account, &endpoint, source);
        let mut user: Option<CurrentUser> = None;

        if run.enabled(EventKind::NewAssignment) {
            if run.now < run.cutoff {
                run.sources.push(SourceStatus {
                    source: "jira_assignments".to_owned(),
                    health: SyncHealth::Available,
                    message: Some(format!(
                        "Scheduled: assignments from {} will be monitored",
                        format_utc(run.cutoff)
                    )),
                });
            } else if jira.history().available {
                let scope = scope("jira_assignments");
                let result = self.history_assignments(run, jira, &scope, &mut user);
                self.apply(run, "jira_assignments", scope, result)?;
            } else {
                let scope = scope("jira_assignments_observed");
                let reason = jira.history().reason.unwrap_or_default();
                let result = self.observed_assignments(run, jira, &scope, &reason);
                self.apply(run, "jira_assignments_observed", scope, result)?;
            }
        }
        let delegated = scope("jira_delegated");
        if !run.enabled(EventKind::DelegatedTicketProgress) {
            // It is followed from when it is turned on again, not from when it was turned off.
            self.repository.forget_source(&delegated)?;
        } else {
            let scope = delegated;
            let result = self.delegated_progress(run, jira, &scope);
            self.apply(run, "jira_delegated", scope, result)?;
        }
        let comments = scope("jira_comments");
        if !run.enabled(EventKind::NewComment) {
            self.repository.forget_source(&comments)?;
        } else {
            let scope = comments;
            let result = self.comments(run, jira, &scope, &mut user);
            self.apply(run, "jira_comments", scope, result)?;
        }
        Ok(())
    }

    fn sync_confluence(
        &self,
        run: &mut Run,
        wiki: &mut dyn ConfluenceSource,
    ) -> Result<(), String> {
        let scope = SourceScope::new(wiki.username(), wiki.endpoint(), "wiki_mentions");
        if !run.enabled(EventKind::ConfluenceMention) {
            return self.repository.forget_source(&scope);
        }
        let result = self.mentions(run, wiki, &scope);
        self.apply(run, "wiki_mentions", scope, result)
    }

    // ---------- sources ----------

    fn history_assignments(
        &self,
        run: &Run,
        jira: &mut dyn JiraSource,
        scope: &SourceScope,
        user: &mut Option<CurrentUser>,
    ) -> Result<Output, String> {
        let coverage = self.coverage(scope)?;
        let covered_from = coverage
            .as_ref()
            .map(|(from, _)| *from)
            .filter(|from| *from <= run.cutoff);
        let scan_since = match (&coverage, covered_from) {
            (Some((_, to)), Some(_)) => run.cutoff.max(*to - Duration::minutes(OVERLAP)),
            _ => run.cutoff,
        };

        let me = current_user(jira, user)?;
        let scan = jira.assignments_since(&me, scan_since)?;
        let mut events = Vec::new();
        for change in scan.changes {
            let assigned_at = parse_cutoff(&change.assigned_at_utc)?;
            if assigned_at < run.cutoff {
                continue;
            }
            events.push(NewActivity {
                event_key: format!(
                    "jira_assign|{}|{}|{}",
                    scope.account, scope.endpoint, change.history_id
                ),
                event: DomainEvent {
                    kind: EventKind::NewAssignment,
                    title: format!("{}: {}", change.issue_key, change.summary),
                    url: ticket_url(&run.jira_web, &change.issue_key),
                    source_id: change.issue_key,
                    actor: None,
                    occurred_at: change.assigned_at_utc,
                },
            });
        }

        let (checkpoint, health, message) = if scan.complete {
            let coverage = Coverage {
                from: format_utc(covered_from.unwrap_or(run.cutoff)),
                to: format_utc(run.now),
                scan: SCAN_VERSION,
            };
            (
                Some(serde_json::to_string(&coverage).map_err(|error| error.to_string())?),
                SyncHealth::Available,
                None,
            )
        } else {
            (
                None,
                SyncHealth::Degraded,
                Some("Scan was truncated; some assignments may be missing".to_owned()),
            )
        };
        Ok(Output {
            events,
            plan: if covered_from.is_some() {
                Plan::Each
            } else {
                Plan::SummaryWhenMany
            },
            checkpoint,
            snapshot: None,
            health,
            message,
        })
    }

    /// Fallback when the server cannot report history: remember which tickets
    /// are assigned and report newcomers. The first run only records the state.
    fn observed_assignments(
        &self,
        run: &Run,
        jira: &mut dyn JiraSource,
        scope: &SourceScope,
        reason: &str,
    ) -> Result<Output, String> {
        let tickets = jira.assigned_open()?;
        let seeded = self.repository.checkpoint(scope)?.is_some();
        let previous = self.repository.snapshot(scope)?;

        let mut events = Vec::new();
        if seeded {
            for ticket in &tickets {
                if previous.contains_key(&ticket.key) {
                    continue;
                }
                events.push(NewActivity {
                    event_key: format!(
                        "jira_observed|{}|{}|{}|{}",
                        scope.account,
                        scope.endpoint,
                        ticket.key,
                        run.now.timestamp()
                    ),
                    event: DomainEvent {
                        kind: EventKind::NewAssignment,
                        title: format!("{}: {}", ticket.key, ticket.summary),
                        url: ticket_url(&run.jira_web, &ticket.key),
                        source_id: ticket.key.clone(),
                        actor: None,
                        occurred_at: format_utc(run.now),
                    },
                });
            }
        }
        Ok(Output {
            events,
            plan: Plan::Each,
            checkpoint: Some(format_utc(run.now)),
            snapshot: Some(
                tickets
                    .into_iter()
                    .map(|ticket| (ticket.key, String::new()))
                    .collect(),
            ),
            health: SyncHealth::Degraded,
            message: Some(format!(
                "Historical assignments unavailable ({reason}); new assignments are watched from the first sync"
            )),
        })
    }

    fn delegated_progress(
        &self,
        run: &Run,
        jira: &mut dyn JiraSource,
        scope: &SourceScope,
    ) -> Result<Output, String> {
        let tickets = jira.delegated()?;
        let seeded = self.repository.checkpoint(scope)?.is_some();
        let previous = self.repository.snapshot(scope)?;

        let mut events = Vec::new();
        if seeded {
            for ticket in &tickets {
                let Some(old_status) = previous.get(&ticket.key) else {
                    continue;
                };
                if *old_status == ticket.status {
                    continue;
                }
                let occurred_at = ticket
                    .updated_utc
                    .clone()
                    .unwrap_or_else(|| format_utc(run.now));
                events.push(NewActivity {
                    event_key: format!(
                        "jira_progress|{}|{}|{}|{}|{}",
                        scope.account, scope.endpoint, ticket.key, ticket.status, occurred_at
                    ),
                    event: DomainEvent {
                        kind: EventKind::DelegatedTicketProgress,
                        title: format!("{}: {} → {}", ticket.key, old_status, ticket.status),
                        url: ticket_url(&run.jira_web, &ticket.key),
                        source_id: ticket.key.clone(),
                        actor: ticket.assignee.clone(),
                        occurred_at,
                    },
                });
            }
        }
        // The server leaves out tickets that were quiet for long. Their last status is
        // still needed for when something happens to them again.
        let mut statuses = previous;
        statuses.extend(
            tickets
                .into_iter()
                .map(|ticket| (ticket.key, ticket.status)),
        );
        Ok(Output {
            events,
            plan: Plan::Each,
            checkpoint: Some(format_utc(run.now)),
            snapshot: Some(statuses.into_iter().collect()),
            health: SyncHealth::Available,
            message: None,
        })
    }

    fn comments(
        &self,
        run: &Run,
        jira: &mut dyn JiraSource,
        scope: &SourceScope,
        user: &mut Option<CurrentUser>,
    ) -> Result<Output, String> {
        let Some(since) = self.timestamp_checkpoint(scope)? else {
            return Ok(seed(run));
        };
        let since = since - Duration::minutes(OVERLAP);
        let mut events = Vec::new();
        let me = current_user(jira, user)?;
        for comment in jira.comments_since(&me, since)? {
            if parse_cutoff(&comment.created_utc)? < since {
                continue;
            }
            events.push(NewActivity {
                event_key: format!(
                    "jira_comment|{}|{}|{}",
                    scope.account, scope.endpoint, comment.id
                ),
                event: DomainEvent {
                    kind: EventKind::NewComment,
                    title: format!("{}: {} commented", comment.issue_key, comment.author),
                    url: ticket_url(&run.jira_web, &comment.issue_key),
                    source_id: comment.issue_key,
                    actor: Some(comment.author),
                    occurred_at: comment.created_utc,
                },
            });
        }
        Ok(Output {
            events,
            checkpoint: Some(format_utc(run.now)),
            ..Output::quiet(SyncHealth::Available, None)
        })
    }

    fn mentions(
        &self,
        run: &Run,
        wiki: &mut dyn ConfluenceSource,
        scope: &SourceScope,
    ) -> Result<Output, String> {
        let capability = wiki.mentions();
        if !capability.available {
            return Ok(Output::quiet(SyncHealth::Degraded, capability.reason));
        }
        let Some(since) = self.timestamp_checkpoint(scope)? else {
            return Ok(seed(run));
        };
        let since = since - Duration::minutes(OVERLAP);
        let mut events = Vec::new();
        for hit in wiki.mentions_since(since)? {
            if parse_cutoff(&hit.modified_utc)? < since {
                continue;
            }
            events.push(NewActivity {
                event_key: format!(
                    "wiki_mention|{}|{}|{}|{}",
                    scope.account, scope.endpoint, hit.page_id, hit.modified_utc
                ),
                event: DomainEvent {
                    kind: EventKind::ConfluenceMention,
                    title: hit.title,
                    url: match &run.wiki_web {
                        Some(base) => format!("{}{}", base.trim_end_matches('/'), hit.web_path),
                        None => String::new(),
                    },
                    source_id: hit.page_id,
                    actor: None,
                    occurred_at: hit.modified_utc,
                },
            });
        }
        Ok(Output {
            events,
            checkpoint: Some(format_utc(run.now)),
            ..Output::quiet(SyncHealth::Available, None)
        })
    }

    // ---------- persistence and delivery ----------

    fn coverage(
        &self,
        scope: &SourceScope,
    ) -> Result<Option<(DateTime<Utc>, DateTime<Utc>)>, String> {
        let Some(raw) = self.repository.checkpoint(scope)? else {
            return Ok(None);
        };
        let Ok(coverage) = serde_json::from_str::<Coverage>(&raw) else {
            return Ok(None);
        };
        if coverage.scan != SCAN_VERSION {
            return Ok(None);
        }
        Ok(parse_cutoff(&coverage.from)
            .ok()
            .zip(parse_cutoff(&coverage.to).ok()))
    }

    fn timestamp_checkpoint(&self, scope: &SourceScope) -> Result<Option<DateTime<Utc>>, String> {
        Ok(self
            .repository
            .checkpoint(scope)?
            .and_then(|raw| parse_cutoff(&raw).ok()))
    }

    fn apply(
        &self,
        run: &mut Run,
        source: &str,
        scope: SourceScope,
        result: Result<Output, String>,
    ) -> Result<(), String> {
        let output = match result {
            Ok(output) => output,
            Err(error) => {
                run.fail(source, error);
                return Ok(());
            }
        };
        let mut fresh = Vec::new();
        for item in output.events {
            if !self.repository.has_activity(&item.event_key)? {
                fresh.push(item);
            }
        }
        let notify =
            if fresh.len() > MAX_INDIVIDUAL_BACKFILL && output.plan == Plan::SummaryWhenMany {
                NotifyPlan::Summary {
                    title: format!("{} new assignments", fresh.len()),
                    body: format!("Assigned to you since {}", format_utc(run.cutoff)),
                }
            } else {
                NotifyPlan::Each
            };
        if !fresh.is_empty() || output.checkpoint.is_some() || output.snapshot.is_some() {
            run.new_events += self.repository.commit_section(SectionCommit {
                scope,
                events: fresh,
                notify,
                checkpoint: output.checkpoint,
                snapshot: output.snapshot,
            })?;
        }
        run.sources.push(SourceStatus {
            source: source.to_owned(),
            health: output.health,
            message: output.message,
        });
        Ok(())
    }

    /// Sends queued notifications. A failure is final for that item (it stays in
    /// Activity); assignment notifications that predate a cutoff moved later are
    /// dropped instead of sent.
    fn deliver(&self, run: &Run) -> Result<(u32, u32), String> {
        let (mut sent, mut failed) = (0, 0);
        for item in self.repository.pending_outbox()? {
            let stale = item.event_kind == EventKind::NewAssignment
                && parse_cutoff(&item.occurred_at).is_ok_and(|at| at < run.cutoff);
            if stale {
                self.repository.mark_outbox(item.id, "skipped", None)?;
                continue;
            }
            let outcome = self.notifier.notify(&Notification {
                title: item.title,
                body: item.body,
                url: item.url,
                kind: Some(item.event_kind),
                source_id: item.source_id,
            });
            match outcome {
                Ok(()) => {
                    self.repository.mark_outbox(item.id, "sent", None)?;
                    sent += 1;
                }
                Err(error) => {
                    self.repository
                        .mark_outbox(item.id, "failed", Some(&error))?;
                    failed += 1;
                }
            }
        }
        Ok((sent, failed))
    }
}

impl Run {
    fn enabled(&self, kind: EventKind) -> bool {
        self.settings.enabled_types.contains(&kind)
    }

    fn fail(&mut self, source: &str, message: String) {
        self.sources.push(SourceStatus {
            source: source.to_owned(),
            health: SyncHealth::Failed,
            message: Some(message),
        });
    }
}

/// First run of a source: record the starting point, report nothing.
fn seed(run: &Run) -> Output {
    Output {
        checkpoint: Some(format_utc(run.now)),
        ..Output::quiet(SyncHealth::Available, None)
    }
}

fn current_user(
    jira: &mut dyn JiraSource,
    slot: &mut Option<CurrentUser>,
) -> Result<CurrentUser, String> {
    if slot.is_none() {
        *slot = Some(jira.current_user()?);
    }
    Ok(slot.clone().expect("current user was just loaded"))
}

fn ticket_url(base: &Option<String>, key: &str) -> String {
    base.as_deref()
        .map(|base| issue_url(base, key))
        .unwrap_or_default()
}

fn worst(current: SyncHealth, next: &SyncHealth) -> SyncHealth {
    match (current, next) {
        (SyncHealth::Failed, _) | (_, SyncHealth::Failed) => SyncHealth::Failed,
        (SyncHealth::Degraded, _) | (_, SyncHealth::Degraded) => SyncHealth::Degraded,
        _ => SyncHealth::Available,
    }
}
