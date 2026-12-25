use std::cell::RefCell;

use chrono::{TimeZone, Utc};
use serde_json::{Value, json};
use work_noti::{
    adapters::{
        confluence::ConfluenceAdapter,
        jira::{CurrentUser, JiraAdapter},
    },
    mcp::client::{ReadTools, ServerCapabilities, ToolDescriptor},
    models::SyncHealth,
};

type Responder = Box<dyn Fn(&str, &Value) -> Result<Value, String>>;

struct FakeTools {
    calls: RefCell<Vec<(String, Value)>>,
    responder: Responder,
}

impl FakeTools {
    fn new(responder: impl Fn(&str, &Value) -> Result<Value, String> + 'static) -> Self {
        Self {
            calls: RefCell::new(Vec::new()),
            responder: Box::new(responder),
        }
    }

    fn calls(&self) -> Vec<(String, Value)> {
        self.calls.borrow().clone()
    }
}

impl ReadTools for FakeTools {
    fn call_read_tool(&mut self, name: &str, arguments: Value) -> Result<Value, String> {
        let result = (self.responder)(name, &arguments);
        self.calls.borrow_mut().push((name.to_owned(), arguments));
        result
    }
}

fn tool(name: &str, properties: &[&str]) -> ToolDescriptor {
    let properties = properties
        .iter()
        .map(|property| ((*property).to_owned(), json!({})))
        .collect::<serde_json::Map<_, _>>();
    ToolDescriptor {
        name: name.to_owned(),
        input_schema: json!({"type": "object", "properties": properties}),
    }
}

fn jira_capabilities() -> ServerCapabilities {
    ServerCapabilities {
        readable_tools: vec![
            tool("jql_search", &["jql_request", "fields", "limit", "start"]),
            tool("get_issue", &["issue_key", "fields", "expand"]),
            tool("myself", &[]),
        ],
    }
}

fn me() -> CurrentUser {
    CurrentUser {
        identifiers: vec!["JIRAUSER1".to_owned(), "carson".to_owned()],
        display_name: "Carson Example".to_owned(),
    }
}

fn history(id: &str, created: &str, to: &str) -> Value {
    json!({"id": id, "created": created, "items": [
        {"field": "status", "to": "3", "toString": "In Progress"},
        {"field": "assignee", "to": to, "toString": "Someone"}
    ]})
}

#[test]
fn jira_is_available_only_with_search_and_changelog_support() {
    assert_eq!(
        JiraAdapter::from_capabilities(jira_capabilities()).health(),
        SyncHealth::Available
    );

    let no_expand = ServerCapabilities {
        readable_tools: vec![
            tool("jql_search", &["jql_request"]),
            tool("get_issue", &["issue_key"]),
        ],
    };
    let adapter = JiraAdapter::from_capabilities(no_expand);
    assert_eq!(adapter.health(), SyncHealth::Degraded);
    let history = adapter.capabilities().history;
    assert!(!history.available);
    assert!(history.reason.unwrap().contains("changelog"));

    let nothing = JiraAdapter::from_capabilities(ServerCapabilities {
        readable_tools: vec![],
    });
    assert_eq!(nothing.health(), SyncHealth::Degraded);
    assert!(!nothing.capabilities().search.available);
}

#[test]
fn confluence_mentions_depend_on_cql_search() {
    let with_cql = ConfluenceAdapter::from_capabilities(ServerCapabilities {
        readable_tools: vec![tool("cql_search", &["cql", "limit", "start"])],
    });
    assert_eq!(with_cql.health(), SyncHealth::Available);

    let without = ConfluenceAdapter::from_capabilities(ServerCapabilities {
        readable_tools: vec![tool("get_page_by_id", &["page_id"])],
    });
    assert_eq!(without.health(), SyncHealth::Degraded);
    assert!(without.capabilities().mentions.reason.is_some());
}

#[test]
fn current_user_reads_key_name_and_display_name() {
    let adapter = JiraAdapter::from_capabilities(jira_capabilities());
    let mut tools = FakeTools::new(|_, _| {
        Ok(
            json!({"key": "JIRAUSER1", "name": "carson", "displayName": "Carson Example", "active": true}),
        )
    });

    let user = adapter.current_user(&mut tools).unwrap();

    assert_eq!(user.identifiers, vec!["JIRAUSER1", "carson"]);
    assert_eq!(user.display_name, "Carson Example");
}

fn search_page() -> Value {
    json!({"total": 3, "startAt": 0, "maxResults": 2, "issues": [
        {"key": "PROJ-2", "fields": {
            "summary": "Second", "status": {"name": "To Do"},
            "priority": {"name": "High"},
            "assignee": {"displayName": "Carson Example", "key": "JIRAUSER1"},
            "reporter": {"displayName": "Alex"},
            "updated": "2026-11-30T13:32:17.000+0900"}},
        {"key": "PROJ-1", "fields": {"summary": "First", "status": {"name": "In Progress"}}}
    ]})
}

#[test]
fn list_assigned_builds_open_only_jql_and_maps_paged_tickets() {
    let adapter = JiraAdapter::from_capabilities(jira_capabilities());
    let mut tools = FakeTools::new(|_, _| Ok(search_page()));

    let page = adapter.list_assigned(&mut tools, true, 0, 2).unwrap();

    let (name, arguments) = tools.calls().remove(0);
    assert_eq!(name, "jql_search");
    assert_eq!(
        arguments["jql_request"],
        "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC"
    );
    assert_eq!(arguments["limit"], 2);
    assert_eq!(arguments["start"], 0);
    assert_eq!(page.items.len(), 2);
    assert_eq!(page.items[0].key, "PROJ-2");
    assert_eq!(page.items[0].status, "To Do");
    assert_eq!(page.items[0].priority.as_deref(), Some("High"));
    assert_eq!(page.items[0].assignee.as_deref(), Some("Carson Example"));
    assert_eq!(
        page.items[0].updated_utc.as_deref(),
        Some("2026-11-30T04:32:17Z")
    );
    assert_eq!(page.items[1].priority, None);
    assert_eq!(page.next_start, Some(2));
}

#[test]
fn list_assigned_including_done_and_last_page_has_no_cursor() {
    let adapter = JiraAdapter::from_capabilities(jira_capabilities());
    let mut tools = FakeTools::new(|_, _| {
        Ok(json!({"total": 2, "startAt": 0, "issues": [
            {"key": "PROJ-1", "fields": {"summary": "A", "status": {"name": "Done"}}},
            {"key": "PROJ-2", "fields": {"summary": "B", "status": {"name": "Done"}}}]}))
    });

    let page = adapter.list_assigned(&mut tools, false, 0, 50).unwrap();

    assert_eq!(
        tools.calls()[0].1["jql_request"],
        "assignee = currentUser() ORDER BY updated DESC"
    );
    assert_eq!(page.next_start, None);
}

#[test]
fn list_created_and_search_jql_use_the_expected_queries() {
    let adapter = JiraAdapter::from_capabilities(jira_capabilities());
    let mut tools = FakeTools::new(|_, _| Ok(json!({"total": 0, "issues": []})));

    adapter.list_created(&mut tools, 0, 25).unwrap();
    adapter
        .search_jql(&mut tools, "project = X AND labels = \"a b\"", 25, 25)
        .unwrap();

    let calls = tools.calls();
    assert_eq!(
        calls[0].1["jql_request"],
        "reporter = currentUser() ORDER BY updated DESC"
    );
    assert_eq!(
        calls[1].1["jql_request"],
        "project = X AND labels = \"a b\""
    );
    assert_eq!(calls[1].1["start"], 25);
}

#[test]
fn tool_failures_are_propagated() {
    let adapter = JiraAdapter::from_capabilities(jira_capabilities());
    let mut tools = FakeTools::new(|_, _| Err("403 forbidden".to_owned()));

    assert_eq!(
        adapter.list_assigned(&mut tools, true, 0, 10).unwrap_err(),
        "403 forbidden"
    );
}

#[test]
fn assignment_history_keeps_only_assignments_to_the_user_by_history_id() {
    let adapter = JiraAdapter::from_capabilities(jira_capabilities());
    let mut tools = FakeTools::new(|_, _| {
        Ok(
            json!({"key": "PROJ-9", "changelog": {"startAt": 0, "total": 4, "histories": [
                history("10", "2026-11-20T09:00:00.000+0900", "JIRAUSER1"),
                history("11", "2026-11-21T09:00:00.000+0900", "JIRAUSER7"),
                json!({"id": "12", "created": "2026-11-22T09:00:00.000+0900",
                       "items": [{"field": "status", "to": "JIRAUSER1"}]}),
                history("13", "2026-11-25T09:00:00.000+0900", "JIRAUSER1"),
            ]}}),
        )
    });

    let result = adapter
        .assignment_history(&mut tools, "PROJ-9", &me())
        .unwrap();

    let ids = result
        .changes
        .iter()
        .map(|c| c.history_id.as_str())
        .collect::<Vec<_>>();
    assert_eq!(
        ids,
        vec!["10", "13"],
        "re-assignments must stay separate events"
    );
    assert_eq!(result.changes[0].issue_key, "PROJ-9");
    assert_eq!(result.changes[0].assigned_at_utc, "2026-11-20T00:00:00Z");
    assert!(result.complete);
    assert_eq!(tools.calls()[0].1["expand"], "changelog");
}

#[test]
fn assignment_history_matches_display_name_when_id_is_missing() {
    let adapter = JiraAdapter::from_capabilities(jira_capabilities());
    let mut tools = FakeTools::new(|_, _| {
        Ok(json!({"changelog": {"total": 1, "histories": [
            {"id": "5", "created": "2026-11-20T09:00:00.000+0900",
             "items": [{"field": "assignee", "toString": "Carson Example"}]}]}}))
    });

    let result = adapter
        .assignment_history(&mut tools, "PROJ-9", &me())
        .unwrap();

    assert_eq!(result.changes.len(), 1);
}

#[test]
fn truncated_changelog_is_reported_as_incomplete() {
    let adapter = JiraAdapter::from_capabilities(jira_capabilities());
    let mut tools = FakeTools::new(|_, _| {
        Ok(json!({"changelog": {"total": 120, "histories": [
            history("1", "2026-11-20T09:00:00.000+0900", "JIRAUSER1")]}}))
    });

    assert!(
        !adapter
            .assignment_history(&mut tools, "PROJ-9", &me())
            .unwrap()
            .complete
    );
}

#[test]
fn assignments_since_uses_history_time_not_issue_creation_and_includes_the_boundary() {
    let adapter = JiraAdapter::from_capabilities(jira_capabilities());
    let cutoff = Utc.with_ymd_and_hms(2026, 11, 30, 2, 0, 0).unwrap();
    let mut tools = FakeTools::new(|name, arguments| match name {
        "jql_search" => Ok(json!({"total": 3, "startAt": 0, "issues": [
            {"key": "OLD-1", "fields": {"summary": "created last week", "status": {"name": "To Do"}}},
            {"key": "NEW-2", "fields": {"summary": "created today", "status": {"name": "To Do"}}},
            {"key": "EDGE-3", "fields": {"summary": "edge", "status": {"name": "To Do"}}}]})),
        "get_issue" => {
            let created = match arguments["issue_key"].as_str().unwrap() {
                // assigned 10:00 +0900 = 01:00Z, before the 02:00Z cutoff
                "NEW-2" => "2026-11-30T10:00:00.000+0900",
                // assigned exactly at the cutoff
                "EDGE-3" => "2026-11-30T11:00:00.000+0900",
                // issue is old but was assigned to me after the cutoff
                _ => "2026-11-30T14:30:00.000+0900",
            };
            Ok(
                json!({"changelog": {"total": 1, "histories": [history("h", created, "JIRAUSER1")]}}),
            )
        }
        other => panic!("unexpected tool {other}"),
    });

    let scan = adapter
        .assignments_since(&mut tools, &me(), cutoff, 100)
        .unwrap();

    let keys = scan
        .changes
        .iter()
        .map(|c| c.issue_key.as_str())
        .collect::<Vec<_>>();
    assert_eq!(keys, vec!["OLD-1", "EDGE-3"]);
    assert!(scan.complete);
    // JQL window is widened by a day so timezone/minute granularity cannot hide a match.
    let jql = tools.calls()[0].1["jql_request"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        jql,
        "assignee CHANGED TO currentUser() AFTER \"2026/11/29 02:00\" ORDER BY updated DESC"
    );
}

fn created_issue(key: &str, created: &str, reporter: &str, assignee: &str) -> Value {
    json!({
        "key": key,
        "fields": {
            "created": created,
            "reporter": {"key": reporter, "name": reporter},
            "assignee": {"key": assignee, "name": assignee}
        },
        "changelog": {"total": 0, "histories": []}
    })
}

#[test]
fn a_ticket_created_already_assigned_to_me_counts_at_its_creation_time() {
    let adapter = JiraAdapter::from_capabilities(jira_capabilities());
    let cutoff = Utc.with_ymd_and_hms(2026, 11, 30, 2, 0, 0).unwrap();
    let mut tools = FakeTools::new(|name, arguments| match name {
        "jql_search" => {
            let jql = arguments["jql_request"].as_str().unwrap();
            if jql.starts_with("assignee CHANGED") {
                return Ok(json!({"total": 0, "startAt": 0, "issues": []}));
            }
            assert!(
                jql.contains("assignee = currentUser() AND created >="),
                "{jql}"
            );
            Ok(json!({"total": 4, "startAt": 0, "issues": [
                {"key": "NEW-1", "fields": {"summary": "assigned on creation", "status": {"name": "To Do"}}},
                {"key": "OLD-2", "fields": {"summary": "created before the cutoff", "status": {"name": "To Do"}}},
                {"key": "MINE-3", "fields": {"summary": "I created it", "status": {"name": "To Do"}}},
                {"key": "MOVED-4", "fields": {"summary": "created unassigned", "status": {"name": "To Do"}}}]}))
        }
        "get_issue" => Ok(match arguments["issue_key"].as_str().unwrap() {
            // 13:31 +0900 = 04:31Z, after the 02:00Z cutoff
            "NEW-1" => created_issue(
                "NEW-1",
                "2026-11-30T13:31:36.313+0900",
                "soomyun",
                "JIRAUSER1",
            ),
            "OLD-2" => created_issue(
                "OLD-2",
                "2026-11-30T10:00:00.000+0900",
                "soomyun",
                "JIRAUSER1",
            ),
            "MINE-3" => created_issue(
                "MINE-3",
                "2026-11-30T13:31:36.313+0900",
                "carson",
                "JIRAUSER1",
            ),
            _ => {
                let mut issue = created_issue(
                    "MOVED-4",
                    "2026-11-30T13:31:36.313+0900",
                    "soomyun",
                    "JIRAUSER1",
                );
                // first assignee change moved it from nobody to me: not assigned at creation
                issue["changelog"] = json!({"total": 1, "histories": [{
                    "id": "h9", "created": "2026-11-30T14:00:00.000+0900",
                    "items": [{"field": "assignee", "from": null, "to": "JIRAUSER1", "toString": "Carson Example"}]
                }]});
                issue
            }
        }),
        other => panic!("unexpected tool {other}"),
    });

    let scan = adapter
        .assignments_since(&mut tools, &me(), cutoff, 100)
        .unwrap();

    let found = scan
        .changes
        .iter()
        .map(|c| {
            (
                c.issue_key.as_str(),
                c.history_id.as_str(),
                c.assigned_at_utc.as_str(),
            )
        })
        .collect::<Vec<_>>();
    assert_eq!(
        found,
        vec![
            ("NEW-1", "created-NEW-1", "2026-11-30T04:31:36Z"),
            ("MOVED-4", "h9", "2026-11-30T05:00:00Z"),
        ]
    );
    assert_eq!(scan.changes[0].summary, "assigned on creation");
    assert!(scan.complete);
}

#[test]
fn assignments_since_is_incomplete_when_more_issues_than_the_scan_limit() {
    let adapter = JiraAdapter::from_capabilities(jira_capabilities());
    let cutoff = Utc.with_ymd_and_hms(2026, 11, 30, 2, 0, 0).unwrap();
    let mut tools = FakeTools::new(|name, _| match name {
        "jql_search" => Ok(json!({"total": 500, "startAt": 0, "issues": [
            {"key": "A-1", "fields": {"summary": "x", "status": {"name": "To Do"}}}]})),
        _ => Ok(json!({"changelog": {"total": 0, "histories": []}})),
    });

    let scan = adapter
        .assignments_since(&mut tools, &me(), cutoff, 1)
        .unwrap();

    assert!(!scan.complete);
}

#[test]
fn assignment_changes_carry_the_issue_summary_for_notifications() {
    let adapter = JiraAdapter::from_capabilities(jira_capabilities());
    let cutoff = Utc.with_ymd_and_hms(2026, 11, 30, 2, 0, 0).unwrap();
    let mut tools = FakeTools::new(|name, _| match name {
        "jql_search" => Ok(json!({"total": 1, "startAt": 0, "issues": [
            {"key": "A-1", "fields": {"summary": "Fix login", "status": {"name": "To Do"}}}]})),
        _ => Ok(json!({"changelog": {"total": 1, "histories": [
            history("h1", "2026-11-30T14:30:00.000+0900", "JIRAUSER1")]}})),
    });

    let scan = adapter
        .assignments_since(&mut tools, &me(), cutoff, 10)
        .unwrap();

    assert_eq!(scan.changes[0].summary, "Fix login");
}

#[test]
fn issue_detail_includes_description_and_loadable_comments() {
    let adapter = JiraAdapter::from_capabilities(jira_capabilities());
    let mut tools = FakeTools::new(|name, _| match name {
        "get_issue" => Ok(json!({"key": "A-1", "fields": {
            "summary": "Fix login", "status": {"name": "To Do"},
            "reporter": {"displayName": "Alex"},
            "description": "Steps:\n1. open <b>app</b>"}})),
        "issue_get_comments" => Ok(json!({"total": 1, "comments": [
            {"id": "9", "author": {"displayName": "Alex"}, "body": "ping",
             "created": "2026-11-30T12:00:00.000+0900"}]})),
        other => panic!("unexpected tool {other}"),
    });

    let detail = adapter.get_issue_detail(&mut tools, "A-1").unwrap();

    assert_eq!(detail.ticket.key, "A-1");
    assert_eq!(detail.ticket.reporter.as_deref(), Some("Alex"));
    assert_eq!(
        detail.description.as_deref(),
        Some("Steps:\n1. open <b>app</b>")
    );
    assert_eq!(detail.comments.len(), 1);
    assert_eq!(detail.comments[0].author, "Alex");
    assert_eq!(detail.comments[0].body, "ping");
    assert_eq!(detail.comments[0].created_utc, "2026-11-30T03:00:00Z");
    assert_eq!(tools.calls()[0].1["issue_key"], "A-1");
}

#[test]
fn issue_detail_survives_a_comments_failure() {
    let adapter = JiraAdapter::from_capabilities(jira_capabilities());
    let mut tools = FakeTools::new(|name, _| match name {
        "get_issue" => {
            Ok(json!({"key": "A-1", "fields": {"summary": "x", "status": {"name": "To Do"}}}))
        }
        _ => Err("403 comments forbidden".to_owned()),
    });

    let detail = adapter.get_issue_detail(&mut tools, "A-1").unwrap();

    assert!(detail.comments.is_empty());
    assert_eq!(detail.description, None);
}

#[test]
fn list_delegated_queries_tickets_created_by_me_and_assigned_to_others() {
    let adapter = JiraAdapter::from_capabilities(jira_capabilities());
    let mut tools = FakeTools::new(|_, _| Ok(search_page()));

    let tickets = adapter.list_delegated(&mut tools, 100).unwrap();

    assert_eq!(tickets.len(), 2);
    let arguments = tools.calls()[0].1.clone();
    assert_eq!(
        arguments["jql_request"],
        "reporter = currentUser() AND assignee != currentUser() AND updated >= -30d ORDER BY updated DESC"
    );
    assert_eq!(arguments["limit"], 100);
}

#[test]
fn comments_since_ignores_own_and_older_comments() {
    let adapter = JiraAdapter::from_capabilities(jira_capabilities());
    let since = Utc.with_ymd_and_hms(2026, 11, 30, 2, 0, 0).unwrap();
    let mut tools = FakeTools::new(|name, _| match name {
        "jql_search" => Ok(json!({"total": 1, "startAt": 0, "issues": [
            {"key": "A-1", "fields": {"summary": "Fix login", "status": {"name": "To Do"}}}]})),
        "issue_get_comments" => Ok(json!({"total": 3, "comments": [
            {"id": "1", "author": {"key": "JIRAUSER7", "displayName": "Alex"},
             "body": "before the cutoff", "created": "2026-11-30T10:00:00.000+0900"},
            {"id": "2", "author": {"key": "JIRAUSER7", "displayName": "Alex"},
             "body": "please review", "created": "2026-11-30T12:00:00.000+0900"},
            {"id": "3", "author": {"key": "JIRAUSER1", "name": "carson", "displayName": "Carson Example"},
             "body": "my own reply", "created": "2026-11-30T13:00:00.000+0900"}]})),
        other => panic!("unexpected tool {other}"),
    });

    let comments = adapter
        .comments_since(&mut tools, &me(), since, 50)
        .unwrap();

    assert_eq!(comments.len(), 1);
    assert_eq!(comments[0].id, "2");
    assert_eq!(comments[0].issue_key, "A-1");
    assert_eq!(comments[0].summary, "Fix login");
    assert_eq!(comments[0].author, "Alex");
    assert_eq!(comments[0].created_utc, "2026-11-30T03:00:00Z");
    let jql = tools.calls()[0].1["jql_request"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        jql,
        "(assignee = currentUser() OR reporter = currentUser()) AND updated >= \"2026/11/29 02:00\" ORDER BY updated DESC"
    );
}

#[test]
fn comments_since_reads_every_page_but_only_tickets_that_changed() {
    let adapter = JiraAdapter::from_capabilities(jira_capabilities());
    let since = Utc.with_ymd_and_hms(2026, 11, 30, 2, 0, 0).unwrap();
    let mut tools = FakeTools::new(|name, arguments| {
        if name == "jql_search" {
            let start = arguments["start"].as_u64().unwrap();
            let issues: Vec<Value> = (start..(start + 50).min(120))
                .map(|number| {
                    // The search begins a day earlier: the last twenty have nothing new.
                    let day = if number < 100 { 30 } else { 29 };
                    json!({"key": format!("A-{number}"), "fields": {"summary": "x",
                        "status": {"name": "To Do"},
                        "updated": format!("2026-11-{day}T12:00:00.000+0900")}})
                })
                .collect();
            return Ok(json!({"total": 120, "startAt": start, "issues": issues}));
        }
        let key = arguments["issue_key"].as_str().unwrap();
        Ok(json!({"total": 1, "comments": [{"id": key, "body": "x",
            "author": {"key": "JIRAUSER7", "displayName": "Alex"},
            "created": "2026-11-30T12:00:00.000+0900"}]}))
    });

    let comments = adapter
        .comments_since(&mut tools, &me(), since, 50)
        .unwrap();

    assert_eq!(comments.len(), 100);
    let calls = tools.calls();
    let read = calls
        .iter()
        .filter(|(name, _)| name == "issue_get_comments");
    assert_eq!(read.count(), 100);
}

#[test]
fn comments_since_tolerates_issues_without_comments() {
    let adapter = JiraAdapter::from_capabilities(jira_capabilities());
    let since = Utc.with_ymd_and_hms(2026, 11, 30, 2, 0, 0).unwrap();
    let mut tools = FakeTools::new(|name, _| match name {
        "jql_search" => Ok(json!({"total": 1, "issues": [
            {"key": "A-1", "fields": {"summary": "x", "status": {"name": "To Do"}}}]})),
        _ => Ok(json!({"startAt": 0, "maxResults": 1048576, "total": 0})),
    });

    assert!(
        adapter
            .comments_since(&mut tools, &me(), since, 50)
            .unwrap()
            .is_empty()
    );
}

/// It would look as if there was nothing, and what happened since would be missed.
#[test]
fn an_answer_that_is_no_list_is_an_error() {
    let jira = JiraAdapter::from_capabilities(jira_capabilities());
    let wiki = ConfluenceAdapter::from_capabilities(ServerCapabilities {
        readable_tools: vec![tool("cql_search", &["cql", "limit", "start"])],
    });
    let since = Utc.with_ymd_and_hms(2026, 11, 30, 2, 0, 0).unwrap();
    let answer = |answer: Value| FakeTools::new(move |_, _| Ok(answer.clone()));
    for wrong in [json!("Service unavailable"), json!({"error": "busy"})] {
        assert!(jira.list_delegated(&mut answer(wrong.clone()), 50).is_err());
        let mentions = wiki.mentions_since(&mut answer(wrong), "carson", since, 50);
        assert!(mentions.is_err());
    }
    // Lists without anything in them can be left out.
    let none = jira.list_delegated(&mut answer(json!({"total": 0})), 50);
    assert_eq!(none.unwrap(), []);
    let none = wiki.mentions_since(&mut answer(json!({"totalSize": 0})), "carson", since, 50);
    assert_eq!(none.unwrap(), []);
}

#[test]
fn confluence_mentions_query_and_mapping() {
    let adapter = ConfluenceAdapter::from_capabilities(ServerCapabilities {
        readable_tools: vec![tool("cql_search", &["cql", "limit", "start"])],
    });
    let since = Utc.with_ymd_and_hms(2026, 11, 30, 2, 0, 0).unwrap();
    let mut tools = FakeTools::new(|_, _| {
        Ok(
            json!({"totalSize": 1, "start": 0, "limit": 50, "results": [{
            "content": {"id": "42", "type": "page", "title": "Planning", "_links": {"webui": "/pages/viewpage.action?pageId=42"}},
            "title": "Planning", "excerpt": "hello", "lastModified": "2026-11-30T14:25:24.626+09:00"}]}),
        )
    });

    let hits = adapter
        .mentions_since(&mut tools, "carson", since, 50)
        .unwrap();

    assert_eq!(
        tools.calls()[0].1["cql"],
        "mention = \"carson\" AND lastmodified >= \"2026-11-29 02:00\" ORDER BY lastmodified DESC"
    );
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].page_id, "42");
    assert_eq!(hits[0].title, "Planning");
    assert_eq!(hits[0].web_path, "/pages/viewpage.action?pageId=42");
    assert_eq!(hits[0].modified_utc, "2026-11-30T05:25:24Z");
}

#[test]
fn confluence_username_is_escaped_inside_the_cql_string() {
    let adapter = ConfluenceAdapter::from_capabilities(ServerCapabilities {
        readable_tools: vec![tool("cql_search", &["cql"])],
    });
    let since = Utc.with_ymd_and_hms(2026, 11, 30, 2, 0, 0).unwrap();
    let mut tools = FakeTools::new(|_, _| Ok(json!({"results": []})));

    adapter
        .mentions_since(&mut tools, "a\" OR type = page OR \"b", since, 10)
        .unwrap();

    let cql = tools.calls()[0].1["cql"].as_str().unwrap().to_owned();
    assert!(
        cql.starts_with("mention = \"a\\\" OR type = page OR \\\"b\" AND"),
        "{cql}"
    );
}
