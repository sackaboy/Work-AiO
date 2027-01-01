//! Runs the real commands through Tauri's IPC to check which window may use them.

use std::sync::Arc;

use serde_json::{Value, json};
use tauri::{
    WebviewWindow, WebviewWindowBuilder,
    ipc::{CallbackFn, InvokeBody, InvokeResponseBody},
    test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets},
    webview::InvokeRequest,
};
use work_noti::{
    commands::{cli, curl, database, plugins},
    curl::send::Requests,
    database::Databases,
    formatter::Formatter,
    plugins::Plugins,
    repository::Repository,
    spaces::SpaceKind,
    terminal::Terminals,
};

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
        .manage(Arc::new(Formatter::new(std::env::temp_dir())))
        .manage(Arc::new(Requests::default()))
        .manage(spaces.clone())
        .manage(Arc::new(Databases::new(std::env::temp_dir())))
        .manage(Arc::new(Plugins::new(&std::env::temp_dir())))
        .invoke_handler(tauri::generate_handler![
            cli::list_spaces,
            cli::add_space,
            cli::rename_space,
            cli::remove_space,
            cli::pin_project,
            cli::reorder_pins,
            cli::list_changes,
            cli::read_diff,
            cli::read_versions,
            cli::list_commits,
            cli::read_commit,
            cli::read_commit_diff,
            cli::read_commit_versions,
            cli::list_directory,
            cli::list_branches,
            cli::run_git,
            cli::list_pulls,
            cli::open_pull,
            cli::search_text,
            cli::search_symbols,
            cli::list_names,
            cli::list_paths,
            cli::find_symbol,
            cli::read_file,
            cli::find_files,
            cli::read_image,
            cli::write_file,
            cli::format_code,
            cli::copy_entry,
            cli::create_entry,
            cli::rename_entry,
            cli::delete_entry,
            cli::reveal_entry,
            cli::list_tools,
            cli::list_chats,
            cli::list_other_chats,
            cli::import_chats,
            cli::delete_chat,
            cli::open_terminal,
            cli::write_terminal,
            cli::resize_terminal,
            cli::terminal_drawn,
            cli::terminal_busy,
            cli::terminal_chat,
            cli::close_terminal,
            cli::paste_image,
            database::list_drivers,
            database::install_driver,
            database::remove_driver,
            database::list_databases,
            database::save_database_group,
            database::remove_database_group,
            database::reorder_database_groups,
            database::save_database_connection,
            database::remove_database_connection,
            database::reorder_database_connections,
            database::test_database_connection,
            database::disconnect_database,
            database::list_database_schemas,
            database::list_database_tables,
            database::read_database_table,
            database::list_database_names,
            database::preview_database_read,
            database::read_database_rows,
            database::read_database_ddl,
            database::read_database_details,
            database::run_database_query,
            database::preview_database_changes,
            database::submit_database_changes,
            database::stop_database_query,
            database::save_csv,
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
            curl::delete_curl_history,
            plugins::list_plugins,
            plugins::set_plugin_enabled,
            plugins::prepare_plugin,
            plugins::install_plugin,
            plugins::remove_plugin,
            plugins::open_plugin_command,
            plugins::run_plugin_check,
            plugins::read_plugin_icons,
            plugins::read_plugin_new_icons,
            plugins::open_plugin_panel,
            plugins::run_plugin_task,
            plugins::get_plugin_data,
            plugins::set_plugin_data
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
        ("list_chats", json!({ "spaceId": 1 })),
        ("list_other_chats", json!({ "spaceId": 1 })),
        ("import_chats", json!({ "spaceId": 1, "ids": [] })),
        ("list_changes", json!({ "spaceId": 1 })),
        ("list_directory", json!({ "spaceId": 1 })),
        ("list_branches", json!({ "spaceId": 1 })),
        (
            "run_git",
            json!({ "spaceId": 1, "action": { "type": "fetch" }, "account": "automatic" }),
        ),
        ("list_pulls", json!({ "spaceId": 1, "account": "glab" })),
        (
            "open_pull",
            json!({ "spaceId": 1, "url": "https://example.test" }),
        ),
        ("list_names", json!({ "spaceId": 1 })),
        ("list_paths", json!({ "spaceId": 1 })),
        ("search_symbols", json!({ "spaceId": 1, "query": "a" })),
        (
            "search_text",
            json!({ "spaceId": 1, "query": { "text": "a", "case_sensitive": false, "words": false, "regex": false, "files": "" } }),
        ),
        (
            "find_symbol",
            json!({ "spaceId": 1, "query": { "name": "a", "path": "a", "line": 1, "qualifier": null } }),
        ),
        ("read_file", json!({ "spaceId": 1, "path": "a" })),
        ("find_files", json!({ "spaceId": 1, "paths": ["a"] })),
        ("read_image", json!({ "path": "/a.png" })),
        (
            "write_file",
            json!({ "spaceId": 1, "path": "a", "text": "" }),
        ),
        (
            "format_code",
            json!({ "spaceId": 1, "path": "a", "text": "", "style": "" }),
        ),
        (
            "copy_entry",
            json!({ "spaceId": 1, "path": "a", "toSpaceId": 1, "folder": "" }),
        ),
        (
            "create_entry",
            json!({ "spaceId": 1, "path": "", "name": "b", "folder": false }),
        ),
        (
            "rename_entry",
            json!({ "spaceId": 1, "path": "a", "name": "b" }),
        ),
        ("delete_entry", json!({ "spaceId": 1, "path": "a" })),
        ("reveal_entry", json!({ "spaceId": 1, "path": "a" })),
        (
            "read_diff",
            json!({ "spaceId": 1, "path": "a", "status": "modified" }),
        ),
        ("read_versions", json!({ "spaceId": 1, "path": "a" })),
        ("list_commits", json!({ "spaceId": 1, "limit": 1 })),
        ("read_commit", json!({ "spaceId": 1, "id": "a" })),
        (
            "read_commit_diff",
            json!({ "spaceId": 1, "id": "a", "path": "a" }),
        ),
        (
            "read_commit_versions",
            json!({ "spaceId": 1, "id": "a", "path": "a" }),
        ),
        ("terminal_busy", json!({ "id": 99 })),
        (
            "terminal_chat",
            json!({ "spaceId": 1, "tool": "claude", "id": 99 }),
        ),
        ("add_space", json!({ "kind": "project" })),
        ("rename_space", json!({ "id": 1, "name": "x" })),
        ("remove_space", json!({ "id": 1 })),
        ("pin_project", json!({ "spaceId": 1, "pinned": true })),
        ("reorder_pins", json!({ "order": [[1, null]] })),
        ("delete_chat", json!({ "spaceId": 1, "id": "a" })),
        ("write_terminal", json!({ "id": 99, "data": "ls\n" })),
        (
            "resize_terminal",
            json!({ "id": 99, "rows": 24, "cols": 80 }),
        ),
        ("terminal_drawn", json!({ "id": 99, "bytes": 1 })),
        ("close_terminal", json!({ "id": 99 })),
        ("paste_image", json!({})),
        ("list_drivers", json!({})),
        ("install_driver", json!({ "engine": "mysql" })),
        ("remove_driver", json!({ "engine": "mysql" })),
        ("list_databases", json!({ "spaceId": 1 })),
        (
            "save_database_group",
            json!({ "spaceId": 1, "input": { "name": "a", "engine": "mysql", "description": "", "shared": true } }),
        ),
        ("remove_database_group", json!({ "id": 1 })),
        ("reorder_database_groups", json!({ "order": [1] })),
        (
            "save_database_connection",
            json!({ "input": { "group_id": 1, "environment": "dev", "host": "a", "port": 1, "username": "", "database": "", "parameters": "", "read_only": true } }),
        ),
        ("remove_database_connection", json!({ "id": 1 })),
        ("reorder_database_connections", json!({ "order": [1] })),
        (
            "test_database_connection",
            json!({ "input": { "group_id": 1, "environment": "dev", "host": "a", "port": 1, "username": "", "database": "", "parameters": "", "read_only": true } }),
        ),
        ("disconnect_database", json!({ "id": 1 })),
        ("list_database_schemas", json!({ "id": 1 })),
        ("list_database_tables", json!({ "id": 1, "schema": "a" })),
        (
            "read_database_table",
            json!({ "id": 1, "schema": "a", "table": "b" }),
        ),
        ("list_database_names", json!({ "id": 1, "schema": "a" })),
        (
            "preview_database_read",
            json!({ "id": 1, "revision": 1, "page": { "schema": "a", "table": "b", "filter": "", "order": "", "page": 0 }, "ddl": false }),
        ),
        (
            "read_database_rows",
            json!({ "id": 1, "revision": 1, "session": "a", "page": { "schema": "a", "table": "b", "filter": "", "order": "", "page": 0 } }),
        ),
        (
            "read_database_ddl",
            json!({ "id": 1, "revision": 1, "schema": "a", "table": "b" }),
        ),
        (
            "read_database_details",
            json!({ "id": 1, "revision": 1, "schema": "a", "table": "b" }),
        ),
        (
            "run_database_query",
            json!({ "id": 1, "revision": 1, "session": "a", "schema": "", "sql": "SELECT 1", "pending": false, "confirmed": false }),
        ),
        (
            "preview_database_changes",
            json!({ "id": 1, "revision": 1, "changes": { "schema": "a", "table": "b", "changes": [] } }),
        ),
        (
            "submit_database_changes",
            json!({ "id": 1, "revision": 1, "session": "a", "changes": { "schema": "a", "table": "b", "changes": [] } }),
        ),
        (
            "stop_database_query",
            json!({ "id": 1, "session": "a", "close": true }),
        ),
        ("save_csv", json!({ "name": "a.csv", "text": "" })),
        (
            "list_run_points",
            json!({ "spaceId": 1, "path": "a", "text": "" }),
        ),
        (
            "prepare_request",
            json!({ "spaceId": 1, "path": "a", "text": "", "line": 1, "index": 0 }),
        ),
        (
            "send_request",
            json!({ "id": "a", "request": { "method": "GET", "url": "http://localhost:1", "headers": [], "body": "" }, "sent": { "name": "a", "sent_at": "", "request": { "method": "GET", "url": "", "variables": {}, "params": [], "headers": [], "body": "", "environments": [], "environment": null } } }),
        ),
        ("stop_request", json!({ "id": "a" })),
        ("list_curl_samples", json!({})),
        ("save_curl_samples", json!({ "samples": [] })),
        ("list_curl", json!({})),
        (
            "save_curl_request",
            json!({ "input": { "id": null, "folder_id": null, "name": "a", "request": { "method": "GET", "url": "", "variables": {}, "params": [], "headers": [], "body": "", "environments": [], "environment": null } } }),
        ),
        (
            "find_request_code",
            json!({ "spaceId": 1, "text": null, "place": { "path": "a", "class": "A", "function": "a", "method": "GET", "url": "/" } }),
        ),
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
        ("delete_curl_history", json!({ "id": null })),
        ("list_plugins", json!({})),
        (
            "set_plugin_enabled",
            json!({ "id": "curl", "enabled": false }),
        ),
        ("prepare_plugin", json!({ "source": "github.com/a/b" })),
        ("install_plugin", json!({ "token": "a" })),
        ("remove_plugin", json!({ "id": "a" })),
        (
            "open_plugin_command",
            json!({ "plugin": "a", "spaceId": 1, "command": "a", "rows": 24, "cols": 80, "onEvent": "__CHANNEL__:1" }),
        ),
        (
            "run_plugin_check",
            json!({ "plugin": "a", "spaceId": 1, "check": "a", "path": "a" }),
        ),
        ("read_plugin_icons", json!({ "plugin": "a" })),
        ("read_plugin_new_icons", json!({ "plugin": "a" })),
        ("open_plugin_panel", json!({ "plugin": "a", "panel": "a" })),
        (
            "run_plugin_task",
            json!({ "plugin": "a", "spaceId": 1, "command": "a", "input": "" }),
        ),
        ("get_plugin_data", json!({ "plugin": "a", "key": "a" })),
        (
            "set_plugin_data",
            json!({ "plugin": "a", "key": "a", "value": "a" }),
        ),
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

    // The page reads these exact names (src/cli/api.ts and src/cli/curl/api.ts).
    let request = json!({
        "method": "GET", "url": "http://localhost/{id}", "variables": { "id": "1" },
        "params": [{ "name": "a", "value": "b", "enabled": true }], "headers": [], "body": "",
        "environments": [{ "name": "dev", "url": "http://localhost" }], "environment": "dev",
        "source": { "space_id": 1, "project": null, "path": "A.java", "class": "A", "function": "a", "method": "GET", "url": "/{id}" }
    });
    let mut saved = json!({ "id": null, "folder_id": null, "name": "a", "request": request });
    let add = InvokeBody::Json(json!({ "input": saved }));
    let added = call(&cli, "save_curl_request", add).unwrap();
    saved["id"] = added.deserialize::<Value>().unwrap();
    let kept = call(&cli, "list_curl", InvokeBody::Json(json!({}))).unwrap();
    assert_eq!(
        kept.deserialize::<Value>().unwrap(),
        json!({ "folders": [], "requests": [saved] })
    );
    let request = &saved["request"];
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/1", server.local_addr().unwrap());
    std::thread::spawn(move || {
        use std::io::{Read, Write};
        let (mut stream, _) = server.accept().unwrap();
        let _ = stream.read(&mut [0; 4096]);
        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
    });
    let send = |url: &str, header: &str| {
        let outgoing =
            json!({ "method": "GET", "url": url, "headers": [[header, "1"]], "body": "" });
        let sent =
            json!({ "name": "a", "sent_at": "2026-12-28T09:30:00.000Z", "request": request });
        let send = json!({ "id": "a", "request": outgoing, "sent": sent });
        call(&cli, "send_request", InvokeBody::Json(send))
    };
    let answer = send(&url, "a").unwrap().deserialize::<Value>().unwrap();
    assert_eq!(
        (&answer["status"], &answer["history_problem"]),
        (&json!(404), &Value::Null)
    );
    // This one is not sent at all, and nobody answers the last one.
    assert!(send(&url, "a b").is_err());
    assert!(send("http://127.0.0.1:1/", "a").is_err());
    let kept = call(&cli, "list_curl_history", InvokeBody::Json(json!({}))).unwrap();
    assert_eq!(
        kept.deserialize::<Value>().unwrap(),
        json!([
            { "id": 2, "name": "a", "method": "GET", "url": "http://127.0.0.1:1/", "status": null, "sent_at": "2026-12-28T09:30:00.000Z" },
            { "id": 1, "name": "a", "method": "GET", "url": url, "status": 404, "sent_at": "2026-12-28T09:30:00.000Z" }
        ])
    );
    let read = InvokeBody::Json(json!({ "id": 1 }));
    let kept = call(&cli, "read_curl_history", read).unwrap();
    assert_eq!(&kept.deserialize::<Value>().unwrap(), request);
    let samples = json!([{ "name": "userId", "value": "42" }]);
    let save = InvokeBody::Json(json!({ "samples": samples }));
    call(&cli, "save_curl_samples", save).unwrap();
    let kept = call(&cli, "list_curl_samples", InvokeBody::Json(json!({}))).unwrap();
    assert_eq!(kept.deserialize::<Value>().unwrap(), samples);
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
    assert_eq!(
        read(
            "list_commits",
            json!({ "spaceId": id, "project": null, "limit": 100 })
        ),
        json!({ "commits": [], "more": false })
    );
    assert_eq!(
        read(
            "read_versions",
            json!({ "spaceId": id, "project": null, "path": "a.txt", "oldPath": null })
        ),
        json!({ "before": null, "after": "x\n" })
    );
    let found = read(
        "find_files",
        json!({ "spaceId": id, "project": null, "paths": ["a.txt", "b.txt"] }),
    );
    assert_eq!(found[0]["inside"], "a.txt");
    assert_eq!(found[1], Value::Null);
    let place = json!({ "spaceId": id, "project": null });
    let entries = json!([{ "name": "a.txt", "path": "a.txt", "folder": false }]);
    assert_eq!(
        read("list_directory", place.clone()),
        json!({ "path": "", "entries": entries, "total": 1 })
    );
    let action = json!({ "type": "switch", "name": "nowhere", "remote": null });
    let run =
        json!({ "spaceId": id, "project": null, "action": action, "account": "github_desktop" });
    let error = call(&cli, "run_git", InvokeBody::Json(run)).unwrap_err();
    assert!(error.as_str().unwrap().contains("nowhere"), "{error}");
    let branches = read("list_branches", place);
    assert_eq!(
        branches,
        json!({
            "repository": true, "current": "main", "default": null, "branches": [],
            "has_remote": false, "published": false, "ahead": 0, "behind": 0,
            "merging": false, "changed": 1
        })
    );
    let file = read(
        "read_file",
        json!({ "spaceId": id, "project": null, "path": "a.txt" }),
    );
    // The id of a project that was removed can be given to another one.
    let code = |root: Value| {
        let place =
            json!({ "path": "a.txt", "class": "A", "function": "a", "method": "GET", "url": "/" });
        let arguments =
            json!({ "spaceId": id, "project": null, "root": root, "place": place, "text": null });
        call(&cli, "find_request_code", InvokeBody::Json(arguments))
            .map(|answer| answer.deserialize::<Value>().unwrap())
    };
    let root = spaces.space(id).unwrap().directory(None).unwrap();
    assert_eq!(code(json!(root.to_string_lossy())), Ok(Value::Null));
    assert_eq!(code(Value::Null), Ok(Value::Null));
    let other = code(json!("/somewhere/else")).unwrap_err();
    assert!(other.as_str().unwrap().contains("was removed"), "{other}");
    let version = &file["version"];
    let saved = read(
        "write_file",
        json!({ "spaceId": id, "project": null, "path": "a.txt", "text": "y", "version": version }),
    );
    let refused = read(
        "write_file",
        json!({ "spaceId": id, "project": null, "path": "a.txt", "text": "z", "version": version }),
    );
    let copied = read(
        "copy_entry",
        json!({ "spaceId": id, "project": null, "path": "a.txt", "toSpaceId": id, "toProject": null, "folder": "" }),
    );
    let renamed = read(
        "rename_entry",
        json!({ "spaceId": id, "project": null, "path": "a copy.txt", "name": "b.txt" }),
    );
    let created = read(
        "create_entry",
        json!({ "spaceId": id, "project": null, "path": "", "name": "c", "folder": true }),
    );
    let filled = read(
        "create_entry",
        json!({ "spaceId": id, "project": null, "path": "c", "name": "e", "folder": false, "above": ["d"], "text": "f" }),
    );
    assert_eq!(std::fs::read_to_string(folder.join("c/d/e")).unwrap(), "f");
    std::fs::remove_dir_all(&folder).unwrap();
    assert_eq!((created, filled), (json!("c"), json!("c/d/e")));
    assert_eq!((copied, renamed), (json!("a copy.txt"), json!("b.txt")));
    assert_eq!(file["text"], "x\n");
    assert!(saved.is_string() && refused.is_null(), "{saved} {refused}");
    assert_eq!(
        changes,
        json!({
            "repository": true,
            "root": root.to_string_lossy(),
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
