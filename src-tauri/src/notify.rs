use tauri::{AppHandle, Runtime};
use tauri_plugin_notification::{NotificationExt, PermissionState};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Notification {
    pub title: String,
    pub body: String,
    pub url: String,
}

/// Delivers a notification to the user. Errors are final: the caller records
/// them and does not retry, so a denied permission cannot cause a retry storm.
pub trait Notifier: Send + Sync {
    fn notify(&self, notification: &Notification) -> Result<(), String>;
}

pub struct TauriNotifier<R: Runtime> {
    app: AppHandle<R>,
}

impl<R: Runtime> TauriNotifier<R> {
    pub fn new(app: AppHandle<R>) -> Self {
        Self { app }
    }
}

impl<R: Runtime> Notifier for TauriNotifier<R> {
    fn notify(&self, notification: &Notification) -> Result<(), String> {
        let notifications = self.app.notification();
        let mut state = notifications
            .permission_state()
            .map_err(|error| error.to_string())?;
        if state != PermissionState::Granted {
            state = notifications
                .request_permission()
                .map_err(|error| error.to_string())?;
        }
        if state != PermissionState::Granted {
            return Err("notification permission denied".to_owned());
        }
        notifications
            .builder()
            .title(&notification.title)
            .body(&notification.body)
            .show()
            .map_err(|error| error.to_string())
    }
}
