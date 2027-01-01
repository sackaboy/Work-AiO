use std::{collections::BTreeMap, path::PathBuf, sync::Arc};

use serde_json::Value;
use tauri::{
    Runtime, State, WebviewWindow,
    ipc::{Channel, InvokeResponseBody},
};

use super::cli::{Repo, require_cli, start_terminal};
use crate::{
    curl::send::Requests,
    files::place_of,
    plugins::{
        CURL, Plugin, Plugins,
        install::Preview,
        run::{Done, Problem},
    },
    repository::Repository,
    terminal::{Size, Terminals, program_command},
};

type Installed<'a> = State<'a, Arc<Plugins>>;

/// For what can take long: other commands of the app share the threads that these start on.
async fn aside<T: Send + 'static>(
    repository: Repo<'_>,
    plugins: Installed<'_>,
    work: impl FnOnce(&Repository, &Plugins) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (repository, plugins) = (repository.inner().clone(), plugins.inner().clone());
    tauri::async_runtime::spawn_blocking(move || work(&repository, &plugins))
        .await
        .map_err(|error| error.to_string())?
}

fn directory_of(
    repository: &Repository,
    space_id: i64,
    project: Option<&str>,
) -> Result<PathBuf, String> {
    repository.space(space_id)?.directory(project)
}

#[tauri::command(async)]
pub fn list_plugins<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    plugins: Installed<'_>,
) -> Result<Vec<Plugin>, String> {
    require_cli(&window)?;
    plugins.list(&repository)
}

#[tauri::command]
pub fn set_plugin_enabled<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    plugins: Installed<'_>,
    running: State<'_, Arc<Requests>>,
    id: String,
    enabled: bool,
) -> Result<(), String> {
    require_cli(&window)?;
    repository.set_plugin_enabled(&id, enabled)?;
    if !enabled {
        plugins.stop(&id);
        if id == CURL {
            running.stop_all();
        }
    }
    Ok(())
}

/// Downloads a plugin, for the user to see what it does before it is installed.
#[tauri::command]
pub async fn prepare_plugin<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    plugins: Installed<'_>,
    source: String,
) -> Result<Preview, String> {
    require_cli(&window)?;
    aside(repository, plugins, move |repository, plugins| {
        plugins.prepare(repository, &source)
    })
    .await
}

#[tauri::command(async)]
pub fn install_plugin<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    plugins: Installed<'_>,
    token: String,
) -> Result<(), String> {
    require_cli(&window)?;
    plugins.install(&repository, &token)
}

#[tauri::command(async)]
pub fn remove_plugin<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    plugins: Installed<'_>,
    id: String,
) -> Result<(), String> {
    require_cli(&window)?;
    plugins.remove(&repository, &id)
}

/// Runs a command of a plugin in a terminal, in the folder of the project. `path` is the file
/// that it is for.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn open_plugin_command<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    plugins: Installed<'_>,
    terminals: State<'_, Arc<Terminals>>,
    plugin: String,
    command: String,
    space_id: i64,
    project: Option<String>,
    path: Option<String>,
    line: Option<usize>,
    input: Option<String>,
    rows: u16,
    cols: u16,
    on_event: Channel<InvokeResponseBody>,
) -> Result<u32, String> {
    require_cli(&window)?;
    let directory = directory_of(&repository, space_id, project.as_deref())?;
    let arguments = plugins.command(
        &repository,
        &plugin,
        &command,
        &directory,
        path.as_deref(),
        line,
        input.as_deref().unwrap_or_default(),
    )?;
    let command = program_command(&arguments, &directory);
    start_terminal(&terminals, command, Size { rows, cols }, on_event)
}

#[tauri::command]
pub async fn run_plugin_check<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    plugins: Installed<'_>,
    plugin: String,
    check: String,
    space_id: i64,
    project: Option<String>,
    path: String,
) -> Result<Vec<Problem>, String> {
    require_cli(&window)?;
    aside(repository, plugins, move |repository, plugins| {
        let directory = directory_of(repository, space_id, project.as_deref())?;
        plugins.run_check(repository, &plugin, &check, &directory, &path)
    })
    .await
}

#[tauri::command(async)]
pub fn read_plugin_icons<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    plugins: Installed<'_>,
    plugin: String,
) -> Result<BTreeMap<String, String>, String> {
    require_cli(&window)?;
    plugins.icons(&repository, &plugin)
}

#[tauri::command(async)]
pub fn read_plugin_new_icons<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    plugins: Installed<'_>,
    plugin: String,
) -> Result<Vec<Option<String>>, String> {
    require_cli(&window)?;
    plugins.new_icons(&repository, &plugin)
}

/// The address of a panel, for the frame that shows it.
#[tauri::command]
pub fn open_plugin_panel<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    plugins: Installed<'_>,
    plugin: String,
    panel: String,
) -> Result<String, String> {
    require_cli(&window)?;
    plugins.open_panel(&repository, &plugin, &panel)
}

/// Runs a command for a panel, in the background.
#[tauri::command]
pub async fn run_plugin_task<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    plugins: Installed<'_>,
    plugin: String,
    command: String,
    space_id: i64,
    project: Option<String>,
    input: String,
) -> Result<Done, String> {
    require_cli(&window)?;
    aside(repository, plugins, move |repository, plugins| {
        let directory = directory_of(repository, space_id, project.as_deref())?;
        plugins.run_task(repository, &plugin, &command, &directory, input)
    })
    .await
}

/// Asks the service of a plugin, such as for what is wrong in a file that is being edited.
#[tauri::command]
pub async fn ask_plugin_service<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    plugins: Installed<'_>,
    plugin: String,
    space_id: i64,
    project: Option<String>,
    question: Value,
) -> Result<Value, String> {
    require_cli(&window)?;
    aside(repository, plugins, move |repository, plugins| {
        let directory = directory_of(repository, space_id, project.as_deref())?;
        plugins.ask(repository, &plugin, &directory, question)
    })
    .await
}

/// The lines of a file where debuggers stop.
#[tauri::command(async)]
pub fn read_breakpoints<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    plugins: Installed<'_>,
    space_id: i64,
    project: Option<String>,
    path: String,
) -> Result<Vec<usize>, String> {
    require_cli(&window)?;
    let directory = directory_of(&repository, space_id, project.as_deref())?;
    let (root, file) = place_of(&directory, &path)?;
    Ok(plugins.breakpoints.lines(&directory, &root.join(file)))
}

#[tauri::command(async)]
pub fn set_breakpoints<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    plugins: Installed<'_>,
    space_id: i64,
    project: Option<String>,
    path: String,
    lines: Vec<usize>,
) -> Result<(), String> {
    require_cli(&window)?;
    let directory = directory_of(&repository, space_id, project.as_deref())?;
    let (root, file) = place_of(&directory, &path)?;
    plugins
        .breakpoints
        .set(&directory, &root.join(file), &lines)
}

#[tauri::command]
pub fn get_plugin_data<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    plugins: Installed<'_>,
    plugin: String,
    key: String,
) -> Result<Option<String>, String> {
    require_cli(&window)?;
    plugins.data(&repository, &plugin, &key)
}

#[tauri::command]
pub fn set_plugin_data<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    plugins: Installed<'_>,
    plugin: String,
    key: String,
    value: Option<String>,
) -> Result<(), String> {
    require_cli(&window)?;
    plugins.set_data(&repository, &plugin, &key, value.as_deref())
}
