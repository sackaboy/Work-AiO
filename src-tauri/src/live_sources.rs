use std::sync::Arc;

use chrono::{DateTime, Utc};

use crate::{
    adapters::{
        Capability,
        confluence::{ConfluenceAdapter, MentionHit},
        jira::{AssignmentScan, CommentEntry, CurrentUser, JiraAdapter, Ticket},
    },
    credentials::{ConnectionKind, ConnectionProfile, CredentialStore, SqliteCredentialStore},
    mcp::client::{ChildTransport, McpClient, McpSession, ServerCapabilities},
    repository::Repository,
    sync::{ConfluenceSource, JiraSource, SyncSources},
};

const ASSIGNED_LIMIT: u32 = 200;
/// Tickets of which the history is read when the start of notifications is long ago. A
/// scan that is cut short is not remembered, and would begin anew each time.
const HISTORY_ISSUE_LIMIT: u32 = 2000;
const COMMENT_PAGE_SIZE: u32 = 50;
const DELEGATED_PAGE_SIZE: u32 = 100;
const MENTION_LIMIT: u32 = 50;

type Session = McpSession<ChildTransport>;

/// MCP connections to the configured servers, kept open between syncs because
/// starting `mcp-remote` is slow. A connection is rebuilt after a transport
/// failure or when the saved profile changes; dropping it kills the child.
pub struct LiveSources {
    repository: Arc<Repository>,
    jira: Option<LiveJira>,
    wiki: Option<LiveWiki>,
}

struct LiveJira {
    profile: ConnectionProfile,
    adapter: JiraAdapter,
    session: Session,
    broken: bool,
}

struct LiveWiki {
    profile: ConnectionProfile,
    adapter: ConfluenceAdapter,
    session: Session,
    broken: bool,
}

impl LiveSources {
    pub fn new(repository: Arc<Repository>) -> Self {
        Self {
            repository,
            jira: None,
            wiki: None,
        }
    }

    /// Runs a read-only Jira query on the shared connection, connecting first if
    /// needed. A transport failure drops the connection so the next call retries.
    pub fn with_jira<T>(
        &mut self,
        query: impl FnOnce(&JiraAdapter, &mut Session) -> Result<T, String>,
    ) -> Result<T, String> {
        if SyncSources::jira(self)?.is_none() {
            return Err("Jira is not connected. Add the connection in Settings.".to_owned());
        }
        let live = self.jira.as_mut().ok_or("Jira connection is unavailable")?;
        guard(&mut live.broken, query(&live.adapter, &mut live.session))
    }

    /// Closes every connection (and so every `mcp-remote` child process).
    pub fn shutdown(&mut self) {
        self.jira = None;
        self.wiki = None;
    }

    fn profile(&self, kind: ConnectionKind) -> Result<Option<ConnectionProfile>, String> {
        Ok(self
            .repository
            .list_profiles()?
            .into_iter()
            .find(|profile| profile.kind == kind))
    }
}

fn open(
    repository: &Repository,
    profile: &ConnectionProfile,
) -> Result<(Session, ServerCapabilities), String> {
    let token = SqliteCredentialStore::new(repository, &profile.username)
        .load(profile.kind)?
        .ok_or_else(|| "no saved credential for this connection".to_owned())?;
    let mut session = McpClient::connect(profile, &token)?;
    let capabilities = McpClient::read_only_tools(session.list_tools()?);
    Ok((session, capabilities))
}

/// Marks the connection for rebuilding only when the transport itself failed;
/// a tool error such as "403" says nothing about the connection.
fn guard<T>(broken: &mut bool, result: Result<T, String>) -> Result<T, String> {
    if let Err(error) = &result {
        if error.contains("MCP server")
            || error.contains("MCP stdin")
            || error.contains("MCP process")
        {
            *broken = true;
        }
    }
    result
}

impl SyncSources for LiveSources {
    fn jira(&mut self) -> Result<Option<&mut dyn JiraSource>, String> {
        let Some(profile) = self.profile(ConnectionKind::Jira)? else {
            self.jira = None;
            return Ok(None);
        };
        let stale = self
            .jira
            .as_ref()
            .is_none_or(|live| live.broken || live.profile != profile);
        if stale {
            self.jira = None;
            let (session, capabilities) = open(&self.repository, &profile)?;
            self.jira = Some(LiveJira {
                profile,
                adapter: JiraAdapter::from_capabilities(capabilities),
                session,
                broken: false,
            });
        }
        Ok(self.jira.as_mut().map(|live| live as &mut dyn JiraSource))
    }

    fn confluence(&mut self) -> Result<Option<&mut dyn ConfluenceSource>, String> {
        let Some(profile) = self.profile(ConnectionKind::Confluence)? else {
            self.wiki = None;
            return Ok(None);
        };
        let stale = self
            .wiki
            .as_ref()
            .is_none_or(|live| live.broken || live.profile != profile);
        if stale {
            self.wiki = None;
            let (session, capabilities) = open(&self.repository, &profile)?;
            self.wiki = Some(LiveWiki {
                profile,
                adapter: ConfluenceAdapter::from_capabilities(capabilities),
                session,
                broken: false,
            });
        }
        Ok(self
            .wiki
            .as_mut()
            .map(|live| live as &mut dyn ConfluenceSource))
    }
}

impl JiraSource for LiveJira {
    fn endpoint(&self) -> String {
        self.profile.endpoint.clone()
    }

    fn username(&self) -> String {
        self.profile.username.clone()
    }

    fn history(&self) -> Capability {
        self.adapter.capabilities().history
    }

    fn current_user(&mut self) -> Result<CurrentUser, String> {
        guard(
            &mut self.broken,
            self.adapter.current_user(&mut self.session),
        )
    }

    fn assignments_since(
        &mut self,
        user: &CurrentUser,
        since: DateTime<Utc>,
    ) -> Result<AssignmentScan, String> {
        guard(
            &mut self.broken,
            self.adapter
                .assignments_since(&mut self.session, user, since, HISTORY_ISSUE_LIMIT),
        )
    }

    fn assigned_open(&mut self) -> Result<Vec<Ticket>, String> {
        guard(
            &mut self.broken,
            self.adapter
                .list_assigned(&mut self.session, true, 0, ASSIGNED_LIMIT)
                .map(|page| page.items),
        )
    }

    fn delegated(&mut self) -> Result<Vec<Ticket>, String> {
        guard(
            &mut self.broken,
            self.adapter
                .list_delegated(&mut self.session, DELEGATED_PAGE_SIZE),
        )
    }

    fn comments_since(
        &mut self,
        user: &CurrentUser,
        since: DateTime<Utc>,
    ) -> Result<Vec<CommentEntry>, String> {
        guard(
            &mut self.broken,
            self.adapter
                .comments_since(&mut self.session, user, since, COMMENT_PAGE_SIZE),
        )
    }
}

impl ConfluenceSource for LiveWiki {
    fn endpoint(&self) -> String {
        self.profile.endpoint.clone()
    }

    fn username(&self) -> String {
        self.profile.username.clone()
    }

    fn mentions(&self) -> Capability {
        self.adapter.capabilities().mentions
    }

    fn mentions_since(&mut self, since: DateTime<Utc>) -> Result<Vec<MentionHit>, String> {
        guard(
            &mut self.broken,
            self.adapter.mentions_since(
                &mut self.session,
                &self.profile.username,
                since,
                MENTION_LIMIT,
            ),
        )
    }
}
