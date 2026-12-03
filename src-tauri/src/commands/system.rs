use std::sync::Arc;

use tauri::AppHandle;
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_opener::OpenerExt;

use crate::notify::{Notification, Notifier};

/// macOS Notifications pane in System Settings.
const NOTIFICATION_SETTINGS_URL: &str =
    "x-apple.systempreferences:com.apple.Notifications-Settings.extension";

#[tauri::command]
pub fn get_run_at_login(app: AppHandle) -> Result<bool, String> {
    app.autolaunch()
        .is_enabled()
        .map_err(|error| error.to_string())
}

/// Off by default; only the user's explicit choice enables it.
#[tauri::command]
pub fn set_run_at_login(app: AppHandle, enabled: bool) -> Result<(), String> {
    let launcher = app.autolaunch();
    let result = if enabled {
        launcher.enable()
    } else {
        launcher.disable()
    };
    result.map_err(|error| error.to_string())
}

/// Lets the user check that macOS actually shows this app's notifications.
#[tauri::command]
pub fn send_test_notification(notifier: tauri::State<'_, Arc<dyn Notifier>>) -> Result<(), String> {
    notifier.notify(&Notification {
        title: "Work Noti".to_owned(),
        body: "Notifications are working.".to_owned(),
        url: String::new(),
        kind: None,
        source_id: String::new(),
    })
}

#[tauri::command]
pub fn open_notification_settings(app: AppHandle) -> Result<(), String> {
    app.opener()
        .open_url(NOTIFICATION_SETTINGS_URL, None::<&str>)
        .map_err(|error| error.to_string())
}
