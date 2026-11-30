use std::sync::Arc;

use chrono::{DateTime, Utc};
use tauri::State;

use crate::{
    credentials::{CredentialStore, KeychainCredentialStore},
    repository::Repository,
    scheduler::Scheduler,
    settings::{NotificationSettings, SettingsInput, SettingsView},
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

fn build_view(
    repository: &Repository,
    notifications: NotificationSettings,
    now: DateTime<Utc>,
) -> Result<SettingsView, String> {
    SettingsView::build(notifications, repository.list_profiles()?, now, |profile| {
        KeychainCredentialStore::new(&profile.username)
            .has_secret(profile.kind)
            .unwrap_or(false)
    })
}
