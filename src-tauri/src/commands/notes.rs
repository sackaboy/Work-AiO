use std::{path::PathBuf, sync::Arc};

use serde::Serialize;
use tauri::{AppHandle, Runtime, State, WebviewWindow, ipc::Response};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use super::cli::Repo;
use crate::{
    files::FileContent,
    notes::{
        self, Vault,
        agents::{Report, Setup},
        index::{Backlink, Found, Index, Moved},
        obsidian::{self, FoundVault},
        vault::{self, Entry},
    },
    show_notes_window,
    terminal::Terminals,
    tools::{installed_tools, path_probe, search_path},
};

pub const NOTES_WINDOW: &str = "notes";
const MAX_HITS: usize = 200;

type Notes<'a> = State<'a, Arc<Index>>;

fn require_notes<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
    if window.label() == NOTES_WINDOW {
        Ok(())
    } else {
        Err("notes are only available in the Carson Notes window".to_owned())
    }
}

fn home() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME").ok_or("the home folder is unknown")?;
    Ok(home.into())
}

#[tauri::command]
pub fn open_notes(app: AppHandle) -> Result<(), String> {
    show_notes_window(&app).map_err(|error| error.to_string())
}

// ---------- vaults ----------

#[tauri::command(async)]
pub fn list_vaults<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
) -> Result<Vec<Vault>, String> {
    require_notes(&window)?;
    repository.list_vaults()
}

/// Lets the user choose a folder here, so the page never names a path itself.
fn choose_folder<R: Runtime>(
    window: &WebviewWindow<R>,
    title: &str,
) -> Result<Option<PathBuf>, String> {
    let chosen = window
        .dialog()
        .file()
        .set_title(title)
        .set_parent(window)
        .blocking_pick_folder();
    chosen
        .map(|folder| folder.into_path().map_err(|error| error.to_string()))
        .transpose()
}

/// `elsewhere` asks for the folder to put it in. Returns nothing when the user cancels.
#[tauri::command(async)]
pub fn create_vault<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    name: String,
    elsewhere: bool,
) -> Result<Option<Vault>, String> {
    require_notes(&window)?;
    vault::valid_name(&name)?;
    let place = if elsewhere {
        match choose_folder(&window, "Where to put the vault")? {
            Some(place) => place,
            None => return Ok(None),
        }
    } else {
        notes::default_place(&home()?)
    };
    repository
        .add_vault(&notes::create_folder(&place, &name)?)
        .map(Some)
}

/// Uses a folder as it is, such as a vault of Obsidian.
#[tauri::command(async)]
pub fn open_vault<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
) -> Result<Option<Vault>, String> {
    require_notes(&window)?;
    match choose_folder(&window, "Open folder as vault")? {
        Some(folder) => repository.add_vault(&folder).map(Some),
        None => Ok(None),
    }
}

#[tauri::command(async)]
pub fn remove_vault<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    id: i64,
) -> Result<(), String> {
    require_notes(&window)?;
    repository.remove_vault(id)
}

#[tauri::command(async)]
pub fn find_obsidian_vaults<R: Runtime>(
    window: WebviewWindow<R>,
) -> Result<Vec<FoundVault>, String> {
    require_notes(&window)?;
    obsidian::find_vaults(&home()?)
}

/// What came of one vault that was to be imported.
#[derive(Serialize)]
pub struct Imported {
    id: String,
    name: String,
    vault: Option<Vault>,
    skipped: Vec<String>,
    error: Option<String>,
}

/// The page only names ids; where the vaults are is looked up again.
#[tauri::command(async)]
pub fn import_obsidian_vaults<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    ids: Vec<String>,
) -> Result<Vec<Imported>, String> {
    require_notes(&window)?;
    let home = home()?;
    let place = notes::default_place(&home);
    let found = obsidian::find_vaults(&home)?;
    let chosen = found.into_iter().filter(|vault| ids.contains(&vault.id));
    let import = |found: FoundVault| {
        let copied = obsidian::import(&found.path, &place).and_then(|copied| {
            let vault = repository.add_vault(&copied.path)?;
            Ok((vault, copied.skipped))
        });
        match copied {
            Ok((vault, skipped)) => Imported {
                id: found.id,
                name: found.name,
                vault: Some(vault),
                skipped,
                error: None,
            },
            Err(error) => Imported {
                id: found.id,
                name: found.name,
                vault: None,
                skipped: Vec::new(),
                error: Some(error),
            },
        }
    };
    Ok(chosen.map(import).collect())
}

// ---------- notes ----------

#[derive(Serialize)]
pub struct NoteInfo {
    path: String,
    tags: Vec<String>,
    aliases: Vec<String>,
    /// Files it links to, each once.
    links: Vec<String>,
}

#[derive(Serialize)]
pub struct Overview {
    version: String,
    entries: Vec<Entry>,
    notes: Vec<NoteInfo>,
}

/// Everything but the texts. Nothing when it is still what `known` stands for.
#[tauri::command(async)]
pub fn read_vault<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    index: Notes<'_>,
    id: i64,
    known: Option<String>,
) -> Result<Option<Overview>, String> {
    require_notes(&window)?;
    let snapshot = index.read(&repository.vault(id)?.path)?;
    if known.as_deref() == Some(snapshot.version.as_str()) {
        return Ok(None);
    }
    let notes = snapshot.notes.iter().map(|(path, note)| {
        let mut links: Vec<String> = note
            .links
            .iter()
            .filter_map(|link| snapshot.places.resolve(path, &link.target, link.wiki))
            .filter(|target| *target != path)
            .map(str::to_owned)
            .collect();
        links.sort_unstable();
        links.dedup();
        NoteInfo {
            path: path.clone(),
            tags: note.tags.iter().cloned().collect(),
            aliases: note.aliases.clone(),
            links,
        }
    });
    Ok(Some(Overview {
        notes: notes.collect(),
        version: snapshot.version,
        entries: snapshot.entries,
    }))
}

#[tauri::command(async)]
pub fn read_note<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    id: i64,
    path: String,
) -> Result<FileContent, String> {
    require_notes(&window)?;
    vault::read_note(&repository.vault(id)?.path, &path)
}

/// `version` is the one that was read; without it a newer note is overwritten.
#[tauri::command(async)]
pub fn write_note<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    id: i64,
    path: String,
    text: String,
    version: Option<String>,
) -> Result<Option<String>, String> {
    require_notes(&window)?;
    vault::write_note(
        &repository.vault(id)?.path,
        &path,
        &text,
        version.as_deref(),
    )
}

#[tauri::command(async)]
pub fn create_note<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    id: i64,
    path: String,
    text: String,
) -> Result<(), String> {
    require_notes(&window)?;
    vault::create_note(&repository.vault(id)?.path, &path, &text).map(drop)
}

#[tauri::command(async)]
pub fn create_note_folder<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    id: i64,
    path: String,
) -> Result<(), String> {
    require_notes(&window)?;
    vault::create_folder(&repository.vault(id)?.path, &path)
}

/// Moves or renames, and changes the links that lead there.
#[tauri::command(async)]
pub fn move_note_entry<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    index: Notes<'_>,
    id: i64,
    from: String,
    to: String,
) -> Result<Moved, String> {
    require_notes(&window)?;
    index.move_entry(&repository.vault(id)?.path, &from, &to)
}

/// Moves it to the Trash, where the user can get it back.
#[tauri::command(async)]
pub fn delete_note_entry<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    id: i64,
    path: String,
) -> Result<(), String> {
    require_notes(&window)?;
    vault::trash(&repository.vault(id)?.path, &path).map(drop)
}

/// Shows a file or a folder in Finder.
#[tauri::command(async)]
pub fn reveal_note_entry<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    id: i64,
    path: String,
) -> Result<(), String> {
    require_notes(&window)?;
    let place = vault::locate_entry(&repository.vault(id)?.path, &path)?;
    window
        .opener()
        .reveal_item_in_dir(place)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn read_note_attachment<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    id: i64,
    path: String,
) -> Result<Response, String> {
    require_notes(&window)?;
    vault::read_attachment(&repository.vault(id)?.path, &path).map(Response::new)
}

#[tauri::command(async)]
pub fn search_notes<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    index: Notes<'_>,
    id: i64,
    query: String,
) -> Result<Found, String> {
    require_notes(&window)?;
    let snapshot = index.read(&repository.vault(id)?.path)?;
    Ok(snapshot.search(&query, MAX_HITS))
}

#[tauri::command(async)]
pub fn list_backlinks<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    index: Notes<'_>,
    id: i64,
    path: String,
) -> Result<Vec<Backlink>, String> {
    require_notes(&window)?;
    let snapshot = index.read(&repository.vault(id)?.path)?;
    Ok(snapshot.backlinks(&path))
}

/// Where daily notes and templates are.
#[derive(Serialize)]
pub struct Habits {
    daily_folder: String,
    /// Written as in Obsidian, such as `YYYY-MM-DD`.
    daily_format: String,
    daily_template: Option<String>,
    template_folder: String,
    /// How `{{date}}` and `{{time}}` are written, when the vault says so.
    date_format: Option<String>,
    time_format: Option<String>,
}

/// What Obsidian was set to in this vault, or else the defaults of Work-AiO.
#[tauri::command(async)]
pub fn read_note_habits<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    id: i64,
) -> Result<Habits, String> {
    require_notes(&window)?;
    let root = repository.vault(id)?.path;
    let daily = vault::read_obsidian_setting(&root, "daily-notes.json");
    let templates = vault::read_obsidian_setting(&root, "templates.json");
    let text = |settings: &Option<serde_json::Value>, key: &str| {
        let value = settings.as_ref()?.get(key)?.as_str()?.trim_matches('/');
        Some(value.to_owned())
    };
    let filled = |value: Option<String>| value.filter(|value| !value.is_empty());
    Ok(Habits {
        // In Obsidian no folder means the vault itself.
        daily_folder: match daily {
            Some(_) => text(&daily, "folder").unwrap_or_default(),
            None => "Daily".to_owned(),
        },
        daily_format: filled(text(&daily, "format")).unwrap_or_else(|| "YYYY-MM-DD".to_owned()),
        daily_template: filled(text(&daily, "template")),
        template_folder: filled(text(&templates, "folder"))
            .unwrap_or_else(|| "Templates".to_owned()),
        date_format: filled(text(&templates, "dateFormat")),
        time_format: filled(text(&templates, "timeFormat")),
    })
}

// ---------- AI access ----------

#[derive(Serialize)]
pub struct Access {
    enabled: bool,
    reports: Vec<Report>,
}

#[tauri::command(async)]
pub fn get_ai_access<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
) -> Result<bool, String> {
    require_notes(&window)?;
    repository.notes_access()
}

/// Registers the MCP server and the skill with Claude Code and Codex, or takes both away.
#[tauri::command(async)]
pub fn set_ai_access<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    terminals: State<'_, Arc<Terminals>>,
    enabled: bool,
) -> Result<Access, String> {
    require_notes(&window)?;
    // First, so that it is off even when the rest fails.
    if !enabled {
        repository.set_notes_access(false)?;
    }
    // Reads the PATH of the user's terminals, where the agents are installed.
    installed_tools(&terminals, path_probe())?;
    let setup = Setup {
        home: home()?,
        search_path: search_path(),
        program: std::env::current_exe().map_err(|error| error.to_string())?,
    };
    if !enabled {
        return Ok(Access {
            enabled,
            reports: setup.disconnect(),
        });
    }
    let reports = setup.connect();
    if reports.is_empty() {
        return Err("neither Claude Code nor Codex was found on this Mac".to_owned());
    }
    let enabled = reports.iter().any(|report| report.error.is_none());
    if enabled {
        repository.set_notes_access(true)?;
    }
    Ok(Access { enabled, reports })
}
