//! Parts of the app that can be turned on and off: those that come with it, and those that the
//! user installed from GitHub. What an installed one adds is declared in its `plugin.json`.

pub mod breakpoints;
pub mod install;
pub mod manifest;
pub mod page;
pub mod run;
pub mod service;

use std::{
    collections::{BTreeMap, HashMap},
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

use rusqlite::{OptionalExtension, params};
use serde::Serialize;
use serde_json::Value;

use self::{
    breakpoints::Breakpoints,
    install::Pending,
    manifest::Manifest,
    run::{Done, Problem, Runs, Values, problems},
    service::Services,
};
use crate::{files, repository::Repository};

pub const CURL: &str = "curl";

const MAX_KEY: usize = 200;
const MAX_VALUE: usize = 1024 * 1024;
/// Arguments of programs cannot be much longer.
const MAX_INPUT: usize = 64 * 1024;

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
    /// Only of one that was installed.
    pub version: Option<String>,
    /// Why it adds nothing although it is on.
    pub problem: Option<String>,
    pub manifest: Option<Manifest>,
}

/// The plugins that were installed, and what runs of them.
pub struct Plugins {
    folder: PathBuf,
    /// Where repositories are, which is GitHub except in tests.
    base: String,
    pending: Mutex<Option<Pending>>,
    runs: Runs,
    pub services: Services,
    pub breakpoints: Breakpoints,
    /// The plugin that each address of a page is for.
    pages: Mutex<HashMap<String, String>>,
}

impl Plugins {
    pub fn new(data_dir: &Path) -> Self {
        Self::with_base(data_dir, "https://github.com")
    }

    pub fn with_base(data_dir: &Path, base: &str) -> Self {
        Self {
            folder: data_dir.join("plugins"),
            base: base.to_owned(),
            pending: Mutex::default(),
            runs: Runs::default(),
            services: Services::default(),
            breakpoints: Breakpoints::new(data_dir.join("breakpoints")),
            pages: Mutex::default(),
        }
    }

    /// Only for an id that `Source` made or that is written down.
    fn folder_of(&self, id: &str) -> PathBuf {
        self.folder.join(id)
    }

    /// One that is broken is listed too, with the reason.
    pub fn list(&self, repository: &Repository) -> Result<Vec<Plugin>, String> {
        let mut plugins = repository.list_plugins()?;
        for installed in repository.installed_plugins()? {
            let read = Manifest::read(&self.folder_of(&installed.id));
            let (manifest, problem) = match read {
                Ok(manifest) => (Some(manifest), None),
                Err(problem) => (None, Some(problem)),
            };
            plugins.push(Plugin {
                name: manifest
                    .as_ref()
                    .map_or_else(|| installed.id.clone(), |manifest| manifest.name.clone()),
                description: manifest
                    .as_ref()
                    .map(|manifest| manifest.description.clone())
                    .unwrap_or_default(),
                id: installed.id,
                enabled: installed.enabled,
                version: Some(installed.version),
                problem,
                manifest,
            });
        }
        Ok(plugins)
    }

    /// The folder of an installed plugin that is on, and what it declares.
    fn active(&self, repository: &Repository, id: &str) -> Result<(PathBuf, Manifest), String> {
        let installed = repository
            .installed_plugin(id)?
            .ok_or_else(|| format!("{id} is not installed"))?;
        if !installed.enabled {
            return Err(turned_off(id));
        }
        let folder = self.folder_of(id);
        let manifest = Manifest::read(&folder)?;
        Ok((folder, manifest))
    }

    /// Ends what a plugin runs in the background, and takes its pages away.
    pub fn stop(&self, id: &str) {
        self.runs.stop(Some(id));
        self.services.stop(Some(id));
        self.pages
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .retain(|_, owner| owner != id);
    }

    pub fn stop_all(&self) {
        self.runs.stop(None);
        self.services.stop(None);
    }

    /// What a command starts, for a terminal. `file` is a path in the project, and `input` what
    /// a panel sends along.
    #[allow(clippy::too_many_arguments)]
    pub fn command(
        &self,
        repository: &Repository,
        id: &str,
        command: &str,
        directory: &Path,
        file: Option<&str>,
        line: Option<usize>,
        input: &str,
    ) -> Result<Vec<String>, String> {
        if input.contains('\0') || input.len() > MAX_INPUT {
            return Err(format!(
                "the input must be a text of {MAX_INPUT} bytes at most"
            ));
        }
        let (plugin, manifest) = self.active(repository, id)?;
        let command = manifest
            .commands
            .iter()
            .find(|item| item.id == command)
            .ok_or_else(|| format!("{id} has no command {command}"))?;
        let file = file
            .map(|file| files::locate_entry(directory, file))
            .transpose()?;
        Values {
            project: directory,
            plugin: &plugin,
            file: file.as_deref(),
            line,
            input,
            breakpoints: Some(&self.breakpoints.file_of(directory)),
        }
        .fill(&command.run)
    }

    /// Runs a command in the background for a panel. It reads `input`.
    pub fn run_task(
        &self,
        repository: &Repository,
        id: &str,
        command: &str,
        directory: &Path,
        input: String,
    ) -> Result<Done, String> {
        let arguments = self.command(repository, id, command, directory, None, None, "")?;
        self.runs.run(id, &arguments, directory, Some(input), || {
            is_on(repository, id)
        })
    }

    /// The problems that a check finds in a file, as it is on disk.
    pub fn run_check(
        &self,
        repository: &Repository,
        id: &str,
        check: &str,
        directory: &Path,
        file: &str,
    ) -> Result<Vec<Problem>, String> {
        let (plugin, manifest) = self.active(repository, id)?;
        let check = manifest
            .checks
            .iter()
            .find(|item| item.id == check)
            .ok_or_else(|| format!("{id} has no check {check}"))?;
        let place = files::locate_entry(directory, file)?;
        let arguments = Values {
            project: directory,
            plugin: &plugin,
            file: Some(&place),
            line: None,
            input: "",
            breakpoints: None,
        }
        .fill(&check.run)?;
        self.runs
            .run(id, &arguments, directory, None, || is_on(repository, id))
            .and_then(|done| {
                let real = place.canonicalize().map_err(|error| error.to_string())?;
                problems(check, &done, directory, &real)
            })
            .map_err(|error| format!("{}: {error}", check.title))
    }

    /// Asks the service of a plugin about a project. What is asked is between the page and the
    /// plugin, but not which project it is.
    pub fn ask(
        &self,
        repository: &Repository,
        id: &str,
        directory: &Path,
        mut question: Value,
    ) -> Result<Value, String> {
        if !question.is_object() {
            return Err("a question has to be an object".to_owned());
        }
        let (plugin, manifest) = self.active(repository, id)?;
        let service = manifest
            .service
            .ok_or_else(|| format!("{id} has no service"))?;
        let arguments = Values {
            project: directory,
            plugin: &plugin,
            file: None,
            line: None,
            input: "",
            breakpoints: None,
        }
        .fill(&service.run)?;
        // The window names files from the top of the repository, which can be above the project.
        if let Some(path) = question["path"].as_str() {
            let place = files::project_root(directory)?.join(path);
            question["path"] = place.to_string_lossy().into();
        }
        question["project"] = directory.to_string_lossy().into();
        let mut answer = self
            .services
            .ask(id, &arguments, &plugin, question, || is_on(repository, id))
            .map_err(|error| format!("{}: {error}", service.title))?;
        // And it gets a place in the project back in the same way.
        if let Some(place) = answer["place"].as_str().map(PathBuf::from) {
            let root = files::project_root(directory)?;
            let inside = place.strip_prefix(&root).map_err(|_| {
                format!(
                    "{}: {} is not in the project",
                    service.title,
                    place.display()
                )
            })?;
            answer["path"] = inside.to_string_lossy().into();
        }
        Ok(answer)
    }

    /// The icons of a plugin as addresses for pictures, by the files that they are for.
    pub fn icons(
        &self,
        repository: &Repository,
        id: &str,
    ) -> Result<BTreeMap<String, String>, String> {
        let (folder, manifest) = self.active(repository, id)?;
        manifest
            .icons
            .into_iter()
            .map(|(files, icon)| Ok((files, read_picture(&folder.join(icon))?)))
            .collect()
    }

    /// The same for what the plugin can create, in the order of its items.
    pub fn new_icons(
        &self,
        repository: &Repository,
        id: &str,
    ) -> Result<Vec<Option<String>>, String> {
        let (folder, manifest) = self.active(repository, id)?;
        let items = manifest.creates.map(|creates| creates.items);
        items
            .unwrap_or_default()
            .into_iter()
            .map(|item| {
                item.icon
                    .map(|icon| read_picture(&folder.join(icon)))
                    .transpose()
            })
            .collect()
    }

    /// What a panel kept under `key`.
    pub fn data(
        &self,
        repository: &Repository,
        id: &str,
        key: &str,
    ) -> Result<Option<String>, String> {
        self.active(repository, id)?;
        repository
            .lock()?
            .query_row(
                "SELECT value FROM plugin_data WHERE id = ?1 AND key = ?2",
                [id, key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())
    }

    /// Without a value, the key is removed.
    pub fn set_data(
        &self,
        repository: &Repository,
        id: &str,
        key: &str,
        value: Option<&str>,
    ) -> Result<(), String> {
        self.active(repository, id)?;
        if key.is_empty() || key.len() > MAX_KEY {
            return Err(format!("a key must have 1 to {MAX_KEY} bytes"));
        }
        if value.is_some_and(|value| value.len() > MAX_VALUE) {
            return Err("a value can have 1 MB at most".to_owned());
        }
        let connection = repository.lock()?;
        match value {
            Some(value) => connection.execute(
                "INSERT OR REPLACE INTO plugin_data (id, key, value) VALUES (?1, ?2, ?3)",
                [id, key, value],
            ),
            None => connection.execute(
                "DELETE FROM plugin_data WHERE id = ?1 AND key = ?2",
                [id, key],
            ),
        }
        .map(drop)
        .map_err(|error| error.to_string())
    }
}

fn read_picture(place: &Path) -> Result<String, String> {
    let bytes = fs::read(place).map_err(|error| error.to_string())?;
    Ok(picture(&bytes))
}

/// As a picture an SVG file can neither run scripts nor load anything.
fn picture(svg: &[u8]) -> String {
    let mut address = String::from("data:image/svg+xml,");
    for byte in svg {
        if byte.is_ascii_alphanumeric() {
            address.push(char::from(*byte));
        } else {
            address.push_str(&format!("%{byte:02X}"));
        }
    }
    address
}

fn is_on(repository: &Repository, id: &str) -> bool {
    let installed = repository.installed_plugin(id);
    installed.is_ok_and(|plugin| plugin.is_some_and(|plugin| plugin.enabled))
}

fn turned_off(name: &str) -> String {
    format!("{name} is turned off. Turn it on in Settings.")
}

impl Repository {
    /// Those that come with the app.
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
                version: None,
                problem: None,
                manifest: None,
            })
            .collect())
    }

    pub fn set_plugin_enabled(&self, id: &str, enabled: bool) -> Result<(), String> {
        let is_built_in = BUILT_IN.iter().any(|(built_in, ..)| *built_in == id);
        if !is_built_in && self.installed_plugin(id)?.is_none() {
            return Err(format!("there is no plugin {id}"));
        }
        self.lock()?
            .execute(
                "INSERT INTO plugins (id, enabled) VALUES (?1, ?2)
                 ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled",
                params![id, enabled],
            )
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    /// The commands of a plugin that comes with the app begin with this, as the page can still
    /// show what was turned off.
    pub fn require_plugin(&self, id: &str) -> Result<(), String> {
        let plugin = self
            .list_plugins()?
            .into_iter()
            .find(|plugin| plugin.id == id)
            .ok_or_else(|| format!("there is no plugin {id}"))?;
        if plugin.enabled {
            Ok(())
        } else {
            Err(turned_off(&plugin.name))
        }
    }
}
