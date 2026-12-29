//! Search in the files of a project, and where a name in the code is declared,
//! implemented and used. Git does the searching, so nothing has to be indexed or
//! installed. What a line declares is told from its form; types are not
//! analysed, so names that several classes share are ranked by likelihood.

use std::{
    collections::{BTreeSet, HashSet},
    io::{BufRead, BufReader, Read},
    path::{Component, Path, PathBuf},
    process::Stdio,
    sync::LazyLock,
    thread,
};

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::{
    endpoints::{Endpoint, list_endpoints},
    git_changes::{git, git_error},
    spaces::repository_root,
};

const MAX_HITS: usize = 1000;
const MAX_NAMES: usize = 50_000;
/// Lines of generated files can be very long; only the part around the hit is shown.
const MAX_TEXT: usize = 300;

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Hit {
    /// Relative to the top folder of the repository.
    pub path: String,
    pub line: usize,
    /// Counted like JavaScript does, from 1.
    pub column: usize,
    pub text: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct TextQuery {
    pub text: String,
    pub case_sensitive: bool,
    pub words: bool,
    pub regex: bool,
    /// Such as `*.java, !*Test.java`; empty means every file.
    pub files: String,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub struct TextResult {
    pub hits: Vec<Hit>,
    /// There were more than are listed.
    pub more: bool,
}

/// A name in the code, as it was clicked.
#[derive(Clone, Debug, Deserialize)]
pub struct SymbolQuery {
    pub name: String,
    pub path: String,
    pub line: usize,
    /// `service` in `service.create()`. Empty when it is no name, as in `find().create()`.
    pub qualifier: Option<String>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub struct SymbolResult {
    /// The most likely one first.
    pub definitions: Vec<Hit>,
    /// The first definition is meant, as far as the code tells.
    pub certain: bool,
    pub implementations: Vec<Hit>,
    pub usages: Vec<Hit>,
    /// Can be more than `usages` holds.
    pub total: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Symbol {
    pub name: String,
    pub path: String,
    pub line: usize,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub struct Names {
    pub files: Vec<String>,
    /// Classes, interfaces and the like.
    pub types: Vec<Symbol>,
    pub endpoints: Vec<Endpoint>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub struct Paths {
    /// Folders come first and end with a slash.
    pub paths: Vec<String>,
    /// Can be more than `paths` holds.
    pub total: usize,
}

// ---------- what a line of code declares ----------

/// Languages by the way they declare things.
#[derive(Clone, Copy, Eq, PartialEq)]
enum Family {
    /// Type before name: `private String name;`
    Java,
    /// Keyword before name: `fun name()`
    Keyword,
    Script,
    Python,
}

fn family_of(path: &str) -> Option<Family> {
    let extension = path.rsplit_once('.')?.1;
    Some(match extension {
        "java" | "cs" | "groovy" | "dart" | "c" | "h" | "cc" | "cpp" | "hpp" => Family::Java,
        "kt" | "kts" | "scala" | "go" | "rs" | "swift" | "php" | "rb" | "proto" => Family::Keyword,
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "mts" | "cts" | "vue" | "svelte" => {
            Family::Script
        }
        "py" | "pyi" => Family::Python,
        _ => return None,
    })
}

macro_rules! pattern {
    ($name:ident, $text:expr) => {
        static $name: LazyLock<Regex> =
            LazyLock::new(|| Regex::new($text).expect("a valid pattern"));
    };
}

pattern!(
    TYPE,
    r"(?:^|[\s(])(?:enum\s+class|class|interface|@interface|enum|record|object|trait|struct|protocol|typealias|type|namespace|message)\s+([\p{L}_$][\w$]*)(.*)$"
);
pattern!(
    FUNCTION,
    r"(?:^|\s)(?:function\*?|def|fun|fn|func|rpc|macro_rules!)\s+(?:<[^>]*>\s*)?(?:\([^)]*\)\s*)?(?:[\w<>?]+\.)?([\p{L}_$][\w$]*)"
);
pattern!(
    VARIABLE,
    r"^(\s*)(?:(?:export|default|declare|pub(?:\([^)]*\))?|private|public|protected|internal|override|lateinit|abstract|open)\s+)*(?:const|let|var|val|static)\s+(?:mut\s+)?([\p{L}_$][\w$]*)"
);
// Annotations and modifiers, a type, a name, and what follows it.
pattern!(
    TYPED,
    r"^\s*(?:@\w+(?:\([^)]*\))?\s+)*((?:(?:public|private|protected|internal|static|final|abstract|synchronized|default|native|override|virtual|async|readonly|const|volatile|transient|sealed|inline|late)\s+)*)(?:<.+?>\s+)?([\p{L}_$][\w$.]*)(?:<.*>)?(?:\[\])*\??\s+([\p{L}_$][\w$]*)\s*([(=;,:])"
);
pattern!(CONSTANT, r"^\s*([A-Z][A-Z0-9_]+)\s*(?:\(.*)?[,;{]?\s*$");
pattern!(
    SCRIPT_METHOD,
    r#"^\s*(?:(?:public|private|protected|static|override|abstract|async|get|set|readonly)\s+)*[*#]?([\p{L}_$][\w$]*)\??\s*(?:<[^>]*>)?\([^"'`]*\)\s*(?:(?::\s*[^=]+)?\{|:\s*[^=]+;)\s*$"#
);
pattern!(
    SCRIPT_PROPERTY,
    r"^\s*(?:(?:public|private|protected|static|readonly)\s+)*([\p{L}_$][\w$]*)\??\s*(?:[:=]\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*(?::[^=]+)?=>|:\s*[^,(]+;\s*$)"
);
pattern!(PYTHON_NAME, r"^([\p{L}_]\w*)\s*(?::[^=]+)?=[^=]");
pattern!(HERITAGE, r"^\s*(?:extends|implements)\s+(.*)$");
pattern!(IMPL_FOR, r"^\s*(?:unsafe\s+)?impl\b(.*?)\sfor\s");

const NOT_A_TYPE: [&str; 20] = [
    "return",
    "new",
    "throw",
    "else",
    "case",
    "await",
    "yield",
    "in",
    "of",
    "assert",
    "goto",
    "delete",
    "package",
    "import",
    "extends",
    "implements",
    "public",
    "private",
    "protected",
    "static",
];
const NOT_A_NAME: [&str; 12] = [
    "if",
    "for",
    "while",
    "switch",
    "catch",
    "function",
    "return",
    "constructor",
    "super",
    "do",
    "else",
    "with",
];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Kind {
    Type,
    /// Has no body here, as in an interface.
    Signature,
    Member,
    /// Only of interest within its file.
    Local,
}

fn is_comment(line: &str) -> bool {
    let line = line.trim_start();
    [
        "//", "*", "/*", "#", "<!--", "import ", "from ", "package ", "using ", "use ",
    ]
    .iter()
    .any(|start| line.starts_with(start))
}

/// Names that a line declares.
fn declared(line: &str, family: Family) -> Vec<(&str, Kind)> {
    let mut found = Vec::new();
    if is_comment(line) {
        return found;
    }
    if let Some(captures) = TYPE.captures(line)
        && let Some(name) = captures.get(1)
    {
        found.push((name.as_str(), Kind::Type));
    }
    let ends_open = line.trim_end().ends_with(';');
    let member = if ends_open {
        Kind::Signature
    } else {
        Kind::Member
    };
    if family != Family::Java
        && let Some(name) = FUNCTION.captures(line).and_then(|captures| captures.get(1))
    {
        found.push((name.as_str(), member));
    }
    if family != Family::Python
        && let Some(captures) = VARIABLE.captures(line)
        && let Some(name) = captures.get(2)
    {
        let kind = if captures[1].is_empty() {
            Kind::Member
        } else {
            Kind::Local
        };
        found.push((name.as_str(), kind));
    }
    match family {
        Family::Java => {
            if let Some(captures) = TYPED.captures(line)
                && let (Some(name), Some(end)) = (captures.get(3), captures.get(4))
                && !NOT_A_TYPE.contains(&&captures[2])
            {
                let kind = match end.as_str() {
                    "(" => member,
                    _ if captures[1].is_empty() => Kind::Local,
                    _ => Kind::Member,
                };
                found.push((name.as_str(), kind));
            }
            if let Some(name) = CONSTANT.captures(line).and_then(|captures| captures.get(1)) {
                found.push((name.as_str(), Kind::Member));
            }
        }
        Family::Script => {
            for pattern in [&SCRIPT_METHOD, &SCRIPT_PROPERTY] {
                if let Some(name) = pattern.captures(line).and_then(|captures| captures.get(1)) {
                    found.push((name.as_str(), member));
                }
            }
        }
        Family::Python => {
            if let Some(name) = PYTHON_NAME
                .captures(line)
                .and_then(|captures| captures.get(1))
            {
                found.push((name.as_str(), Kind::Member));
            }
        }
        Family::Keyword => {}
    }
    found.retain(|(name, _)| !NOT_A_NAME.contains(name));
    found
}

/// Removes `<…>`: a type argument is neither a parent nor its bound.
fn without_generics(text: &str) -> String {
    let mut depth = 0_usize;
    text.chars()
        .filter(|letter| match letter {
            '<' => {
                depth += 1;
                false
            }
            '>' => {
                depth = depth.saturating_sub(1);
                false
            }
            _ => depth == 0,
        })
        .collect()
}

fn has_word(text: &str, word: &str) -> bool {
    text.split(|letter: char| !letter.is_alphanumeric() && letter != '_' && letter != '$')
        .any(|part| part == word)
}

/// Whether the line declares something that extends or implements `name`.
fn implements(line: &str, name: &str, family: Family) -> bool {
    if is_comment(line) {
        return false;
    }
    if let Some(captures) = HERITAGE.captures(line) {
        return has_word(&without_generics(&captures[1]), name);
    }
    if let Some(captures) = IMPL_FOR.captures(line) {
        return has_word(&without_generics(&captures[1]), name);
    }
    let Some(captures) = TYPE.captures(line) else {
        return false;
    };
    let rest = without_generics(&captures[2]);
    let parents = [" extends ", " implements "]
        .iter()
        .filter_map(|word| rest.find(word))
        .min()
        .or_else(|| match family {
            Family::Python => rest.find('('),
            // After the constructor in Kotlin: `class A(val b: B) : C()`
            Family::Keyword | Family::Java => rest.rfind(" : ").or_else(|| rest.rfind("): ")),
            Family::Script => None,
        });
    parents.is_some_and(|start| has_word(&rest[start..], name))
}

// ---------- searching ----------

pub(crate) fn root_of(directory: &Path) -> (PathBuf, bool) {
    match repository_root(directory) {
        Some(root) => (root, true),
        None => (directory.to_owned(), false),
    }
}

/// Runs `git grep` and hands over each hit until `visit` returns `false`.
pub(crate) fn grep(
    directory: &Path,
    options: &[&str],
    pattern: &str,
    files: &[String],
    mut visit: impl FnMut(&str, usize, usize, &str) -> bool,
) -> Result<(), String> {
    let (root, tracked) = root_of(directory);
    let mut command = git(&root);
    command.arg("grep");
    // New files count too, but not what the project ignores.
    command.arg(if tracked { "--untracked" } else { "--no-index" });
    command
        .args([
            "--exclude-standard",
            "--no-color",
            "--line-number",
            "--column",
        ])
        .args(["--full-name", "-I", "--null"])
        .args(options)
        .args(["-e", pattern, "--"])
        .args(files)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|error| error.to_string())?;
    let mut stopped = false;
    if let Some(output) = child.stdout.take() {
        let mut output = BufReader::new(output);
        let mut bytes = Vec::new();
        while output
            .read_until(b'\n', &mut bytes)
            .map_err(|error| error.to_string())?
            > 0
        {
            let entry = String::from_utf8_lossy(&bytes);
            let mut fields = entry.trim_end_matches(['\n', '\r']).splitn(4, '\0');
            if let (Some(path), Some(line), Some(column), Some(text)) =
                (fields.next(), fields.next(), fields.next(), fields.next())
                && let (Ok(line), Ok(column)) = (line.parse(), column.parse())
                && !visit(path, line, column, text)
            {
                stopped = true;
                break;
            }
            bytes.clear();
        }
    }
    if stopped {
        let _ = child.kill();
        let _ = child.wait();
        return Ok(());
    }
    let mut message = String::new();
    if let Some(mut errors) = child.stderr.take() {
        let _ = errors.read_to_string(&mut message);
    }
    match child.wait().map_err(|error| error.to_string())?.code() {
        // 1 means that nothing was found.
        Some(0 | 1) => Ok(()),
        _ => Err(message.trim().trim_start_matches("fatal: ").to_owned()),
    }
}

/// `byte` is where the hit starts, from 1.
fn hit(path: &str, line: usize, byte: usize, text: &str) -> Hit {
    let mut start = byte.saturating_sub(1).min(text.len());
    while !text.is_char_boundary(start) {
        start -= 1;
    }
    let before = &text[..start];
    let shown = if text.len() > MAX_TEXT {
        let lead: String = before
            .chars()
            .rev()
            .take(60)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect();
        lead.chars()
            .chain(text[start..].chars())
            .take(MAX_TEXT)
            .collect()
    } else {
        text.to_owned()
    };
    Hit {
        path: path.to_owned(),
        line,
        column: before.encode_utf16().count() + 1,
        text: shown.trim().to_owned(),
    }
}

pub fn search_text(directory: &Path, query: &TextQuery) -> Result<TextResult, String> {
    let text = query.text.lines().next().unwrap_or_default();
    let mut result = TextResult::default();
    if text.is_empty() {
        return Ok(result);
    }
    let mut options = vec![if query.regex {
        "--perl-regexp"
    } else {
        "--fixed-strings"
    }];
    if !query.case_sensitive {
        options.push("--ignore-case");
    }
    if query.words {
        options.push("--word-regexp");
    }
    let files: Vec<String> = query
        .files
        .split(',')
        .map(str::trim)
        .filter(|mask| !mask.is_empty())
        .map(|mask| match mask.strip_prefix('!') {
            Some(mask) => format!(":(exclude){mask}"),
            None => mask.to_owned(),
        })
        .collect();
    grep(
        directory,
        &options,
        text,
        &files,
        |path, line, byte, text| {
            result.more = result.hits.len() == MAX_HITS;
            if !result.more {
                result.hits.push(hit(path, line, byte, text));
            }
            !result.more
        },
    )?;
    Ok(result)
}

/// Every file and type of the project, for the search by name.
pub fn list_names(directory: &Path) -> Result<Names, String> {
    thread::scope(|scope| {
        let endpoints = scope.spawn(|| list_endpoints(directory));
        let (files, types) = files_and_types(directory)?;
        let endpoints = endpoints
            .join()
            .map_err(|_| "the endpoints could not be read".to_owned())??;
        Ok(Names {
            files,
            types,
            endpoints,
        })
    })
}

/// Every file and folder of the project, for the search in Files.
/// Ignored folders are named, but not what is in them.
pub fn list_paths(directory: &Path) -> Result<Paths, String> {
    let directory = directory
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let (root, tracked) = root_of(&directory);
    let mut paths = list_files(&root, tracked)?;
    if tracked {
        paths.extend(git_paths(
            &root,
            &[
                "ls-files",
                "-z",
                "--others",
                "--ignored",
                "--exclude-standard",
                "--directory",
            ],
        )?);
    }
    // Git lists submodules and links like files, also when they are folders in the tree.
    for path in &mut paths {
        if !path.ends_with('/') && root.join(path.as_str()).is_dir() {
            path.push('/');
        }
    }
    // The project can be a folder further down in the repository.
    let project = directory.strip_prefix(&root).unwrap_or(Path::new(""));
    let mut folders = BTreeSet::new();
    let mut files = BTreeSet::new();
    for path in &paths {
        let place = Path::new(path.trim_end_matches('/'));
        if !place.starts_with(project) {
            continue;
        }
        let is_folder = path.ends_with('/');
        if !is_folder {
            files.insert(path.clone());
        }
        folders.extend(
            place
                .ancestors()
                .skip(usize::from(!is_folder))
                .take_while(|folder| *folder != project)
                .map(|folder| format!("{}/", folder.display())),
        );
    }
    Ok(Paths {
        total: folders.len() + files.len(),
        paths: folders.into_iter().chain(files).take(MAX_NAMES).collect(),
    })
}

/// Runs a git command that prints paths with a zero byte after each.
fn git_paths(root: &Path, arguments: &[&str]) -> Result<Vec<String>, String> {
    let output = git(root)
        .args(arguments)
        .output()
        .map_err(|error| error.to_string())?;
    // With 1, `git grep` only says that there is nothing.
    if !matches!(output.status.code(), Some(0 | 1)) {
        return Err(git_error(&output.stderr));
    }
    Ok(String::from_utf8_lossy(&output.stdout)
        .split('\0')
        .filter(|path| !path.is_empty())
        .map(str::to_owned)
        .collect())
}

/// Files that are not ignored. A repository inside this one is a path with a slash at the end.
fn list_files(root: &Path, tracked: bool) -> Result<Vec<String>, String> {
    if !tracked {
        return git_paths(
            root,
            &[
                "grep",
                "--no-index",
                "--exclude-standard",
                "--files-with-matches",
                "--null",
                "-e",
                "",
            ],
        );
    }
    let deleted: HashSet<String> = git_paths(root, &["ls-files", "-z", "--deleted"])?
        .into_iter()
        .collect();
    let mut files = git_paths(
        root,
        &[
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
            "--deduplicate",
        ],
    )?;
    files.retain(|path| !deleted.contains(path));
    Ok(files)
}

fn files_and_types(directory: &Path) -> Result<(Vec<String>, Vec<Symbol>), String> {
    let (root, tracked) = root_of(directory);
    let mut files = list_files(&root, tracked)?;
    files.retain(|path| !path.ends_with('/'));
    files.truncate(MAX_NAMES);

    let mut types = Vec::new();
    let pattern = "(class|interface|enum|record|object|trait|struct|protocol|typealias|type|namespace|message)[[:space:]]+[[:alpha:]_$]";
    grep(
        directory,
        &["--extended-regexp"],
        pattern,
        &[],
        |path, line, _, text| {
            if let Some(family) = family_of(path) {
                types.extend(
                    declared(text, family)
                        .into_iter()
                        .filter(|(_, kind)| *kind == Kind::Type)
                        .map(|(name, _)| Symbol {
                            name: name.to_owned(),
                            path: path.to_owned(),
                            line,
                        }),
                );
            }
            types.len() < MAX_NAMES
        },
    )?;
    Ok((files, types))
}

/// Functions, methods and fields whose name contains `query`.
pub fn search_symbols(directory: &Path, query: &str) -> Result<Vec<Symbol>, String> {
    const MAX: usize = 100;
    let wanted = query.to_lowercase();
    let mut found = Vec::new();
    if wanted.trim().is_empty() || wanted.contains('\n') {
        return Ok(found);
    }
    grep(
        directory,
        &["--fixed-strings", "--ignore-case"],
        query,
        &[],
        |path, line, _, text| {
            if let Some(family) = family_of(path) {
                for (name, kind) in declared(text, family) {
                    if matches!(kind, Kind::Member | Kind::Signature)
                        && name.to_lowercase().contains(&wanted)
                    {
                        found.push(Symbol {
                            name: name.to_owned(),
                            path: path.to_owned(),
                            line,
                        });
                    }
                }
            }
            found.len() < MAX
        },
    )?;
    // The best names first: exact, then those that start with it.
    found.sort_by_key(|symbol| {
        let name = symbol.name.to_lowercase();
        (name != wanted, !name.starts_with(&wanted), name.len())
    });
    Ok(found)
}

// ---------- declaration, implementations, usages ----------

pub fn find_symbol(directory: &Path, query: &SymbolQuery) -> Result<SymbolResult, String> {
    let name = query.name.as_str();
    let mut result = SymbolResult::default();
    if name.is_empty() || name.contains(char::is_whitespace) {
        return Ok(result);
    }
    let mut definitions: Vec<(Hit, Kind)> = Vec::new();
    grep(
        directory,
        &["--fixed-strings", "--word-regexp"],
        name,
        &[],
        |path, line, byte, text| {
            let family = family_of(path);
            let kind = family.and_then(|family| {
                let names = declared(text, family);
                names
                    .into_iter()
                    .find(|(found, _)| *found == name)
                    .map(|(_, kind)| kind)
            });
            // Variables of other files are other variables.
            let kind = kind.filter(|kind| *kind != Kind::Local || path == query.path);
            if let Some(kind) = kind {
                definitions.push((hit(path, line, byte, text), kind));
            } else if family.is_some_and(|family| implements(text, name, family)) {
                result.implementations.push(hit(path, line, byte, text));
            } else if !text.trim_start().starts_with("import ") {
                result.total += 1;
                if result.usages.len() < MAX_HITS {
                    result.usages.push(hit(path, line, byte, text));
                }
            }
            true
        },
    )?;

    let (root, _) = root_of(directory);
    let source = std::fs::read_to_string(root.join(&query.path)).unwrap_or_default();
    let context = Context::new(query, &source);
    // A click on `Order` means the type rather than a method or field of that name.
    let has_type = definitions.iter().any(|(_, kind)| *kind == Kind::Type);
    let mut ranked: Vec<(i32, Hit, Kind)> = definitions
        .into_iter()
        .map(|(hit, kind)| {
            let other = i32::from(has_type && kind != Kind::Type && query.qualifier.is_none());
            (context.score(&hit) - other * 40, hit, kind)
        })
        .collect();
    ranked.sort_by_key(|(score, hit, _)| (-score, context.distance(hit)));

    // Lombok writes getters and setters: go to the field instead.
    if ranked.first().is_none_or(|first| first.0 < SURE)
        && let Some(field) = context
            .owner
            .as_deref()
            .and_then(|owner| generated_for(directory, owner, name).transpose())
    {
        ranked.insert(0, (SURE, field?, Kind::Member));
    }

    result.certain = match ranked.as_slice() {
        [] => false,
        // Of another class than the object has, it is only a guess.
        [only] => context.owner.is_none() || only.0 >= SURE,
        [first, second, ..] => {
            first.0 >= SURE && (second.0 < first.0 || second.1.path == first.1.path)
                || first.0 >= NEAR && second.0 < NEAR && !context.is_unknown_object()
        }
    };
    // What an interface asks for is written in the classes that implement it.
    if let Some((_, declaration, kind)) = ranked.first()
        && result.certain
        && *kind != Kind::Type
        && let Some(owner) = stem(&declaration.path).map(str::to_owned)
    {
        let declared_in = declaration.path.clone();
        let classes = implementers(directory, &owner)?;
        if !classes.is_empty() {
            let (inside, outside): (Vec<_>, Vec<_>) = ranked
                .into_iter()
                .partition(|(_, hit, _)| hit.path != declared_in && classes.contains(&hit.path));
            result.implementations = inside.into_iter().map(|(_, hit, _)| hit).collect();
            ranked = outside;
        }
    }
    result.definitions = ranked
        .into_iter()
        .map(|(_, hit, _)| hit)
        .take(MAX_HITS)
        .collect();
    Ok(result)
}

/// The field `name` in the class `owner`, for `getName`, `setName`, `isName` and `withName`.
fn generated_for(directory: &Path, owner: &str, method: &str) -> Result<Option<Hit>, String> {
    let Some(property) = ["get", "set", "is", "with"]
        .iter()
        .find_map(|start| method.strip_prefix(start))
        .filter(|rest| rest.starts_with(char::is_uppercase))
    else {
        return Ok(None);
    };
    let mut letters = property.chars();
    let field: String = letters
        .next()
        .into_iter()
        .flat_map(char::to_lowercase)
        .chain(letters)
        .collect();
    let mut found = None;
    let files = [format!("*{owner}.java"), format!("*{owner}.kt")];
    grep(
        directory,
        &["--fixed-strings", "--word-regexp"],
        &field,
        &files,
        |path, line, byte, text| {
            let is_field = stem(path) == Some(owner)
                && family_of(path).is_some_and(|family| {
                    let names = declared(text, family);
                    names
                        .iter()
                        // Lombok can make them private, so that nothing is written before the type.
                        .any(|(name, kind)| {
                            *name == field && matches!(kind, Kind::Member | Kind::Local)
                        })
                });
            if is_field {
                found = Some(hit(path, line, byte, text));
            }
            found.is_none()
        },
    )?;
    Ok(found)
}

/// Files with a class that extends or implements `name`.
fn implementers(directory: &Path, name: &str) -> Result<HashSet<String>, String> {
    let mut files = HashSet::new();
    grep(
        directory,
        &["--fixed-strings", "--word-regexp"],
        name,
        &[],
        |path, _, _, text| {
            if family_of(path).is_some_and(|family| implements(text, name, family)) {
                files.insert(path.to_owned());
            }
            true
        },
    )?;
    Ok(files)
}

fn stem(path: &str) -> Option<&str> {
    Path::new(path).file_stem()?.to_str()
}

/// The file imports it, or it is in the same file.
const SURE: i32 = 90;
/// The same folder, which is the same package in Java.
const NEAR: i32 = 50;

/// What the file with the click tells about the names in it.
struct Context<'a> {
    query: &'a SymbolQuery,
    /// Paths without extension from which the name, or its class, is imported.
    imported: Vec<String>,
    /// Class of the object before the dot.
    owner: Option<String>,
}

pattern!(
    JAVA_IMPORT,
    r"^\s*import\s+(?:static\s+)?([\w.$]+)\s*;?\s*$"
);
pattern!(
    SCRIPT_IMPORT,
    r#"(?s)\b(?:import|export)\s+([^;'"]*?)\s+from\s+['"]([^'"]+)['"]"#
);

/// The type of a variable, as it is written where the variable is declared.
fn type_of(name: &str, source: &str, line: usize) -> Option<String> {
    let name = regex::escape(name);
    let declared = [
        format!(r"\b([A-Z][\w$]*)(?:<[^;=(){{}}]*>)?(?:\[\])?\s+{name}\b"),
        format!(r"\b{name}\??\s*:\s*([A-Z][\w$]*)"),
        format!(
            r"\b(?:var|val|let|const|auto)\s+(?:mut\s+)?{name}\s*=\s*(?:await\s+)?(?:new\s+)?([A-Z][\w$]*)"
        ),
    ];
    let assigned = [format!(r"\b{name}\s*=\s*(?:new\s+)?([A-Z][\w$]*)")];
    // Other methods can have another variable of that name: the closest one above is in effect.
    let closest = |patterns: &[String]| {
        patterns
            .iter()
            .filter_map(|pattern| Regex::new(pattern).ok())
            .flat_map(|pattern| {
                pattern
                    .captures_iter(source)
                    .filter_map(|found| {
                        let kind = found.get(1)?;
                        let at = source[..kind.start()].matches('\n').count() + 1;
                        let distance = if at <= line {
                            line - at
                        } else {
                            1_000_000 + at
                        };
                        Some((distance, kind.as_str().to_owned()))
                    })
                    .collect::<Vec<_>>()
            })
            .min_by_key(|(distance, _)| *distance)
            .map(|(_, kind)| kind)
    };
    closest(&declared).or_else(|| closest(&assigned))
}

impl<'a> Context<'a> {
    fn new(query: &'a SymbolQuery, source: &str) -> Self {
        let qualifier = query
            .qualifier
            .as_deref()
            .filter(|word| !matches!(*word, "" | "this" | "self" | "super"));
        let owner = qualifier.and_then(|word| {
            if word.starts_with(char::is_uppercase) {
                return Some(word.to_owned());
            }
            type_of(word, source, query.line)
        });
        let wanted = owner.as_deref().unwrap_or(&query.name);
        let mut imported = Vec::new();
        for line in source.lines() {
            if let Some(captures) = JAVA_IMPORT.captures(line) {
                let parts: Vec<&str> = captures[1].split('.').collect();
                match parts.as_slice() {
                    [.., last] if *last == wanted => imported.push(parts.join("/")),
                    // A static import names the member after its class.
                    [class @ .., last] if *last == query.name => imported.push(class.join("/")),
                    _ => {}
                }
            }
        }
        let folder = Path::new(&query.path).parent().unwrap_or(Path::new(""));
        for captures in SCRIPT_IMPORT.captures_iter(source) {
            let from = &captures[2];
            if from.starts_with('.')
                && (has_word(&captures[1], wanted) || has_word(&captures[1], &query.name))
            {
                imported.push(joined(folder, from));
            }
        }
        Self {
            query,
            imported,
            owner,
        }
    }

    /// There is something before the dot, and nothing tells what it is.
    fn is_unknown_object(&self) -> bool {
        self.owner.is_none()
            && self
                .query
                .qualifier
                .as_deref()
                .is_some_and(|word| !matches!(word, "this" | "self" | "super"))
    }

    fn score(&self, hit: &Hit) -> i32 {
        let plain = hit
            .path
            .rsplit_once('.')
            .map_or(hit.path.as_str(), |(path, _)| path);
        let plain = plain.strip_suffix("/index").unwrap_or(plain);
        let is_import = |import: &String| {
            plain == import.as_str()
                || plain.ends_with(import.as_str())
                    && plain[..plain.len() - import.len()].ends_with('/')
        };
        if self.imported.iter().any(is_import) {
            return 100;
        }
        if self.owner.is_some() && stem(&hit.path) == self.owner.as_deref() {
            return 95;
        }
        let same_folder = Path::new(&hit.path).parent() == Path::new(&self.query.path).parent();
        let score = match () {
            () if hit.path == self.query.path
                && self
                    .query
                    .qualifier
                    .as_deref()
                    .is_none_or(|word| matches!(word, "this" | "self" | "super")) =>
            {
                SURE
            }
            () if self.owner.is_none() && same_folder => NEAR,
            () => 10,
        };
        // Tests repeat names of the code they test.
        score - i32::from(hit.path.contains("/test/"))
    }

    /// In the same file the closest declaration above is the one in effect.
    fn distance(&self, hit: &Hit) -> usize {
        if hit.path != self.query.path {
            return 0;
        }
        if hit.line <= self.query.line {
            self.query.line - hit.line
        } else {
            1_000_000 + hit.line
        }
    }
}

/// `./api` seen from `src/cli` is `src/cli/api`. Known extensions are dropped.
fn joined(folder: &Path, relative: &str) -> String {
    let mut parts: Vec<&str> = folder.iter().filter_map(|part| part.to_str()).collect();
    for part in Path::new(relative).components() {
        match part {
            Component::ParentDir => {
                parts.pop();
            }
            Component::Normal(name) => parts.extend(name.to_str()),
            _ => {}
        }
    }
    let path = parts.join("/");
    match path.rsplit_once('.') {
        Some((plain, "js" | "ts" | "jsx" | "tsx" | "mjs" | "vue" | "svelte")) => plain.to_owned(),
        _ => path,
    }
}
