pub mod adapters;
pub mod commands;
pub mod credentials;
pub mod mcp;
pub mod models;
pub mod repository;
pub mod sync;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            commands::config::save_connection,
            commands::config::test_connection
        ])
        .run(tauri::generate_context!())
        .expect("failed to run Work Noti");
}
