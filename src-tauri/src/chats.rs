//! Past chats of Claude Code and Codex, read from what they keep in the home folder.
//! Those chats are never changed; importing one adds a copy. The user can move one
//! to the Trash.

use std::{
    fs::{File, OpenOptions},
    io::{self, BufRead, BufReader, BufWriter, ErrorKind, Read, Seek, SeekFrom, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

use chrono::{DateTime, SecondsFormat, Utc};
use regex::bytes::{Captures, Regex};
use rusqlite::{Connection, OpenFlags};
use serde::{Serialize, Serializer};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{files::move_to_trash, spaces::display_path, tools::Tool};

/// How much of a chat is read at each end. Chats grow to many megabytes, but the
/// folder is at the start, and Claude Code writes the title again near the end.
const EDGE: u64 = 64 * 1024;
const TITLE_LENGTH: usize = 200;

#[derive(Debug, Serialize)]
pub struct Chat {
    pub id: String,
    pub tool: Tool,
    pub title: String,
    /// UTC, always written the same way, so it also sorts as text.
    pub updated: String,
    /// Where the chat took place; it can only go on there.
    #[serde(serialize_with = "as_shown")]
    pub folder: PathBuf,
}

fn as_shown<S: Serializer>(folder: &Path, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(&display_path(folder))
}

#[derive(Debug, Serialize)]
pub struct Chats {
    /// Newest first.
    pub chats: Vec<Chat>,
    /// Why some chats are missing from the list.
    pub problem: Option<String>,
}

/// The chats that took place in `directory` or a folder inside it.
pub fn list(home: &Path, directory: &Path) -> Chats {
    let mut chats = Vec::new();
    let mut problems = Vec::new();
    for (name, found) in [
        (
            "Claude Code",
            claude_chats(home, |cwd| folder_in(cwd, directory)),
        ),
        ("Codex", codex_chats(home, directory)),
    ] {
        match found {
            Ok(found) => chats.extend(found),
            Err(error) => problems.push(format!("Could not read the chats of {name}: {error}")),
        }
    }
    newest_first(&mut chats);
    Chats {
        chats,
        problem: (!problems.is_empty()).then(|| problems.join(" ")),
    }
}

fn newest_first(chats: &mut [Chat]) {
    chats.sort_by(|a, b| b.updated.cmp(&a.updated));
}

/// The chats with Claude Code that `list` does not show for `directory`, newest first.
pub fn list_others(home: &Path, directory: &Path) -> Result<Vec<Chat>, String> {
    let mut chats = claude_chats(home, |cwd| folder_outside(cwd, directory))?;
    newest_first(&mut chats);
    Ok(chats)
}

/// Copies a chat of `list_others`, so that `directory` has one of its own to go on with.
pub fn import(home: &Path, directory: &Path, id: &str) -> Result<(), String> {
    let (source, chat) = find_claude(home, id, |cwd| folder_outside(cwd, directory))?;
    copy_chat(home, directory, &source, &chat).map_err(|error| error.to_string())
}

/// Moves a chat with Claude Code that `list` shows for this directory to the Trash,
/// and returns what is there now.
pub fn delete(home: &Path, directory: &Path, id: &str) -> Result<Vec<PathBuf>, String> {
    let (file, _) = find_claude(home, id, |cwd| folder_in(cwd, directory))?;
    let mut trashed = vec![move_to_trash(&file)?];
    // Claude Code keeps long results next to a chat, in a folder with its name.
    let results = file.with_extension("");
    if results.is_dir() {
        trashed.push(move_to_trash(&results)?);
    }
    Ok(trashed)
}

/// `accept` is the one of `claude_chats`.
fn find_claude(
    home: &Path,
    id: &str,
    accept: impl Fn(&str) -> Option<PathBuf>,
) -> Result<(PathBuf, Chat), String> {
    let name = format!("{id}.jsonl");
    claude_files(home)?
        .into_iter()
        .filter(|path| path.ends_with(&name))
        .find_map(|path| {
            let chat = claude_chat(&path, &accept)?;
            Some((path, chat))
        })
        .ok_or_else(|| "this chat no longer exists".to_owned())
}

fn copy_chat(home: &Path, directory: &Path, source: &Path, chat: &Chat) -> io::Result<()> {
    let directory = directory.canonicalize()?;
    // The name that Claude Code gives to the chats of a folder.
    let name: String = directory
        .to_string_lossy()
        .chars()
        .map(|letter| {
            if letter.is_ascii_alphanumeric() {
                letter
            } else {
                '-'
            }
        })
        .collect();
    let folder = home.join(".claude/projects").join(name);
    std::fs::create_dir_all(&folder)?;
    let id = Uuid::new_v4().to_string();
    // Not a chat until it is whole.
    let draft = folder.join(format!("{id}.tmp"));
    write_copy(source, &draft, chat, &id, &directory)
        .and_then(|()| std::fs::rename(&draft, folder.join(format!("{id}.jsonl"))))
        .inspect_err(|_| {
            let _ = std::fs::remove_file(&draft);
        })
}

/// Copies line by line, with the new id and folder in place of the old ones. Only
/// those bytes change: Claude Code also reads its files as text, so order matters.
fn write_copy(
    source: &Path,
    target: &Path,
    chat: &Chat,
    id: &str,
    directory: &Path,
) -> io::Result<()> {
    let old_folder = json!(chat.folder).to_string();
    let new_folder = json!(directory).to_string();
    let pattern = format!(
        r#""(sessionId|session_id)":"{}"|"cwd":{}"#,
        chat.id,
        regex::escape(&old_folder)
    );
    let pattern = Regex::new(&pattern).map_err(io::Error::other)?;
    let replace = |found: &Captures<'_>| match found.get(1) {
        Some(key) => [b"\"", key.as_bytes(), b"\":\"", id.as_bytes(), b"\""].concat(),
        None => [b"\"cwd\":", new_folder.as_bytes()].concat(),
    };

    let source = File::open(source)?;
    let modified = source.metadata()?.modified()?;
    let mut reader = BufReader::new(source);
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(target)?;
    let mut writer = BufWriter::new(file);
    let mut line = Vec::new();
    // A last line without an end is still being written.
    while reader.read_until(b'\n', &mut line)? > 0 && line.ends_with(b"\n") {
        writer.write_all(&pattern.replace_all(&line, replace))?;
        line.clear();
    }
    let file = writer
        .into_inner()
        .map_err(io::IntoInnerError::into_error)?;
    file.set_modified(modified)
}

/// Only a chat that `list` shows for this directory.
pub fn find(home: &Path, directory: &Path, tool: Tool, id: &str) -> Result<Chat, String> {
    if tool != Tool::Codex {
        return find_claude(home, id, |cwd| folder_in(cwd, directory)).map(|(_, chat)| chat);
    }
    codex_chats(home, directory)?
        .into_iter()
        .find(|chat| chat.id == id)
        .ok_or_else(|| "this chat no longer exists".to_owned())
}

/// The chat of this directory that a running agent is in. It can change while the
/// agent runs, and there is none before the first message. `group` is the group of
/// processes of the agent.
pub fn running(home: &Path, directory: &Path, tool: Tool, group: i32) -> Option<Chat> {
    match tool {
        Tool::Claude | Tool::ClaudeAsk => {
            // Claude Code notes there which chat each of its processes is in.
            let session = home.join(format!(".claude/sessions/{group}.json"));
            let session: Value = serde_json::from_slice(&std::fs::read(session).ok()?).ok()?;
            find(home, directory, tool, text(&session, "sessionId")?).ok()
        }
        Tool::Codex => {
            let open = open_codex_chats(group);
            // More than one is open after a new chat was begun.
            codex_chats(home, directory)
                .ok()?
                .into_iter()
                .filter(|chat| open.contains(&chat.id))
                .max_by(|a, b| a.updated.cmp(&b.updated))
        }
        _ => None,
    }
}

/// Codex keeps the file of a chat open: `rollout-<date>-<id>.jsonl`.
fn open_codex_chats(group: i32) -> Vec<String> {
    let output = Command::new("/usr/sbin/lsof")
        .args(["-nP", "-g", &group.to_string(), "-Fn"])
        .output()
        .map(|output| output.stdout)
        .unwrap_or_default();
    String::from_utf8_lossy(&output)
        .lines()
        .filter_map(|line| {
            let (_, name) = line.strip_suffix(".jsonl")?.rsplit_once("/rollout-")?;
            Some(name.get(name.len().checked_sub(36)?..)?.to_owned())
        })
        .collect()
}

/// Ids are UUIDs. They become part of a command line, so nothing else is accepted.
pub fn is_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

/// The real path of `folder` when it is still there and inside `directory`.
fn folder_in(folder: &str, directory: &Path) -> Option<PathBuf> {
    let real = directory.canonicalize().ok()?;
    let path = Path::new(folder);
    // Looking at a folder elsewhere could make macOS ask for permission. Accents
    // can be written in two ways, so only the disk can tell whether those match.
    if folder.is_ascii() && !path.starts_with(directory) && !path.starts_with(&real) {
        return None;
    }
    let path = path.canonicalize().ok()?;
    (path.is_dir() && path.starts_with(real)).then_some(path)
}

/// `folder` as it was written down, when it is not one of `directory`. It may be gone.
fn folder_outside(folder: &str, directory: &Path) -> Option<PathBuf> {
    folder_in(folder, directory)
        .is_none()
        .then(|| folder.into())
}

/// The first line that holds text, cut to a sensible length.
fn title_of(text: &str) -> Option<String> {
    let line = text.lines().map(str::trim).find(|line| !line.is_empty())?;
    Some(line.chars().take(TITLE_LENGTH).collect())
}

fn date(time: DateTime<Utc>) -> String {
    time.to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn claude_files(home: &Path) -> Result<Vec<PathBuf>, String> {
    let folders = match std::fs::read_dir(home.join(".claude/projects")) {
        Ok(folders) => folders,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.to_string()),
    };
    Ok(folders
        .flatten()
        .filter_map(|folder| std::fs::read_dir(folder.path()).ok())
        .flat_map(|files| files.flatten())
        .map(|file| file.path())
        .collect())
}

/// `accept` gets the folder of a chat, and returns it for the chats that are wanted.
fn claude_chats(
    home: &Path,
    accept: impl Fn(&str) -> Option<PathBuf>,
) -> Result<Vec<Chat>, String> {
    // A chat that cannot be read is left out: it may be deleted at this moment.
    Ok(claude_files(home)?
        .iter()
        .filter_map(|file| claude_chat(file, &accept))
        .collect())
}

fn claude_chat(path: &Path, accept: &impl Fn(&str) -> Option<PathBuf>) -> Option<Chat> {
    let id = path.file_name()?.to_str()?.strip_suffix(".jsonl")?;
    if !is_id(id) {
        return None;
    }
    let mut file = File::open(path).ok()?;
    let mut start = Vec::new();
    (&file).take(EDGE).read_to_end(&mut start).ok()?;

    let mut folder = None;
    let mut first_message = None;
    for record in records(&start) {
        // Started by a script, not by the user.
        if text(&record, "entrypoint").is_some_and(|entry| entry.starts_with("sdk")) {
            return None;
        }
        if folder.is_none()
            && let Some(cwd) = text(&record, "cwd")
        {
            folder = Some(accept(cwd)?);
        }
        if first_message.is_none() {
            first_message = user_message(&record).and_then(title_of);
        }
    }

    let metadata = file.metadata().ok()?;
    file.seek(SeekFrom::Start(metadata.len().saturating_sub(EDGE)))
        .ok()?;
    let mut end = Vec::new();
    file.take(EDGE).read_to_end(&mut end).ok()?;
    let (mut custom, mut generated, mut last_message) = (None, None, None);
    for record in records(&end) {
        let (title, key) = match text(&record, "type") {
            Some("custom-title") => (&mut custom, "customTitle"),
            Some("ai-title") => (&mut generated, "aiTitle"),
            Some("last-prompt") => (&mut last_message, "lastPrompt"),
            _ => continue,
        };
        if let Some(found) = text(&record, key).and_then(title_of) {
            *title = Some(found);
        }
    }

    Some(Chat {
        id: id.to_owned(),
        tool: Tool::Claude,
        // Without any of these, nothing was ever said.
        title: custom.or(generated).or(first_message).or(last_message)?,
        updated: date(metadata.modified().ok()?.into()),
        folder: folder?,
    })
}

/// The lines that are whole: the first or last one may be cut off.
fn records(bytes: &[u8]) -> impl Iterator<Item = Value> {
    bytes
        .split(|byte| *byte == b'\n')
        .filter_map(|line| serde_json::from_slice(line).ok())
}

fn text<'a>(record: &'a Value, key: &str) -> Option<&'a str> {
    record.get(key)?.as_str()
}

/// What the user typed. Commands and notes of the program are written as tags.
fn user_message(record: &Value) -> Option<&str> {
    if text(record, "type") != Some("user") || record["isMeta"] == true {
        return None;
    }
    let content = &record["message"]["content"];
    let message = match content.as_array() {
        Some(parts) => parts.iter().find_map(|part| text(part, "text")),
        None => content.as_str(),
    }?;
    (!message.trim_start().starts_with('<')).then_some(message)
}

fn codex_chats(home: &Path, directory: &Path) -> Result<Vec<Chat>, String> {
    let Some(path) = codex_database(&home.join(".codex")) else {
        return Ok(Vec::new());
    };
    read_threads(&path, directory).map_err(|error| error.to_string())
}

/// `state_5.sqlite`; the number grows with new versions, and old files may stay.
fn codex_database(folder: &Path) -> Option<PathBuf> {
    std::fs::read_dir(folder)
        .ok()?
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let version = name
                .to_str()?
                .strip_prefix("state_")?
                .strip_suffix(".sqlite")?;
            Some((version.parse::<u32>().ok()?, entry.path()))
        })
        .max()
        .map(|(_, path)| path)
}

fn read_threads(path: &Path, directory: &Path) -> rusqlite::Result<Vec<Chat>> {
    let database = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    database.busy_timeout(Duration::from_secs(1))?;
    let mut statement = database.prepare(
        "SELECT id, cwd, COALESCE(NULLIF(name, ''), title), updated_at FROM threads
         WHERE archived = 0 AND source <> 'exec' AND COALESCE(thread_source, '') <> 'subagent'",
    )?;
    let rows = statement.query_map([], |row| {
        let (id, cwd, title): (String, String, String) = (row.get(0)?, row.get(1)?, row.get(2)?);
        Ok((id, cwd, title, row.get::<_, i64>(3)?))
    })?;
    let mut chats = Vec::new();
    for row in rows {
        let (id, cwd, title, updated) = row?;
        if !is_id(&id) {
            continue;
        }
        let (Some(title), Some(updated)) = (title_of(&title), DateTime::from_timestamp(updated, 0))
        else {
            continue;
        };
        if let Some(folder) = folder_in(&cwd, directory) {
            chats.push(Chat {
                id,
                tool: Tool::Codex,
                title,
                updated: date(updated),
                folder,
            });
        }
    }
    Ok(chats)
}
