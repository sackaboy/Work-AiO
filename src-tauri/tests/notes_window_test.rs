//! Which window may use the notes.

use std::sync::Arc;

use serde_json::{Value, json};
use tauri::{
    WebviewWindow, WebviewWindowBuilder,
    ipc::{CallbackFn, InvokeBody, InvokeResponseBody},
    test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets},
    webview::InvokeRequest,
};
use work_noti::{
    commands::notes, notes::index::Index, repository::Repository, terminal::Terminals,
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

#[test]
fn only_the_notes_window_may_use_notes() {
    let app = mock_builder()
        .manage(Arc::new(Terminals::default()))
        .manage(Arc::new(Repository::in_memory().unwrap()))
        .manage(Arc::new(Index::default()))
        .invoke_handler(tauri::generate_handler![
            notes::list_vaults,
            notes::create_vault,
            notes::open_vault,
            notes::remove_vault,
            notes::find_obsidian_vaults,
            notes::import_obsidian_vaults,
            notes::read_vault,
            notes::read_note,
            notes::write_note,
            notes::create_note,
            notes::create_note_folder,
            notes::move_note_entry,
            notes::delete_note_entry,
            notes::reveal_note_entry,
            notes::read_note_attachment,
            notes::search_notes,
            notes::list_backlinks,
            notes::read_note_habits,
            notes::get_ai_access,
            notes::set_ai_access
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
    let window = |label| {
        WebviewWindowBuilder::new(&app, label, Default::default())
            .build()
            .unwrap()
    };
    let (main, cli, own) = (window("main"), window("cli"), window("notes"));
    let calls = [
        ("list_vaults", json!({})),
        ("create_vault", json!({ "name": "x", "elsewhere": false })),
        ("open_vault", json!({})),
        ("remove_vault", json!({ "id": 1 })),
        ("find_obsidian_vaults", json!({})),
        ("import_obsidian_vaults", json!({ "ids": [] })),
        ("read_vault", json!({ "id": 1 })),
        ("read_note", json!({ "id": 1, "path": "a.md" })),
        ("write_note", json!({ "id": 1, "path": "a.md", "text": "" })),
        (
            "create_note",
            json!({ "id": 1, "path": "a.md", "text": "" }),
        ),
        ("create_note_folder", json!({ "id": 1, "path": "a" })),
        (
            "move_note_entry",
            json!({ "id": 1, "from": "a", "to": "b" }),
        ),
        ("delete_note_entry", json!({ "id": 1, "path": "a" })),
        ("reveal_note_entry", json!({ "id": 1, "path": "a" })),
        ("read_note_attachment", json!({ "id": 1, "path": "a" })),
        ("search_notes", json!({ "id": 1, "query": "a" })),
        ("list_backlinks", json!({ "id": 1, "path": "a" })),
        ("read_note_habits", json!({ "id": 1 })),
        ("get_ai_access", json!({})),
        ("set_ai_access", json!({ "enabled": true })),
    ];
    for (command, arguments) in calls {
        for other in [&main, &cli] {
            let error = call(other, command, arguments.clone()).unwrap_err();
            assert!(
                error.as_str().unwrap().contains("only available"),
                "{command}: {error}"
            );
        }
    }
    assert!(call(&own, "list_vaults", json!({})).is_ok());
    let missing = call(&own, "read_vault", json!({ "id": 1 })).unwrap_err();
    assert_eq!(missing, "this vault was removed");
}
