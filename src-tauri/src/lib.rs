pub mod adapters;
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
            commands::settings::save_settings
        ])
        .run(tauri::generate_context!())
        .expect("failed to run Work Noti");
}
