pub mod adapters;
pub mod bookmarks;
pub mod commands;
pub mod credentials;
pub mod mcp;
pub mod models;
pub mod repository;
pub mod settings;
pub mod sync;

use std::sync::Arc;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let connection = rusqlite::Connection::open(data_dir.join("work-noti.sqlite"))?;
            app.manage(Arc::new(repository::Repository::new(connection)?));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::config::save_connection,
            commands::config::test_connection,
            commands::settings::get_settings,
            commands::settings::save_settings,
            commands::bookmarks::list_bookmarks,
            commands::bookmarks::create_folder,
            commands::bookmarks::rename_folder,
            commands::bookmarks::move_folder,
            commands::bookmarks::delete_folder,
            commands::bookmarks::save_bookmark,
            commands::bookmarks::move_bookmark,
            commands::bookmarks::delete_bookmark,
            commands::bookmarks::open_bookmark,
            commands::bookmarks::open_external_url
        ])
        .run(tauri::generate_context!())
        .expect("failed to run Work Noti");
}
