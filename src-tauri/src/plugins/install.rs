//! Installs plugins from GitHub, much as Go does with modules: the path of the repository is the
//! name, a git tag is the version, and the commit of each version is kept. Nothing of the
//! repository is run.

use std::{
    fs,
    path::{Path, PathBuf},
    sync::{LazyLock, PoisonError},
};

use regex::Regex;
use rusqlite::{OptionalExtension, params};
use serde::Serialize;
use uuid::Uuid;

use super::{Plugins, manifest::Manifest};
use crate::{git_branches::text, git_changes::git, repository::Repository};

const HOST: &str = "github.com";
const MAX_FILES: usize = 2000;
const MAX_BYTES: u64 = 20 * 1024 * 1024;

static SOURCE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^(?:https://)?github\.com/([A-Za-z0-9][A-Za-z0-9-]*)/([A-Za-z0-9_][\w.-]*?)(?:\.git)?/?(?:@(\S+))?$",
    )
    .expect("a valid pattern")
});
static VERSION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^v?(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$")
        .expect("a valid pattern")
});

/// Where a plugin comes from: `github.com/owner/repo@v1.2.0`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Source {
    /// In small letters, as GitHub does not tell them apart.
    pub id: String,
    /// The newest one when it is not given.
    pub version: Option<String>,
}

impl Source {
    pub fn parse(text: &str) -> Result<Self, String> {
        let found = SOURCE.captures(text.trim()).ok_or(
            "enter where the plugin is, such as github.com/owner/repo or github.com/owner/repo@v1.2.0",
        )?;
        let version = found
            .get(3)
            .map(|version| version.as_str())
            .filter(|version| *version != "latest");
        if let Some(version) = version.filter(|version| !VERSION.is_match(version)) {
            return Err(format!("{version} is not a version such as v1.2.0"));
        }
        Ok(Self {
            id: format!("{HOST}/{}/{}", &found[1], &found[2]).to_lowercase(),
            version: version.map(str::to_owned),
        })
    }
}

/// What the user is shown before a plugin is installed.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Preview {
    /// Names what was downloaded, so that this is what gets installed.
    pub token: String,
    pub id: String,
    pub version: String,
    pub commit: String,
    pub manifest: Manifest,
    /// The version that is installed now.
    pub replaces: Option<String>,
    /// Whether it starts other programs than that one.
    pub commands_changed: bool,
}

pub(super) struct Pending {
    preview: Preview,
    folder: PathBuf,
}

/// To compare versions. One with something after a `-` comes before the real one.
fn number_of(version: &str) -> Option<(u64, u64, u64, bool)> {
    let found = VERSION.captures(version)?;
    let part = |index: usize| found[index].parse().ok();
    Some((part(1)?, part(2)?, part(3)?, found.get(4).is_none()))
}

/// Versions with something after a `-` are only taken when they are named.
fn newest(tags: &[(String, String)]) -> Option<&(String, String)> {
    tags.iter()
        .filter(|(tag, _)| number_of(tag).is_some_and(|(.., is_release)| is_release))
        .max_by_key(|(tag, _)| number_of(tag))
}

impl Plugins {
    fn staging(&self) -> PathBuf {
        self.folder.join(".staging")
    }

    /// Downloads a version for the user to look at. It replaces what was downloaded before
    /// and not installed.
    pub fn prepare(&self, repository: &Repository, source: &str) -> Result<Preview, String> {
        let source = Source::parse(source)?;
        // Held to the end, so that two downloads do not get into each other's way.
        let mut pending = self.pending.lock().unwrap_or_else(PoisonError::into_inner);
        *pending = None;
        let staging = self.staging();
        if staging.exists() {
            fs::remove_dir_all(&staging).map_err(|error| error.to_string())?;
        }
        fs::create_dir_all(&staging).map_err(|error| error.to_string())?;
        let token = Uuid::new_v4().to_string();
        let folder = staging.join(&token);
        let preview = self.download(repository, &source, &folder, token);
        match &preview {
            Ok(preview) => {
                *pending = Some(Pending {
                    preview: preview.clone(),
                    folder,
                });
            }
            Err(_) => {
                let _ = fs::remove_dir_all(&staging);
            }
        }
        preview
    }

    fn download(
        &self,
        repository: &Repository,
        source: &Source,
        folder: &Path,
        token: String,
    ) -> Result<Preview, String> {
        let id = &source.id;
        let address = format!("{}{}", self.base, id.trim_start_matches(HOST));
        let installed = repository.installed_plugin(id)?;
        let found = self.find_version(&address, source);
        if let Some(Installed { version: now, .. }) = &installed
            && source.version.is_none()
        {
            // Without a release the installed one can still be the newest there is.
            let release = found.as_ref().ok().and_then(|(tag, _)| number_of(tag));
            if number_of(now).is_some_and(|(.., is_release)| !is_release)
                && release < number_of(now)
            {
                return Err(format!(
                    "{id}@{now} is installed, and there is no newer release"
                ));
            }
        }
        let (version, commit) = found?;
        // One that cannot be read any more has nothing to compare with, and can be repaired.
        let before = Manifest::read(&self.folder_of(id)).ok();
        if before.is_some()
            && installed
                .as_ref()
                .is_some_and(|installed| installed.version == version)
        {
            return Err(format!("{id}@{version} is installed already"));
        }
        if let Some(known) = repository.plugin_commit(id, &version)?
            && known != commit
        {
            return Err(format!(
                "{id}@{version} is not what it was when it was installed before: its author moved the tag from {} to {}. Choose another version.",
                short(&known),
                short(&commit)
            ));
        }
        let mut clone = git(&self.staging());
        clone
            // Hooks that the user's git puts into new repositories would run.
            .args(["-c", "core.hooksPath=/dev/null"])
            .args([
                "-c",
                "core.autocrlf=false",
                "-c",
                "advice.detachedHead=false",
            ])
            .args([
                "clone",
                "--quiet",
                "--depth",
                "1",
                "--no-recurse-submodules",
            ])
            .args(["--branch", &version, "--", &address])
            .arg(folder)
            .env("GIT_LFS_SKIP_SMUDGE", "1");
        text(&mut clone)?;
        let head = text(git(folder).args(["rev-parse", "HEAD"]))?;
        // A branch can have the name of a tag, and git would take that.
        if head.trim() != commit {
            return Err(format!("{version} of {id} is not only a tag"));
        }
        fs::remove_dir_all(folder.join(".git")).map_err(|error| error.to_string())?;
        check_files(folder)?;

        let manifest = Manifest::read(folder)?;
        Ok(Preview {
            token,
            id: id.clone(),
            version,
            commit,
            commands_changed: installed.is_some()
                && before.is_none_or(|before| before.programs() != manifest.programs()),
            replaces: installed.map(|installed| installed.version),
            manifest,
        })
    }

    /// The tag to take and its commit.
    fn find_version(&self, address: &str, source: &Source) -> Result<(String, String), String> {
        let id = &source.id;
        let list = text(git(&self.staging()).args(["ls-remote", "--tags", "--", address]))?;
        let mut tags: Vec<(String, String)> = Vec::new();
        for line in list.lines() {
            let Some((commit, name)) = line.split_once("\trefs/tags/") else {
                continue;
            };
            // After a tag with a message comes the commit that it is for.
            match name.strip_suffix("^{}") {
                Some(name) => {
                    if let Some(tag) = tags.iter_mut().find(|(tag, _)| tag == name) {
                        commit.clone_into(&mut tag.1);
                    }
                }
                None => tags.push((name.to_owned(), commit.to_owned())),
            }
        }
        let newest = newest(&tags);
        match &source.version {
            None => newest.cloned().ok_or_else(|| {
                format!("{id} has no version yet: it needs a git tag such as v1.0.0")
            }),
            Some(version) => tags
                .iter()
                .find(|(tag, _)| tag == version)
                .cloned()
                .ok_or_else(|| match newest {
                    Some((newest, _)) => {
                        format!("{id} has no version {version}; the newest one is {newest}")
                    }
                    None => format!("{id} has no version {version}"),
                }),
        }
    }

    /// Installs what was downloaded last, if that is what `token` names. A new plugin is on.
    pub fn install(&self, repository: &Repository, token: &str) -> Result<(), String> {
        let mut pending = self.pending.lock().unwrap_or_else(PoisonError::into_inner);
        let Pending { preview, folder } = pending
            .take_if(|pending| pending.preview.token == token)
            .ok_or("this download is gone; get the plugin again")?;
        let id = &preview.id;
        self.stop(id);
        let place = self.folder_of(id);
        let old = self.staging().join("old");
        let had_one = place.exists();
        let failed = |error: std::io::Error| error.to_string();
        if let Some(parent) = place.parent() {
            fs::create_dir_all(parent).map_err(failed)?;
        }
        if had_one {
            fs::rename(&place, &old).map_err(failed)?;
        }
        let done = fs::rename(&folder, &place)
            .map_err(failed)
            .and_then(|()| repository.keep_plugin(id, &preview.version, &preview.commit));
        if done.is_err() {
            // Back to how it was: the files have to be those of the version that is written down.
            let _ = fs::remove_dir_all(&place);
            if had_one {
                let _ = fs::rename(&old, &place);
            }
        }
        let _ = fs::remove_dir_all(self.staging());
        done
    }

    /// Removes a plugin with what its panels kept.
    pub fn remove(&self, repository: &Repository, id: &str) -> Result<(), String> {
        repository
            .installed_plugin(id)?
            .ok_or_else(|| format!("{id} is not installed"))?;
        self.stop(id);
        repository.forget_plugin(id)?;
        let place = self.folder_of(id);
        if place.exists() {
            fs::remove_dir_all(place).map_err(|error| error.to_string())?;
        }
        Ok(())
    }
}

fn short(commit: &str) -> &str {
    commit.get(..10).unwrap_or(commit)
}

/// Links could lead anywhere on this computer.
fn check_files(folder: &Path) -> Result<(), String> {
    let mut folders = vec![folder.to_owned()];
    let (mut count, mut size) = (0, 0);
    while let Some(next) = folders.pop() {
        for entry in fs::read_dir(&next).map_err(|error| error.to_string())? {
            let place = entry.map_err(|error| error.to_string())?.path();
            let file = place
                .symlink_metadata()
                .map_err(|error| error.to_string())?;
            if file.is_dir() {
                folders.push(place);
            } else if file.is_file() {
                size += file.len();
            } else {
                let name = place.strip_prefix(folder).unwrap_or(&place);
                return Err(format!(
                    "{} is a link, which a plugin cannot have",
                    name.display()
                ));
            }
            count += 1;
            if count > MAX_FILES || size > MAX_BYTES {
                return Err(format!(
                    "this repository is too large for a plugin: it can have {MAX_FILES} files and {} MB",
                    MAX_BYTES / 1024 / 1024
                ));
            }
        }
    }
    Ok(())
}

/// A plugin that was installed, as it is written down.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Installed {
    pub id: String,
    pub version: String,
    pub enabled: bool,
}

impl Repository {
    pub fn installed_plugins(&self) -> Result<Vec<Installed>, String> {
        self.lock()?
            .prepare(
                "SELECT id, version, enabled FROM plugins WHERE version IS NOT NULL ORDER BY id",
            )
            .and_then(|mut statement| {
                statement
                    .query_map([], |row| {
                        Ok(Installed {
                            id: row.get(0)?,
                            version: row.get(1)?,
                            enabled: row.get(2)?,
                        })
                    })?
                    .collect()
            })
            .map_err(|error| error.to_string())
    }

    pub fn installed_plugin(&self, id: &str) -> Result<Option<Installed>, String> {
        let all = self.installed_plugins()?;
        Ok(all.into_iter().find(|plugin| plugin.id == id))
    }

    fn plugin_commit(&self, id: &str, version: &str) -> Result<Option<String>, String> {
        self.lock()?
            .query_row(
                "SELECT commit_hash FROM plugin_versions WHERE id = ?1 AND version = ?2",
                [id, version],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())
    }

    /// An update leaves the plugin on or off, as it was.
    fn keep_plugin(&self, id: &str, version: &str, commit: &str) -> Result<(), String> {
        let mut connection = self.lock()?;
        let write = |connection: &mut rusqlite::Connection| {
            let transaction = connection.transaction()?;
            transaction.execute(
                "INSERT INTO plugins (id, enabled, version) VALUES (?1, 1, ?2)
                 ON CONFLICT (id) DO UPDATE SET version = excluded.version",
                [id, version],
            )?;
            transaction.execute(
                "INSERT OR IGNORE INTO plugin_versions (id, version, commit_hash) VALUES (?1, ?2, ?3)",
                params![id, version, commit],
            )?;
            transaction.commit()
        };
        write(&mut connection).map_err(|error| error.to_string())
    }

    fn forget_plugin(&self, id: &str) -> Result<(), String> {
        let mut connection = self.lock()?;
        let write = |connection: &mut rusqlite::Connection| {
            let transaction = connection.transaction()?;
            transaction.execute("DELETE FROM plugins WHERE id = ?1", [id])?;
            transaction.execute("DELETE FROM plugin_data WHERE id = ?1", [id])?;
            transaction.commit()
        };
        write(&mut connection).map_err(|error| error.to_string())
    }
}
