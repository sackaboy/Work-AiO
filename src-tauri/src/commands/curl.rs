use std::sync::Arc;

use tauri::{Runtime, State, WebviewWindow};

use super::cli::{Repo, require_cli};
use crate::curl::{
    self, Prepared, RunPoint,
    send::{Answer, Outgoing, Requests},
    store::{FolderInput, Saved, SavedRequest},
};

type Running<'a> = State<'a, Arc<Requests>>;

/// `text` is what the editor shows, which may not be saved.
#[tauri::command(async)]
pub fn list_run_points<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    path: String,
    text: String,
) -> Result<Vec<RunPoint>, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    Ok(curl::run_points(&directory, &path, &text))
}

#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn prepare_request<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    path: String,
    text: String,
    line: usize,
    index: usize,
) -> Result<Prepared, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    curl::prepare(&directory, &path, &text, line, index)
}

/// The answer can take as long as it wants, so it is waited for where that is allowed:
/// other commands of the app share the threads that this one starts on.
#[tauri::command]
pub async fn send_request<R: Runtime>(
    window: WebviewWindow<R>,
    running: Running<'_>,
    id: String,
    request: Outgoing,
) -> Result<Answer, String> {
    require_cli(&window)?;
    let running = running.inner().clone();
    tauri::async_runtime::spawn_blocking(move || running.send(&id, &request))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn stop_request<R: Runtime>(
    window: WebviewWindow<R>,
    running: Running<'_>,
    id: String,
) -> Result<(), String> {
    require_cli(&window)?;
    running.stop(&id);
    Ok(())
}

#[tauri::command]
pub fn list_curl<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
) -> Result<Saved, String> {
    require_cli(&window)?;
    repository.list_curl()
}

#[tauri::command]
pub fn save_curl_request<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    input: SavedRequest,
) -> Result<i64, String> {
    require_cli(&window)?;
    repository.save_curl_request(&input)
}

#[tauri::command]
pub fn delete_curl_request<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    id: i64,
) -> Result<(), String> {
    require_cli(&window)?;
    repository.delete_curl_request(id)
}

#[tauri::command]
pub fn save_curl_folder<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    input: FolderInput,
) -> Result<i64, String> {
    require_cli(&window)?;
    repository.save_curl_folder(&input)
}

#[tauri::command]
pub fn delete_curl_folder<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    id: i64,
) -> Result<(), String> {
    require_cli(&window)?;
    repository.delete_curl_folder(id)
}
