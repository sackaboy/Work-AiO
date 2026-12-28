//! Plugins that come with the app can be turned off, and then do nothing.

use std::sync::Arc;

use serde_json::{Value, json};
use tauri::{
    WebviewWindow, WebviewWindowBuilder,
    ipc::{CallbackFn, InvokeBody, InvokeResponseBody},
    test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets},
    webview::InvokeRequest,
};
use work_noti::{
    commands::{curl, plugins},
    curl::send::Requests,
    plugins::{CURL, Plugins},
    repository::Repository,
};

fn call(
    window: &WebviewWindow<MockRuntime>,
    command: &str,
    arguments: Value,
) -> Result<InvokeResponseBody, Value> {
    get_ipc_response(
        window,
        InvokeRequest {
            cmd: command.to_owned(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: "tauri://localhost".parse().unwrap(),
            body: InvokeBody::Json(arguments),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_owned(),
        },
    )
}

fn is_curl_on(repository: &Repository) -> bool {
    let plugins = repository.list_plugins().unwrap();
    plugins
        .iter()
        .find(|plugin| plugin.id == CURL)
        .unwrap()
        .enabled
}

#[test]
fn curl_is_on_until_it_is_turned_off_and_that_is_kept() {
    let file = std::env::temp_dir().join(format!("carson-plugins-{}.sqlite", std::process::id()));
    let open = || Repository::new(rusqlite::Connection::open(&file).unwrap()).unwrap();

    let first = open();
    assert!(is_curl_on(&first));
    assert_eq!(first.require_plugin(CURL), Ok(()));
    first.set_plugin_enabled(CURL, false).unwrap();
    drop(first);

    let second = open();
    assert!(!is_curl_on(&second));
    let error = second.require_plugin(CURL).unwrap_err();
    assert!(error.contains("Curl is turned off"), "{error}");
    second.set_plugin_enabled(CURL, true).unwrap();
    assert!(is_curl_on(&second));
    std::fs::remove_file(&file).unwrap();
}

#[test]
fn a_plugin_that_is_not_there_cannot_be_turned_on() {
    let repository = Repository::in_memory().unwrap();
    assert!(repository.set_plugin_enabled("nothing", true).is_err());
    assert!(repository.require_plugin("nothing").is_err());
}

#[test]
fn curl_does_nothing_while_it_is_off_but_keeps_its_requests() {
    let app = mock_builder()
        .manage(Arc::new(Requests::default()))
        .manage(Arc::new(Repository::in_memory().unwrap()))
        .manage(Arc::new(Plugins::new(&std::env::temp_dir())))
        .invoke_handler(tauri::generate_handler![
            plugins::list_plugins,
            plugins::set_plugin_enabled,
            curl::list_run_points,
            curl::prepare_request,
            curl::find_request_code,
            curl::send_request,
            curl::stop_request,
            curl::list_curl_samples,
            curl::save_curl_samples,
            curl::list_curl,
            curl::save_curl_request,
            curl::import_curl,
            curl::save_curl_export,
            curl::delete_curl_request,
            curl::save_curl_folder,
            curl::delete_curl_folder,
            curl::list_curl_history,
            curl::read_curl_history,
            curl::delete_curl_history
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
    let cli = WebviewWindowBuilder::new(&app, "cli", Default::default())
        .build()
        .unwrap();
    let read = |command, arguments| {
        let answer = call(&cli, command, arguments).unwrap();
        answer.deserialize::<Value>().unwrap()
    };
    let request = json!({ "id": null, "folder_id": null, "name": "a", "request": { "method": "GET", "url": "", "variables": {}, "params": [], "headers": [], "body": "", "environments": [], "environment": null } });
    read("save_curl_request", json!({ "input": request }));
    let kept = read("list_curl", json!({}));

    read(
        "set_plugin_enabled",
        json!({ "id": "curl", "enabled": false }),
    );

    // The page reads these exact names (src/cli/plugins/api.ts).
    let plugins = read("list_plugins", json!({}));
    assert_eq!(plugins[0]["id"], "curl");
    assert_eq!(plugins[0]["name"], "Curl");
    assert_eq!(plugins[0]["enabled"], false);
    assert!(plugins[0]["description"].is_string());

    let place = json!({ "path": "a", "class": "A", "function": "a", "method": "GET", "url": "/" });
    let calls = [
        (
            "list_run_points",
            json!({ "spaceId": 1, "path": "a", "text": "" }),
        ),
        (
            "prepare_request",
            json!({ "spaceId": 1, "path": "a", "text": "", "line": 1, "index": 0 }),
        ),
        (
            "find_request_code",
            json!({ "spaceId": 1, "text": null, "place": place }),
        ),
        (
            "send_request",
            json!({ "id": "a", "request": { "method": "GET", "url": "http://localhost:1", "headers": [], "body": "" }, "sent": { "name": "a", "sent_at": "", "request": request["request"] } }),
        ),
        ("list_curl_samples", json!({})),
        ("save_curl_samples", json!({ "samples": [] })),
        ("list_curl", json!({})),
        ("save_curl_request", json!({ "input": request })),
        ("import_curl", json!({ "folders": [] })),
        ("save_curl_export", json!({ "name": "a.json", "text": "" })),
        ("delete_curl_request", json!({ "id": 1 })),
        (
            "save_curl_folder",
            json!({ "input": { "id": null, "parent_id": null, "name": "a" } }),
        ),
        ("delete_curl_folder", json!({ "id": 1 })),
        ("list_curl_history", json!({})),
        ("read_curl_history", json!({ "id": 1 })),
        ("delete_curl_history", json!({ "id": 1 })),
    ];
    for (command, arguments) in calls {
        let error = call(&cli, command, arguments).unwrap_err();
        assert!(
            error.as_str().unwrap().contains("Curl is turned off"),
            "{command}: {error}"
        );
    }
    // Something that still runs can always be stopped.
    assert!(call(&cli, "stop_request", json!({ "id": "a" })).is_ok());

    read(
        "set_plugin_enabled",
        json!({ "id": "curl", "enabled": true }),
    );
    assert_eq!(read("list_curl", json!({})), kept);
}
