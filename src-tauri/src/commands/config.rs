use std::sync::Arc;

use tauri::State;

use crate::{
    credentials::{ConnectionProfile, ConnectionView, CredentialStore, SqliteCredentialStore},
    mcp::client::McpClient,
    repository::Repository,
    scheduler::Scheduler,
};

#[tauri::command]
pub fn save_connection(
    repository: State<'_, Arc<Repository>>,
    scheduler: State<'_, Arc<Scheduler>>,
    profile: ConnectionProfile,
    token: String,
) -> Result<ConnectionView, String> {
    validate_profile(&profile)?;
    let mut credentials = SqliteCredentialStore::new(&repository, &profile.username);
    if !token.trim().is_empty() {
        credentials.save(profile.kind, &token)?;
    } else if !credentials.has_secret(profile.kind)? {
        return Err("token is required".to_owned());
    }
    repository.save_profile(&profile)?;
    scheduler.trigger();
    Ok(profile.view(true))
}

#[tauri::command]
pub async fn test_connection(
    repository: State<'_, Arc<Repository>>,
    profile: ConnectionProfile,
    token: String,
) -> Result<ConnectionView, String> {
    validate_profile(&profile)?;
    let token = if token.trim().is_empty() {
        SqliteCredentialStore::new(&repository, &profile.username)
            .load(profile.kind)?
            .ok_or_else(|| "no saved credential for this connection".to_owned())?
    } else {
        token
    };
    // Starting `mcp-remote` and waiting for the server can take minutes.
    tauri::async_runtime::spawn_blocking(move || {
        McpClient::probe(&profile, &token)?;
        Ok(profile.view(true))
    })
    .await
    .map_err(|error| error.to_string())?
}

fn validate_profile(profile: &ConnectionProfile) -> Result<(), String> {
    let endpoint = profile.endpoint.trim();
    if !(endpoint.starts_with("http://") || endpoint.starts_with("https://")) {
        return Err("endpoint must be an HTTP(S) URL".to_owned());
    }
    if profile.username.trim().is_empty() {
        return Err("username is required".to_owned());
    }
    Ok(())
}
