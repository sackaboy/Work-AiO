//! Parts of the app that can be turned on and off. For now these are the ones that come with it.

use std::collections::HashMap;

use rusqlite::params;
use serde::Serialize;

use crate::repository::Repository;

pub const CURL: &str = "curl";

/// Id, name and description of the plugins that come with the app.
const BUILT_IN: [(&str, &str, &str); 1] = [(
    CURL,
    "Curl",
    "Keeps and sends HTTP requests, also from the controllers and clients in Java and Kotlin code.",
)];

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Plugin {
    pub id: String,
    pub name: String,
    pub description: String,
    pub enabled: bool,
}

impl Repository {
    pub fn list_plugins(&self) -> Result<Vec<Plugin>, String> {
        let connection = self.lock()?;
        let decided = connection
            .prepare("SELECT id, enabled FROM plugins")
            .and_then(|mut statement| {
                statement
                    .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                    .collect::<Result<HashMap<String, bool>, _>>()
            })
            .map_err(|error| error.to_string())?;
        Ok(BUILT_IN
            .iter()
            .map(|(id, name, description)| Plugin {
                id: (*id).to_owned(),
                name: (*name).to_owned(),
                description: (*description).to_owned(),
                enabled: decided.get(*id).copied().unwrap_or(true),
            })
            .collect())
    }

    fn plugin(&self, id: &str) -> Result<Plugin, String> {
        self.list_plugins()?
            .into_iter()
            .find(|plugin| plugin.id == id)
            .ok_or_else(|| format!("there is no plugin {id}"))
    }

    pub fn set_plugin_enabled(&self, id: &str, enabled: bool) -> Result<(), String> {
        self.plugin(id)?;
        self.lock()?
            .execute(
                "INSERT OR REPLACE INTO plugins (id, enabled) VALUES (?1, ?2)",
                params![id, enabled],
            )
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    /// The commands of a plugin begin with this, as the page can still show what was turned off.
    pub fn require_plugin(&self, id: &str) -> Result<(), String> {
        let plugin = self.plugin(id)?;
        if plugin.enabled {
            Ok(())
        } else {
            Err(format!(
                "{} is turned off. Turn it on in Settings.",
                plugin.name
            ))
        }
    }
}
