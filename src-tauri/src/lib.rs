pub mod activity;
pub mod adapters;
pub mod bookmarks;
pub mod chats;
pub mod code_search;
pub mod commands;
pub mod credentials;
pub mod curl;
pub mod database;
pub mod endpoints;
pub mod files;
pub mod formatter;
pub mod git_blame;
pub mod git_branches;
pub mod git_changes;
pub mod git_history;
pub mod git_host;
pub mod git_worktree;
pub mod live_sources;
pub mod mcp;
pub mod models;
pub mod notes;
pub mod notify;
pub mod plugins;
pub mod repository;
pub mod scheduler;
pub mod settings;
pub mod spaces;
pub mod sync;
pub mod terminal;
pub mod tools;

use std::{
    os::unix::fs::PermissionsExt,
    sync::{Arc, Mutex},
    time::Duration,
};

use chrono::Utc;
use tauri::{
    App, AppHandle, Emitter, Manager, RunEvent, TitleBarStyle, WebviewUrl, WebviewWindowBuilder,
    WindowEvent,
    menu::{Menu, MenuItem, PredefinedMenuItem, WINDOW_SUBMENU_ID},
    tray::TrayIconBuilder,
    webview::PageLoadEvent,
};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

use crate::{
    commands::{cli::CLI_WINDOW, notes::NOTES_WINDOW},
    curl::send::Requests,
    database::Databases,
    formatter::Formatter,
    live_sources::LiveSources,
    models::EventKind,
    notes::index::Index,
    notify::{ClickAction, Notifier, TauriNotifier, click_action},
    plugins::{Plugins, page},
    repository::Repository,
    scheduler::Scheduler,
    sync::SyncEngine,
    terminal::Terminals,
};

const DEFAULT_INTERVAL: Duration = Duration::from_secs(300);

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(
            tauri::plugin::Builder::<_, ()>::new("own-pages")
                .on_navigation(|webview, url| {
                    // Also the frames in a page come by here. Only Carson CLI has some.
                    let is_plugin = url.scheme() == page::SCHEME && webview.label() == CLI_WINDOW;
                    is_plugin || is_own_page(url)
                })
                .build(),
        )
        .register_uri_scheme_protocol(page::SCHEME, |context, request| {
            let app = context.app_handle();
            let ready = app
                .try_state::<Arc<Repository>>()
                .zip(app.try_state::<Arc<Plugins>>());
            match ready {
                Some((repository, plugins)) if context.webview_label() == CLI_WINDOW => {
                    plugins.page(&repository, request.uri().path())
                }
                _ => page::missing(),
            }
        })
        // Closing the window keeps syncing from the menu bar; Quit really exits.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .setup(|app| {
            start_background_sync(app)?;
            app.manage(Arc::new(Terminals::default()));
            app.manage(Arc::new(Formatter::new(
                app.path().app_cache_dir()?.join("intellij"),
            )));
            app.manage(Arc::new(Index::default()));
            app.manage(Arc::new(Requests::default()));
            build_tray(app)?;
            handle_notification_clicks(app);
            show_cli_window(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::config::save_connection,
            commands::config::test_connection,
            commands::settings::get_settings,
            commands::settings::save_settings,
            commands::system::get_run_at_login,
            commands::system::set_run_at_login,
            commands::system::send_test_notification,
            commands::system::open_notification_settings,
            commands::settings::get_web_urls,
            commands::settings::set_web_url,
            commands::settings::get_open_target,
            commands::settings::set_open_target,
            commands::tickets::list_assigned_tickets,
            commands::tickets::list_created_tickets,
            commands::tickets::run_jql,
            commands::tickets::get_issue_detail,
            commands::bookmarks::list_bookmarks,
            commands::bookmarks::create_folder,
            commands::bookmarks::rename_folder,
            commands::bookmarks::move_folder,
            commands::bookmarks::delete_folder,
            commands::bookmarks::save_bookmark,
            commands::bookmarks::move_bookmark,
            commands::bookmarks::delete_bookmark,
            commands::bookmarks::open_bookmark,
            commands::bookmarks::open_external_url,
            commands::activity::get_status,
            commands::activity::list_activity,
            commands::activity::mark_activity_read,
            commands::activity::refresh_now,
            commands::cli::open_cli,
            commands::cli::list_spaces,
            commands::cli::add_space,
            commands::cli::rename_space,
            commands::cli::remove_space,
            commands::cli::pin_project,
            commands::cli::reorder_pins,
            commands::cli::list_changes,
            commands::cli::read_diff,
            commands::cli::read_versions,
            commands::cli::list_commits,
            commands::cli::read_commit,
            commands::cli::read_commit_diff,
            commands::cli::read_commit_versions,
            commands::cli::read_blame,
            commands::cli::list_directory,
            commands::cli::list_branches,
            commands::cli::run_git,
            commands::cli::list_pulls,
            commands::cli::open_pull,
            commands::cli::search_text,
            commands::cli::search_symbols,
            commands::cli::list_names,
            commands::cli::list_paths,
            commands::cli::find_symbol,
            commands::cli::read_file,
            commands::cli::find_files,
            commands::cli::read_image,
            commands::cli::write_file,
            commands::cli::format_code,
            commands::cli::copy_entry,
            commands::cli::create_entry,
            commands::cli::rename_entry,
            commands::cli::delete_entry,
            commands::cli::reveal_entry,
            commands::cli::list_tools,
            commands::cli::list_chats,
            commands::cli::list_other_chats,
            commands::cli::import_chats,
            commands::cli::delete_chat,
            commands::cli::open_terminal,
            commands::cli::write_terminal,
            commands::cli::resize_terminal,
            commands::cli::terminal_drawn,
            commands::cli::terminal_busy,
            commands::cli::terminal_chat,
            commands::cli::close_terminal,
            commands::cli::paste_image,
            commands::database::list_drivers,
            commands::database::install_driver,
            commands::database::remove_driver,
            commands::database::list_databases,
            commands::database::save_database_group,
            commands::database::remove_database_group,
            commands::database::reorder_database_groups,
            commands::database::save_database_connection,
            commands::database::remove_database_connection,
            commands::database::reorder_database_connections,
            commands::database::test_database_connection,
            commands::database::disconnect_database,
            commands::database::list_database_schemas,
            commands::database::list_database_tables,
            commands::database::read_database_table,
            commands::database::list_database_names,
            commands::database::preview_database_read,
            commands::database::read_database_rows,
            commands::database::read_database_ddl,
            commands::database::read_database_details,
            commands::database::run_database_query,
            commands::database::preview_database_changes,
            commands::database::submit_database_changes,
            commands::database::stop_database_query,
            commands::database::save_csv,
            commands::notes::open_notes,
            commands::notes::list_vaults,
            commands::notes::create_vault,
            commands::notes::open_vault,
            commands::notes::remove_vault,
            commands::notes::find_obsidian_vaults,
            commands::notes::import_obsidian_vaults,
            commands::notes::read_vault,
            commands::notes::read_note,
            commands::notes::write_note,
            commands::notes::create_note,
            commands::notes::create_note_folder,
            commands::notes::move_note_entry,
            commands::notes::delete_note_entry,
            commands::notes::reveal_note_entry,
            commands::notes::read_note_attachment,
            commands::notes::search_notes,
            commands::notes::list_backlinks,
            commands::notes::read_note_habits,
            commands::notes::get_ai_access,
            commands::notes::set_ai_access,
            commands::curl::list_run_points,
            commands::curl::prepare_request,
            commands::curl::find_request_code,
            commands::curl::send_request,
            commands::curl::stop_request,
            commands::curl::list_curl_samples,
            commands::curl::save_curl_samples,
            commands::curl::list_curl,
            commands::curl::save_curl_request,
            commands::curl::import_curl,
            commands::curl::save_curl_export,
            commands::curl::delete_curl_request,
            commands::curl::save_curl_folder,
            commands::curl::delete_curl_folder,
            commands::curl::list_curl_history,
            commands::curl::read_curl_history,
            commands::curl::delete_curl_history,
            commands::plugins::list_plugins,
            commands::plugins::set_plugin_enabled,
            commands::plugins::prepare_plugin,
            commands::plugins::install_plugin,
            commands::plugins::remove_plugin,
            commands::plugins::open_plugin_command,
            commands::plugins::run_plugin_check,
            commands::plugins::read_plugin_icons,
            commands::plugins::read_plugin_new_icons,
            commands::plugins::open_plugin_panel,
            commands::plugins::run_plugin_task,
            commands::plugins::ask_plugin_service,
            commands::plugins::read_breakpoints,
            commands::plugins::set_breakpoints,
            commands::plugins::get_plugin_data,
            commands::plugins::set_plugin_data
        ])
        .build(tauri::generate_context!())
        .expect("failed to build Work-AiO")
        .run(|app, event| match event {
            #[cfg(target_os = "macos")]
            RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => open_cli_window(app),
            RunEvent::Exit => {
                app.state::<Arc<Terminals>>().close_all();
                app.state::<Arc<Requests>>().stop_all();
                app.state::<Arc<Plugins>>().stop_all();
                stop_background_sync(app);
            }
            _ => {}
        });
}

/// Whether a window may show this in place of its page. A link from a note or a ticket
/// may not, as nothing would lead back; the menu of the web view offers to open it.
pub fn is_own_page(url: &tauri::Url) -> bool {
    let is_app = match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        // While developing, the pages come from `devUrl`. Other ports are other programs.
        "http" => {
            tauri::is_dev() && url.host_str() == Some("localhost") && url.port() == Some(1420)
        }
        _ => false,
    };
    let pages = ["", "/", "/index.html", "/cli.html", "/notes.html"];
    url.scheme() == "about" || (is_app && pages.contains(&url.path()))
}

fn start_background_sync(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    let data_dir = app.path().app_data_dir()?;
    std::fs::create_dir_all(&data_dir)?;
    let database = data_dir.join("work-noti.sqlite");
    let connection = rusqlite::Connection::open(&database)?;
    // It holds the connection tokens: no other account on this Mac may read it.
    std::fs::set_permissions(&database, std::fs::Permissions::from_mode(0o600))?;
    let repository = Arc::new(Repository::new(connection)?);

    let notifier: Arc<dyn Notifier> = Arc::new(TauriNotifier::new(app.handle().clone()));
    let engine = Arc::new(SyncEngine::new(repository.clone(), notifier.clone()));
    let live = Arc::new(Mutex::new(LiveSources::new(repository.clone())));

    let interval_source = repository.clone();
    let (job_engine, job_live) = (engine.clone(), live.clone());
    let scheduler = Arc::new(Scheduler::spawn(
        move || {
            interval_source
                .get_settings_at(Utc::now())
                .map(|settings| Duration::from_secs(u64::from(settings.poll_interval_seconds)))
                .unwrap_or(DEFAULT_INTERVAL)
        },
        move || {
            if job_engine.is_running() {
                return;
            }
            // A list or a ticket may be on its way over the same connection.
            if let Ok(mut sources) = job_live.lock() {
                if let Err(error) = job_engine.run(&mut *sources, Utc::now()) {
                    eprintln!("background sync failed: {error}");
                }
            }
        },
    ));

    app.manage(repository);
    app.manage(Arc::new(Plugins::new(&data_dir)));
    app.manage(Arc::new(Databases::new(data_dir)));
    app.manage(notifier);
    app.manage(engine);
    app.manage(live);
    app.manage(scheduler);
    Ok(())
}

fn build_tray(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    // `&&` shows as one `&`; a single one would mark a mnemonic.
    let open = MenuItem::with_id(app, "open", "Open Jira && Wiki", true, Some("Cmd+Shift+J"))?;
    let cli = MenuItem::with_id(app, "cli", "Open Carson CLI", true, None::<&str>)?;
    let notes = MenuItem::with_id(app, "notes", "Open Carson Notes", true, Some("Cmd+Shift+N"))?;
    let refresh = MenuItem::with_id(app, "refresh", "Refresh now", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &cli, &notes, &refresh, &quit])?;

    // The shortcuts work from the app menu; the tray menu below handles the clicks.
    let window_menu = app.menu().and_then(|menu| menu.get(WINDOW_SUBMENU_ID));
    if let Some(window_menu) = window_menu.as_ref().and_then(|item| item.as_submenu()) {
        window_menu.append_items(&[&PredefinedMenuItem::separator(app)?, &open, &notes])?;
    }

    let mut tray = TrayIconBuilder::new()
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main_window(app),
            "cli" => open_cli_window(app),
            "notes" => {
                if let Err(error) = show_notes_window(app) {
                    eprintln!("could not open Carson Notes: {error}");
                }
            }
            "refresh" => app.state::<Arc<Scheduler>>().trigger(),
            "quit" => app.exit(0),
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// A click on a system notification opens the ticket (or Activity) in the app,
/// or the link in the browser, depending on the user's "open in" setting.
fn handle_notification_clicks(app: &App) {
    let handle = app.handle().clone();
    let _ = app.notification().on_action(move |performed| {
        if performed.action_id() != "tap" {
            return;
        }
        let Some(notification) = performed.notification() else {
            return;
        };
        let extra = |key: &str| {
            notification
                .extra()
                .get(key)
                .and_then(|value| value.as_str())
                .unwrap_or_default()
                .to_owned()
        };
        let target = handle
            .state::<Arc<Repository>>()
            .open_target()
            .unwrap_or_default();
        let action = click_action(
            target,
            EventKind::parse(&extra("kind")),
            &extra("source_id"),
            &extra("url"),
        );
        match action {
            ClickAction::OpenBrowser(url) => {
                let _ = handle.opener().open_url(url, None::<&str>);
            }
            ClickAction::ShowTicket(key) => {
                show_main_window(&handle);
                let _ = handle.emit("open-ticket", key);
            }
            ClickAction::ShowActivity => {
                show_main_window(&handle);
                let _ = handle.emit("open-activity", ());
            }
        }
    });
}

fn show_main_window(app: &AppHandle) {
    show_window(app, "main");
}

fn open_cli_window(app: &AppHandle) {
    if let Err(error) = show_cli_window(app) {
        eprintln!("could not open Carson CLI: {error}");
    }
}

/// Returns `false` when there is no such window yet.
fn show_window(app: &AppHandle, label: &str) -> bool {
    let Some(window) = app.get_webview_window(label) else {
        return false;
    };
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
    true
}

/// Shows Carson CLI. Closing its window only hides it, so terminals keep running.
pub(crate) fn show_cli_window(app: &AppHandle) -> tauri::Result<()> {
    if show_window(app, CLI_WINDOW) {
        return Ok(());
    }
    WebviewWindowBuilder::new(app, CLI_WINDOW, WebviewUrl::App("cli.html".into()))
        .title("Carson CLI")
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .inner_size(1280.0, 820.0)
        .min_inner_size(720.0, 420.0)
        .initialization_script_for_all_frames(page::FRAME_SCRIPT)
        // A reload forgets the terminals on screen; do not leave them running unseen.
        .on_page_load(|window, page| {
            if page.event() == PageLoadEvent::Started {
                window.state::<Arc<Terminals>>().close_all();
            }
        })
        .build()?;
    Ok(())
}

pub(crate) fn show_notes_window(app: &AppHandle) -> tauri::Result<()> {
    if show_window(app, NOTES_WINDOW) {
        return Ok(());
    }
    WebviewWindowBuilder::new(app, NOTES_WINDOW, WebviewUrl::App("notes.html".into()))
        .title("Carson Notes")
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .inner_size(1200.0, 800.0)
        .min_inner_size(720.0, 420.0)
        .build()?;
    Ok(())
}

/// Stops the scheduler and closes the MCP connections so no `mcp-remote` child
/// outlives the app. An in-flight sync gets a couple of seconds to release them.
fn stop_background_sync(app: &AppHandle) {
    app.state::<Arc<Scheduler>>().request_stop();
    let live = app.state::<Arc<Mutex<LiveSources>>>();
    for _ in 0..40 {
        if let Ok(mut sources) = live.try_lock() {
            sources.shutdown();
            // Kept to the end: a sync that waits for them must not open them again.
            std::mem::forget(sources);
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}
