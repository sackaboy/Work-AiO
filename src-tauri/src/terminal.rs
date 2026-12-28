//! Terminal sessions: each one is a shell running in its own pseudo-terminal.

use std::{
    collections::HashMap,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, Condvar, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicU32, Ordering},
    },
};

use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};

/// Output sent but not yet drawn. Past this the reader waits, so a command that
/// prints without end cannot fill the memory or freeze the window.
const MAX_UNDRAWN: usize = 1024 * 1024;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum TerminalEvent {
    /// Raw bytes: a chunk may end in the middle of a UTF-8 character.
    Output(Vec<u8>),
    Exit(u32),
}

#[derive(Clone, Copy, Debug)]
pub struct Size {
    pub rows: u16,
    pub cols: u16,
}

impl From<Size> for PtySize {
    fn from(size: Size) -> Self {
        Self {
            rows: size.rows.max(1),
            cols: size.cols.max(1),
            pixel_width: 0,
            pixel_height: 0,
        }
    }
}

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    process: Option<u32>,
    flow: Arc<Flow>,
}

#[derive(Default)]
struct Flow {
    /// Bytes not drawn yet; `None` once the session is closed.
    undrawn: Mutex<Option<usize>>,
    changed: Condvar,
}

impl Flow {
    fn open() -> Self {
        Self {
            undrawn: Mutex::new(Some(0)),
            changed: Condvar::new(),
        }
    }

    /// Counts sent bytes and waits for room. Returns `false` once closed.
    fn sent(&self, bytes: usize) -> bool {
        let mut undrawn = lock(&self.undrawn);
        if let Some(count) = undrawn.as_mut() {
            *count += bytes;
        }
        while undrawn.is_some_and(|count| count > MAX_UNDRAWN) {
            undrawn = self
                .changed
                .wait(undrawn)
                .unwrap_or_else(PoisonError::into_inner);
        }
        undrawn.is_some()
    }

    fn drawn(&self, bytes: usize) {
        if let Some(count) = lock(&self.undrawn).as_mut() {
            *count = count.saturating_sub(bytes);
        }
        self.changed.notify_all();
    }

    fn close(&self) {
        *lock(&self.undrawn) = None;
        self.changed.notify_all();
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Default)]
pub struct Terminals {
    sessions: Arc<Mutex<HashMap<u32, Session>>>,
    last_id: AtomicU32,
}

impl Terminals {
    /// Starts `command` and reports its output, then its exit, to `on_event`.
    pub fn open(
        &self,
        command: CommandBuilder,
        size: Size,
        on_event: impl Fn(TerminalEvent) + Send + 'static,
    ) -> Result<u32, String> {
        let pair = native_pty_system()
            .openpty(size.into())
            .map_err(|error| error.to_string())?;
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|error| error.to_string())?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|error| error.to_string())?;
        let mut child = pair
            .slave
            .spawn_command(command)
            .map_err(|error| error.to_string())?;
        // Kept open, our copy would hide the end of output when the shell exits.
        drop(pair.slave);

        let id = self.last_id.fetch_add(1, Ordering::Relaxed) + 1;
        let flow = Arc::new(Flow::open());
        lock(&self.sessions).insert(
            id,
            Session {
                master: pair.master,
                writer: Arc::new(Mutex::new(writer)),
                killer: child.clone_killer(),
                process: child.process_id(),
                flow: flow.clone(),
            },
        );

        let sessions = self.sessions.clone();
        std::thread::spawn(move || {
            let mut buffer = vec![0; 64 * 1024];
            while let Ok(count) = reader.read(&mut buffer) {
                if count == 0 {
                    break;
                }
                on_event(TerminalEvent::Output(buffer[..count].to_vec()));
                if !flow.sent(count) {
                    break;
                }
            }
            drop(reader);
            let code = child.wait().map_or(1, |status| status.exit_code());
            lock(&sessions).remove(&id);
            on_event(TerminalEvent::Exit(code));
        });
        Ok(id)
    }

    /// Blocks while the program is not reading its input, so the list of
    /// sessions is not locked meanwhile.
    pub fn write(&self, id: u32, data: &[u8]) -> Result<(), String> {
        let writer = lock(&self.sessions)
            .get(&id)
            .map(|session| session.writer.clone())
            .ok_or("this terminal is closed")?;
        let mut writer = lock(&writer);
        writer
            .write_all(data)
            .and_then(|()| writer.flush())
            .map_err(|error| error.to_string())
    }

    pub fn resize(&self, id: u32, size: Size) -> Result<(), String> {
        lock(&self.sessions).get(&id).map_or(Ok(()), |session| {
            session
                .master
                .resize(size.into())
                .map_err(|error| error.to_string())
        })
    }

    pub fn drawn(&self, id: u32, bytes: usize) {
        if let Some(session) = lock(&self.sessions).get(&id) {
            session.flow.drawn(bytes);
        }
    }

    /// True while the shell runs a command: that command then has the terminal.
    pub fn is_busy(&self, id: u32) -> bool {
        lock(&self.sessions).get(&id).is_some_and(|session| {
            let owner = session.master.process_group_leader();
            owner.map(i32::unsigned_abs) != session.process
        })
    }

    /// The processes that have the terminal: an agent, or what it or a shell runs in front.
    pub fn process_group(&self, id: u32) -> Option<i32> {
        lock(&self.sessions).get(&id)?.master.process_group_leader()
    }

    /// Hangs up like closing a terminal window: the shell and what it runs stop.
    pub fn close(&self, id: u32) {
        if let Some(session) = lock(&self.sessions).remove(&id) {
            hang_up(session);
        }
    }

    pub fn close_all(&self) {
        for (_, session) in lock(&self.sessions).drain() {
            hang_up(session);
        }
    }
}

fn hang_up(mut session: Session) {
    session.flow.close();
    // Fails only when the shell has already exited.
    let _ = session.killer.kill();
}

/// The user's login shell. It reads the user's profile, so PATH is right even
/// when the app was started by Finder.
pub fn login_shell(directory: &Path) -> CommandBuilder {
    terminal_command(CommandBuilder::new_default_prog(), directory)
}

/// Runs one command line in the user's shell, with the same profile as a terminal.
pub fn shell_command(script: &str, directory: &Path) -> CommandBuilder {
    let shell = CommandBuilder::new_default_prog().get_shell();
    let mut command = CommandBuilder::new(shell);
    command.args(["-l", "-i", "-c", script]);
    terminal_command(command, directory)
}

/// Runs a program with these arguments, with the same profile as a terminal. The shell gets them
/// apart from its script, so nothing in them means anything to it.
pub fn program_command(arguments: &[String], directory: &Path) -> CommandBuilder {
    let shell = CommandBuilder::new_default_prog().get_shell();
    let mut command = CommandBuilder::new(&shell);
    command.args(["-l", "-i", "-c"]);
    if shell.ends_with("/fish") {
        command.arg("exec $argv");
    } else {
        // The first one after the script is the name of the shell itself.
        command.args([r#"exec "$@""#, "work-aio"]);
    }
    command.args(arguments);
    terminal_command(command, directory)
}

fn terminal_command(mut command: CommandBuilder, directory: &Path) -> CommandBuilder {
    command.cwd(directory);
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.env("TERM_PROGRAM", "CarsonCLI");
    command.env("CLICOLOR", "1");
    // Apps started by Finder have no locale; without UTF-8, zsh breaks Vietnamese text.
    let utf8 = ["LC_ALL", "LC_CTYPE", "LANG"]
        .iter()
        .find_map(|name| command.get_env(name).filter(|value| !value.is_empty()))
        .is_some_and(|value| value.to_string_lossy().to_uppercase().contains("UTF-8"));
    if !utf8 {
        command.env_remove("LC_ALL");
        command.env_remove("LC_CTYPE");
        command.env("LANG", "en_US.UTF-8");
    }
    command
}

/// Stores a pasted image so that a command-line program can open it by path.
pub fn save_pasted_image(directory: &Path, bytes: &[u8]) -> Result<PathBuf, String> {
    let extension = image_extension(bytes).ok_or("the clipboard does not hold a known image")?;
    std::fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let name = chrono::Utc::now().format("pasted-%Y%m%d-%H%M%S-%6f");
    let path = directory.join(format!("{name}.{extension}"));
    std::fs::write(&path, bytes).map_err(|error| error.to_string())?;
    Ok(path)
}

pub(crate) fn image_extension(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', ..] => Some("png"),
        [0xff, 0xd8, 0xff, ..] => Some("jpg"),
        [b'G', b'I', b'F', b'8', ..] => Some("gif"),
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => Some("webp"),
        _ => None,
    }
}
