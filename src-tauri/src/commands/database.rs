use std::sync::Arc;

use serde_json::{Value, json};
use tauri::{Runtime, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use super::cli::{Repo, require_cli};
use crate::database::{
    Databases, TREE,
    changes::TableChanges,
    details::{self, Part},
    drivers::{self, DriverView},
    engine::{Engine, Family, Kind, PAGE, TablePage},
    redis,
    store::{ConnectionInput, GroupInput, GroupView},
};
use crate::repository::Repository;

type Open<'a> = State<'a, Arc<Databases>>;

#[tauri::command]
pub fn list_drivers<R: Runtime>(
    window: WebviewWindow<R>,
    databases: Open<'_>,
) -> Result<Vec<DriverView>, String> {
    require_cli(&window)?;
    Ok(drivers::list(&databases.driver_folder()))
}

#[tauri::command(async)]
pub fn install_driver<R: Runtime>(
    window: WebviewWindow<R>,
    databases: Open<'_>,
    engine: Engine,
) -> Result<(), String> {
    require_cli(&window)?;
    drivers::install(&databases.driver_folder(), engine, drivers::download)
}

#[tauri::command]
pub fn remove_driver<R: Runtime>(
    window: WebviewWindow<R>,
    databases: Open<'_>,
    engine: Engine,
) -> Result<(), String> {
    require_cli(&window)?;
    drivers::remove(&databases.driver_folder(), engine)
}

#[tauri::command]
pub fn list_databases<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    space_id: i64,
    project: Option<String>,
) -> Result<Vec<GroupView>, String> {
    require_cli(&window)?;
    repository.list_databases(space_id, project.as_deref())
}

#[tauri::command(async)]
pub fn save_database_group<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    databases: Open<'_>,
    space_id: i64,
    project: Option<String>,
    input: GroupInput,
) -> Result<i64, String> {
    require_cli(&window)?;
    let other_engine = match input.id {
        Some(id) => repository.database_engine(id)? != input.engine,
        None => false,
    };
    let id = repository.save_database_group(space_id, project.as_deref(), &input)?;
    if other_engine {
        let groups = repository.list_databases(space_id, project.as_deref())?;
        let group = groups.into_iter().find(|group| group.id == id);
        let connections = group.into_iter().flat_map(|group| group.connections);
        databases.disconnect(&connections.map(|item| item.id).collect::<Vec<_>>());
    }
    Ok(id)
}

#[tauri::command(async)]
pub fn remove_database_group<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    databases: Open<'_>,
    id: i64,
) -> Result<(), String> {
    require_cli(&window)?;
    databases.disconnect(&repository.remove_database_group(id)?);
    Ok(())
}

/// Gets the groups that the page shows, from the first to the last.
#[tauri::command]
pub fn reorder_database_groups<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    order: Vec<i64>,
) -> Result<(), String> {
    require_cli(&window)?;
    repository.reorder_database_groups(&order)
}

#[tauri::command(async)]
pub fn save_database_connection<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    databases: Open<'_>,
    input: ConnectionInput,
) -> Result<i64, String> {
    require_cli(&window)?;
    let id = repository.save_database_connection(&input)?;
    databases.disconnect(&[id]);
    Ok(id)
}

#[tauri::command(async)]
pub fn remove_database_connection<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    databases: Open<'_>,
    id: i64,
) -> Result<(), String> {
    require_cli(&window)?;
    repository.remove_database_connection(id)?;
    databases.disconnect(&[id]);
    Ok(())
}

/// Gets the connections of one group, from the first to the last.
#[tauri::command]
pub fn reorder_database_connections<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    order: Vec<i64>,
) -> Result<(), String> {
    require_cli(&window)?;
    repository.reorder_database_connections(&order)
}

/// Returns the name and the version of the server.
#[tauri::command(async)]
pub fn test_database_connection<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    databases: Open<'_>,
    input: ConnectionInput,
) -> Result<Value, String> {
    require_cli(&window)?;
    databases.test(&repository, input)
}

#[tauri::command(async)]
pub fn disconnect_database<R: Runtime>(
    window: WebviewWindow<R>,
    databases: Open<'_>,
    id: i64,
) -> Result<(), String> {
    require_cli(&window)?;
    databases.disconnect(&[id]);
    Ok(())
}

#[tauri::command(async)]
pub fn list_database_schemas<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    databases: Open<'_>,
    id: i64,
) -> Result<Value, String> {
    require_cli(&window)?;
    let bridge = databases.connect(&repository, id)?;
    bridge.call(TREE, "schemas", &[])
}

#[tauri::command(async)]
pub fn list_database_tables<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    databases: Open<'_>,
    id: i64,
    schema: String,
) -> Result<Value, String> {
    require_cli(&window)?;
    let bridge = databases.connect(&repository, id)?;
    bridge.call(TREE, "tables", &[&schema])
}

/// Columns and indexes of a table.
#[tauri::command(async)]
pub fn read_database_table<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    databases: Open<'_>,
    id: i64,
    schema: String,
    table: String,
) -> Result<Value, String> {
    require_cli(&window)?;
    let bridge = databases.connect(&repository, id)?;
    bridge.call(TREE, "table", &[&schema, &table])
}

/// All tables of a schema with the names of their columns.
#[tauri::command(async)]
pub fn list_database_names<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    databases: Open<'_>,
    id: i64,
    schema: String,
) -> Result<Value, String> {
    require_cli(&window)?;
    let bridge = databases.connect(&repository, id)?;
    bridge.call(TREE, "names", &[&schema])
}

/// The statement that reads a page of a table, or its DDL, for the log of the tab.
#[tauri::command(async)]
pub fn preview_database_read<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    id: i64,
    revision: i64,
    page: TablePage,
    ddl: bool,
) -> Result<String, String> {
    require_cli(&window)?;
    let (engine, _) = access(&repository, id, revision)?;
    if ddl {
        return engine.ddl_sql(&page.schema, &page.table);
    }
    match engine.family() {
        Family::Sql => engine.read_statement(&engine.page_sql(&page)),
        Family::Mongodb => Ok(engine.page_sql(&page)),
        Family::Redis => Ok(redis::first_command(&page)),
    }
}

/// `session` belongs to a tab, so that tabs do not wait for each other.
#[tauri::command(async)]
pub fn read_database_rows<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    databases: Open<'_>,
    id: i64,
    revision: i64,
    session: String,
    page: TablePage,
) -> Result<Value, String> {
    require_cli(&window)?;
    let (engine, _) = access(&repository, id, revision)?;
    let limit = PAGE.to_string();
    let sql = match engine.family() {
        Family::Sql => engine.read_statement(&engine.page_sql(&page))?,
        // `Mongo.java` sees to it that this only reads.
        Family::Mongodb => engine.page_sql(&page),
        Family::Redis => {
            let number = page.page.to_string();
            let what = [&page.schema, &page.table, &page.filter, &number, &limit];
            let bridge = databases.connect_for(&repository, id, &session)?;
            return bridge.call(&session, "rows", &what.map(String::as_str));
        }
    };
    let bridge = databases.connect_for(&repository, id, &session)?;
    bridge.call(&session, "query", &[&page.schema, &sql, &limit])
}

/// The statement that creates a table.
#[tauri::command(async)]
pub fn read_database_ddl<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    databases: Open<'_>,
    id: i64,
    revision: i64,
    schema: String,
    table: String,
) -> Result<String, String> {
    require_cli(&window)?;
    let (engine, _) = access(&repository, id, revision)?;
    let sql = engine.ddl_sql(&schema, &table)?;
    let bridge = databases.connect(&repository, id)?;
    let answer = bridge.call(TREE, "query", &[&schema, &sql, "1"])?;
    // The first column is the name of the table or the view.
    answer["rows"][0][1]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| "the server did not answer with a statement".to_owned())
}

/// Everything about a table, to look at.
#[tauri::command(async)]
pub fn read_database_details<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    databases: Open<'_>,
    id: i64,
    revision: i64,
    schema: String,
    table: String,
) -> Result<Vec<Part>, String> {
    require_cli(&window)?;
    let (engine, _) = access(&repository, id, revision)?;
    let bridge = databases.connect(&repository, id)?;
    details::read(&bridge, engine, &schema, &table)
}

/// Runs one statement in a console. `schema` may be empty. On a connection that may
/// change data, the changes wait for Commit; `pending` tells that some already do.
/// The answer is `{"confirm": why}` when the user should agree first.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn run_database_query<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    databases: Open<'_>,
    id: i64,
    revision: i64,
    session: String,
    schema: String,
    sql: String,
    pending: bool,
    confirmed: bool,
) -> Result<Value, String> {
    require_cli(&window)?;
    let (engine, writable) = access(&repository, id, revision)?;
    let limit = PAGE.to_string();
    match engine.family() {
        Family::Sql => {}
        Family::Redis => {
            let command = redis::command(&sql, writable)?;
            if let (Some(warning), false) = (&command.warning, confirmed) {
                return Ok(json!({ "confirm": warning }));
            }
            let mut arguments = vec![schema.as_str(), &limit];
            arguments.extend(command.arguments.iter().map(String::as_str));
            let bridge = databases.connect_for(&repository, id, &session)?;
            return bridge.call(&session, "run", &arguments);
        }
        Family::Mongodb => {
            let (confirmed, read_only) = (confirmed.to_string(), (!writable).to_string());
            let arguments = [&schema, &sql, &limit, &confirmed, &read_only];
            let bridge = databases.connect_for(&repository, id, &session)?;
            return bridge.call(&session, "run", &arguments.map(String::as_str));
        }
    }
    let (sql, kind) = if writable {
        let statement = engine.statement(&sql, pending)?;
        if let (Some(warning), false) = (&statement.warning, confirmed) {
            return Ok(json!({ "confirm": warning }));
        }
        (statement.sql, statement.kind)
    } else {
        (engine.read_statement(&sql)?, Kind::Read)
    };
    let bridge = databases.connect_for(&repository, id, &session)?;
    let pending = pending.to_string();
    bridge.call(
        &session,
        "run",
        &[&schema, &sql, &limit, kind.as_str(), &pending],
    )
}

/// The statements that would make the changes, for the user to read.
#[tauri::command]
pub fn preview_database_changes<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    id: i64,
    revision: i64,
    changes: TableChanges,
) -> Result<String, String> {
    require_cli(&window)?;
    changes.preview(access(&repository, id, revision)?.0)
}

/// Makes all changes to the rows of a table, or none of them.
#[tauri::command(async)]
pub fn submit_database_changes<R: Runtime>(
    window: WebviewWindow<R>,
    repository: Repo<'_>,
    databases: Open<'_>,
    id: i64,
    revision: i64,
    session: String,
    changes: TableChanges,
) -> Result<(), String> {
    require_cli(&window)?;
    let (engine, writable) = access(&repository, id, revision)?;
    if !writable || engine.family() != Family::Sql {
        return Err("this connection is read-only".to_owned());
    }
    let arguments = changes.arguments(engine)?;
    let arguments: Vec<_> = arguments.iter().map(String::as_str).collect();
    let bridge = databases.connect_for(&repository, id, &session)?;
    bridge.call(&session, "change", &arguments).map(drop)
}

/// The kind of database behind the connection of a tab, and whether it may change data.
fn access(repository: &Repository, id: i64, revision: i64) -> Result<(Engine, bool), String> {
    repository.check_database_revision(id, revision)?;
    let connection = repository.database_connection(id)?;
    let engine = repository.database_engine(connection.group_id)?;
    Ok((engine, engine.can_write() && !connection.read_only))
}

/// Stops what runs in a session, or also ends the session when its tab is closed.
#[tauri::command(async)]
pub fn stop_database_query<R: Runtime>(
    window: WebviewWindow<R>,
    databases: Open<'_>,
    id: i64,
    session: String,
    close: bool,
) -> Result<(), String> {
    require_cli(&window)?;
    databases.stop_session(id, &session, close)
}

/// Asks where to save rows as a file. Returns false when the user cancels.
#[tauri::command(async)]
pub fn save_csv<R: Runtime>(
    window: WebviewWindow<R>,
    name: String,
    text: String,
) -> Result<bool, String> {
    require_cli(&window)?;
    let chosen = window
        .dialog()
        .file()
        .set_title("Export as CSV")
        .set_file_name(name)
        .set_parent(&window)
        .blocking_save_file();
    let Some(file) = chosen else {
        return Ok(false);
    };
    let path = file.into_path().map_err(|error| error.to_string())?;
    std::fs::write(path, text)
        .map(|()| true)
        .map_err(|error| error.to_string())
}
