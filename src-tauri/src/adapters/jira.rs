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
                "fields": "assignee",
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
                });
            }
        }
        Ok(AssignmentHistory { changes, complete })
    }

    /// All assignments to `user` at or after `since`, judged by changelog time.
    /// The JQL window is widened by a day (server timezone, minute granularity)
    /// and the exact cut is applied here in UTC.
    pub fn assignments_since(
        &self,
        tools: &mut impl ReadTools,
        user: &CurrentUser,
        since: DateTime<Utc>,
        max_issues: u32,
    ) -> Result<AssignmentScan, String> {
        let jql = format!(
            "assignee CHANGED TO currentUser() AFTER \"{}\" ORDER BY updated DESC",
            (since - Duration::hours(24)).format("%Y/%m/%d %H:%M")
        );
        let mut keys = Vec::new();
        let mut complete = true;
        let mut start = 0;
        loop {
            let remaining = max_issues.saturating_sub(keys.len() as u32);
            if remaining == 0 {
                break;
            }
            let page = self.search_jql(tools, &jql, start, remaining.min(SCAN_PAGE_SIZE))?;
            keys.extend(page.items.into_iter().map(|ticket| ticket.key));
            match page.next_start {
                Some(next) if (keys.len() as u32) < max_issues => start = next,
                Some(_) => {
                    complete = false;
                    break;
                }
                None => break,
            }
        }

        let mut changes = Vec::new();
        for key in keys {
            let history = self.assignment_history(tools, &key, user)?;
            complete &= history.complete;
            for change in history.changes {
                if parse_cutoff(&change.assigned_at_utc)? >= since {
                    changes.push(change);
                }
            }
        }
        Ok(AssignmentScan { changes, complete })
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
