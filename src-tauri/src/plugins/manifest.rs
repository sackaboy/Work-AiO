//! `plugin.json`: what a plugin adds to the app. It is checked as a whole before anything of it
//! is used, so the rest of the app can rely on it.

use std::{
    collections::{BTreeMap, HashSet},
    path::{Component, Path},
    sync::LazyLock,
};

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::files;

/// The newest version of `plugin.json` that this app knows.
pub const API: u64 = 1;

const MAX_TEXT: usize = 200;
const MAX_ITEMS: usize = 200;
/// Sets of icons have one for many endings.
const MAX_ICONS: usize = 500;
const MAX_ICON: u64 = 64 * 1024;
const MAX_NEW_TEXT: usize = 10_000;

const UI_COLORS: [&str; 12] = [
    "bg", "panel", "raised", "border", "text", "muted", "accent", "danger", "file", "folder",
    "hover", "field",
];
const EDITOR_COLORS: [&str; 10] = [
    "keyword", "name", "function", "constant", "text", "type", "operator", "comment", "string",
    "invalid",
];
const TERMINAL_COLORS: [&str; 21] = [
    "background",
    "foreground",
    "cursor",
    "cursorAccent",
    "selectionBackground",
    "black",
    "red",
    "green",
    "yellow",
    "blue",
    "magenta",
    "cyan",
    "white",
    "brightBlack",
    "brightRed",
    "brightGreen",
    "brightYellow",
    "brightBlue",
    "brightMagenta",
    "brightCyan",
    "brightWhite",
];

static COLOR: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new("^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$").expect("a valid pattern")
});
static ID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("^[a-z0-9][a-z0-9-]{0,49}$").expect("a valid pattern"));
/// A file name, or `*` and how it ends.
static FILES: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\*?[\w.+-]+$").expect("a valid pattern"));
/// Also what the address of a page may be made of.
static PATH: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*$").expect("a valid pattern"));
pub(super) static VARIABLE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\$\{(\w*)\}").expect("a valid pattern"));

type Colors = BTreeMap<String, String>;

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub api: u64,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub themes: Vec<Theme>,
    /// An SVG file of the plugin for each file name, or for each ending such as `*.go`.
    #[serde(default)]
    pub icons: BTreeMap<String, String>,
    #[serde(default)]
    pub commands: Vec<Command>,
    #[serde(default)]
    pub menus: Vec<Menu>,
    #[serde(default)]
    pub checks: Vec<Check>,
    /// Commands that find code which is not in the project.
    #[serde(default)]
    pub sources: Vec<Source>,
    /// A program that keeps running while its files are open.
    #[serde(default)]
    pub service: Option<Service>,
    /// The files that its debugger can stop in.
    #[serde(default)]
    pub breakpoints: Vec<String>,
    /// What can be created in the folders of its projects.
    #[serde(default, rename = "new")]
    pub creates: Option<Creates>,
    #[serde(default)]
    pub panels: Vec<Panel>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Theme {
    pub name: String,
    #[serde(default)]
    pub ui: Colors,
    #[serde(default)]
    pub editor: Colors,
    #[serde(default)]
    pub terminal: Colors,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Run,
    Debug,
    Task,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Command {
    pub id: String,
    pub title: String,
    pub kind: Kind,
    /// The program and its arguments. No shell reads them.
    pub run: Vec<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Place {
    Project,
    File,
    Code,
    Tab,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Menu {
    #[serde(rename = "in")]
    pub place: Place,
    pub command: String,
    /// All files when it is empty.
    #[serde(default)]
    pub files: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Check {
    pub id: String,
    pub title: String,
    pub run: Vec<String>,
    pub files: Vec<String>,
    /// Finds a problem in a line of what the program prints, with the groups `line` and
    /// `message`, and if there are any `file`, `column` and `severity`.
    pub pattern: String,
}

/// The command reads a question and answers with the code; see docs/plugins.md.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Source {
    pub command: String,
    /// The files that names are looked up from.
    pub files: Vec<String>,
}

/// What a service can be asked for.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Gift {
    /// What is wrong in a file, while it is edited.
    Problems,
    /// How to go on with what is typed.
    Completions,
    /// Code that is not in the project.
    Source,
}

/// It reads questions and writes answers, one in each line; see docs/plugins.md.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Service {
    pub title: String,
    pub run: Vec<String>,
    pub files: Vec<String>,
    pub gives: Vec<Gift>,
}

/// Stands in for *New File* and *New Folder* in the projects that the plugin is for.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Creates {
    /// One of these files, in the folder or in one above it, tells that it is such a project.
    pub projects: Vec<String>,
    pub items: Vec<NewItem>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewItem {
    pub title: String,
    /// An SVG file of the plugin.
    #[serde(default)]
    pub icon: Option<String>,
    /// Its name, with `${name}` for what the user enters. Without it a folder is created.
    #[serde(default)]
    pub file: Option<String>,
    /// What is in the file, with `${name}` and `${package}`.
    #[serde(default)]
    pub text: String,
    /// Dots in what the user enters stand for folders, where folders are packages.
    #[serde(default)]
    pub packages: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Panel {
    pub id: String,
    pub title: String,
    /// An HTML file of the plugin.
    pub page: String,
    /// Its button is before those of the app, rather than behind them.
    #[serde(default)]
    pub first: bool,
}

impl Manifest {
    /// Reads and checks the one in the folder of a plugin.
    pub fn read(folder: &Path) -> Result<Self, String> {
        let place = folder.join("plugin.json");
        if !place.is_file() {
            return Err("there is no plugin.json at the top of this repository".to_owned());
        }
        parse(&files::read(&place)?, folder).map_err(|error| format!("plugin.json: {error}"))
    }

    /// What the plugin can start, with its title: this is shown before it is installed.
    pub fn programs(&self) -> Vec<(&str, &[String])> {
        let commands = self.commands.iter().map(|item| (&item.title, &item.run));
        let checks = self.checks.iter().map(|item| (&item.title, &item.run));
        let service = self.service.iter().map(|item| (&item.title, &item.run));
        commands
            .chain(checks)
            .chain(service)
            .map(|(title, run)| (title.as_str(), run.as_slice()))
            .collect()
    }

    fn check(&self, folder: &Path) -> Result<(), String> {
        check_text("name", &self.name)?;
        if !self.description.is_empty() {
            check_text("description", &self.description)?;
        }
        let counts = [
            self.themes.len(),
            self.commands.len(),
            self.menus.len(),
            self.checks.len(),
            self.sources.len(),
            self.panels.len(),
        ];
        if counts.iter().any(|count| *count > MAX_ITEMS) {
            return Err(format!("no list can have more than {MAX_ITEMS} items"));
        }
        if self.icons.len() > MAX_ICONS {
            return Err(format!("there can be {MAX_ICONS} icons at most"));
        }
        check_unique("theme", self.themes.iter().map(|theme| &theme.name))?;
        for theme in &self.themes {
            check_text("name of a theme", &theme.name)?;
            check_colors("ui", &theme.ui, &UI_COLORS)?;
            check_colors("editor", &theme.editor, &EDITOR_COLORS)?;
            check_colors("terminal", &theme.terminal, &TERMINAL_COLORS)?;
        }
        for (name, file) in &self.icons {
            check_files(std::slice::from_ref(name))?;
            check_icon(folder, file)?;
        }
        self.check_commands()?;
        self.check_checks()?;
        self.check_sources()?;
        self.check_service()?;
        check_files(&self.breakpoints)?;
        self.check_creates(folder)?;
        let panels = self.panels.iter().map(|item| (&item.id, &item.title));
        check_ids("panel", panels)?;
        for panel in &self.panels {
            check_file(folder, &panel.page, ".html")?;
        }
        Ok(())
    }

    fn check_commands(&self) -> Result<(), String> {
        let commands = self.commands.iter().map(|item| (&item.id, &item.title));
        check_ids("command", commands)?;
        for command in &self.commands {
            check_run(&command.run)?;
        }
        for menu in &self.menus {
            let id = &menu.command;
            let command = self
                .commands
                .iter()
                .find(|command| command.id == *id)
                .ok_or_else(|| format!("a menu names the command {id}, which is not there"))?;
            let lacks_file = menu.place == Place::Project && uses(&command.run, "file");
            let lacks_line = menu.place != Place::Code && uses(&command.run, "line");
            if lacks_file || lacks_line {
                return Err(format!(
                    "the command {id} needs a file or a line, which its menu does not have"
                ));
            }
            check_files(&menu.files)?;
        }
        Ok(())
    }

    fn check_sources(&self) -> Result<(), String> {
        for source in &self.sources {
            let id = &source.command;
            let command = self
                .commands
                .iter()
                .find(|command| command.id == *id)
                .ok_or_else(|| format!("sources name the command {id}, which is not there"))?;
            if uses(&command.run, "file") || uses(&command.run, "line") {
                return Err(format!(
                    "the command {id} of sources cannot have ${{file}} or ${{line}}: it reads what is asked"
                ));
            }
            if source.files.is_empty() {
                return Err(format!("the source {id} names no files"));
            }
            check_files(&source.files)?;
        }
        Ok(())
    }

    fn check_service(&self) -> Result<(), String> {
        let Some(service) = &self.service else {
            return Ok(());
        };
        check_text("title of the service", &service.title)?;
        check_run(&service.run)?;
        let others = ["project", "file", "line", "input", "breakpoints"];
        if others.iter().any(|name| uses(&service.run, name)) {
            return Err(
                "the service can only use ${plugin}: it is one for all projects".to_owned(),
            );
        }
        if service.files.is_empty() || service.gives.is_empty() {
            return Err("the service has to name its files and what it gives".to_owned());
        }
        check_files(&service.files)
    }

    fn check_creates(&self, folder: &Path) -> Result<(), String> {
        let Some(creates) = &self.creates else {
            return Ok(());
        };
        if creates.projects.is_empty() || creates.items.is_empty() {
            return Err("\"new\" has to name the files of its projects and its items".to_owned());
        }
        if creates.items.len() > MAX_ITEMS {
            return Err(format!("no list can have more than {MAX_ITEMS} items"));
        }
        check_files(&creates.projects)?;
        for item in &creates.items {
            let title = &item.title;
            check_text("title of a new file", title)?;
            if let Some(icon) = &item.icon {
                check_icon(folder, icon)?;
            }
            let file = item.file.as_deref();
            if let Some(file) = file {
                let example = file.replace("${name}", "a");
                if example.starts_with('*') || !FILES.is_match(&example) {
                    return Err(format!(
                        "\"{}\" must be a file name, which can have ${{name}}",
                        file.escape_debug()
                    ));
                }
            } else if !item.text.is_empty() {
                return Err(format!("{title} has a text, but no file"));
            }
            if item.text.chars().count() > MAX_NEW_TEXT {
                return Err(format!(
                    "the text of {title} can have {MAX_NEW_TEXT} characters at most"
                ));
            }
            let asks = file.is_some_and(|file| file.contains("${name}"));
            for found in VARIABLE.captures_iter(&item.text) {
                if &found[1] != "package" && !(asks && &found[1] == "name") {
                    return Err(format!("{} is not known in {title}", &found[0]));
                }
            }
        }
        Ok(())
    }

    fn check_checks(&self) -> Result<(), String> {
        let checks = self.checks.iter().map(|item| (&item.id, &item.title));
        check_ids("check", checks)?;
        for check in &self.checks {
            let id = &check.id;
            check_run(&check.run)?;
            for name in ["line", "breakpoints"] {
                if uses(&check.run, name) {
                    return Err(format!("the check {id} cannot use ${{{name}}}"));
                }
            }
            if check.files.is_empty() {
                return Err(format!("the check {id} names no files"));
            }
            check_files(&check.files)?;
            let pattern = Regex::new(&check.pattern)
                .map_err(|error| format!("the pattern of the check {id}: {error}"))?;
            for group in ["line", "message"] {
                if !pattern.capture_names().flatten().any(|name| name == group) {
                    return Err(format!(
                        "the pattern of the check {id} has no group (?<{group}>…)"
                    ));
                }
            }
        }
        Ok(())
    }
}

fn parse(bytes: &[u8], folder: &Path) -> Result<Manifest, String> {
    let value: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|error| error.to_string())?;
    // Looked at first: a newer one can have fields that are not known here.
    match value.get("api").and_then(serde_json::Value::as_u64) {
        Some(1..=API) => {}
        Some(newer) if newer > API => {
            return Err(format!(
                "it needs a newer version of Work-AiO (api {newer}, this one knows {API})"
            ));
        }
        _ => return Err(format!("\"api\" must be {API}")),
    }
    let manifest: Manifest = serde_json::from_value(value).map_err(|error| error.to_string())?;
    manifest.check(folder)?;
    Ok(manifest)
}

fn uses(run: &[String], name: &str) -> bool {
    run.iter()
        .any(|part| VARIABLE.captures_iter(part).any(|found| &found[1] == name))
}

fn check_text(what: &str, text: &str) -> Result<(), String> {
    if text.trim().is_empty() || text.chars().count() > MAX_TEXT {
        return Err(format!("the {what} must have 1 to {MAX_TEXT} characters"));
    }
    if text.chars().any(is_hidden) {
        return Err(format!("the {what} has characters that cannot be shown"));
    }
    Ok(())
}

/// Characters that are not seen, or that change the order of others: what the user
/// is asked to agree to must be what is there.
fn is_hidden(character: char) -> bool {
    character.is_control()
        || matches!(character,
            '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{180e}' | '\u{3164}'
            | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}'
            | '\u{feff}' | '\u{ffa0}' | '\u{e0000}'..='\u{e0fff}')
}

fn check_ids<'a>(
    what: &str,
    items: impl Iterator<Item = (&'a String, &'a String)> + Clone,
) -> Result<(), String> {
    for (id, title) in items.clone() {
        if !ID.is_match(id) {
            return Err(format!(
                "the {what} id \"{}\" can only have a-z, 0-9 and -",
                id.escape_debug()
            ));
        }
        check_text(&format!("title of a {what}"), title)?;
    }
    check_unique(what, items.map(|(id, _)| id))
}

fn check_unique<'a>(what: &str, names: impl Iterator<Item = &'a String>) -> Result<(), String> {
    let mut seen = HashSet::new();
    for name in names {
        if !seen.insert(name) {
            return Err(format!("there are two {what}s \"{}\"", name.escape_debug()));
        }
    }
    Ok(())
}

fn check_colors(group: &str, colors: &Colors, known: &[&str]) -> Result<(), String> {
    for (name, color) in colors {
        if !known.contains(&name.as_str()) {
            return Err(format!(
                "{group} has no color \"{}\"; it has {}",
                name.escape_debug(),
                known.join(", ")
            ));
        }
        if !COLOR.is_match(color) {
            return Err(format!("the color {group}.{name} must be like #1c1e24"));
        }
    }
    Ok(())
}

fn check_files(files: &[String]) -> Result<(), String> {
    match files.iter().find(|name| !FILES.is_match(name)) {
        Some(name) => Err(format!(
            "\"{}\" must be a file name or an ending such as *.go",
            name.escape_debug()
        )),
        None => Ok(()),
    }
}

fn check_run(run: &[String]) -> Result<(), String> {
    let Some(program) = run.first() else {
        return Err("a command without a program".to_owned());
    };
    check_text("program of a command", program)?;
    if uses(std::slice::from_ref(program), "input") {
        return Err("the program of a command cannot be ${input}".to_owned());
    }
    for part in run {
        if part.chars().any(is_hidden) {
            return Err("a command has characters that cannot be shown".to_owned());
        }
        for found in VARIABLE.captures_iter(part) {
            let known = ["project", "file", "line", "plugin", "input", "breakpoints"];
            if !known.contains(&&found[1]) {
                return Err(format!("{} is not known", &found[0]));
            }
        }
    }
    Ok(())
}

fn check_icon(folder: &Path, file: &str) -> Result<(), String> {
    check_file(folder, file, ".svg")?;
    let icon = folder.join(file).metadata();
    if icon.is_ok_and(|icon| icon.len() > MAX_ICON) {
        return Err(format!("{file} is too large for an icon"));
    }
    Ok(())
}

/// Only names that need no change in an address, and that do not lead out of the plugin.
pub(super) fn is_inside(path: &str) -> bool {
    PATH.is_match(path)
        && Path::new(path)
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
}

fn check_file(folder: &Path, path: &str, ending: &str) -> Result<(), String> {
    let shown = path.escape_debug();
    if !is_inside(path) || !path.ends_with(ending) {
        return Err(format!(
            "\"{shown}\" must be the path of a {ending} file in the plugin"
        ));
    }
    if !folder.join(path).is_file() {
        return Err(format!("the file {shown} is not there"));
    }
    Ok(())
}
