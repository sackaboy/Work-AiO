//! Runs the real commands through Tauri's IPC to check which window may use them.

use std::sync::Arc;

use serde_json::{Value, json};
use tauri::{
    WebviewWindow, WebviewWindowBuilder,
    ipc::{CallbackFn, InvokeBody, InvokeResponseBody},
    test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets},
    webview::InvokeRequest,
};
use work_noti::{commands::cli, repository::Repository, spaces::SpaceKind, terminal::Terminals};

fn call(
    window: &WebviewWindow<MockRuntime>,
    command: &str,
    body: InvokeBody,
) -> Result<InvokeResponseBody, Value> {
    get_ipc_response(
        window,
        InvokeRequest {
            cmd: command.to_owned(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: "tauri://localhost".parse().unwrap(),
            body,
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_owned(),
        },
    )
}

#[test]
fn only_the_cli_window_may_use_terminals_and_spaces() {
    let spaces = Arc::new(Repository::in_memory().unwrap());
    let app = mock_builder()
        .manage(Arc::new(Terminals::default()))
        .manage(spaces.clone())
        .invoke_handler(tauri::generate_handler![
            cli::list_spaces,
            cli::add_space,
            cli::rename_space,
            cli::remove_space,
            cli::pin_project,
            cli::list_changes,
            cli::read_diff,
            cli::list_tools,
            cli::open_terminal,
            cli::write_terminal,
            cli::resize_terminal,
            cli::terminal_drawn,
            cli::terminal_busy,
            cli::close_terminal,
            cli::paste_image
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
    let window = |label| {
        WebviewWindowBuilder::new(&app, label, Default::default())
            .build()
            .unwrap()
    };
    let (main, cli) = (window("main"), window("cli"));
    let calls = [
        (
            "open_terminal",
            json!({ "spaceId": 1, "tool": "claude", "rows": 24, "cols": 80, "onEvent": "__CHANNEL__:1" }),
        ),
        ("list_spaces", json!({})),
        ("list_tools", json!({})),
        ("list_changes", json!({ "spaceId": 1 })),
        (
            "read_diff",
            json!({ "spaceId": 1, "path": "a", "status": "modified" }),
        ),
        ("terminal_busy", json!({ "id": 99 })),
        ("add_space", json!({ "kind": "project" })),
        ("rename_space", json!({ "id": 1, "name": "x" })),
        ("remove_space", json!({ "id": 1 })),
        ("pin_project", json!({ "spaceId": 1, "pinned": true })),
        ("write_terminal", json!({ "id": 99, "data": "ls\n" })),
        (
            "resize_terminal",
            json!({ "id": 99, "rows": 24, "cols": 80 }),
        ),
        ("terminal_drawn", json!({ "id": 99, "bytes": 1 })),
        ("close_terminal", json!({ "id": 99 })),
        ("paste_image", json!({})),
    ];

    for (command, arguments) in calls {
        let error = call(&main, command, InvokeBody::Json(arguments)).unwrap_err();
        assert!(
            error.as_str().unwrap().contains("only available"),
            "{command}: {error}"
        );
    }

    let close = call(
        &cli,
        "close_terminal",
        InvokeBody::Json(json!({ "id": 99 })),
    );
    assert!(close.is_ok(), "{close:?}");
    let open = json!({ "spaceId": 1, "tool": "claude", "rows": 24, "cols": 80, "onEvent": "__CHANNEL__:1" });
    let unknown = call(&cli, "open_terminal", InvokeBody::Json(open)).unwrap_err();
    assert_eq!(unknown, "this space was removed");

    // The page reads these exact names (src/cli/api.ts).
    let folder = std::env::temp_dir().join(format!("carson-window-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    let init = std::process::Command::new("git")
        .args(["init", "-q", "-b", "main"])
        .current_dir(&folder)
        .status();
    assert!(init.unwrap().success());
    std::fs::write(folder.join("a.txt"), "x\n").unwrap();
    let id = spaces.add_space(&folder, SpaceKind::Project).unwrap();
    let read = |command, arguments| {
        let answer = call(&cli, command, InvokeBody::Json(arguments)).unwrap();
        answer.deserialize::<Value>().unwrap()
    };
    let changes = read("list_changes", json!({ "spaceId": id, "project": null }));
    let diff = read(
        "read_diff",
        json!({ "spaceId": id, "project": null, "path": "a.txt", "status": "untracked" }),
    );
    std::fs::remove_dir_all(&folder).unwrap();
    assert_eq!(
        changes,
        json!({
            "repository": true,
            "branch": "main",
            "files": [{
                "path": "a.txt", "old_path": null, "status": "untracked",
                "staged": false, "unstaged": true
            }],
            "total": 1
        })
    );
    assert_eq!(
        diff,
        json!({
            "binary": false,
            "truncated": false,
            "lines": [
                { "kind": "hunk", "number": null, "text": "" },
                { "kind": "added", "number": 1, "text": "x" }
            ]
        })
    );
}
