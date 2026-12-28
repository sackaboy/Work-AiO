//! Reformats code with the IntelliJ IDEA that is on this Mac, so that a code style means the same
//! here as it does there. It works on a copy, with settings of its own: neither the project nor
//! the IntelliJ of the user is touched.

use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

use crate::{files, plugins::run::Runs};

const CONFIG: &str = ".editorconfig";

pub struct Formatter {
    folder: PathBuf,
    /// Instead of the IntelliJ IDEA that is found.
    program: Option<PathBuf>,
    /// It cannot run twice with the same settings.
    running: Mutex<()>,
}

impl Formatter {
    /// `folder` is for what IntelliJ keeps between runs.
    pub fn new(folder: PathBuf) -> Self {
        Self {
            folder,
            program: None,
            running: Mutex::default(),
        }
    }

    pub fn with_program(folder: PathBuf, program: PathBuf) -> Self {
        Self {
            program: Some(program),
            ..Self::new(folder)
        }
    }

    /// `text`, reformatted as the file at `path` of the project. `style` is the XML of a code
    /// style of IntelliJ.
    pub fn format(
        &self,
        directory: &Path,
        path: &str,
        text: &str,
        style: &str,
    ) -> Result<String, String> {
        let program = self
            .program
            .clone()
            .or_else(intellij)
            .ok_or("Reformatting needs IntelliJ IDEA in the folder Applications.")?;
        let (root, inside) = files::place_of(directory, path)?;
        let _running = self.running.lock().unwrap_or_else(PoisonError::into_inner);
        let work = self.folder.join("work");
        let _ = fs::remove_dir_all(&work);
        let formatted = self.run(&program, &work, &root, &inside, text, style);
        let _ = fs::remove_dir_all(&work);
        formatted
    }

    fn run(
        &self,
        program: &Path,
        work: &Path,
        root: &Path,
        inside: &Path,
        text: &str,
        style: &str,
    ) -> Result<String, String> {
        let failed = |error: std::io::Error| error.to_string();
        let file = work.join(inside);
        fs::create_dir_all(file.parent().unwrap_or(work)).map_err(failed)?;
        for folder in inside.ancestors().skip(1) {
            // Not one that is a link to somewhere else.
            let config = root.join(folder).join(CONFIG);
            if config.symlink_metadata().is_ok_and(|found| found.is_file()) {
                fs::copy(&config, work.join(folder).join(CONFIG)).map_err(failed)?;
            }
        }
        fs::write(&file, text).map_err(failed)?;
        let style_file = self.folder.join("style.xml");
        fs::write(&style_file, style).map_err(failed)?;
        let own = |name: &str| self.folder.join(name).to_string_lossy().into_owned();
        let settings = self.folder.join("idea.properties");
        let places = ["config", "system", "log", "plugins"]
            .map(|name| format!("idea.{name}.path={}\n", own(name)))
            .concat();
        fs::write(&settings, places).map_err(failed)?;

        let arguments = [
            "/usr/bin/env".into(),
            format!("IDEA_PROPERTIES={}", settings.to_string_lossy()),
            program.to_string_lossy().into_owned(),
            "format".into(),
            "-charset".into(),
            "UTF-8".into(),
            "-s".into(),
            style_file.to_string_lossy().into_owned(),
            file.to_string_lossy().into_owned(),
        ];
        let done = Runs::default().run("", &arguments, work, None, || true)?;
        if done.output.contains("...Skipped") {
            return Err("IntelliJ IDEA cannot reformat this kind of file.".to_owned());
        }
        if done.code != Some(0) || !done.output.contains("...OK") {
            let reason = [&done.error, &done.output]
                .into_iter()
                .find_map(|said| said.lines().find(|line| !line.trim().is_empty()))
                .unwrap_or("it gave no reason");
            let reason: String = reason.chars().take(300).collect();
            return Err(format!("IntelliJ IDEA could not reformat this: {reason}"));
        }
        fs::read_to_string(&file).map_err(failed)
    }
}

/// The program in `IntelliJ IDEA.app`, or in one with a longer name such as `IntelliJ IDEA CE.app`.
fn intellij() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(|home| PathBuf::from(home).join("Applications"));
    let folders = [Some(PathBuf::from("/Applications")), home];
    folders.into_iter().flatten().find_map(|folder| {
        let mut programs: Vec<PathBuf> = fs::read_dir(folder)
            .ok()?
            .flatten()
            .filter(|app| {
                let name = app.file_name();
                let name = name.to_string_lossy();
                name.starts_with("IntelliJ IDEA") && name.ends_with(".app")
            })
            .map(|app| app.path().join("Contents/MacOS/idea"))
            .filter(|program| program.is_file())
            .collect();
        programs.sort();
        programs.pop()
    })
}
