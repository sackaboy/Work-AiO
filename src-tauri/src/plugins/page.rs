//! The pages of plugins, at `plugin://localhost/<token>/<file>`. They are only shown in a frame of
//! Carson CLI that has no access to the window around it or to the commands of the app; what they
//! may ask for goes through messages (src/cli/plugins/panel.ts). They can load and send nothing
//! over the network. One gap is left: with `<link rel="preconnect">` WebKit connects to a server
//! without asking the policy. That sends no content, but the page chooses the name of the server.

use std::{fs, sync::PoisonError};

use tauri::http::{HeaderValue, Response, StatusCode};
use uuid::Uuid;

use super::{Plugins, manifest::is_inside};
use crate::repository::Repository;

pub const SCHEME: &str = "plugin";

/// Holds also when a page is not in the frame that is made for it: `sandbox` takes the rights
/// away that its address could give it.
const POLICY: &str = "default-src 'none'; script-src plugin: 'unsafe-inline'; \
    style-src plugin: 'unsafe-inline'; img-src plugin: data:; font-src plugin: data:; \
    base-uri 'none'; form-action 'none'; sandbox allow-scripts";

/// Runs in every frame before its page. WebRTC reaches the network, and no policy covers that.
/// A frame in a frame is included: it has another address, but is a page of a plugin too.
pub const FRAME_SCRIPT: &str = "if (window !== window.top) {
    for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) {
        Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false });
    }
    // Shortcuts of the window work also while a panel has the focus. Of other keys only is told
    // that there was one: Shift twice counts when nothing is in between.
    if (window.parent === window.top) {
        const tell = (event) => {
            if (!event.isTrusted) return;
            const { type, metaKey, ctrlKey, altKey, shiftKey, repeat } = event;
            const letter = event.key.toLowerCase();
            const isOurs = metaKey && !ctrlKey && !altKey && (shiftKey ? letter === 'f' : letter === 'w');
            if (isOurs) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
            const key = isOurs || event.key === 'Shift' ? event.key : 'Unidentified';
            window.top.postMessage({ keyboard: type, key, metaKey, ctrlKey, altKey, shiftKey, repeat }, '*');
        };
        window.addEventListener('keydown', tell, true);
        window.addEventListener('keyup', tell, true);
    }
}";

impl Plugins {
    /// An address that nobody can guess, for one panel. A link in a note or in a file
    /// can therefore not lead to the page of a plugin.
    pub fn open_panel(
        &self,
        repository: &Repository,
        id: &str,
        panel: &str,
    ) -> Result<String, String> {
        let (_, manifest) = self.active(repository, id)?;
        let panel = manifest
            .panels
            .into_iter()
            .find(|item| item.id == panel)
            .ok_or_else(|| format!("{id} has no panel {panel}"))?;
        let token = Uuid::new_v4().to_string();
        let address = format!("{SCHEME}://localhost/{token}/{}", panel.page);
        self.pages
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(token, id.to_owned());
        Ok(address)
    }

    /// Answers a request for a file of a plugin. `path` is that of the address.
    pub fn page(&self, repository: &Repository, path: &str) -> Response<Vec<u8>> {
        match self.page_file(repository, path) {
            Some((kind, body)) => answer(StatusCode::OK, kind, body),
            None => missing(),
        }
    }

    fn page_file(&self, repository: &Repository, path: &str) -> Option<(&'static str, Vec<u8>)> {
        let (token, file) = path.strip_prefix('/')?.split_once('/')?;
        let id = self
            .pages
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(token)
            .cloned()?;
        let (folder, _) = self.active(repository, &id).ok()?;
        if !is_inside(file) {
            return None;
        }
        Some((kind_of(file), fs::read(folder.join(file)).ok()?))
    }
}

pub fn missing() -> Response<Vec<u8>> {
    answer(StatusCode::NOT_FOUND, "text/plain", Vec::new())
}

fn answer(status: StatusCode, kind: &'static str, body: Vec<u8>) -> Response<Vec<u8>> {
    let mut response = Response::new(body);
    *response.status_mut() = status;
    let headers = [
        ("Content-Type", kind),
        ("Content-Security-Policy", POLICY),
        ("X-Content-Type-Options", "nosniff"),
        // Looking up a name tells it to others.
        ("X-DNS-Prefetch-Control", "off"),
        // The page has no origin, and modules are only loaded across origins with this.
        ("Access-Control-Allow-Origin", "*"),
        ("Cache-Control", "no-store"),
    ];
    for (name, value) in headers {
        response
            .headers_mut()
            .insert(name, HeaderValue::from_static(value));
    }
    response
}

fn kind_of(file: &str) -> &'static str {
    match file.rsplit('.').next().unwrap_or_default() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}
