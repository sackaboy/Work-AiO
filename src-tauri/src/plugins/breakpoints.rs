//! Where debuggers of plugins have to stop. The editor sets breakpoints, and a plugin reads them
//! from a file that `${breakpoints}` names, one in each line: the number of the line, a tab, and
//! the whole path. It is written anew with each change, so a debugger that runs can follow it.

use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

use crate::files::version_of;

pub struct Breakpoints {
    folder: PathBuf,
    /// Two changes at once would lose one of them.
    turn: Mutex<()>,
}

impl Breakpoints {
    pub(super) fn new(folder: PathBuf) -> Self {
        Self {
            folder,
            turn: Mutex::default(),
        }
    }

    /// The file for a project. It is not there when there are no breakpoints.
    pub fn file_of(&self, directory: &Path) -> PathBuf {
        let name = version_of(directory.as_os_str().as_encoded_bytes());
        self.folder.join(&name[..24])
    }

    fn all(&self, directory: &Path) -> Vec<(usize, String)> {
        let text = fs::read_to_string(self.file_of(directory)).unwrap_or_default();
        text.lines()
            .filter_map(|line| line.split_once('\t'))
            .filter_map(|(line, path)| Some((line.parse().ok()?, path.to_owned())))
            .collect()
    }

    /// The lines of one file.
    pub fn lines(&self, directory: &Path, file: &Path) -> Vec<usize> {
        let file = file.to_string_lossy();
        self.all(directory)
            .into_iter()
            .filter_map(|(line, path)| (path == file).then_some(line))
            .collect()
    }

    /// Puts these in place of those that the file had.
    pub fn set(&self, directory: &Path, file: &Path, lines: &[usize]) -> Result<(), String> {
        let file = file.to_string_lossy();
        // It would look like two breakpoints.
        if file.contains(['\n', '\r']) {
            return Err("a file with such a name cannot have breakpoints".to_owned());
        }
        self.change(directory, |all| {
            all.retain(|(_, path)| *path != file);
            all.extend(lines.iter().map(|line| (*line, file.clone().into_owned())));
        })
    }

    /// A file or a folder has another place now, or is gone.
    pub fn moved(&self, directory: &Path, from: &Path, to: Option<&Path>) -> Result<(), String> {
        self.change(directory, |all| {
            all.retain_mut(|(_, path)| {
                let Ok(rest) = Path::new(path.as_str()).strip_prefix(from) else {
                    return true;
                };
                let Some(to) = to else {
                    return false;
                };
                // Joining nothing would add a slash.
                let next = if rest.as_os_str().is_empty() {
                    to.to_owned()
                } else {
                    to.join(rest)
                };
                *path = next.to_string_lossy().into_owned();
                true
            });
        })
    }

    fn change(
        &self,
        directory: &Path,
        work: impl FnOnce(&mut Vec<(usize, String)>),
    ) -> Result<(), String> {
        let _turn = self.turn.lock().unwrap_or_else(PoisonError::into_inner);
        let before = self.all(directory);
        let mut all = before.clone();
        work(&mut all);
        all.sort_by(|a, b| (&a.1, a.0).cmp(&(&b.1, b.0)));
        all.dedup();
        if all == before {
            return Ok(());
        }
        let place = self.file_of(directory);
        if all.is_empty() {
            return fs::remove_file(&place).map_err(|error| error.to_string());
        }
        let text: String = all
            .iter()
            .map(|(line, path)| format!("{line}\t{path}\n"))
            .collect();
        // At once, as a debugger can be reading it.
        let next = place.with_extension("new");
        fs::create_dir_all(&self.folder)
            .and_then(|()| fs::write(&next, text))
            .and_then(|()| fs::rename(&next, &place))
            .map_err(|error| error.to_string())
    }
}
