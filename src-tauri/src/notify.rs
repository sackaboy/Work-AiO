use tauri::{AppHandle, Runtime};
use tauri_plugin_notification::{NotificationExt, PermissionState};

use crate::{bookmarks::is_http_url, models::EventKind, settings::OpenTarget};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Notification {
    pub title: String,
    pub body: String,
    pub url: String,
    /// `None` for notifications that are not about one event (e.g. the test one).
    pub kind: Option<EventKind>,
    /// Ticket key or wiki page id; empty when the notification covers several events.
    pub source_id: String,
}

/// What a click on a notification does.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ClickAction {
    OpenBrowser(String),
    ShowTicket(String),
    /// Wiki pages have no in-app reader, so the app opens on Activity instead.
    ShowActivity,
}

/// Decides what a click does. The browser is used only when the user chose it
/// and the notification has a link; everything else opens the app.
pub fn click_action(
    target: OpenTarget,
    kind: Option<EventKind>,
    source_id: &str,
    url: &str,
) -> ClickAction {
    if target == OpenTarget::Browser && is_http_url(url) {
        return ClickAction::OpenBrowser(url.trim().to_owned());
    }
    match kind {
        Some(kind) if kind != EventKind::ConfluenceMention && !source_id.is_empty() => {
            ClickAction::ShowTicket(source_id.to_owned())
        }
        _ => ClickAction::ShowActivity,
    }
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
        let mut builder = notifications
            .builder()
            .title(&notification.title)
            .body(&notification.body)
            .extra("url", &notification.url)
            .extra("source_id", &notification.source_id);
        if let Some(kind) = &notification.kind {
            builder = builder.extra("kind", kind.as_str());
        }
        builder.show().map_err(|error| error.to_string())
    }
}
