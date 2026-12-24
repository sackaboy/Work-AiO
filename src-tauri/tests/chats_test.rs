use std::{
    fs,
    io::Write,
    os::unix::{fs::PermissionsExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, SystemTime},
};

use rusqlite::{Connection, params};
use serde_json::{Value, json};
use work_noti::{
    chats::{self, Chats, is_id},
    tools::Tool,
};

/// A home folder with a project and the chats of both agents.
struct Home(PathBuf);

impl Home {
    fn new(name: &str) -> Self {
        let home = std::env::temp_dir().join(format!("carson-chats-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        fs::create_dir_all(home.join("project/src")).unwrap();
        fs::create_dir_all(home.join("project-two")).unwrap();
        Self(home)
    }

    fn project(&self) -> PathBuf {
        self.0.join("project")
    }

    fn list(&self) -> Chats {
        chats::list(&self.0, &self.project())
    }

    fn titles(&self) -> Vec<String> {
        let list = self.list();
        assert_eq!(list.problem, None);
        list.chats.into_iter().map(|chat| chat.title).collect()
    }

    /// `age` in seconds.
    fn claude(&self, number: u32, age: u64, records: &[Value]) {
        let folder = self.0.join(".claude/projects/any-name");
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join(format!("{}.jsonl", id(number)));
        let lines: Vec<String> = records.iter().map(Value::to_string).collect();
        fs::write(&path, lines.join("\n") + "\n").unwrap();
        let time = SystemTime::now() - Duration::from_secs(age);
        let file = fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(time).unwrap();
    }

    fn codex(&self, version: u32) -> Connection {
        let folder = self.0.join(".codex");
        fs::create_dir_all(&folder).unwrap();
        let database = Connection::open(folder.join(format!("state_{version}.sqlite"))).unwrap();
        database
            .execute_batch(
                "CREATE TABLE threads (id TEXT, cwd TEXT, name TEXT, title TEXT, source TEXT,
                 thread_source TEXT, archived INTEGER, updated_at INTEGER)",
            )
            .unwrap();
        database
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn id(number: u32) -> String {
    format!("00000000-0000-4000-8000-{number:012}")
}

fn said(folder: &Path, text: &str) -> Value {
    json!({ "type": "user", "cwd": folder, "entrypoint": "cli", "message": { "content": text } })
}

fn thread(database: &Connection, number: u32, folder: &Path, title: &str, source: [&str; 2]) {
    database
        .execute(
            "INSERT INTO threads VALUES (?1, ?2, NULL, ?3, ?4, ?5, 0, ?6)",
            params![
                id(number),
                folder.to_str(),
                title,
                source[0],
                source[1],
                1_700_000_000 + i64::from(number)
            ],
        )
        .unwrap();
}

#[test]
fn lists_the_chats_of_the_project_and_its_folders_newest_first() {
    let home = Home::new("list");
    home.claude(1, 60, &[said(&home.project(), "older")]);
    home.claude(2, 5, &[said(&home.project().join("src"), "in a folder")]);
    home.claude(3, 1, &[said(&home.0.join("project-two"), "elsewhere")]);
    home.claude(
        4,
        1,
        &[said(&home.project().join("../project-two"), "dots")],
    );
    home.claude(
        5,
        1,
        &[said(&home.project().join("gone"), "folder deleted")],
    );
    let database = home.codex(5);
    thread(&database, 6, &home.project(), "codex", ["cli", "user"]);
    thread(&database, 7, &home.0, "above", ["cli", "user"]);

    assert_eq!(home.titles(), ["in a folder", "older", "codex"]);
    let chats = home.list().chats;
    assert_eq!(
        chats[0].folder,
        home.project().join("src").canonicalize().unwrap()
    );
    // The page reads these exact names (src/cli/api.ts).
    assert_eq!(
        serde_json::to_value(&chats[2]).unwrap(),
        json!({
            "id": id(6), "tool": "codex", "title": "codex", "updated": "2023-11-14T22:13:26.000Z",
            "folder": home.project().canonicalize().unwrap()
        })
    );
}

#[test]
fn finds_a_folder_whose_accents_are_written_in_the_other_way() {
    let home = Home::new("accents");
    let on_disk = home.project().join("Du\u{31b}\u{323} a\u{301}n");
    fs::create_dir(&on_disk).unwrap();
    home.claude(
        1,
        1,
        &[said(&home.project().join("D\u{1ef1} \u{e1}n"), "xin chào")],
    );

    assert_eq!(chats::list(&home.0, &on_disk).chats.len(), 1);
}

#[test]
fn takes_the_best_title_of_a_claude_chat() {
    let home = Home::new("titles");
    let project = home.project();
    let first = said(&project, "\n  first message \nmore");
    let generated = json!({ "type": "ai-title", "aiTitle": "generated" });
    let custom = |title| json!({ "type": "custom-title", "customTitle": title });
    let filler = json!({ "type": "assistant", "text": "x".repeat(200_000) });
    home.claude(1, 1, std::slice::from_ref(&first));
    home.claude(2, 2, &[first.clone(), filler, generated.clone()]);
    home.claude(3, 3, &[first, custom("old"), custom("new"), generated]);
    let command = said(&project, "<command-name>/model</command-name>");
    let mut note = said(&project, "a note of the program");
    note["isMeta"] = json!(true);
    let mut parts = said(&project, "");
    parts["message"]["content"] = json!([{ "type": "image" }, { "type": "text", "text": "parts" }]);
    home.claude(4, 4, &[command.clone(), note, parts]);
    let last = json!({ "type": "last-prompt", "lastPrompt": "last message" });
    home.claude(5, 5, &[command.clone(), last]);
    home.claude(6, 6, &[command]);

    assert_eq!(
        home.titles(),
        ["first message", "generated", "new", "parts", "last message"]
    );
}

#[test]
fn leaves_out_what_the_user_did_not_start_or_has_archived() {
    let home = Home::new("hidden");
    let project = home.project();
    let mut script = said(&project, "script");
    script["entrypoint"] = json!("sdk-cli");
    home.claude(1, 1, &[script]);
    let database = home.codex(5);
    thread(&database, 2, &project, "subagent", ["{}", "subagent"]);
    thread(&database, 3, &project, "script", ["exec", "user"]);
    thread(&database, 4, &project, "archived", ["cli", "user"]);
    thread(&database, 5, &project, "", ["cli", "user"]);
    thread(&database, 6, &project, "first message", ["vscode", "user"]);
    database
        .execute_batch(&format!(
            "UPDATE threads SET archived = 1 WHERE title = 'archived';
             UPDATE threads SET name = 'named', thread_source = NULL WHERE id = '{}'",
            id(6)
        ))
        .unwrap();

    assert_eq!(home.titles(), ["named"]);
}

#[test]
fn shows_what_it_can_when_the_other_agent_cannot_be_read() {
    let home = Home::new("broken");
    assert!(home.titles().is_empty());
    home.claude(1, 1, &[said(&home.project(), "claude")]);
    thread(
        &home.codex(5),
        2,
        &home.project(),
        "old version",
        ["cli", "user"],
    );
    fs::write(home.0.join(".codex/state_10.sqlite"), "not a database").unwrap();

    let list = home.list();

    assert_eq!(list.chats.len(), 1);
    assert_eq!(list.chats[0].title, "claude");
    let problem = list.problem.unwrap();
    assert!(
        problem.starts_with("Could not read the chats of Codex: "),
        "{problem}"
    );
}

#[test]
fn finds_only_chats_of_the_project() {
    let home = Home::new("find");
    home.claude(1, 1, &[said(&home.project().join("src"), "mine")]);
    home.claude(2, 1, &[said(&home.0.join("project-two"), "other")]);
    let find = |tool, number| chats::find(&home.0, &home.project(), tool, &id(number));

    assert!(find(Tool::Claude, 1).unwrap().folder.ends_with("src"));
    for (tool, number) in [(Tool::Claude, 2), (Tool::Codex, 1), (Tool::Claude, 9)] {
        assert_eq!(
            find(tool, number).unwrap_err(),
            "this chat no longer exists"
        );
    }
}

#[test]
fn knows_the_chat_that_claude_is_in() {
    let home = Home::new("running-claude");
    home.claude(1, 1, &[said(&home.project(), "mine")]);
    home.claude(2, 1, &[said(&home.0.join("project-two"), "other")]);
    let sessions = home.0.join(".claude/sessions");
    fs::create_dir_all(&sessions).unwrap();
    let running = |session: Value, tool| {
        fs::write(sessions.join("77.json"), session.to_string()).unwrap();
        chats::running(&home.0, &home.project(), tool, 77).map(|chat| chat.id)
    };

    for tool in [Tool::Claude, Tool::ClaudeAsk] {
        assert_eq!(running(json!({ "sessionId": id(1) }), tool), Some(id(1)));
    }
    // Of another project, without a message yet, or in a form that is not known.
    for session in [
        json!({ "sessionId": id(2) }),
        json!({ "sessionId": id(3) }),
        json!({ "sessionId": "../../a" }),
        json!([]),
    ] {
        assert_eq!(running(session, Tool::Claude), None);
    }
    assert!(chats::running(&home.0, &home.project(), Tool::Claude, 78).is_none());
    assert!(chats::running(&home.0, &home.project(), Tool::Gemini, 77).is_none());
}

#[test]
fn knows_the_chat_that_codex_is_in() {
    let home = Home::new("running-codex");
    let database = home.codex(5);
    for number in [1, 2, 3] {
        thread(&database, number, &home.project(), "mine", ["cli", "user"]);
    }
    thread(&database, 4, &home.project(), "helper", ["cli", "subagent"]);
    // Codex keeps the files of its chat, of an earlier one and of its helpers open.
    let files = [1, 2, 4].map(|number| {
        let name = format!("rollout-2026-12-24T10-56-42-{}.jsonl", id(number));
        let path = home.0.join(".codex").join(name);
        fs::write(&path, "").unwrap();
        path
    });
    let mut codex = Command::new("/usr/bin/tail")
        .arg("-f")
        .args(files)
        .stdout(Stdio::null())
        .process_group(0)
        .spawn()
        .unwrap();
    let group = codex.id().cast_signed();
    let mut found = None;
    for _ in 0..20 {
        found = chats::running(&home.0, &home.project(), Tool::Codex, group);
        if found.as_ref().is_some_and(|chat| chat.id == id(2)) {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    codex.kill().unwrap();
    codex.wait().unwrap();

    assert_eq!(found.unwrap().id, id(2));
    assert!(chats::running(&home.0, &home.project(), Tool::Codex, group).is_none());
}

#[test]
fn imports_a_copy_that_belongs_to_the_project() {
    let home = Home::new("import");
    let other = home.0.join("project-two");
    let records = [
        json!({ "type": "mode", "sessionId": id(1) }),
        said(&other, "Sửa lỗi"),
        json!({ "type": "assistant", "cwd": other.join("src"), "text": format!("see {}", id(1)) }),
    ];
    home.claude(1, 3600, &records);
    home.claude(2, 1, &[said(&home.project(), "already here")]);
    home.claude(
        3,
        7200,
        &[said(&home.0.join("deleted"), "of a deleted folder")],
    );
    let source = home
        .0
        .join(format!(".claude/projects/any-name/{}.jsonl", id(1)));
    // Claude Code keeps long results next to a chat, in a folder with its name.
    for number in [1, 3] {
        fs::create_dir(source.with_file_name(id(number))).unwrap();
    }
    // Claude Code is writing its next line.
    let whole = fs::read_to_string(&source).unwrap();
    let time = source.metadata().unwrap().modified().unwrap();
    let mut file = fs::File::options().append(true).open(&source).unwrap();
    file.write_all(b"{\"type\":\"us").unwrap();
    file.set_modified(time).unwrap();
    let before = fs::read(&source).unwrap();

    let others = chats::list_others(&home.0, &home.project()).unwrap();
    let titles: Vec<_> = others.iter().map(|chat| chat.title.as_str()).collect();
    assert_eq!(titles, ["Sửa lỗi", "of a deleted folder"]);
    chats::import(&home.0, &home.project(), &id(1)).unwrap();
    chats::import(&home.0, &home.project(), &id(3)).unwrap();

    assert_eq!(
        home.titles(),
        ["already here", "Sửa lỗi", "of a deleted folder"]
    );
    let copy = home.list().chats.remove(1);
    assert_eq!(copy.updated, others[0].updated);
    assert_ne!(copy.id, id(1));
    let real = home.project().canonicalize().unwrap();
    let name = real.to_str().unwrap().replace(['/', '.', '_'], "-");
    let path = home
        .0
        .join(format!(".claude/projects/{name}/{}.jsonl", copy.id));
    assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o600);
    // Nothing but the id and the folder of the chat is different.
    let expected = whole
        .replace(
            &format!("\"sessionId\":\"{}\"", id(1)),
            &format!("\"sessionId\":\"{}\"", copy.id),
        )
        .replace(
            &format!("\"cwd\":{}", json!(other)),
            &format!("\"cwd\":{}", json!(real)),
        );
    assert_eq!(fs::read_to_string(&path).unwrap(), expected);
    assert_eq!(fs::read(&source).unwrap(), before);
}

#[test]
fn imports_only_chats_from_elsewhere_and_leaves_nothing_half_done() {
    let home = Home::new("import-errors");
    home.claude(1, 1, &[said(&home.project(), "already here")]);
    home.claude(2, 1, &[said(&home.0.join("project-two"), "other")]);
    let import = |id: &str| chats::import(&home.0, &home.project(), id);

    for wrong in [&id(1), &id(9), "../any-name/x"] {
        assert_eq!(import(wrong).unwrap_err(), "this chat no longer exists");
    }
    let real = home.project().canonicalize().unwrap();
    let name = real.to_str().unwrap().replace(['/', '.', '_'], "-");
    let folder = home.0.join(".claude/projects").join(name);
    fs::write(&folder, "not a folder").unwrap();
    assert!(import(&id(2)).is_err());
    fs::remove_file(&folder).unwrap();
    import(&id(2)).unwrap();
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
}

#[test]
fn deletes_a_chat_of_the_project_and_what_belongs_to_it() {
    let home = Home::new("delete");
    let other = home.0.join("project-two");
    home.claude(1, 5, &[said(&other, "original")]);
    home.claude(2, 9, &[said(&home.project(), "stays")]);
    chats::import(&home.0, &home.project(), &id(1)).unwrap();
    let copy = home.list().chats.remove(0);
    let real = home.project().canonicalize().unwrap();
    let name = real.to_str().unwrap().replace(['/', '.', '_'], "-");
    let folder = home.0.join(".claude/projects").join(name);
    fs::create_dir(folder.join(&copy.id)).unwrap();
    fs::write(folder.join(&copy.id).join("result.txt"), "long").unwrap();

    let delete = |id: &str| chats::delete(&home.0, &home.project(), id);
    // The original belongs to another project.
    for wrong in [&id(1), &id(9), "../any-name/x", ""] {
        assert_eq!(delete(wrong).unwrap_err(), "this chat no longer exists");
    }
    let trashed = delete(&copy.id).unwrap();

    assert_eq!(home.titles(), ["stays"]);
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
    let others = chats::list_others(&home.0, &home.project()).unwrap();
    assert_eq!(others[0].title, "original");
    assert!(trashed[0].is_file());
    assert!(trashed[1].join("result.txt").is_file());
    fs::remove_file(&trashed[0]).unwrap();
    fs::remove_dir_all(&trashed[1]).unwrap();
}

#[test]
fn an_id_is_a_uuid() {
    assert!(is_id("01a27775-fbbc-7153-b266-5ac8346c2743"));
    for wrong in [
        "",
        "--last",
        "01a27775-fbbc-7153-b266-5ac8346c274",
        "01a27775-fbbc-7153-b266-5ac8346c27;l",
        "01a27775fbbc-7153-b266-5ac8346c2743-",
    ] {
        assert!(!is_id(wrong), "{wrong}");
    }
}
