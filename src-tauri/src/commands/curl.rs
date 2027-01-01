use std::sync::Arc;

use serde::Serialize;
use tauri::{Runtime, State, WebviewWindow};

use super::cli::{Repo, require_cli, save_text};
use crate::curl::{
    self, CodePlace, CurlRequest, Prepared, RunPoint, Source,
    history::{Sent, SentInput},
    samples::Sample,
    send::{Answer, Outgoing, Requests},
    store::{FolderInput, ImportFolder, Saved, SavedRequest},
};
use crate::{files, plugins::CURL, repository::Repository};

type Running<'a> = State<'a, Arc<Requests>>;

/// Curl is a plugin that can be turned off.
fn require_curl<R: Runtime>(
    window: &WebviewWindow<R>,
    repository: &Repository,
) -> Result<(), String> {
    require_cli(window)?;
    repository.require_plugin(CURL)
}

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
    require_curl(&window, &repository)?;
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
    require_curl(&window, &repository)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    let samples = repository.curl_samples()?;
    let mut prepared = curl::prepare(&directory, &path, &text, line, index, &samples)?;
    prepared.request.source = Some(Source {
        space_id,
        project,
        root: Some(directory.to_string_lossy().into_owned()),
        place: prepared.place.clone(),
    });
    Ok(prepared)
}

/// The line of the method that a request was made from, or nothing when the file does not
/// have it any more. Without `text`, which the editor shows, the file is read.
#[tauri::command(async)]
pub fn find_request_code<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    root: Option<String>,
    place: CodePlace,
    text: Option<String>,
) -> Result<Option<usize>, String> {
    require_curl(&window, &repository)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    if root.is_some_and(|root| root != directory.to_string_lossy()) {
        return Err("the project of this request was removed from the list".to_owned());
    }
    let text = match text {
        Some(text) => text,
        None => files::read_file(&directory, &place.path)?.text,
    };
    Ok(curl::find_place(&directory, &place, &text))
}

#[derive(Serialize)]
pub struct Answered {
    #[serde(flatten)]
    answer: Answer,
    /// Why the request is not in the history as it should be.
    history_problem: Option<String>,
}

/// The answer can take as long as it wants, so it is waited for where that is allowed:
/// other commands of the app share the threads that this one starts on.
#[tauri::command]
pub async fn send_request<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    running: Running<'_>,
    id: String,
    request: Outgoing,
    sent: SentInput,
) -> Result<Answered, String> {
    require_curl(&window, &repository)?;
    request.check()?;
    // Before the answer, which may never come. A problem here is no reason not to send it.
    let kept = repository.add_curl_history(&sent, &request.url);
    let running = running.inner().clone();
    let answer = tauri::async_runtime::spawn_blocking(move || running.send(&id, &request))
        .await
        .map_err(|error| error.to_string())??;
    let kept = kept.and_then(|sent| repository.set_curl_history_status(sent, answer.status));
    Ok(Answered {
        answer,
        history_problem: kept.err(),
    })
}

/// Also while Curl is off: what still runs then can be stopped.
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
pub fn list_curl_samples<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
) -> Result<Vec<Sample>, String> {
    require_curl(&window, &repository)?;
    repository.curl_samples()
}

#[tauri::command]
pub fn save_curl_samples<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    samples: Vec<Sample>,
) -> Result<(), String> {
    require_curl(&window, &repository)?;
    repository.save_curl_samples(&samples)
}

#[tauri::command]
pub fn list_curl<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
) -> Result<Saved, String> {
    require_curl(&window, &repository)?;
    repository.list_curl()
}

#[tauri::command]
pub fn save_curl_request<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    input: SavedRequest,
) -> Result<i64, String> {
    require_curl(&window, &repository)?;
    repository.save_curl_request(&input)
}

#[tauri::command(async)]
pub fn import_curl<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    folders: Vec<ImportFolder>,
) -> Result<(), String> {
    require_curl(&window, &repository)?;
    repository.import_curl(&folders)
}

/// Asks where to save an exported file, and returns its name, or nothing when the user cancels.
#[tauri::command(async)]
pub fn save_curl_export<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    name: String,
    text: String,
) -> Result<Option<String>, String> {
    require_curl(&window, &repository)?;
    save_text(&window, "Export", name, &text)
}

#[tauri::command]
pub fn delete_curl_request<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    id: i64,
) -> Result<(), String> {
    require_curl(&window, &repository)?;
    repository.delete_curl_request(id)
}

#[tauri::command]
pub fn save_curl_folder<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    input: FolderInput,
) -> Result<i64, String> {
    require_curl(&window, &repository)?;
    repository.save_curl_folder(&input)
}

#[tauri::command]
pub fn delete_curl_folder<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    id: i64,
) -> Result<(), String> {
    require_curl(&window, &repository)?;
    repository.delete_curl_folder(id)
}

#[tauri::command]
pub fn list_curl_history<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
) -> Result<Vec<Sent>, String> {
    require_curl(&window, &repository)?;
    repository.list_curl_history()
}

#[tauri::command]
pub fn read_curl_history<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    id: i64,
) -> Result<CurlRequest, String> {
    require_curl(&window, &repository)?;
    repository.read_curl_history(id)
}

/// Without an id, all of them are removed.
#[tauri::command]
pub fn delete_curl_history<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    id: Option<i64>,
) -> Result<(), String> {
    require_curl(&window, &repository)?;
    repository.delete_curl_history(id)
}
