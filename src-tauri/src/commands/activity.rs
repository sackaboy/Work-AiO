use std::sync::{Arc, Mutex};

use chrono::Utc;
use serde::Serialize;
use tauri::State;

use crate::{
    activity::ActivityPage,
    live_sources::LiveSources,
    repository::Repository,
    sync::{SyncEngine, SyncSummary},
};

#[derive(Clone, Debug, Serialize)]
pub struct AppStatus {
    pub last_sync: Option<SyncSummary>,
    pub unread: u32,
}

#[tauri::command]
pub fn get_status(repository: State<'_, Arc<Repository>>) -> Result<AppStatus, String> {
    let last_sync = repository
        .last_sync()?
        .and_then(|json| serde_json::from_str(&json).ok());
    Ok(AppStatus {
        last_sync,
        unread: repository.unread_count()?,
    })
}

#[tauri::command]
pub fn list_activity(
    repository: State<'_, Arc<Repository>>,
    cursor: Option<i64>,
    limit: Option<u32>,
) -> Result<ActivityPage, String> {
    repository.list_activity(cursor, limit.unwrap_or(50).min(200))
}

#[tauri::command]
pub fn mark_activity_read(
    repository: State<'_, Arc<Repository>>,
    ids: Vec<i64>,
) -> Result<(), String> {
    repository.mark_activity_read(&ids)
}

/// Runs one sync now. If the scheduler (or another refresh) is mid-run this
/// returns a `skipped` summary instead of starting a second sync.
#[tauri::command]
pub async fn refresh_now(
    engine: State<'_, Arc<SyncEngine>>,
    live: State<'_, Arc<Mutex<LiveSources>>>,
) -> Result<SyncSummary, String> {
    let (engine, live) = (engine.inner().clone(), live.inner().clone());
    tauri::async_runtime::spawn_blocking(move || {
        if engine.is_running() {
            return Ok(SyncSummary::skipped(Utc::now()));
        }
        // A list or a ticket may be on its way over the same connection.
        let mut live = live.lock().map_err(|error| error.to_string())?;
        engine.run(&mut *live, Utc::now())
    })
    .await
    .map_err(|error| error.to_string())?
}
