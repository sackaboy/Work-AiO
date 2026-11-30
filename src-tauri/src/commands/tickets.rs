use std::sync::{Arc, Mutex};

use crate::{
    adapters::{
        Page,
        jira::{IssueDetail, Ticket},
    },
    live_sources::LiveSources,
};

const MAX_PAGE_SIZE: u32 = 100;

type Live<'a> = tauri::State<'a, Arc<Mutex<LiveSources>>>;

/// Runs a blocking Jira query off the UI thread. The connection is shared with
/// the background sync, so a query waits for a running sync to finish.
async fn query<T: Send + 'static>(
    live: Live<'_>,
    run: impl FnOnce(&mut LiveSources) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let live = live.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut sources = live
            .lock()
            .map_err(|_| "Jira connection lock poisoned".to_owned())?;
        run(&mut sources)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn list_assigned_tickets(
    live: Live<'_>,
    open_only: bool,
    start: Option<u32>,
    limit: Option<u32>,
) -> Result<Page<Ticket>, String> {
    let (start, limit) = (start.unwrap_or(0), limit.unwrap_or(50).min(MAX_PAGE_SIZE));
    query(live, move |sources| {
        sources.with_jira(|jira, tools| jira.list_assigned(tools, open_only, start, limit))
    })
    .await
}

#[tauri::command]
pub async fn list_created_tickets(
    live: Live<'_>,
    start: Option<u32>,
    limit: Option<u32>,
) -> Result<Page<Ticket>, String> {
    let (start, limit) = (start.unwrap_or(0), limit.unwrap_or(50).min(MAX_PAGE_SIZE));
    query(live, move |sources| {
        sources.with_jira(|jira, tools| jira.list_created(tools, start, limit))
    })
    .await
}

#[tauri::command]
pub async fn run_jql(
    live: Live<'_>,
    jql: String,
    start: Option<u32>,
    limit: Option<u32>,
) -> Result<Page<Ticket>, String> {
    if jql.trim().is_empty() {
        return Err("JQL cannot be empty".to_owned());
    }
    let (start, limit) = (start.unwrap_or(0), limit.unwrap_or(50).min(MAX_PAGE_SIZE));
    query(live, move |sources| {
        sources.with_jira(|jira, tools| jira.search_jql(tools, jql.trim(), start, limit))
    })
    .await
}

#[tauri::command]
pub async fn get_issue_detail(live: Live<'_>, key: String) -> Result<IssueDetail, String> {
    query(live, move |sources| {
        sources.with_jira(|jira, tools| jira.get_issue_detail(tools, &key))
    })
    .await
}
