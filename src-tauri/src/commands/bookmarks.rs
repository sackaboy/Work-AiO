use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::{
    bookmarks::{BookmarkAction, is_http_url, resolve_action},
    credentials::ConnectionKind,
    models::{Bookmark, BookmarkKind, Folder},
    repository::{BookmarkDraft, Repository},
};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct BookmarkTree {
    pub folders: Vec<Folder>,
    pub bookmarks: Vec<Bookmark>,
}

/// `id` present means edit, absent means create.
#[derive(Clone, Debug, Deserialize)]
pub struct BookmarkInput {
    pub id: Option<i64>,
    pub folder_id: Option<i64>,
    pub kind: BookmarkKind,
    pub title: String,
    pub target: String,
}

type Repo<'a> = State<'a, Arc<Repository>>;

#[tauri::command]
pub fn list_bookmarks(repository: Repo<'_>) -> Result<BookmarkTree, String> {
    Ok(BookmarkTree {
        folders: repository.list_folders()?,
        bookmarks: repository.list_bookmarks()?,
    })
}

#[tauri::command]
pub fn create_folder(
    repository: Repo<'_>,
    name: String,
    parent_id: Option<i64>,
) -> Result<i64, String> {
    repository.create_folder(&name, parent_id)
}

#[tauri::command]
pub fn rename_folder(repository: Repo<'_>, id: i64, name: String) -> Result<(), String> {
    repository.rename_folder(id, &name)
}

#[tauri::command]
pub fn move_folder(repository: Repo<'_>, id: i64, parent_id: Option<i64>) -> Result<(), String> {
    repository.move_folder(id, parent_id)
}

#[tauri::command]
pub fn delete_folder(repository: Repo<'_>, id: i64) -> Result<(), String> {
    repository.delete_folder(id)
}

#[tauri::command]
pub fn save_bookmark(repository: Repo<'_>, input: BookmarkInput) -> Result<i64, String> {
    let draft = BookmarkDraft {
        folder_id: input.folder_id,
        kind: input.kind,
        title: input.title,
        target: input.target,
    };
    match input.id {
        Some(id) => repository.update_bookmark(id, draft).map(|()| id),
        None => repository.save_bookmark(draft),
    }
}

#[tauri::command]
pub fn move_bookmark(repository: Repo<'_>, id: i64, folder_id: Option<i64>) -> Result<(), String> {
    repository.move_bookmark(id, folder_id)
}

#[tauri::command]
pub fn delete_bookmark(repository: Repo<'_>, id: i64) -> Result<(), String> {
    repository.delete_bookmark(id)
}

#[tauri::command]
pub fn open_bookmark(repository: Repo<'_>, id: i64) -> Result<BookmarkAction, String> {
    let bookmark = repository
        .get_bookmark(id)?
        .ok_or_else(|| "bookmark not found".to_owned())?;
    let jira_web_url = repository.web_url(ConnectionKind::Jira)?;
    Ok(resolve_action(&bookmark, jira_web_url.as_deref()))
}

/// Opens an http(s) URL in the default browser. Anything else is refused so a
/// stored bookmark can never launch a file or custom-scheme handler.
#[tauri::command]
pub fn open_external_url(app: AppHandle, url: String) -> Result<(), String> {
    if !is_http_url(&url) {
        return Err("only http(s) links can be opened".to_owned());
    }
    app.opener()
        .open_url(url.trim(), None::<&str>)
        .map_err(|error| error.to_string())
}
