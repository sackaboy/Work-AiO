pub mod activity;
pub mod adapters;
pub mod bookmarks;
pub mod commands;
pub mod credentials;
pub mod live_sources;
pub mod mcp;
pub mod models;
pub mod notify;
pub mod repository;
pub mod scheduler;
pub mod settings;
pub mod sync;

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use chrono::Utc;
use tauri::{
    App, AppHandle, Emitter, Manager, RunEvent, WindowEvent,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

use crate::{
    live_sources::LiveSources,
    models::EventKind,
    notify::{ClickAction, Notifier, TauriNotifier, click_action},
    repository::Repository,
    scheduler::Scheduler,
    sync::SyncEngine,
};

const DEFAULT_INTERVAL: Duration = Duration::from_secs(300);

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        // Closing the window keeps syncing from the menu bar; Quit really exits.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .setup(|app| {
            start_background_sync(app)?;
            build_tray(app)?;
            handle_notification_clicks(app);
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
            commands::activity::refresh_now
        ])
        .build(tauri::generate_context!())
        .expect("failed to build Work Noti")
        .run(|app, event| match event {
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => show_main_window(app),
            RunEvent::Exit => stop_background_sync(app),
            _ => {}
        });
}

fn start_background_sync(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    let data_dir = app.path().app_data_dir()?;
    std::fs::create_dir_all(&data_dir)?;
    let connection = rusqlite::Connection::open(data_dir.join("work-noti.sqlite"))?;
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
            // A refresh already holding the connections means a sync is running.
            if let Ok(mut sources) = job_live.try_lock() {
                if let Err(error) = job_engine.run(&mut *sources, Utc::now()) {
                    eprintln!("background sync failed: {error}");
                }
            }
        },
    ));

    app.manage(repository);
    app.manage(notifier);
    app.manage(engine);
    app.manage(live);
    app.manage(scheduler);
    Ok(())
}

fn build_tray(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    let open = MenuItem::with_id(app, "open", "Open Work Noti", true, None::<&str>)?;
    let refresh = MenuItem::with_id(app, "refresh", "Refresh now", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &refresh, &quit])?;

    let mut tray = TrayIconBuilder::new()
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main_window(app),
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
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Stops the scheduler and closes the MCP connections so no `mcp-remote` child
/// outlives the app. An in-flight sync gets a couple of seconds to release them.
fn stop_background_sync(app: &AppHandle) {
    app.state::<Arc<Scheduler>>().request_stop();
    let live = app.state::<Arc<Mutex<LiveSources>>>();
    for _ in 0..40 {
        if let Ok(mut sources) = live.try_lock() {
            sources.shutdown();
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}
