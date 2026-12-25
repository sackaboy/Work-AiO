//! Talks to the Java program that runs a driver. It has a process of its own, so
//! that a driver can neither crash the app nor outlive it.

use std::{
    collections::HashMap,
    ffi::OsStr,
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicU64, Ordering},
        mpsc::{Sender, channel},
    },
    thread,
    time::Instant,
};

use serde_json::Value;

use super::engine::Family;

/// The program for a kind of database and the name of its file. Java compiles it when it
/// starts, so there is nothing to build beforehand, but it has to be a single file.
fn program(family: Family) -> (&'static str, &'static str) {
    macro_rules! with_wire {
        ($file:literal) => {
            (
                $file,
                concat!(
                    include_str!(concat!("../../bridge/", $file)),
                    include_str!("../../bridge/Wire.java")
                ),
            )
        };
    }
    match family {
        Family::Sql => with_wire!("Bridge.java"),
        Family::Redis => with_wire!("Redis.java"),
        Family::Mongodb => with_wire!("Mongo.java"),
    }
}

const JAVA_HOME_TOOL: &str = "/usr/libexec/java_home";
/// The Java that comes with IntelliJ.
const INTELLIJ_JAVA: &str = "/Applications/IntelliJ IDEA.app/Contents/jbr/Contents/Home";

type Answer = Result<Value, String>;
/// Who waits for which answer; nothing once the program has ended.
type Waiting = Arc<Mutex<Option<HashMap<u64, Sender<Answer>>>>>;

/// How to reach a database.
pub struct Address {
    pub family: Family,
    pub url: String,
    pub uses_catalogs: bool,
    /// The server is asked to refuse changes.
    pub read_only: bool,
    /// Settings of the driver, with the user and the password.
    pub properties: Vec<(String, String)>,
}

pub struct Bridge {
    child: Mutex<Child>,
    input: Mutex<ChildStdin>,
    waiting: Waiting,
    last_id: AtomicU64,
    /// When it could take its first request.
    pub ready: Instant,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A Java that can also compile, 17 or newer.
pub fn find_java() -> Result<PathBuf, String> {
    let newest = Command::new(JAVA_HOME_TOOL)
        .args(["-v", "17+"])
        .output()
        .ok()
        .filter(|output| output.status.success())
        .and_then(|output| String::from_utf8(output.stdout).ok())
        .map(|home| PathBuf::from(home.trim()));
    newest
        .into_iter()
        .chain([PathBuf::from(INTELLIJ_JAVA)])
        .find(|home| home.join("bin/javac").is_file())
        .map(|home| home.join("bin/java"))
        .ok_or_else(|| {
            "Database drivers need Java. Install a JDK, version 17 or newer, and try again."
                .to_owned()
        })
}

impl Bridge {
    /// `folder` keeps the program. The connection itself is opened by the first request.
    pub fn start(
        java: &Path,
        folder: &Path,
        class_path: impl AsRef<OsStr>,
        to: &Address,
    ) -> Result<Self, String> {
        fs::create_dir_all(folder).map_err(|error| error.to_string())?;
        let (name, program) = program(to.family);
        let source = folder.join(name);
        if fs::read_to_string(&source).ok().as_deref() != Some(program) {
            fs::write(&source, program).map_err(|error| error.to_string())?;
        }
        let mut child = Command::new(java)
            .args(["-Xmx512m", "-XX:+UseSerialGC", "-XX:TieredStopAtLevel=1"])
            .args(["-Dfile.encoding=UTF-8", "-Djava.awt.headless=true"])
            .arg("-cp")
            .arg(class_path)
            .arg(&source)
            .current_dir(folder)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| format!("Java could not be started: {error}"))?;
        let (Some(input), Some(output), Some(errors)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            return Err("Java could not be started".to_owned());
        };
        let waiting: Waiting = Arc::new(Mutex::new(Some(HashMap::new())));

        // Read all the time, or Java would stop when the pipe is full.
        let errors = thread::spawn(move || {
            let lines = BufReader::new(errors).lines().map_while(Result::ok);
            lines
                .filter(|line| !line.trim().is_empty())
                .last()
                .unwrap_or_default()
        });
        let receivers = waiting.clone();
        thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                let Ok(mut message) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                let answer = match message["error"].as_str() {
                    Some(error) => Err(error.to_owned()),
                    None => Ok(message["value"].take()),
                };
                let receiver = message["id"]
                    .as_u64()
                    .and_then(|id| lock(&receivers).as_mut()?.remove(&id));
                if let Some(receiver) = receiver {
                    let _ = receiver.send(answer);
                }
            }
            let reason = errors.join().unwrap_or_default();
            for (_, receiver) in lock(&receivers).take().into_iter().flatten() {
                let _ = receiver.send(Err(format!("the connection was closed. {reason}")
                    .trim()
                    .to_owned()));
            }
        });

        let mut bridge = Self {
            child: Mutex::new(child),
            input: Mutex::new(input),
            waiting,
            last_id: AtomicU64::new(0),
            ready: Instant::now(),
        };
        let kind = if to.uses_catalogs {
            "catalogs"
        } else {
            "schemas"
        };
        let access = if to.read_only {
            "read-only"
        } else {
            "writable"
        };
        let mut arguments = vec![to.url.as_str(), kind, access];
        for (name, value) in &to.properties {
            arguments.extend([name.as_str(), value.as_str()]);
        }
        bridge.call("", "setup", &arguments)?;
        // Not before: until here Java was still starting.
        bridge.ready = Instant::now();
        Ok(bridge)
    }

    /// Waits for the answer. Requests of one session are answered one after the
    /// other, those of different sessions at the same time.
    pub fn call(&self, session: &str, command: &str, arguments: &[&str]) -> Answer {
        let id = self.last_id.fetch_add(1, Ordering::Relaxed) + 1;
        let (sender, answer) = channel();
        let closed = || "the connection was closed".to_owned();
        lock(&self.waiting)
            .as_mut()
            .ok_or_else(closed)?
            .insert(id, sender);
        let mut line = id.to_string();
        for field in [session, command].iter().chain(arguments) {
            line.push('\t');
            line.push_str(&base64(field.as_bytes()));
        }
        line.push('\n');
        // When this fails the program has ended, and whoever waits is told so.
        let _ = lock(&self.input).write_all(line.as_bytes());
        // Commands share a few threads, and one that waits here must not keep Stop from running.
        tokio::task::block_in_place(|| answer.recv()).map_err(|_| closed())?
    }

    pub fn is_running(&self) -> bool {
        matches!(lock(&self.child).try_wait(), Ok(None))
    }

    pub fn stop(&self) {
        let mut child = lock(&self.child);
        let _ = child.kill();
        let _ = child.wait();
    }
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.stop();
    }
}

fn base64(bytes: &[u8]) -> String {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut text = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let bits = chunk
            .iter()
            .chain([0, 0].iter())
            .take(3)
            .fold(0_u32, |bits, byte| bits << 8 | u32::from(*byte));
        for index in 0..4 {
            if index <= chunk.len() {
                let letter = bits >> (18 - 6 * index) & 63;
                text.push(char::from(LETTERS[letter as usize]));
            } else {
                text.push('=');
            }
        }
    }
    text
}
