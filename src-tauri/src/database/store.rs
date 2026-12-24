//! DB groups and their connections. A group is one database; each of its
//! connections is an environment, such as staging or production.

use rusqlite::{Connection, ErrorCode, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::engine::Engine;
use crate::repository::Repository;

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct GroupView {
    pub id: i64,
    pub name: String,
    pub engine: Engine,
    pub description: String,
    /// Shown in all projects.
    pub shared: bool,
    pub connections: Vec<ConnectionView>,
}

/// Never holds the password.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct ConnectionView {
    pub id: i64,
    /// Goes up with every change.
    pub revision: i64,
    pub environment: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub database: String,
    pub parameters: String,
    pub read_only: bool,
    pub has_password: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct GroupInput {
    /// Nothing for a new one.
    pub id: Option<i64>,
    pub name: String,
    pub engine: Engine,
    pub description: String,
    pub shared: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ConnectionInput {
    /// Nothing for a new one.
    pub id: Option<i64>,
    pub group_id: i64,
    pub environment: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    /// Nothing keeps the one that is stored.
    pub password: Option<String>,
    pub database: String,
    pub parameters: String,
    pub read_only: bool,
}

fn text(error: rusqlite::Error) -> String {
    error.to_string()
}

impl Repository {
    /// The groups of a project and the ones shown everywhere, in the user's order.
    pub fn list_databases(
        &self,
        space_id: i64,
        project: Option<&str>,
    ) -> Result<Vec<GroupView>, String> {
        let connection = self.lock()?;
        let mut statement = connection
            .prepare(
                "SELECT id, name, engine, description, space_id IS NULL FROM database_groups
                 WHERE space_id IS NULL OR (space_id = ?1 AND project = ?2) ORDER BY position, id",
            )
            .map_err(text)?;
        let rows = statement
            .query_map(params![space_id, project.unwrap_or_default()], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, bool>(4)?,
                ))
            })
            .and_then(Iterator::collect::<Result<Vec<_>, _>>)
            .map_err(text)?;
        rows.into_iter()
            // One of a newer version of the app, which this one does not know.
            .filter_map(|row| Some((Engine::parse(&row.2)?, row)))
            .map(|(engine, (id, name, _, description, shared))| {
                Ok(GroupView {
                    id,
                    name,
                    engine,
                    description,
                    shared,
                    connections: connections_of(&connection, id)?,
                })
            })
            .collect()
    }

    pub fn save_database_group(
        &self,
        space_id: i64,
        project: Option<&str>,
        input: &GroupInput,
    ) -> Result<i64, String> {
        let name = required("Name", &input.name)?;
        let space = (!input.shared).then_some(space_id);
        let project = project
            .filter(|_| !input.shared)
            .unwrap_or_default()
            .to_owned();
        let engine = input.engine.as_str();
        let description = input.description.trim();
        let connection = self.lock()?;
        if let Some(id) = input.id {
            let changed = connection
                .execute(
                    "UPDATE database_groups SET space_id = ?1, project = ?2, name = ?3, engine = ?4,
                     description = ?5 WHERE id = ?6",
                    params![space, project, name, engine, description, id],
                )
                .map_err(text)?;
            // The name and the engine of the group are part of what its tabs show.
            connection
                .execute(
                    "UPDATE database_connections SET revision = revision + 1 WHERE group_id = ?1",
                    [id],
                )
                .map_err(text)?;
            return exists(changed, id);
        }
        connection
            .execute(
                "INSERT INTO database_groups (space_id, project, name, engine, description, position)
                 SELECT ?1, ?2, ?3, ?4, ?5, COALESCE(MAX(position) + 1, 0) FROM database_groups",
                params![space, project, name, engine, description],
            )
            .map_err(text)?;
        Ok(connection.last_insert_rowid())
    }

    /// Takes its connections along, and returns their ids.
    pub fn remove_database_group(&self, id: i64) -> Result<Vec<i64>, String> {
        let connection = self.lock()?;
        let connections = connections_of(&connection, id)?;
        connection
            .execute("DELETE FROM database_groups WHERE id = ?1", [id])
            .map_err(text)?;
        Ok(connections.into_iter().map(|item| item.id).collect())
    }

    pub fn reorder_database_groups(&self, order: &[i64]) -> Result<(), String> {
        self.reorder(
            "UPDATE database_groups SET position = ?1 WHERE id = ?2",
            order,
        )
    }

    pub fn save_database_connection(&self, input: &ConnectionInput) -> Result<i64, String> {
        let environment = required("Environment", &input.environment)?;
        let host = required("Host", &input.host)?;
        let (username, database) = (input.username.trim(), input.database.trim());
        let parameters = input.parameters.trim();
        let mut connection = self.lock()?;
        let transaction = connection.transaction().map_err(text)?;
        let engine = engine_of(&transaction, input.group_id)?;
        engine.url(host, input.port, database)?;
        engine.properties(parameters)?;
        let saved = match input.id {
            Some(id) => transaction
                .execute(
                    "UPDATE database_connections SET environment = ?1, host = ?2, port = ?3,
                     username = ?4, database = ?5, parameters = ?6, read_only = ?7,
                     revision = revision + 1
                     WHERE id = ?8 AND group_id = ?9",
                    params![
                        environment,
                        host,
                        input.port,
                        username,
                        database,
                        parameters,
                        input.read_only,
                        id,
                        input.group_id
                    ],
                )
                .map(|changed| (changed, id)),
            None => transaction
                .execute(
                    "INSERT INTO database_connections
                     (environment, host, port, username, database, parameters, read_only, group_id, position)
                     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, COALESCE(MAX(position) + 1, 0)
                     FROM database_connections WHERE group_id = ?8",
                    params![
                        environment,
                        host,
                        input.port,
                        username,
                        database,
                        parameters,
                        input.read_only,
                        input.group_id
                    ],
                )
                .map(|changed| (changed, transaction.last_insert_rowid())),
        };
        let (changed, id) = saved.map_err(|error| {
            if error.sqlite_error_code() == Some(ErrorCode::ConstraintViolation) {
                format!("“{environment}” already exists in this DB group")
            } else {
                text(error)
            }
        })?;
        exists(changed, id)?;
        if let Some(password) = &input.password {
            let statement = if password.is_empty() {
                "DELETE FROM database_passwords WHERE connection_id = ?1 AND ?2 = ''"
            } else {
                "INSERT OR REPLACE INTO database_passwords (connection_id, password) VALUES (?1, ?2)"
            };
            transaction
                .execute(statement, params![id, password])
                .map_err(text)?;
        }
        transaction.commit().map_err(text)?;
        Ok(id)
    }

    pub fn remove_database_connection(&self, id: i64) -> Result<(), String> {
        self.lock()?
            .execute("DELETE FROM database_connections WHERE id = ?1", [id])
            .map(|_| ())
            .map_err(text)
    }

    pub fn reorder_database_connections(&self, order: &[i64]) -> Result<(), String> {
        self.reorder(
            "UPDATE database_connections SET position = ?1 WHERE id = ?2",
            order,
        )
    }

    /// Everything that is needed to connect, with the password.
    pub fn database_connection(&self, id: i64) -> Result<ConnectionInput, String> {
        self.lock()?
            .query_row(
                "SELECT group_id, environment, host, port, username, password, database, parameters,
                 read_only FROM database_connections
                 LEFT JOIN database_passwords ON connection_id = database_connections.id
                 WHERE database_connections.id = ?1",
                [id],
                |row| {
                    Ok(ConnectionInput {
                        id: Some(id),
                        group_id: row.get(0)?,
                        environment: row.get(1)?,
                        host: row.get(2)?,
                        port: row.get(3)?,
                        username: row.get(4)?,
                        password: row.get(5)?,
                        database: row.get(6)?,
                        parameters: row.get(7)?,
                        read_only: row.get(8)?,
                    })
                },
            )
            .optional()
            .map_err(text)?
            .ok_or_else(|| "this connection was removed".to_owned())
    }

    /// Fails when the connection is not the one any more that a tab was opened with.
    pub fn check_database_revision(&self, id: i64, revision: i64) -> Result<(), String> {
        let current: Option<i64> = self
            .lock()?
            .query_row(
                "SELECT revision FROM database_connections WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()
            .map_err(text)?;
        match current {
            Some(current) if current == revision => Ok(()),
            Some(_) => Err(
                "this connection was changed since the tab was opened: open it again".to_owned(),
            ),
            None => Err("this connection was removed".to_owned()),
        }
    }

    pub fn database_engine(&self, group_id: i64) -> Result<Engine, String> {
        engine_of(&*self.lock()?, group_id)
    }

    fn reorder(&self, statement: &str, order: &[i64]) -> Result<(), String> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction().map_err(text)?;
        for (position, id) in (0_i64..).zip(order) {
            transaction
                .execute(statement, params![position, id])
                .map_err(text)?;
        }
        transaction.commit().map_err(text)
    }
}

fn connections_of(connection: &Connection, group: i64) -> Result<Vec<ConnectionView>, String> {
    let mut statement = connection
        .prepare(
            "SELECT id, environment, host, port, username, database, parameters, read_only, revision,
             EXISTS (SELECT 1 FROM database_passwords WHERE connection_id = id)
             FROM database_connections WHERE group_id = ?1 ORDER BY position, id",
        )
        .map_err(text)?;
    statement
        .query_map([group], |row| {
            Ok(ConnectionView {
                id: row.get(0)?,
                environment: row.get(1)?,
                host: row.get(2)?,
                port: row.get(3)?,
                username: row.get(4)?,
                database: row.get(5)?,
                parameters: row.get(6)?,
                read_only: row.get(7)?,
                revision: row.get(8)?,
                has_password: row.get(9)?,
            })
        })
        .and_then(Iterator::collect)
        .map_err(text)
}

fn engine_of(connection: &Connection, group: i64) -> Result<Engine, String> {
    connection
        .query_row(
            "SELECT engine FROM database_groups WHERE id = ?1",
            [group],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(text)?
        .and_then(|engine| Engine::parse(&engine))
        .ok_or_else(|| "this DB group was removed".to_owned())
}

fn required<'a>(label: &str, value: &'a str) -> Result<&'a str, String> {
    let value = value.trim();
    if value.is_empty() {
        return Err(format!("{label} is required"));
    }
    Ok(value)
}

fn exists(changed: usize, id: i64) -> Result<i64, String> {
    if changed == 0 {
        return Err("this was removed meanwhile".to_owned());
    }
    Ok(id)
}
