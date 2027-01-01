use std::{path::PathBuf, sync::Arc};

use portable_pty::CommandBuilder;
use tauri::{
    AppHandle, Runtime, State, WebviewWindow,
    ipc::{Channel, InvokeBody, InvokeResponseBody, Request, Response},
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::{
    bookmarks::is_http_url,
    chats::{self, Chat, Chats},
    code_search::{self, Names, Paths, Symbol, SymbolQuery, SymbolResult, TextQuery, TextResult},
    files::{self, FileContent, Folder, FoundFile},
    formatter::Formatter,
    git_blame::{self, Blame},
    git_branches::{self, Branches, GitAction},
    git_changes::{self, Changes, FileDiff, FileStatus, FileVersions},
    git_history::{self, CommitDetails, CommitLog},
    git_host::{self, Account, PullRequest, Remote},
    plugins::Plugins,
    repository::Repository,
    show_cli_window,
    spaces::{SpaceKind, SpaceView},
    terminal::{Size, TerminalEvent, Terminals, save_pasted_image},
    tools::{Tool, installed_tools, path_probe},
};

pub(super) type Repo<'a> = State<'a, Arc<Repository>>;

pub const CLI_WINDOW: &str = "cli";

/// The main window shows text written by other people in Jira and the wiki, so
/// only the Carson CLI window may run programs.
pub(super) fn require_cli<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
    if window.label() == CLI_WINDOW {
        Ok(())
    } else {
        Err("terminals are only available in the Carson CLI window".to_owned())
    }
}

/// Asks where to save a file, and returns its name, or nothing when the user cancels.
pub(super) fn save_text<R: Runtime>(
    window: &WebviewWindow<R>,
    title: &str,
    name: String,
    text: &str,
) -> Result<Option<String>, String> {
    let chosen = window
        .dialog()
        .file()
        .set_title(title)
        .set_file_name(name)
        .set_parent(window)
        .blocking_save_file();
    let Some(file) = chosen else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|error| error.to_string())?;
    std::fs::write(&path, text).map_err(|error| error.to_string())?;
    let name = path.file_name().unwrap_or_default();
    Ok(Some(name.to_string_lossy().into_owned()))
}

#[tauri::command]
pub fn open_cli(app: AppHandle) -> Result<(), String> {
    show_cli_window(&app).map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn list_spaces<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
) -> Result<Vec<SpaceView>, String> {
    require_cli(&window)?;
    let spaces = repository.list_spaces()?;
    Ok(spaces.iter().map(|space| space.view()).collect())
}

/// Lets the user choose the folder here, so the page never names a path itself.
/// Returns nothing when the user cancels.
#[tauri::command(async)]
pub fn add_space<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    kind: SpaceKind,
) -> Result<Option<i64>, String> {
    require_cli(&window)?;
    let title = match kind {
        SpaceKind::Project => "Add project",
        SpaceKind::Folder => "Open folder of projects",
    };
    let chosen = window
        .dialog()
        .file()
        .set_title(title)
        .set_parent(&window)
        .blocking_pick_folder();
    let Some(folder) = chosen else {
        return Ok(None);
    };
    let path = folder.into_path().map_err(|error| error.to_string())?;
    repository.add_space(&path, kind).map(Some)
}

#[tauri::command]
pub fn rename_space<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    id: i64,
    name: String,
) -> Result<(), String> {
    require_cli(&window)?;
    repository.rename_space(id, &name)
}

#[tauri::command]
pub fn remove_space<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    id: i64,
) -> Result<(), String> {
    require_cli(&window)?;
    repository.remove_space(id)
}

#[tauri::command]
pub fn pin_project<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    pinned: bool,
) -> Result<(), String> {
    require_cli(&window)?;
    repository.pin_project(space_id, project.as_deref(), pinned)
}

/// Gets the space and the project of each pin, from the first to the last.
#[tauri::command]
pub fn reorder_pins<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    order: Vec<(i64, Option<String>)>,
) -> Result<(), String> {
    require_cli(&window)?;
    repository.reorder_pins(&order)
}

#[tauri::command(async)]
pub fn list_changes<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
) -> Result<Changes, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    git_changes::read_changes(&directory)
}

#[tauri::command(async)]
pub fn read_diff<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    path: String,
    status: FileStatus,
) -> Result<FileDiff, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    git_changes::read_diff(&directory, &path, status)
}

#[tauri::command(async)]
pub fn read_versions<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    path: String,
    old_path: Option<String>,
) -> Result<FileVersions, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    git_changes::read_versions(&directory, &path, old_path.as_deref())
}

#[tauri::command(async)]
pub fn list_commits<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    limit: u32,
) -> Result<CommitLog, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    git_history::read_commits(&directory, limit)
}

#[tauri::command(async)]
pub fn read_commit<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    id: String,
) -> Result<CommitDetails, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    git_history::read_commit(&directory, &id)
}

#[tauri::command(async)]
pub fn read_commit_diff<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    id: String,
    path: String,
) -> Result<FileDiff, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    git_history::read_commit_diff(&directory, &id, &path)
}

#[tauri::command(async)]
pub fn read_commit_versions<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    id: String,
    path: String,
) -> Result<FileVersions, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    git_history::read_commit_versions(&directory, &id, &path)
}

/// Who wrote the lines of a file. Nothing when git does not know it.
#[tauri::command(async)]
pub fn read_blame<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    path: String,
    text: String,
) -> Result<Option<Blame>, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    git_blame::read_blame(&directory, &path, text)
}

#[tauri::command(async)]
pub fn list_directory<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    path: Option<String>,
) -> Result<Folder, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    files::list_directory(&directory, path.as_deref())
}

#[tauri::command(async)]
pub fn list_branches<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
) -> Result<Branches, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    git_branches::read_branches(&directory)
}

#[tauri::command(async)]
pub fn run_git<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    action: GitAction,
    account: Account,
) -> Result<(), String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    git_branches::run_action(&directory, &action, account)
}

#[tauri::command(async)]
pub fn list_pulls<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    account: Account,
) -> Result<Vec<PullRequest>, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    git_host::list_pulls(&directory, account)
}

/// Opens a page in the browser: an existing pull request by its address, or the
/// page to write one for `branch`.
#[tauri::command(async)]
pub fn open_pull<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    url: Option<String>,
    branch: Option<String>,
) -> Result<(), String> {
    require_cli(&window)?;
    let address = match url {
        Some(url) if is_http_url(&url) => url,
        Some(_) => return Err("this is not a web address".to_owned()),
        None => {
            let directory = repository.space(space_id)?.directory(project.as_deref())?;
            Remote::of(&directory)?.new_pull_url(&branch.ok_or("check out a branch first")?)
        }
    };
    window
        .opener()
        .open_url(address, None::<&str>)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn search_text<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    query: TextQuery,
) -> Result<TextResult, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    code_search::search_text(&directory, &query)
}

#[tauri::command(async)]
pub fn search_symbols<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    query: String,
) -> Result<Vec<Symbol>, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    code_search::search_symbols(&directory, &query)
}

#[tauri::command(async)]
pub fn list_names<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
) -> Result<Names, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    code_search::list_names(&directory)
}

#[tauri::command(async)]
pub fn list_paths<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
) -> Result<Paths, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    code_search::list_paths(&directory)
}

#[tauri::command(async)]
pub fn find_symbol<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    query: SymbolQuery,
) -> Result<SymbolResult, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    code_search::find_symbol(&directory, &query)
}

#[tauri::command(async)]
pub fn read_file<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    path: String,
) -> Result<FileContent, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    files::read_file(&directory, &path)
}

/// Finds the files that a text in a terminal names, also outside of the project.
#[tauri::command(async)]
pub fn find_files<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    paths: Vec<String>,
) -> Result<Vec<Option<FoundFile>>, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    Ok(files::find_files(&directory, &home()?, &paths))
}

/// Agents leave images anywhere, such as in a temporary folder.
#[tauri::command(async)]
pub fn read_image<R: Runtime>(window: WebviewWindow<R>, path: PathBuf) -> Result<Response, String> {
    require_cli(&window)?;
    files::read_image(&path).map(Response::new)
}

/// `version` is the one that was read; without it a newer file is overwritten.
#[tauri::command(async)]
pub fn write_file<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    path: String,
    text: String,
    version: Option<String>,
) -> Result<Option<String>, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    files::write_file(&directory, &path, &text, version.as_deref())
}

/// `text` as the file at `path` would be in this code style. Nothing is saved.
#[tauri::command(async)]
pub fn format_code<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    formatter: State<'_, Arc<Formatter>>,
    space_id: i64,
    project: Option<String>,
    path: String,
    text: String,
    style: String,
) -> Result<String, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    formatter.format(&directory, &path, &text, &style)
}

/// Copies `path` of one project into `folder` of another, or of the same.
#[tauri::command(async)]
pub fn copy_entry<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    path: String,
    to_space_id: i64,
    to_project: Option<String>,
    folder: String,
) -> Result<String, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    let to = repository
        .space(to_space_id)?
        .directory(to_project.as_deref())?;
    files::copy_entry(&directory, &path, &to, &folder)
}

/// Creates a file with `text`, or a folder, in `path` or in the folders `above` there.
#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub fn create_entry<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    path: String,
    name: String,
    folder: bool,
    above: Option<Vec<String>>,
    text: Option<String>,
) -> Result<String, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    let above = above.unwrap_or_default();
    let text = text.unwrap_or_default();
    files::create_entry(&directory, &path, &above, &name, folder, &text)
}

#[tauri::command(async)]
pub fn rename_entry<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    plugins: State<'_, Arc<Plugins>>,
    space_id: i64,
    project: Option<String>,
    path: String,
    name: String,
) -> Result<String, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    let from = files::locate_entry(&directory, &path)?;
    let next = files::rename_entry(&directory, &path, &name)?;
    let to = files::locate_entry(&directory, &next)?;
    // It has its new name already, also when its breakpoints cannot follow.
    let _ = plugins.breakpoints.moved(&directory, &from, Some(&to));
    Ok(next)
}

/// Moves it to the Trash, where the user can get it back.
#[tauri::command(async)]
pub fn delete_entry<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    plugins: State<'_, Arc<Plugins>>,
    space_id: i64,
    project: Option<String>,
    path: String,
) -> Result<(), String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    let place = files::locate_entry(&directory, &path)?;
    files::trash_entry(&directory, &path)?;
    let _ = plugins.breakpoints.moved(&directory, &place, None);
    Ok(())
}

/// Shows a file or a folder in Finder.
#[tauri::command(async)]
pub fn reveal_entry<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    path: String,
) -> Result<(), String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    window
        .opener()
        .reveal_item_in_dir(files::locate_entry(&directory, &path)?)
        .map_err(|error| error.to_string())
}

/// Reads the user's shell profile, which can take a moment.
#[tauri::command(async)]
pub fn list_tools<R: Runtime>(
    window: WebviewWindow<R>,
    terminals: State<'_, Arc<Terminals>>,
) -> Result<Vec<Tool>, String> {
    require_cli(&window)?;
    installed_tools(&terminals, path_probe())
}

fn home() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME").ok_or("the home folder is unknown")?;
    Ok(home.into())
}

/// Past chats of the project with Claude Code and Codex.
#[tauri::command(async)]
pub fn list_chats<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
) -> Result<Chats, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    Ok(chats::list(&home()?, &directory))
}

/// Chats with Claude Code that took place elsewhere on this computer.
#[tauri::command(async)]
pub fn list_other_chats<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
) -> Result<Vec<Chat>, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    chats::list_others(&home()?, &directory)
}

/// Copies those chats into the project. Returns the ones that failed, and why.
#[tauri::command(async)]
pub fn import_chats<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    ids: Vec<String>,
) -> Result<Vec<(String, String)>, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    let home = home()?;
    Ok(ids
        .into_iter()
        .filter_map(|id| {
            let error = chats::import(&home, &directory, &id).err()?;
            Some((id, error))
        })
        .collect())
}

/// Moves a chat with Claude Code to the Trash, where the user can get it back.
#[tauri::command(async)]
pub fn delete_chat<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
    id: String,
) -> Result<(), String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    chats::delete(&home()?, &directory, &id).map(drop)
}

/// `project` names a repository inside a folder space, and `chat` an earlier chat to go on with.
#[tauri::command(async)]
pub fn open_terminal<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    terminals: State<'_, Arc<Terminals>>,
    space_id: i64,
    project: Option<String>,
    tool: Tool,
    chat: Option<String>,
    rows: u16,
    cols: u16,
    on_event: Channel<InvokeResponseBody>,
) -> Result<u32, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    let command = match chat {
        Some(id) => {
            let chat = chats::find(&home()?, &directory, tool, &id)?;
            tool.resume(&chat.id, &chat.folder)?
        }
        None => tool.command(&directory),
    };
    start_terminal(&terminals, command, Size { rows, cols }, on_event)
}

/// Sends output as raw bytes and the end of the session as `{"exit": code}`.
pub(super) fn start_terminal(
    terminals: &Terminals,
    command: CommandBuilder,
    size: Size,
    on_event: Channel<InvokeResponseBody>,
) -> Result<u32, String> {
    terminals.open(command, size, move |event| {
        // Sending fails only when the window is gone.
        let _ = on_event.send(match event {
            TerminalEvent::Output(bytes) => InvokeResponseBody::Raw(bytes),
            TerminalEvent::Exit(code) => InvokeResponseBody::Json(format!("{{\"exit\":{code}}}")),
        });
    })
}

#[tauri::command(async)]
pub fn write_terminal<R: Runtime>(
    window: WebviewWindow<R>,
    terminals: State<'_, Arc<Terminals>>,
    id: u32,
    data: String,
) -> Result<(), String> {
    require_cli(&window)?;
    terminals.write(id, data.as_bytes())
}

#[tauri::command]
pub fn resize_terminal<R: Runtime>(
    window: WebviewWindow<R>,
    terminals: State<'_, Arc<Terminals>>,
    id: u32,
    rows: u16,
    cols: u16,
) -> Result<(), String> {
    require_cli(&window)?;
    terminals.resize(id, Size { rows, cols })
}

/// The window reports what it has drawn, which lets more output through.
#[tauri::command]
pub fn terminal_drawn<R: Runtime>(
    window: WebviewWindow<R>,
    terminals: State<'_, Arc<Terminals>>,
    id: u32,
    bytes: usize,
) -> Result<(), String> {
    require_cli(&window)?;
    terminals.drawn(id, bytes);
    Ok(())
}

#[tauri::command]
pub fn terminal_busy<R: Runtime>(
    window: WebviewWindow<R>,
    terminals: State<'_, Arc<Terminals>>,
    id: u32,
) -> Result<bool, String> {
    require_cli(&window)?;
    Ok(terminals.is_busy(id))
}

/// The id of the chat that the agent in a terminal is in, if that is known.
#[tauri::command(async)]
pub fn terminal_chat<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    terminals: State<'_, Arc<Terminals>>,
    space_id: i64,
    project: Option<String>,
    tool: Tool,
    id: u32,
) -> Result<Option<String>, String> {
    require_cli(&window)?;
    let directory = repository.space(space_id)?.directory(project.as_deref())?;
    let Some(group) = terminals.process_group(id) else {
        return Ok(None);
    };
    Ok(chats::running(&home()?, &directory, tool, group).map(|chat| chat.id))
}

#[tauri::command]
pub fn close_terminal<R: Runtime>(
    window: WebviewWindow<R>,
    terminals: State<'_, Arc<Terminals>>,
    id: u32,
) -> Result<(), String> {
    require_cli(&window)?;
    terminals.close(id);
    Ok(())
}

/// Takes the image as the raw request body. macOS clears the folder by itself.
#[tauri::command(async)]
pub fn paste_image<R: Runtime>(
    window: WebviewWindow<R>,
    request: Request<'_>,
) -> Result<String, String> {
    require_cli(&window)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the image as raw bytes".to_owned());
    };
    let path = save_pasted_image(&std::env::temp_dir().join("carson-cli"), bytes)?;
    Ok(path.to_string_lossy().into_owned())
}
