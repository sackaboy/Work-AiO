//! JDBC drivers, downloaded when the user asks for them. They come from where their
//! makers publish them, in the versions that IntelliJ uses too.

use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

use serde::Serialize;
use sha2::{Digest, Sha256};

use super::engine::Engine;

const MAVEN: &str = "https://repo1.maven.org/maven2";

struct Driver {
    vendor: &'static str,
    version: &'static str,
    /// Below `MAVEN`.
    path: &'static str,
    size: u64,
    sha256: &'static str,
}

fn driver_of(engine: Engine) -> Driver {
    match engine {
        Engine::Mysql => Driver {
            vendor: "Oracle",
            version: "9.7.0",
            path: "com/mysql/mysql-connector-j/9.7.0/mysql-connector-j-9.7.0.jar",
            size: 2_607_237,
            sha256: "0353648eaa1c91e0f4020c959abf756bc866ffd583df22ae6b6f6e0cbd43eb44",
        },
        Engine::Mariadb => Driver {
            vendor: "MariaDB",
            version: "3.5.11",
            path: "org/mariadb/jdbc/mariadb-java-client/3.5.11/mariadb-java-client-3.5.11.jar",
            size: 793_387,
            sha256: "42604178b9e57ec08ee0035079961516f086e455d0141f0b22c6eff29fb2fff4",
        },
        Engine::Postgresql => Driver {
            vendor: "PostgreSQL",
            version: "42.7.15",
            path: "org/postgresql/postgresql/42.7.15/postgresql-42.7.15.jar",
            size: 1_223_422,
            sha256: "9776fca62dfc84f312d5c1aff9791f6f3cf56d518a8eca4a3a8dca7a95ef8881",
        },
        Engine::Oracle => Driver {
            vendor: "Oracle",
            version: "23.26.2.0.0",
            path: "com/oracle/database/jdbc/ojdbc11/23.26.2.0.0/ojdbc11-23.26.2.0.0.jar",
            size: 7_718_137,
            sha256: "dbc0ff940bc056d5d9b8f42c0946ded4ebbc08c25cecf6ec1e521b2c8216956b",
        },
        Engine::Sqlserver => Driver {
            vendor: "Microsoft",
            version: "13.4.0",
            path: "com/microsoft/sqlserver/mssql-jdbc/13.4.0.jre11/mssql-jdbc-13.4.0.jre11.jar",
            size: 1_547_706,
            sha256: "e36f5237c1267983e5b88dc2169f6b9d7e50eceec6dc1ca31018e3877e14af66",
        },
    }
}

impl Driver {
    fn file(&self, folder: &Path) -> PathBuf {
        folder.join(self.path.rsplit('/').next().unwrap_or(self.path))
    }

    fn is_genuine(&self, file: &Path) -> bool {
        fs::read(file).is_ok_and(|bytes| format!("{:x}", Sha256::digest(bytes)) == self.sha256)
    }
}

/// A kind of database and its driver.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct DriverView {
    pub engine: Engine,
    pub name: &'static str,
    pub port: u16,
    pub quotes: [char; 2],
    pub has_ddl: bool,
    /// Data can be changed, not only read.
    pub can_write: bool,
    pub version: &'static str,
    pub vendor: &'static str,
    /// Where it is downloaded from.
    pub url: String,
    pub size: u64,
    pub installed: bool,
}

pub fn list(folder: &Path) -> Vec<DriverView> {
    Engine::ALL
        .into_iter()
        .map(|engine| {
            let driver = driver_of(engine);
            DriverView {
                engine,
                name: engine.label(),
                port: engine.port(),
                quotes: engine.quotes(),
                has_ddl: engine.has_ddl(),
                can_write: engine.can_write(),
                version: driver.version,
                vendor: driver.vendor,
                url: format!("{MAVEN}/{}", driver.path),
                size: driver.size,
                installed: driver.file(folder).is_file(),
            }
        })
        .collect()
}

/// `download` gets an address and the file to write.
pub fn install(
    folder: &Path,
    engine: Engine,
    download: impl Fn(&str, &Path) -> Result<(), String>,
) -> Result<(), String> {
    let driver = driver_of(engine);
    fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    let file = driver.file(folder);
    // Not a driver until it is whole and known to be the right one.
    let part = folder.join(format!("{}.{}.part", engine.as_str(), uuid::Uuid::new_v4()));
    let result = download(&format!("{MAVEN}/{}", driver.path), &part).and_then(|()| {
        if !driver.is_genuine(&part) {
            return Err(format!(
                "the file from {MAVEN} is not the one that {} published, so it was not kept",
                driver.vendor
            ));
        }
        fs::rename(&part, &file).map_err(|error| error.to_string())
    });
    let _ = fs::remove_file(&part);
    result
}

/// Uses the curl of macOS, which knows the proxy settings of the user.
pub fn download(url: &str, file: &Path) -> Result<(), String> {
    let output = Command::new("/usr/bin/curl")
        .args(["--fail", "--silent", "--show-error", "--location"])
        .args(["--proto", "=https", "--proto-redir", "=https"])
        .args(["--connect-timeout", "15", "--max-time", "600"])
        .arg("--output")
        .arg(file)
        .arg(url)
        .output()
        .map_err(|error| error.to_string())?;
    if output.status.success() {
        return Ok(());
    }
    let reason = String::from_utf8_lossy(&output.stderr);
    Err(format!("the download failed: {}", reason.trim()))
}

pub fn remove(folder: &Path, engine: Engine) -> Result<(), String> {
    match fs::remove_file(driver_of(engine).file(folder)) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.to_string()),
        _ => Ok(()),
    }
}

/// The file to run, checked again: it was on the disk for a while.
pub fn installed(folder: &Path, engine: Engine) -> Result<PathBuf, String> {
    let driver = driver_of(engine);
    let file = driver.file(folder);
    if !file.is_file() {
        return Err(format!(
            "The driver for {} is not downloaded yet. Open Drivers to get it.",
            engine.label()
        ));
    }
    if !driver.is_genuine(&file) {
        return Err(format!(
            "The driver for {} was changed on disk. Remove it in Drivers and download it again.",
            engine.label()
        ));
    }
    Ok(file)
}
