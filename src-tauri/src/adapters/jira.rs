use std::collections::HashSet;

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    adapters::{Capability, Page, parse_server_time},
    mcp::client::{ReadTools, ServerCapabilities},
    models::SyncHealth,
    settings::{format_utc, parse_cutoff},
};

const TICKET_FIELDS: &str = "summary,status,priority,assignee,reporter,updated";
const SCAN_PAGE_SIZE: u32 = 50;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Ticket {
    pub key: String,
    pub summary: String,
    pub status: String,
    pub priority: Option<String>,
    pub assignee: Option<String>,
    pub reporter: Option<String>,
    pub updated_utc: Option<String>,
}

/// Jira Server identifies people by user key / name rather than account id.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CurrentUser {
    pub identifiers: Vec<String>,
    pub display_name: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct AssignmentChange {
    pub history_id: String,
    pub issue_key: String,
    pub assignee_id: String,
    pub assigned_at_utc: String,
    pub summary: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct CommentDetail {
    pub author: String,
    pub body: String,
    pub created_utc: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct IssueDetail {
    pub ticket: Ticket,
    pub description: Option<String>,
    pub comments: Vec<CommentDetail>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct CommentEntry {
    pub id: String,
    pub issue_key: String,
    pub summary: String,
    pub author: String,
    pub created_utc: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AssignmentHistory {
    pub changes: Vec<AssignmentChange>,
    /// False when the server returned fewer history entries than it reported.
    pub complete: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AssignmentScan {
    pub changes: Vec<AssignmentChange>,
    pub complete: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct JiraCapabilities {
    pub search: Capability,
    pub history: Capability,
}

pub struct JiraAdapter {
    capabilities: ServerCapabilities,
}

impl JiraAdapter {
    pub fn from_capabilities(capabilities: ServerCapabilities) -> Self {
        Self { capabilities }
    }

    pub fn capabilities(&self) -> JiraCapabilities {
        let search = if self.capabilities.accepts_param("jql_search", "jql_request") {
            Capability::yes()
        } else {
            Capability::no("the server does not expose a JQL search tool")
        };
        let history = if self.capabilities.accepts_param("get_issue", "expand") {
            Capability::yes()
        } else {
            Capability::no("the server's get_issue tool cannot expand the changelog")
        };
        JiraCapabilities { search, history }
    }

    pub fn health(&self) -> SyncHealth {
        let capabilities = self.capabilities();
        if capabilities.search.available && capabilities.history.available {
            SyncHealth::Available
        } else {
            SyncHealth::Degraded
        }
    }

    pub fn current_user(&self, tools: &mut impl ReadTools) -> Result<CurrentUser, String> {
        let me = tools.call_read_tool("myself", json!({}))?;
        let identifiers = ["key", "name", "accountId"]
            .iter()
            .filter_map(|field| me[*field].as_str())
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
            .collect::<Vec<_>>();
        if identifiers.is_empty() {
            return Err("Jira did not return an identity for the current user".to_owned());
        }
        Ok(CurrentUser {
            identifiers,
            display_name: me["displayName"].as_str().unwrap_or_default().to_owned(),
        })
    }

    pub fn list_assigned(
        &self,
        tools: &mut impl ReadTools,
        open_only: bool,
        start: u32,
        limit: u32,
    ) -> Result<Page<Ticket>, String> {
        let filter = if open_only {
            " AND statusCategory != Done"
        } else {
            ""
        };
        self.search_jql(
            tools,
            &format!("assignee = currentUser(){filter} ORDER BY updated DESC"),
            start,
            limit,
        )
    }

    pub fn list_created(
        &self,
        tools: &mut impl ReadTools,
        start: u32,
        limit: u32,
    ) -> Result<Page<Ticket>, String> {
        self.search_jql(
            tools,
            "reporter = currentUser() ORDER BY updated DESC",
            start,
            limit,
        )
    }

    pub fn search_jql(
        &self,
        tools: &mut impl ReadTools,
        jql: &str,
        start: u32,
        limit: u32,
    ) -> Result<Page<Ticket>, String> {
        let result = tools.call_read_tool(
            "jql_search",
            json!({
                "jql_request": jql,
                "fields": TICKET_FIELDS,
                "limit": limit,
                "start": start
            }),
        )?;
        let items = result["issues"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(parse_ticket)
            .collect::<Vec<_>>();
        let total = result["total"].as_u64().map(|total| total as u32);
        let fetched_end = start + items.len() as u32;
        let next_start = match total {
            Some(total) if !items.is_empty() && fetched_end < total => Some(fetched_end),
            _ => None,
        };
        Ok(Page {
            items,
            total,
            next_start,
        })
    }

    /// Assignments of `issue_key` to `user`, one entry per changelog history so
    /// that an issue handed away and back again yields two distinct events.
    pub fn assignment_history(
        &self,
        tools: &mut impl ReadTools,
        issue_key: &str,
        user: &CurrentUser,
    ) -> Result<AssignmentHistory, String> {
        let issue = tools.call_read_tool(
            "get_issue",
            json!({
                "issue_key": issue_key,
                "fields": "assignee,reporter,created",
                "expand": "changelog",
                "strict_fields": true
            }),
        )?;
        let changelog = &issue["changelog"];
        let histories = changelog["histories"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        let complete = changelog["total"]
            .as_u64()
            .is_none_or(|total| total as usize <= histories.len());

        let mut changes = Vec::new();
        for history in histories {
            let (Some(id), Some(assigned_at)) = (
                history["id"].as_str(),
                history["created"].as_str().and_then(parse_server_time),
            ) else {
                continue;
            };
            let assigned_to_user = history["items"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|item| item["field"].as_str() == Some("assignee"))
                .find_map(|item| assignee_match(item, user));
            if let Some(assignee_id) = assigned_to_user {
                changes.push(AssignmentChange {
                    history_id: id.to_owned(),
                    issue_key: issue_key.to_owned(),
                    assignee_id,
                    assigned_at_utc: format_utc(assigned_at),
                    summary: String::new(),
                });
            }
        }

        // A ticket created already assigned to me has no assignee history at all,
        // so its creation time is the assignment time. My own tickets don't count.
        let fields = &issue["fields"];
        if let Some(created_at) = fields["created"].as_str().and_then(parse_server_time)
            && !is_person(&fields["reporter"], user)
            && created_assigned_to(histories, &fields["assignee"], user)
        {
            changes.push(AssignmentChange {
                history_id: format!("created-{issue_key}"),
                issue_key: issue_key.to_owned(),
                assignee_id: user.identifiers.first().cloned().unwrap_or_default(),
                assigned_at_utc: format_utc(created_at),
                summary: String::new(),
            });
        }
        Ok(AssignmentHistory { changes, complete })
    }

    /// Pages through a JQL result up to `max_issues`; clears `complete` when cut short.
    fn scan_issues(
        &self,
        tools: &mut impl ReadTools,
        jql: &str,
        max_issues: u32,
        complete: &mut bool,
    ) -> Result<Vec<(String, String)>, String> {
        let mut issues = Vec::new();
        let mut start = 0;
        loop {
            let remaining = max_issues.saturating_sub(issues.len() as u32);
            if remaining == 0 {
                break;
            }
            let page = self.search_jql(tools, jql, start, remaining.min(SCAN_PAGE_SIZE))?;
            issues.extend(
                page.items
                    .into_iter()
                    .map(|ticket| (ticket.key, ticket.summary)),
            );
            match page.next_start {
                Some(next) if (issues.len() as u32) < max_issues => start = next,
                Some(_) => {
                    *complete = false;
                    break;
                }
                None => break,
            }
        }
        Ok(issues)
    }

    /// All assignments to `user` at or after `since`, judged by changelog time
    /// (or creation time for tickets created already assigned to `user`).
    /// The JQL window is widened by a day (server timezone, minute granularity)
    /// and the exact cut is applied here in UTC.
    pub fn assignments_since(
        &self,
        tools: &mut impl ReadTools,
        user: &CurrentUser,
        since: DateTime<Utc>,
        max_issues: u32,
    ) -> Result<AssignmentScan, String> {
        let window = (since - Duration::hours(24)).format("%Y/%m/%d %H:%M");
        let mut complete = true;
        // Reassigned to me, plus tickets created already assigned to me (those have
        // no assignee history, so `CHANGED` alone would miss them).
        let mut issues = self.scan_issues(
            tools,
            &format!("assignee CHANGED TO currentUser() AFTER \"{window}\" ORDER BY updated DESC"),
            max_issues,
            &mut complete,
        )?;
        let created = self.scan_issues(
            tools,
            &format!("assignee = currentUser() AND created >= \"{window}\" ORDER BY created DESC"),
            max_issues,
            &mut complete,
        )?;
        for item in created {
            if !issues.iter().any(|(key, _)| *key == item.0) {
                issues.push(item);
            }
        }

        let mut changes = Vec::new();
        for (key, summary) in issues {
            let history = self.assignment_history(tools, &key, user)?;
            complete &= history.complete;
            for mut change in history.changes {
                if parse_cutoff(&change.assigned_at_utc)? >= since {
                    change.summary = summary.clone();
                    changes.push(change);
                }
            }
        }
        Ok(AssignmentScan { changes, complete })
    }

    /// Read-only quick view of one ticket. Comments are best effort: a server that
    /// refuses them still yields the ticket itself.
    pub fn get_issue_detail(
        &self,
        tools: &mut impl ReadTools,
        issue_key: &str,
    ) -> Result<IssueDetail, String> {
        let issue = tools.call_read_tool(
            "get_issue",
            json!({
                "issue_key": issue_key,
                "fields": format!("{TICKET_FIELDS},description"),
                "strict_fields": true
            }),
        )?;
        let ticket = parse_ticket(&issue).ok_or_else(|| format!("{issue_key} was not found"))?;
        let description = issue["fields"]["description"]
            .as_str()
            .filter(|text| !text.is_empty())
            .map(str::to_owned);

        let comments = tools
            .call_read_tool("issue_get_comments", json!({"issue_key": issue_key}))
            .map(|result| {
                result["comments"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|comment| {
                        let created = comment["created"].as_str().and_then(parse_server_time)?;
                        Some(CommentDetail {
                            author: comment["author"]["displayName"]
                                .as_str()
                                .unwrap_or("Someone")
                                .to_owned(),
                            body: comment["body"].as_str().unwrap_or_default().to_owned(),
                            created_utc: format_utc(created),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        Ok(IssueDetail {
            ticket,
            description,
            comments,
        })
    }

    /// Every ticket of a JQL result. One that moves while the pages are read counts once.
    fn search_all(
        &self,
        tools: &mut impl ReadTools,
        jql: &str,
        page_size: u32,
    ) -> Result<Vec<Ticket>, String> {
        let mut seen = HashSet::new();
        let mut tickets = Vec::new();
        let mut start = Some(0);
        while let Some(from) = start {
            let page = self.search_jql(tools, jql, from, page_size)?;
            let items = page.items.into_iter();
            tickets.extend(items.filter(|ticket| seen.insert(ticket.key.clone())));
            start = page.next_start;
        }
        Ok(tickets)
    }

    /// Tickets I created that are assigned to someone else, touched in the last
    /// 30 days; used to follow their progress.
    pub fn list_delegated(
        &self,
        tools: &mut impl ReadTools,
        page_size: u32,
    ) -> Result<Vec<Ticket>, String> {
        self.search_all(
            tools,
            "reporter = currentUser() AND assignee != currentUser() AND updated >= -30d ORDER BY updated DESC",
            page_size,
        )
    }

    /// Comments by other people, created at or after `since`, on tickets I am
    /// assigned to or reported. One extra call for each ticket that changed since.
    pub fn comments_since(
        &self,
        tools: &mut impl ReadTools,
        user: &CurrentUser,
        since: DateTime<Utc>,
        page_size: u32,
    ) -> Result<Vec<CommentEntry>, String> {
        let jql = format!(
            "(assignee = currentUser() OR reporter = currentUser()) AND updated >= \"{}\" ORDER BY updated DESC",
            (since - Duration::hours(24)).format("%Y/%m/%d %H:%M")
        );
        let mut entries = Vec::new();
        for ticket in self.search_all(tools, &jql, page_size)? {
            // The search begins a day earlier. A comment also counts as an update.
            let updated = ticket.updated_utc.as_deref().and_then(parse_server_time);
            if updated.is_some_and(|updated| updated < since - Duration::minutes(1)) {
                continue;
            }
            let result =
                tools.call_read_tool("issue_get_comments", json!({"issue_key": ticket.key}))?;
            for comment in result["comments"].as_array().into_iter().flatten() {
                let (Some(id), Some(created)) = (
                    comment["id"].as_str(),
                    comment["created"].as_str().and_then(parse_server_time),
                ) else {
                    continue;
                };
                let author = &comment["author"];
                let by_me = ["key", "name", "accountId"].iter().any(|field| {
                    author[*field]
                        .as_str()
                        .is_some_and(|value| user.identifiers.iter().any(|id| id == value))
                });
                if by_me || created < since {
                    continue;
                }
                entries.push(CommentEntry {
                    id: id.to_owned(),
                    issue_key: ticket.key.clone(),
                    summary: ticket.summary.clone(),
                    author: author["displayName"]
                        .as_str()
                        .or_else(|| author["name"].as_str())
                        .unwrap_or("Someone")
                        .to_owned(),
                    created_utc: format_utc(created),
                });
            }
        }
        Ok(entries)
    }
}

/// True when a Jira user object (`key` / `name`) is the current user.
fn is_person(person: &Value, user: &CurrentUser) -> bool {
    ["key", "name"].iter().any(|field| {
        person[*field]
            .as_str()
            .is_some_and(|id| user.identifiers.iter().any(|mine| mine == id))
    })
}

/// Whether the ticket was assigned to `user` from the moment it was created:
/// either the assignee never changed and is still `user`, or the first change
/// moved it away from `user`.
fn created_assigned_to(histories: &[Value], current: &Value, user: &CurrentUser) -> bool {
    let first = histories
        .iter()
        .filter_map(|history| {
            let at = history["created"].as_str().and_then(parse_server_time)?;
            let item = history["items"]
                .as_array()?
                .iter()
                .find(|item| item["field"].as_str() == Some("assignee"))?;
            Some((at, item))
        })
        .min_by_key(|(at, _)| *at);
    match first {
        None => is_person(current, user),
        Some((_, item)) => match item["from"].as_str().filter(|from| !from.is_empty()) {
            Some(from) => user.identifiers.iter().any(|mine| mine == from),
            None => {
                !user.display_name.is_empty()
                    && item["fromString"].as_str() == Some(user.display_name.as_str())
            }
        },
    }
}

fn assignee_match(item: &Value, user: &CurrentUser) -> Option<String> {
    match item["to"].as_str().filter(|to| !to.is_empty()) {
        Some(to) => user
            .identifiers
            .iter()
            .any(|identifier| identifier == to)
            .then(|| to.to_owned()),
        None => (!user.display_name.is_empty()
            && item["toString"].as_str() == Some(user.display_name.as_str()))
        .then(|| user.display_name.clone()),
    }
}

fn parse_ticket(issue: &Value) -> Option<Ticket> {
    let key = issue["key"].as_str()?;
    let fields = &issue["fields"];
    let text = |value: &Value| {
        value
            .as_str()
            .filter(|text| !text.is_empty())
            .map(str::to_owned)
    };
    Some(Ticket {
        key: key.to_owned(),
        summary: text(&fields["summary"]).unwrap_or_default(),
        status: text(&fields["status"]["name"]).unwrap_or_default(),
        priority: text(&fields["priority"]["name"]),
        assignee: text(&fields["assignee"]["displayName"]),
        reporter: text(&fields["reporter"]["displayName"]),
        updated_utc: fields["updated"]
            .as_str()
            .and_then(parse_server_time)
            .map(format_utc),
    })
}
