//! Installs plugins from repositories in a temporary folder, and runs what they declare.

use std::{
    fs,
    path::PathBuf,
    process::Command,
    sync::{Arc, mpsc::channel},
    time::{Duration, Instant},
};

use serde_json::{Value, json};
use work_noti::{
    plugins::{
        Plugins,
        install::Source,
        manifest::Manifest,
        run::{Problem, Severity},
    },
    repository::Repository,
    terminal::{Size, TerminalEvent, Terminals, program_command},
};

const ID: &str = "github.com/carson/tools";

/// A folder with a place for repositories and one for the data of the app.
struct Place {
    folder: PathBuf,
    repository: Arc<Repository>,
    plugins: Arc<Plugins>,
}

impl Place {
    fn new(name: &str) -> Self {
        let folder =
            std::env::temp_dir().join(format!("carson-install-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(folder.join("carson/tools")).unwrap();
        fs::create_dir_all(folder.join("project/src")).unwrap();
        let folder = folder.canonicalize().unwrap();
        let base = format!("file://{}", folder.display());
        let place = Self {
            repository: Arc::new(Repository::in_memory().unwrap()),
            plugins: Arc::new(Plugins::with_base(&folder.join("data"), &base)),
            folder,
        };
        place.git(&["init", "-q", "-b", "main"]);
        place
    }

    fn source(&self) -> PathBuf {
        self.folder.join("carson/tools")
    }

    fn project(&self) -> PathBuf {
        self.folder.join("project")
    }

    fn installed(&self) -> PathBuf {
        self.folder.join("data/plugins").join(ID)
    }

    fn git(&self, arguments: &[&str]) {
        let status = Command::new("git")
            .args(["-c", "user.name=a", "-c", "user.email=a@example.test"])
            .args(arguments)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .current_dir(self.source())
            .status();
        assert!(status.unwrap().success(), "git {arguments:?}");
    }

    fn write(&self, path: &str, text: &str) {
        let place = self.source().join(path);
        fs::create_dir_all(place.parent().unwrap()).unwrap();
        fs::write(place, text).unwrap();
    }

    fn release(&self, tag: &str, manifest: &Value) {
        self.write("plugin.json", &manifest.to_string());
        self.git(&["add", "-A"]);
        self.git(&["commit", "-q", "--allow-empty", "-m", tag]);
        self.git(&["tag", "-m", tag, tag]);
    }

    fn install(&self, source: &str) -> Result<(), String> {
        let preview = self.plugins.prepare(&self.repository, source)?;
        self.plugins.install(&self.repository, &preview.token)
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.folder);
    }
}

fn plain(name: &str) -> Value {
    json!({ "api": 1, "name": name })
}

fn with_command(run: &[&str]) -> Value {
    json!({ "api": 1, "name": "Tools", "commands": [{ "id": "a", "title": "A", "kind": "task", "run": run }] })
}

#[test]
fn a_source_is_a_repository_of_github_with_a_version() {
    let parse = |text| Source::parse(text).map(|source| (source.id, source.version));
    let id = ID.to_owned();
    for text in [
        "github.com/carson/tools",
        " https://github.com/Carson/Tools/ ",
        "https://github.com/carson/tools.git",
        "github.com/carson/tools@latest",
    ] {
        assert_eq!(parse(text), Ok((id.clone(), None)), "{text}");
    }
    let version = Some("v1.2.0-rc.1".to_owned());
    assert_eq!(
        parse("github.com/carson/tools@v1.2.0-rc.1"),
        Ok((id, version))
    );
    for text in [
        "",
        "carson/tools",
        "http://github.com/carson/tools",
        "gitlab.com/carson/tools",
        "github.com.example.test/carson/tools",
        "github.com/carson",
        "github.com/carson/..",
        "github.com/../tools",
        "github.com/carson/tools/more",
        "github.com/-c/tools",
        "github.com/carson/tools@main",
        "github.com/carson/tools@--upload-pack=x",
        "github.com/carson/tools@v1.2",
    ] {
        assert!(parse(text).is_err(), "{text}");
    }
}

#[test]
fn the_newest_version_is_installed_and_then_updated() {
    let place = Place::new("update");
    let (plugins, repository) = (&place.plugins, &place.repository);
    place.release("v1.9.0", &plain("Nine"));
    place.release("v1.10.0", &with_command(&["echo", "ten"]));
    place.release("v2.0.0-rc.1", &plain("Soon"));

    let preview = plugins.prepare(repository, ID).unwrap();
    assert_eq!(preview.version, "v1.10.0");
    assert_eq!(preview.manifest.programs().len(), 1);
    assert_eq!((preview.replaces, preview.commands_changed), (None, false));
    // Nothing is there before the user agrees.
    assert!(!place.installed().exists());
    assert_eq!(repository.installed_plugins(), Ok(vec![]));
    assert!(plugins.install(repository, "other").is_err());
    plugins.install(repository, &preview.token).unwrap();
    // Only once.
    assert!(plugins.install(repository, &preview.token).is_err());
    assert!(place.installed().join("plugin.json").is_file());
    assert!(!place.installed().join(".git").exists());

    let listed = plugins.list(repository).unwrap();
    let plugin = listed.iter().find(|plugin| plugin.id == ID).unwrap();
    assert_eq!(plugin.version.as_deref(), Some("v1.10.0"));
    assert_eq!((plugin.name.as_str(), plugin.enabled), ("Tools", true));

    let again = plugins.prepare(repository, ID).unwrap_err();
    assert!(again.contains("is installed already"), "{again}");
    let unknown = plugins.prepare(repository, &format!("{ID}@v7.0.0"));
    let unknown = unknown.unwrap_err();
    assert!(unknown.contains("the newest one is v1.10.0"), "{unknown}");

    // An update leaves it turned off, and tells when it starts something else.
    repository.set_plugin_enabled(ID, false).unwrap();
    place.release("v1.11.0", &with_command(&["echo", "eleven"]));
    let update = plugins.prepare(repository, ID).unwrap();
    assert_eq!(update.replaces.as_deref(), Some("v1.10.0"));
    assert!(update.commands_changed);
    plugins.install(repository, &update.token).unwrap();
    let kept = repository.installed_plugin(ID).unwrap().unwrap();
    assert_eq!((kept.version.as_str(), kept.enabled), ("v1.11.0", false));

    plugins.remove(repository, ID).unwrap();
    assert!(!place.installed().exists());
    assert_eq!(repository.installed_plugins(), Ok(vec![]));
    assert!(plugins.remove(repository, "curl").is_err());
}

#[test]
fn an_update_never_goes_back_and_a_broken_plugin_is_repaired() {
    let place = Place::new("back");
    let (plugins, repository) = (&place.plugins, &place.repository);
    place.release("v2.0.0-rc.1", &plain("Soon"));
    place.install(&format!("{ID}@v2.0.0-rc.1")).unwrap();
    let none = plugins.prepare(repository, ID).unwrap_err();
    assert!(none.contains("no newer release"), "{none}");
    place.release("v1.5.0", &plain("Old"));
    let older = plugins.prepare(repository, ID).unwrap_err();
    assert!(older.contains("no newer release"), "{older}");
    // One that is named is taken, and the real version comes after its candidates.
    let named = plugins.prepare(repository, &format!("{ID}@v1.5.0"));
    assert_eq!(named.unwrap().version, "v1.5.0");
    place.release("v2.0.0", &plain("Two"));
    place.install(ID).unwrap();

    plugins.set_data(repository, ID, "k", Some("v")).unwrap();
    assert!(place.install(ID).unwrap_err().contains("installed already"));
    fs::write(place.installed().join("plugin.json"), "{").unwrap();
    place.install(ID).unwrap();
    assert_eq!(plugins.data(repository, ID, "k"), Ok(Some("v".to_owned())));
}

#[test]
fn a_version_that_was_moved_is_refused_also_after_it_was_removed() {
    let place = Place::new("moved");
    place.release("v1.0.0", &plain("One"));
    for _ in 0..2 {
        place.install(ID).unwrap();
        place.plugins.remove(&place.repository, ID).unwrap();
    }

    place.git(&["tag", "-d", "v1.0.0"]);
    place.release("v1.0.0", &plain("Another"));
    let error = place.install(ID).unwrap_err();
    assert!(error.contains("moved the tag"), "{error}");
}

#[test]
fn a_repository_that_is_no_plugin_is_refused() {
    let place = Place::new("refused");
    let error = place.install(ID).unwrap_err();
    assert!(error.contains("no version yet"), "{error}");

    place.write("a.txt", "a");
    place.git(&["add", "-A"]);
    place.git(&["commit", "-q", "-m", "a"]);
    place.git(&["tag", "v0.1.0"]);
    let error = place.install(ID).unwrap_err();
    assert!(error.contains("no plugin.json"), "{error}");

    std::os::unix::fs::symlink("/etc", place.source().join("link")).unwrap();
    place.release("v0.2.0", &plain("Link"));
    let error = place.install(ID).unwrap_err();
    assert!(error.contains("link is a link"), "{error}");
    fs::remove_file(place.source().join("link")).unwrap();

    // A branch that is called like the version, and holds something else.
    place.release("v0.3.0", &plain("Three"));
    place.git(&["checkout", "-q", "-b", "v0.3.0"]);
    place.git(&["commit", "-q", "--allow-empty", "-m", "b"]);
    let error = place.install(ID).unwrap_err();
    assert!(error.contains("is not only a tag"), "{error}");

    assert!(!place.installed().exists());
    assert_eq!(place.repository.installed_plugins(), Ok(vec![]));
}

#[test]
fn a_manifest_is_checked_before_it_is_used() {
    let folder = std::env::temp_dir().join(format!("carson-manifest-{}", std::process::id()));
    fs::create_dir_all(folder.join("icons")).unwrap();
    fs::write(folder.join("icons/go.svg"), "<svg/>").unwrap();
    fs::write(folder.join("page.html"), "a").unwrap();
    fs::write(folder.join("large.svg"), "a".repeat(65 * 1024)).unwrap();
    let read = |value: &Value| {
        fs::write(folder.join("plugin.json"), value.to_string()).unwrap();
        Manifest::read(&folder)
    };
    let whole = json!({
        "api": 1, "name": "Go", "description": "For Go",
        "themes": [{ "name": "Night", "ui": { "bg": "#000", "file": "#111", "folder": "#222", "hover": "#333", "field": "#444" }, "editor": { "keyword": "#ff0000" }, "terminal": { "brightRed": "#ff000080" } }],
        "icons": { "*.go": "icons/go.svg", "go.mod": "icons/go.svg" },
        "commands": [
            { "id": "run", "title": "Run", "kind": "run", "run": ["go", "run", "${file}"] },
            { "id": "test", "title": "Test", "kind": "debug", "run": ["dlv", "test", "${file}:${line}"] },
            { "id": "find", "title": "Find", "kind": "task", "run": ["find-source"] },
        ],
        "menus": [{ "in": "file", "command": "run", "files": ["*.go"] }, { "in": "code", "command": "test" }],
        "sources": [{ "command": "find", "files": ["*.go"] }],
        "checks": [{ "id": "vet", "title": "Vet", "run": ["go", "vet"], "files": ["*.go"], "pattern": "(?<line>\\d+): (?<message>.+)" }],
        "panels": [{ "id": "main", "title": "Go", "page": "page.html" }, { "id": "other", "title": "Other", "page": "page.html", "first": true }],
        "new": { "projects": ["go.mod"], "items": [
            { "title": "Go File", "icon": "icons/go.svg", "file": "${name}.go", "text": "package ${package}\n// ${name}\n", "packages": true },
            { "title": "Folder" },
            { "title": "doc.go", "file": "doc.go", "text": "package ${package}\n" },
        ] },
    });
    let manifest = read(&whole).unwrap();
    assert_eq!(manifest.programs().len(), 4);
    let first: Vec<bool> = manifest.panels.iter().map(|panel| panel.first).collect();
    assert_eq!(first, [false, true]);

    for (pointer, value, reason) in [
        ("/api", json!(2), "needs a newer version"),
        ("/api", json!("1"), "must be 1"),
        ("/name", json!(" "), "must have 1 to"),
        ("/name", json!("a\u{202e}b"), "cannot be shown"),
        ("/name", json!("a\u{3164}b"), "cannot be shown"),
        ("/themes/0/ui", json!({ "bg": "red" }), "like #1c1e24"),
        ("/themes/0/ui", json!({ "bg": "#000;x:y" }), "like #1c1e24"),
        ("/themes/0/ui", json!({ "back": "#000" }), "has no color"),
        ("/icons", json!({ "*.go": "../a.svg" }), "in the plugin"),
        ("/icons", json!({ "*.go": "page.html" }), ".svg file"),
        ("/icons", json!({ "*.go": "icons/no.svg" }), "is not there"),
        ("/icons", json!({ "a/b": "icons/go.svg" }), "an ending"),
        ("/icons", json!({ "*.go": "large.svg" }), "too large"),
        ("/commands/0/run", json!([]), "without a program"),
        ("/commands/0/run", json!(["a", "${home}"]), "is not known"),
        ("/commands/0/run", json!(["${input}"]), "cannot be ${input}"),
        ("/commands/0/run", json!(["a", "b\nc"]), "cannot be shown"),
        ("/commands/0/id", json!("A b"), "can only have"),
        ("/commands/0/id", json!("test"), "there are two"),
        ("/commands/0/kind", json!("other"), "unknown variant"),
        ("/menus/0/in", json!("project"), "needs a file or a line"),
        ("/menus/1/in", json!("tab"), "needs a file or a line"),
        ("/menus/0/command", json!("no"), "is not there"),
        ("/checks/0/files", json!([]), "names no files"),
        ("/sources/0/files", json!([]), "names no files"),
        ("/sources/0/command", json!("no"), "is not there"),
        ("/sources/0/command", json!("run"), "cannot have ${file}"),
        ("/checks/0/pattern", json!("(?<line>\\d+)"), "no group"),
        ("/checks/0/pattern", json!("("), "the pattern of"),
        ("/panels/0/page", json!("/etc/hosts"), "in the plugin"),
        ("/new/projects", json!([]), "has to name"),
        ("/new/projects", json!(["a/pom.xml"]), "an ending"),
        ("/new/items", json!([]), "has to name"),
        ("/new/items/0/title", json!(""), "must have 1 to"),
        ("/new/items/0/icon", json!("page.html"), ".svg file"),
        ("/new/items/0/icon", json!("large.svg"), "too large"),
        (
            "/new/items/0/file",
            json!("../${name}"),
            "must be a file name",
        ),
        ("/new/items/0/file", json!("*.go"), "must be a file name"),
        (
            "/new/items/0/file",
            json!("${file}.go"),
            "must be a file name",
        ),
        ("/new/items/0/text", json!("${home}"), "is not known"),
        ("/new/items/0/text", json!("a".repeat(10_001)), "at most"),
        ("/new/items/2/text", json!("${name}"), "is not known"),
        (
            "/new/items/1",
            json!({ "title": "Folder", "text": "a" }),
            "but no file",
        ),
    ] {
        let mut other = whole.clone();
        *other.pointer_mut(pointer).unwrap() = value.clone();
        let error = read(&other).unwrap_err();
        assert!(error.contains(reason), "{pointer} {value}: {error}");
    }
    let mut many = whole.clone();
    many["icons"] = (0..501)
        .map(|index| (format!("*.a{index}"), json!("icons/go.svg")))
        .collect();
    assert!(read(&many).unwrap_err().contains("500 icons"));
    let mut unknown = whole.clone();
    unknown["postinstall"] = json!("x");
    assert!(read(&unknown).unwrap_err().contains("unknown field"));
    fs::remove_dir_all(&folder).unwrap();
}

#[test]
fn arguments_reach_the_program_as_they_are() {
    let place = Place::new("arguments");
    let script = "for part in \"$@\"; do printf '<%s>' \"$part\"; done";
    let run = [
        "/bin/sh",
        "-c",
        script,
        "name",
        "$HOME; `id`",
        "${file}",
        "a'b\"c",
        "${line}",
        "${input}",
        "",
    ];
    place.release("v1.0.0", &with_command(&run));
    place.install(ID).unwrap();
    // A name that looks like a variable is not filled in again.
    let name = "src/$(touch x) ${line}.go";
    fs::write(place.project().join(name), "").unwrap();
    let arguments = |file: Option<&str>| {
        place.plugins.command(
            &place.repository,
            ID,
            "a",
            &place.project(),
            file,
            Some(7),
            "-x $(id) ${line}",
        )
    };
    assert!(arguments(None).unwrap_err().contains("needs ${file}"));
    assert!(arguments(Some("../carson/tools/plugin.json")).is_err());
    let filled = arguments(Some(name)).unwrap();
    let file = place.project().join(name).to_string_lossy().into_owned();
    assert_eq!(
        filled[4..],
        ["$HOME; `id`", &file, "a'b\"c", "7", "-x $(id) ${line}", ""]
    );

    let terminals = Terminals::default();
    let (sender, events) = channel();
    let size = Size {
        rows: 24,
        cols: 1000,
    };
    let command = program_command(&filled, &place.project());
    terminals
        .open(command, size, move |event| {
            let _ = sender.send(event);
        })
        .unwrap();
    let mut output = Vec::new();
    let code = loop {
        match events.recv_timeout(Duration::from_secs(20)).unwrap() {
            TerminalEvent::Output(bytes) => output.extend(bytes),
            TerminalEvent::Exit(code) => break code,
        }
    };
    let output = String::from_utf8_lossy(&output);
    let expected = format!("<$HOME; `id`><{file}><a'b\"c><7><-x $(id) ${{line}}><>");
    assert!(output.contains(&expected), "{output}");
    assert_eq!(code, 0);

    place.repository.set_plugin_enabled(ID, false).unwrap();
    let error = arguments(Some(name)).unwrap_err();
    assert!(error.contains("is turned off"), "{error}");
}

#[test]
fn a_check_tells_the_problems_of_its_file() {
    let place = Place::new("check");
    let check = |script: &str| {
        json!({ "api": 1, "name": "Check", "checks": [{
            "id": "a", "title": "Look", "files": ["*.go"], "run": ["/bin/sh", "-c", script, "sh", "${file}"],
            "pattern": "^(?<file>[^:]+):(?<line>\\d+):(?:(?<column>\\d+):)? (?:(?<severity>warning|note): )?(?<message>.+)$"
        }] })
    };
    fs::write(place.project().join("src/a.go"), "a").unwrap();
    fs::write(place.project().join("src/b.go"), "b").unwrap();
    let script = "echo 'src/a.go:3:5: no such name'; echo './src/a.go:4: warning: unused' >&2; \
        echo \"$1:5: note: absolute\"; echo 'src/b.go:1:1: elsewhere'; echo; echo done; exit 1";
    place.release("v1.0.0", &check(script));
    place.install(ID).unwrap();
    let run = || {
        place
            .plugins
            .run_check(&place.repository, ID, "a", &place.project(), "src/a.go")
    };
    let problem = |line, column, severity, message: &str| Problem {
        line,
        column,
        severity,
        message: message.to_owned(),
    };
    assert_eq!(
        run().unwrap(),
        [
            problem(3, Some(5), Severity::Error, "no such name"),
            problem(5, None, Severity::Info, "absolute"),
            problem(4, None, Severity::Warning, "unused"),
        ]
    );

    // Nothing to tell is not the same as a tool that does not work.
    place.release("v1.1.0", &check("exit 0"));
    place.install(ID).unwrap();
    assert_eq!(run(), Ok(vec![]));
    place.release("v1.2.0", &check("echo 'go.mod is missing' >&2; exit 2"));
    place.install(ID).unwrap();
    assert_eq!(run(), Err("Look: go.mod is missing".to_owned()));
}

#[test]
fn what_runs_ends_when_the_plugin_is_turned_off() {
    let place = Place::new("stop");
    // The one that it starts keeps the output open.
    let run = ["/bin/sh", "-c", "sleep 60 & sleep 60"];
    place.release("v1.0.0", &with_command(&run));
    place.install(ID).unwrap();
    let started = Instant::now();
    let running = {
        let (plugins, repository) = (place.plugins.clone(), place.repository.clone());
        let project = place.project();
        std::thread::spawn(move || plugins.run_task(&repository, ID, "a", &project, String::new()))
    };
    while !running.is_finished() && started.elapsed() < Duration::from_secs(20) {
        std::thread::sleep(Duration::from_millis(200));
        place.plugins.stop(ID);
    }
    assert!(started.elapsed() < Duration::from_secs(20));
    assert_eq!(running.join().unwrap().unwrap().code, None);
}

#[test]
fn a_program_leaves_nothing_running_and_cannot_fill_the_memory() {
    let place = Place::new("leave");
    let marker = place.project().join("later");
    // It ends at once; what it started would write the file.
    let script = "(sleep 2; touch later) >/dev/null 2>&1 & head -c 9000000 /dev/zero";
    place.release("v1.0.0", &with_command(&["/bin/sh", "-c", script]));
    place.install(ID).unwrap();
    let run = place
        .plugins
        .run_task(&place.repository, ID, "a", &place.project(), String::new());
    let done = run.unwrap();
    assert_eq!((done.code, done.output.len()), (Some(0), 4 * 1024 * 1024));
    std::thread::sleep(Duration::from_secs(3));
    assert!(!marker.exists());
}

#[test]
fn a_panel_gets_its_files_its_data_and_its_commands_only() {
    let place = Place::new("panel");
    let mut manifest = with_command(&["/bin/sh", "-c", "tr a-z A-Z; echo oops >&2; exit 3"]);
    manifest["panels"] = json!([{ "id": "main", "title": "Main", "page": "panel/index.html" }]);
    manifest["icons"] = json!({ "*.a": "icon.svg" });
    manifest["new"] = json!({ "projects": ["a"], "items": [{ "title": "A" }, { "title": "B", "icon": "icon.svg" }] });
    place.write("panel/index.html", "<p>Hello</p>");
    place.write("panel/app.js", "1");
    place.write("icon.svg", "<svg a=\"b\"/>");
    place.release("v1.0.0", &manifest);
    place.install(ID).unwrap();
    let (plugins, repository) = (&place.plugins, &place.repository);

    let done = plugins.run_task(repository, ID, "a", &place.project(), "hello".to_owned());
    let done = done.unwrap();
    assert_eq!((done.code, done.error.as_str()), (Some(3), "oops\n"));
    assert_eq!(done.output, "HELLO");

    let icons = plugins.icons(repository, ID).unwrap();
    let icon = "data:image/svg+xml,%3Csvg%20a%3D%22b%22%2F%3E";
    assert_eq!(icons["*.a"], icon);
    let new_icons = plugins.new_icons(repository, ID).unwrap();
    assert_eq!(new_icons, [None, Some(icon.to_owned())]);

    assert_eq!(plugins.data(repository, ID, "k"), Ok(None));
    plugins.set_data(repository, ID, "k", Some("v")).unwrap();
    assert_eq!(plugins.data(repository, ID, "k"), Ok(Some("v".to_owned())));
    assert!(plugins.data(repository, "github.com/a/b", "k").is_err());

    let address = plugins.open_panel(repository, ID, "main").unwrap();
    assert!(plugins.open_panel(repository, ID, "other").is_err());
    let path = address.strip_prefix("plugin://localhost").unwrap();
    let page = plugins.page(repository, path);
    assert_eq!(page.status().as_u16(), 200);
    assert_eq!(page.body(), b"<p>Hello</p>");
    let policy = page.headers()["content-security-policy"].to_str().unwrap();
    assert!(policy.contains("default-src 'none'"), "{policy}");
    assert!(policy.contains("sandbox allow-scripts"), "{policy}");
    let status = |path: &str| plugins.page(repository, path).status().as_u16();
    let folder = path.strip_suffix("index.html").unwrap();
    assert_eq!(status(&format!("{folder}app.js")), 200);
    for wrong in [
        format!("{folder}no.js"),
        format!("{folder}../../../../../work-noti.sqlite"),
        format!("{folder}%2e%2e/plugin.json"),
        "/guess/panel/index.html".to_owned(),
        "/".to_owned(),
    ] {
        assert_eq!(status(&wrong), 404, "{wrong}");
    }

    repository.set_plugin_enabled(ID, false).unwrap();
    assert_eq!(status(path), 404);
    plugins.stop(ID);
    repository.set_plugin_enabled(ID, true).unwrap();
    // An address from before does not work again.
    assert_eq!(status(path), 404);

    plugins.remove(repository, ID).unwrap();
    place.install(ID).unwrap();
    assert_eq!(plugins.data(repository, ID, "k"), Ok(None));
}

#[test]
fn a_service_runs_in_its_plugin_and_gets_the_whole_path_of_a_file() {
    let place = Place::new("service");
    // Of a project below the top of its repository, the window names files from there.
    let project = place.folder.join("repo/backend");
    fs::create_dir_all(project.join("src")).unwrap();
    fs::create_dir_all(place.folder.join("repo/.git")).unwrap();
    place.write(
        "serve.sh",
        "while IFS= read -r line; do printf '{\"id\":1,\"result\":{\"folder\":\"%s\",\"asked\":%s}}\\n' \"$PWD\" \"$line\"; done\n",
    );
    place.release(
        "v1.0.0",
        &json!({ "api": 1, "name": "Tools", "service": {
            "title": "Code", "run": ["/bin/bash", "serve.sh"], "files": ["*.go"], "gives": ["problems"]
        } }),
    );
    place.install(ID).unwrap();

    let question = json!({ "do": "problems", "path": "backend/src/a.go", "project": "/elsewhere" });
    let answer = place
        .plugins
        .ask(&place.repository, ID, &project, question)
        .unwrap();

    assert_eq!(answer["folder"], json!(place.installed()));
    assert_eq!(answer["asked"]["path"], json!(project.join("src/a.go")));
    assert_eq!(answer["asked"]["project"], json!(project));

    // The program answers with a whole path too, and the window gets it as it names files.
    let found = |file: PathBuf| {
        let script = format!(
            "while IFS= read -r line; do printf '{{\"id\":1,\"result\":{{\"place\":\"%s\",\"line\":3}}}}\\n' '{}'; done\n",
            file.display()
        );
        place.plugins.stop_all();
        fs::write(place.installed().join("serve.sh"), script).unwrap();
        let question = json!({ "do": "source", "path": "backend/src/a.go" });
        place.plugins.ask(&place.repository, ID, &project, question)
    };
    let root = place.folder.join("repo").canonicalize().unwrap();
    let answer = found(root.join("backend/src/b.go")).unwrap();
    assert_eq!(answer["path"], json!("backend/src/b.go"));
    let error = found(PathBuf::from("/etc/hosts")).unwrap_err();
    assert!(error.contains("not in the project"), "{error}");
    place.plugins.stop_all();
}
