use std::sync::Arc;

use chrono::{DateTime, Utc};
use serde::Serialize;
use tauri::State;

use crate::{
    credentials::{ConnectionKind, CredentialStore, SqliteCredentialStore},
    repository::Repository,
    scheduler::Scheduler,
    settings::{NotificationSettings, OpenTarget, SettingsInput, SettingsView},
};

#[tauri::command]
pub fn get_settings(repository: State<'_, Arc<Repository>>) -> Result<SettingsView, String> {
    let now = Utc::now();
    build_view(&repository, repository.get_settings_at(now)?, now)
}

#[tauri::command]
pub fn save_settings(
    repository: State<'_, Arc<Repository>>,
    scheduler: State<'_, Arc<Scheduler>>,
    input: SettingsInput,
) -> Result<SettingsView, String> {
    let saved = repository.save_settings(input)?;
    // Apply the new cutoff and interval now instead of at the next tick.
    scheduler.trigger();
    build_view(&repository, saved, Utc::now())
}

#[derive(Clone, Debug, Serialize)]
pub struct WebUrls {
    pub jira: Option<String>,
    pub confluence: Option<String>,
}

/// Browser base URLs used for "Open in Jira" links; separate from MCP endpoints.
#[tauri::command]
pub fn get_web_urls(repository: State<'_, Arc<Repository>>) -> Result<WebUrls, String> {
    Ok(WebUrls {
        jira: repository.web_url(ConnectionKind::Jira)?,
        confluence: repository.web_url(ConnectionKind::Confluence)?,
    })
}

#[tauri::command]
pub fn set_web_url(
    repository: State<'_, Arc<Repository>>,
    kind: ConnectionKind,
    url: String,
) -> Result<(), String> {
    repository.set_web_url(kind, &url)
}

#[tauri::command]
pub fn get_open_target(repository: State<'_, Arc<Repository>>) -> Result<OpenTarget, String> {
    repository.open_target()
}

#[tauri::command]
pub fn set_open_target(
    repository: State<'_, Arc<Repository>>,
    target: OpenTarget,
) -> Result<(), String> {
    repository.set_open_target(target)
}

fn build_view(
    repository: &Repository,
    notifications: NotificationSettings,
    now: DateTime<Utc>,
) -> Result<SettingsView, String> {
    SettingsView::build(notifications, repository.list_profiles()?, now, |profile| {
        SqliteCredentialStore::new(&repository, &profile.username)
            .has_secret(profile.kind)
            .unwrap_or(false)
    })
}
