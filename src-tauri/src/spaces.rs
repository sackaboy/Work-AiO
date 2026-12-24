//! Spaces of Carson CLI: the folders in which terminals open. Only the list is
//! stored; projects inside a folder and git branches are read from disk.

use std::path::{Path, PathBuf};

use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

use crate::repository::Repository;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SpaceKind {
    Project,
    /// Holds projects: the git repositories directly inside it.
    Folder,
}

impl SpaceKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Project => "project",
            Self::Folder => "folder",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Space {
    pub id: i64,
    pub name: String,
    pub path: PathBuf,
    pub kind: SpaceKind,
    /// Pinned repositories of a folder, each with its place among all pins. An
    /// empty name is the space itself.
    pub pinned: Vec<(String, i64)>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct ProjectView {
    pub name: String,
    /// For display only: the home folder is shortened to `~`.
    pub path: String,
    pub branch: Option<String>,
    /// Kept at the top of the list.
    pub pinned: bool,
    /// Pinned projects are listed from the lowest to the highest.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pin_order: Option<i64>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct SpaceView {
    pub id: i64,
    pub kind: SpaceKind,
    /// The folder was moved, deleted or is on a disk that is not connected.
    pub missing: bool,
    #[serde(flatten)]
    pub project: ProjectView,
    /// Empty unless the space is a folder.
    pub projects: Vec<ProjectView>,
}

impl Space {
    pub fn view(&self) -> SpaceView {
        let is_folder = self.kind == SpaceKind::Folder;
        SpaceView {
            id: self.id,
            kind: self.kind,
            missing: !self.path.is_dir(),
            project: ProjectView {
                name: self.name.clone(),
                path: display_path(&self.path),
                branch: if is_folder {
                    None
                } else {
                    current_branch(&self.path)
                },
                pinned: self.pin_order("").is_some(),
                pin_order: self.pin_order(""),
            },
            projects: if is_folder {
                repositories_in(&self.path)
                    .into_iter()
                    .map(|name| {
                        let path = self.path.join(&name);
                        ProjectView {
                            path: display_path(&path),
                            branch: current_branch(&path),
                            pinned: self.pin_order(&name).is_some(),
                            pin_order: self.pin_order(&name),
                            name,
                        }
                    })
                    .collect()
            } else {
                vec![]
            },
        }
    }

    fn pin_order(&self, project: &str) -> Option<i64> {
        self.pinned
            .iter()
            .find(|(name, _)| name == project)
            .map(|(_, order)| *order)
    }

    /// Where a terminal opens. `project` must be one of the listed repositories,
    /// so a name such as `../other` cannot lead out of the folder.
    pub fn directory(&self, project: Option<&str>) -> Result<PathBuf, String> {
        let path = match (self.kind, project) {
            (SpaceKind::Project, None) => self.path.clone(),
            (SpaceKind::Folder, Some(name))
                if repositories_in(&self.path)
                    .iter()
                    .any(|found| found == name) =>
            {
                self.path.join(name)
            }
            _ => return Err("this project is no longer in the folder".to_owned()),
        };
        if path.is_dir() {
            Ok(path)
        } else {
            Err(format!("{} does not exist", display_path(&path)))
        }
    }
}

/// Names of the git repositories directly inside `folder`, in alphabetical order.
fn repositories_in(folder: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.path().join(".git").exists())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .collect();
    names.sort_by_key(|name| name.to_lowercase());
    names
}

/// Top folder of the repository that contains `directory`.
pub fn repository_root(directory: &Path) -> Option<PathBuf> {
    directory
        .ancestors()
        .find(|ancestor| ancestor.join(".git").exists())
        .map(Path::to_owned)
}

/// Branch of the repository that contains `directory`, or a short commit id when
/// no branch is checked out. Read from the file: running git for every project
/// each time the list is shown would be slow.
pub fn current_branch(directory: &Path) -> Option<String> {
    let git = repository_root(directory)?.join(".git");
    // In a worktree or submodule `.git` is a file that points to the real folder.
    let git = if git.is_file() {
        let link = std::fs::read_to_string(&git).ok()?;
        git.parent()?.join(link.strip_prefix("gitdir:")?.trim())
    } else {
        git
    };
    let head = std::fs::read_to_string(git.join("HEAD")).ok()?;
    let head = head.trim();
    match head.strip_prefix("ref: refs/heads/") {
        Some(branch) => Some(branch.to_owned()),
        None => head.get(..7).map(str::to_owned),
    }
}

pub(crate) fn display_path(path: &Path) -> String {
    std::env::var_os("HOME")
        .and_then(|home| path.strip_prefix(home).ok().map(Path::to_owned))
        .map_or_else(
            || path.display().to_string(),
            |rest| Path::new("~").join(rest).display().to_string(),
        )
}

const SELECT_SPACE: &str = "SELECT id, name, path, kind,
    (SELECT json_group_array(json_array(project, position))
     FROM pinned_projects WHERE space_id = spaces.id)
    FROM spaces";

fn read_space(row: &Row<'_>) -> rusqlite::Result<Space> {
    Ok(Space {
        id: row.get(0)?,
        name: row.get(1)?,
        path: PathBuf::from(row.get::<_, String>(2)?),
        kind: match row.get::<_, String>(3)?.as_str() {
            "folder" => SpaceKind::Folder,
            _ => SpaceKind::Project,
        },
        pinned: serde_json::from_str(&row.get::<_, String>(4)?).unwrap_or_default(),
    })
}

impl Repository {
    /// Adding the same folder again returns the space that is already there.
    pub fn add_space(&self, path: &Path, kind: SpaceKind) -> Result<i64, String> {
        if !path.is_dir() {
            return Err("choose a folder".to_owned());
        }
        let name = path.file_name().unwrap_or(path.as_os_str());
        let path = path.to_str().ok_or("this folder name is not supported")?;
        let connection = self.lock()?;
        connection
            .execute(
                "INSERT OR IGNORE INTO spaces (name, path, kind) VALUES (?1, ?2, ?3)",
                params![name.to_string_lossy(), path, kind.as_str()],
            )
            .map_err(|error| error.to_string())?;
        connection
            .query_row(
                "SELECT id FROM spaces WHERE path = ?1 AND kind = ?2",
                params![path, kind.as_str()],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())
    }

    pub fn list_spaces(&self) -> Result<Vec<Space>, String> {
        let connection = self.lock()?;
        let mut statement = connection
            .prepare(&format!("{SELECT_SPACE} ORDER BY id"))
            .map_err(|error| error.to_string())?;
        statement
            .query_map([], read_space)
            .and_then(Iterator::collect)
            .map_err(|error| error.to_string())
    }

    pub fn space(&self, id: i64) -> Result<Space, String> {
        self.lock()?
            .query_row(&format!("{SELECT_SPACE} WHERE id = ?1"), [id], read_space)
            .optional()
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "this space was removed".to_owned())
    }

    pub fn rename_space(&self, id: i64, name: &str) -> Result<(), String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("name is required".to_owned());
        }
        self.lock()?
            .execute(
                "UPDATE spaces SET name = ?1 WHERE id = ?2",
                params![name, id],
            )
            .map(|_| ())
            .map_err(|error| error.to_string())
    }

    /// `project` names a repository inside a folder space. A new pin comes last.
    pub fn pin_project(&self, id: i64, project: Option<&str>, pinned: bool) -> Result<(), String> {
        let statement = if pinned {
            "INSERT OR IGNORE INTO pinned_projects (space_id, project, position)
             SELECT ?1, ?2, COALESCE(MAX(position) + 1, 0) FROM pinned_projects"
        } else {
            "DELETE FROM pinned_projects WHERE space_id = ?1 AND project = ?2"
        };
        self.lock()?
            .execute(statement, params![id, project.unwrap_or_default()])
            .map(|_| ())
            .map_err(|error| error.to_string())
    }

    /// `order` names the pinned projects from the first to the last.
    pub fn reorder_pins(&self, order: &[(i64, Option<String>)]) -> Result<(), String> {
        let mut connection = self.lock()?;
        let transaction = connection
            .transaction()
            .map_err(|error| error.to_string())?;
        for (position, (id, project)) in (0_i64..).zip(order) {
            transaction
                .execute(
                    "UPDATE pinned_projects SET position = ?1 WHERE space_id = ?2 AND project = ?3",
                    params![position, id, project.as_deref().unwrap_or_default()],
                )
                .map_err(|error| error.to_string())?;
        }
        transaction.commit().map_err(|error| error.to_string())
    }

    /// Only takes it off the list; nothing on disk changes.
    pub fn remove_space(&self, id: i64) -> Result<(), String> {
        self.lock()?
            .execute("DELETE FROM spaces WHERE id = ?1", [id])
            .map(|_| ())
            .map_err(|error| error.to_string())
    }
}
