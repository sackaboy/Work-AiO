use std::sync::Arc;

use tauri::{Runtime, State, WebviewWindow};

use super::cli::{Repo, require_cli};
use crate::{
    curl::send::Requests,
    plugins::{CURL, Plugin},
};

#[tauri::command]
pub fn list_plugins<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
) -> Result<Vec<Plugin>, String> {
    require_cli(&window)?;
    repository.list_plugins()
}

#[tauri::command]
pub fn set_plugin_enabled<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    running: State<'_, Arc<Requests>>,
    id: String,
    enabled: bool,
) -> Result<(), String> {
    require_cli(&window)?;
    repository.set_plugin_enabled(&id, enabled)?;
    if id == CURL && !enabled {
        running.stop_all();
    }
    Ok(())
}
