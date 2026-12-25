//! The settings of Spring and Quarkus projects: which address a client calls in
//! which environment.

use std::{
    cell::RefCell,
    collections::{BTreeSet, HashMap},
    fs,
    path::Path,
};

use serde::{Deserialize, Serialize};

use super::Field;
use crate::code_search::{grep, root_of};

/// The profile that is active when none is chosen.
pub const DEFAULT: &str = "default";
const MAX_DEPTH: usize = 10;

/// A server that a client calls.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Environment {
    pub name: String,
    pub url: String,
    /// The path of the method there, when the settings make it another one in each.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// Those that the settings say, which can be others in each environment.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub headers: Vec<Field>,
}

struct Source {
    /// The folder with the `src` that it is in.
    module: String,
    profile: String,
    values: HashMap<String, String>,
}

/// From the weakest to the strongest within a module and a profile.
#[derive(Default)]
pub struct Config(Vec<Source>);

/// `orders/src/main/java/A.java` is in `orders`.
pub fn module_of(path: &str) -> &str {
    if path.starts_with("src/") {
        return "";
    }
    path.find("/src/").map_or_else(
        || path.rsplit_once('/').map_or("", |(folder, _)| folder),
        |end| &path[..end],
    )
}

/// `order-api.baseUrl` and `order_api.base-url` are the same setting.
fn normal(key: &str) -> String {
    key.chars()
        .filter(|letter| !matches!(letter, '-' | '_' | '"'))
        .flat_map(char::to_lowercase)
        .collect()
}

impl Config {
    pub fn read(directory: &Path) -> Self {
        let kinds = ["yml", "yaml", "properties"];
        let patterns: Vec<String> = ["*application", "*bootstrap", "*microprofile-config"]
            .iter()
            .flat_map(|name| kinds.map(|kind| format!("{name}*.{kind}")))
            .collect();
        let mut folders = BTreeSet::new();
        // Without settings the address stays as it is written in the code.
        let _ = grep(directory, &[], "[:=]", &patterns, |path, _, _, _| {
            folders.insert(path.rsplit_once('/').map_or("", |parts| parts.0).to_owned());
            true
        });
        let (root, _) = root_of(directory);
        let mut config = Self::default();
        let mut left_out = Vec::new();
        for folder in folders {
            if folder.contains("src/test/") {
                continue;
            }
            // Files that git ignores count too: those for this computer often are.
            let mut names: Vec<String> = fs::read_dir(root.join(&folder))
                .into_iter()
                .flatten()
                .flatten()
                .filter_map(|entry| entry.file_name().into_string().ok())
                .collect();
            // What comes later wins: `.properties` over `.yml`, and `application` over `bootstrap`.
            names.sort_by(|a, b| b.cmp(a));
            for name in names {
                let Some((stem, kind)) = name.rsplit_once('.') else {
                    continue;
                };
                let Some(rest) = ["bootstrap", "application", "microprofile-config"]
                    .iter()
                    .find_map(|start| stem.strip_prefix(start))
                else {
                    continue;
                };
                let profile = match rest.strip_prefix('-') {
                    Some(profile) => profile,
                    None if rest.is_empty() => DEFAULT,
                    None => continue,
                };
                let Some(text) = kinds
                    .contains(&kind)
                    .then(|| fs::read_to_string(root.join(&folder).join(&name)).ok())
                    .flatten()
                else {
                    continue;
                };
                let documents = if kind == "properties" {
                    read_properties(&text)
                } else {
                    read_yaml(&text)
                };
                let place = format!("{folder}/{name}");
                let module = module_of(&place);
                for document in documents {
                    let not_for = config.add(module, profile, document);
                    left_out.extend(not_for.into_iter().map(|own| (module.to_owned(), own)));
                }
            }
        }
        // Such a profile must not take over what is set for all others. That it is not
        // set is written like a setting that leads nowhere.
        for (module, (profile, key)) in left_out {
            let unset = format!("${{{key}}}");
            let own = config.source(&module, &profile);
            own.values.entry(key).or_insert(unset);
        }
        config
    }

    fn source(&mut self, module: &str, profile: &str) -> &mut Source {
        let found = self
            .0
            .iter()
            .rposition(|source| source.module == module && source.profile == profile);
        let place = found.unwrap_or_else(|| {
            self.0.push(Source {
                module: module.to_owned(),
                profile: profile.to_owned(),
                values: HashMap::new(),
            });
            self.0.len() - 1
        });
        &mut self.0[place]
    }

    /// Returns the profiles that the document is not for, as with `!prod`, with its keys.
    fn add(
        &mut self,
        module: &str,
        profile: &str,
        document: Vec<(String, String)>,
    ) -> Vec<(String, String)> {
        let all_names = |text: &str| -> Vec<String> {
            text.split([',', '|', '&', '(', ')', '{', '}', ' '])
                .filter(|name| !name.is_empty())
                .map(str::to_owned)
                .collect()
        };
        let names = |text: &str| -> Vec<String> {
            let mut names = all_names(text);
            names.retain(|name| !name.starts_with('!'));
            names
        };
        let condition = document.iter().find(|(key, _)| {
            key == "spring.config.activate.on-profile" || key == "spring.profiles"
        });
        let mut own = condition.map_or_else(|| vec![profile.to_owned()], |(_, value)| names(value));
        let mut not_for = Vec::new();
        if let (true, Some((_, value))) = (own.is_empty(), condition) {
            own.push(DEFAULT.to_owned());
            for name in all_names(value) {
                let name = name.trim_start_matches('!').to_owned();
                let keys = document.iter().map(|(key, _)| normal(key));
                not_for.extend(keys.map(|key| (name.clone(), key)));
            }
        }
        for (key, value) in document {
            // Quarkus: `%dev.quarkus.http.port`.
            let (profiles, key) = match key.strip_prefix('%').and_then(|key| key.split_once('.')) {
                Some((profiles, key)) => (names(profiles), key.to_owned()),
                None => (own.clone(), key),
            };
            for profile in profiles {
                let own = self.source(module, &profile);
                own.values.insert(normal(&key), value.clone());
            }
        }
        not_for
    }

    /// From the profile and then from the default one; from other modules only
    /// what this one does not say.
    fn value(&self, key: &str, module: &str, profile: &str) -> Option<&str> {
        let key = normal(key);
        [
            (true, profile),
            (true, DEFAULT),
            (false, profile),
            (false, DEFAULT),
        ]
        .iter()
        .find_map(|(own, profile)| {
            self.0
                .iter()
                .filter(|source| (source.module == module) == *own && source.profile == *profile)
                .find_map(|source| source.values.get(&key))
        })
        .map(String::as_str)
    }

    /// What `${orders.url}/v1` stands for. What is not set stays as it is.
    pub fn resolve(&self, text: &str, module: &str, profile: &str) -> String {
        let value = |key: &str| self.value(key, module, profile).map(str::to_owned);
        resolve(text, &value, 0)
    }

    /// A header of a client. When its value is not set, it is there to be filled in.
    pub fn header(&self, name: &str, value: &str, module: &str, profile: &str) -> Field {
        let value = self.resolve(value, module, profile);
        let is_set = !value.contains("${");
        Field {
            name: name.to_owned(),
            value: if is_set { value } else { String::new() },
            enabled: is_set,
        }
    }

    /// The path that the server of a module puts before every other one.
    pub fn context_path(&self, module: &str) -> &str {
        let own = |key: &str| {
            self.0
                .iter()
                .filter(|source| source.module == module && source.profile == DEFAULT)
                .find_map(|source| source.values.get(&normal(key)))
        };
        [
            "server.servlet.context-path",
            "spring.webflux.base-path",
            "quarkus.http.root-path",
        ]
        .iter()
        .find_map(|key| own(key))
        .map_or("", String::as_str)
    }

    /// How the names of JSON fields are made from those in the code, for all types.
    pub fn naming(&self, module: &str) -> Option<&str> {
        [
            "spring.jackson.property-naming-strategy",
            "quarkus.jackson.property-naming-strategy",
        ]
        .iter()
        .find_map(|key| self.value(key, module, DEFAULT))
    }

    /// The addresses that `server` has, by profile. Production comes last. `headers`
    /// are those of the client, as they are written.
    pub fn environments(
        &self,
        server: &str,
        module: &str,
        headers: &[(String, String)],
    ) -> Vec<Environment> {
        let keys = RefCell::new(Vec::new());
        resolve(
            server,
            &|key| {
                keys.borrow_mut().push(normal(key));
                None
            },
            0,
        );
        let keys = keys.into_inner();
        let mut modules: Vec<&str> = Vec::new();
        for source in &self.0 {
            let sets = keys.iter().any(|key| source.values.contains_key(key));
            if sets && !modules.contains(&source.module.as_str()) {
                modules.push(&source.module);
            }
        }
        // The settings next to the client are the ones that are meant.
        if modules.contains(&module) {
            modules = vec![module];
        }
        let mut found: Vec<(&str, &str, String)> = Vec::new();
        for module in modules {
            let profiles: BTreeSet<&str> = self
                .0
                .iter()
                .filter(|source| source.module == module)
                .map(|source| source.profile.as_str())
                .collect();
            for profile in profiles {
                let url = self.resolve(server, module, profile);
                let known = found
                    .iter()
                    .any(|(name, _, same)| *name == profile && *same == url);
                if !known && !url.is_empty() && !url.contains("${") {
                    found.push((profile, module, url));
                }
            }
        }
        found.sort_by_key(|(profile, module, _)| (rank(profile), *profile, *module));
        found
            .iter()
            .map(|(profile, module, url)| {
                let differs = found.iter().filter(|(name, ..)| name == profile).count() > 1;
                let set = headers.iter().filter(|(_, value)| value.contains("${"));
                let headers = set.map(|(name, value)| self.header(name, value, module, profile));
                let headers = headers.collect();
                let module = module.rsplit('/').next().unwrap_or(module);
                Environment {
                    name: if differs && !module.is_empty() {
                        format!("{profile} · {module}")
                    } else {
                        (*profile).to_owned()
                    },
                    url: with_scheme(url),
                    path: None,
                    headers,
                }
            })
            .collect()
    }
}

/// Production must never be what is chosen by itself. `isProduction` in `pane.ts`
/// goes by the same names.
pub fn is_production(profile: &str) -> bool {
    let profile = profile.to_lowercase();
    ["live", "prod", "prd", "real"]
        .iter()
        .any(|name| profile.contains(name))
}

/// The first one is chosen. What is set for all may be the address of production.
fn rank(profile: &str) -> u8 {
    match profile.to_lowercase().as_str() {
        profile if is_production(profile) => 4,
        "local" => 0,
        DEFAULT => 1,
        profile if profile.starts_with("dev") => 2,
        _ => 3,
    }
}

pub fn with_scheme(url: &str) -> String {
    let url = url.trim().trim_end_matches('/');
    if url.contains("://") || url.starts_with("${") {
        url.to_owned()
    } else {
        format!("http://{url}")
    }
}

/// Replaces each `${key:default}`, also inside one another.
fn resolve(text: &str, value: &dyn Fn(&str) -> Option<String>, depth: usize) -> String {
    let mut done = String::new();
    let mut rest = text;
    while let Some(start) = rest.find("${") {
        let (mut open, mut colon, mut end) = (0, None, None);
        for (at, letter) in rest[start..].char_indices() {
            match letter {
                '{' => open += 1,
                '}' => {
                    open -= 1;
                    if open == 0 {
                        end = Some(start + at);
                        break;
                    }
                }
                ':' if open == 1 && colon.is_none() => colon = Some(start + at),
                _ => {}
            }
        }
        let Some(end) = end else { break };
        done.push_str(&rest[..start]);
        let key = resolve(
            rest[start + 2..colon.unwrap_or(end)].trim(),
            value,
            depth + 1,
        );
        let found = (depth < MAX_DEPTH)
            .then(|| value(&key))
            .flatten()
            .map(|found| resolve(&found, value, depth + 1))
            .or_else(|| {
                colon
                    .map(|colon| resolve(&rest[colon + 1..end], value, depth + 1))
                    .filter(|default| !default.contains("${"))
            });
        done.push_str(&found.unwrap_or_else(|| format!("${{{key}}}")));
        rest = &rest[end + 1..];
    }
    done + rest
}

// ---------- files ----------

fn read_properties(text: &str) -> Vec<Vec<(String, String)>> {
    let mut documents = vec![Vec::new()];
    let mut lines = text.lines();
    while let Some(line) = lines.next() {
        let line = line.trim();
        if matches!(line, "#---" | "!---") {
            documents.push(Vec::new());
            continue;
        }
        if line.is_empty() || line.starts_with(['#', '!']) {
            continue;
        }
        let mut line = line.to_owned();
        // Two backslashes stand for one, and the line ends there.
        while line.bytes().rev().take_while(|byte| *byte == b'\\').count() % 2 == 1 {
            line.pop();
            line.push_str(lines.next().unwrap_or_default().trim());
        }
        let end = end_of_key(&line);
        let value = line[end..].trim_start();
        let value = value.strip_prefix(['=', ':']).unwrap_or(value).trim();
        if let Some(document) = documents.last_mut() {
            document.push((unescaped(&line[..end]), unescaped(value)));
        }
    }
    documents
}

/// The first `=`, `:` or space that has no backslash before it.
fn end_of_key(line: &str) -> usize {
    let mut is_escaped = false;
    for (at, letter) in line.char_indices() {
        match letter {
            _ if is_escaped => is_escaped = false,
            '\\' => is_escaped = true,
            '=' | ':' | ' ' | '\t' => return at,
            _ => {}
        }
    }
    line.len()
}

/// Reads `\:` as `:` and `\u0041` as `A`, as Java writes them into such files.
fn unescaped(text: &str) -> String {
    let mut done = String::new();
    let mut letters = text.chars();
    while let Some(letter) = letters.next() {
        if letter != '\\' {
            done.push(letter);
            continue;
        }
        match letters.next() {
            Some('n') => done.push('\n'),
            Some('r') => done.push('\r'),
            Some('t') => done.push('\t'),
            Some('u') => {
                let code: String = letters.by_ref().take(4).collect();
                let letter = u32::from_str_radix(&code, 16).ok().and_then(char::from_u32);
                done.push(letter.unwrap_or(char::REPLACEMENT_CHARACTER));
            }
            Some(other) => done.push(other),
            None => {}
        }
    }
    done
}

/// Where a quoted text ends, past its quote; the quote is the first letter.
fn quoted(text: &str) -> Option<(&str, &str)> {
    let quote = text
        .chars()
        .next()
        .filter(|first| matches!(first, '"' | '\''))?;
    let end = text[1..].find(quote)? + 1;
    Some((&text[1..end], &text[end + 1..]))
}

/// Reads as much of YAML as settings need: nested keys with a value each.
fn read_yaml(text: &str) -> Vec<Vec<(String, String)>> {
    let mut documents = vec![Vec::new()];
    let mut parents: Vec<(usize, String)> = Vec::new();
    // The indent of a key whose text goes on over the next lines.
    let mut block: Option<usize> = None;
    for line in text.lines() {
        let content = line.trim();
        let indent = line.len() - line.trim_start().len();
        if content.is_empty() || block.is_some_and(|start| indent > start) {
            continue;
        }
        block = None;
        if line.starts_with("---") {
            documents.push(Vec::new());
            parents.clear();
            continue;
        }
        if content.starts_with('#') {
            continue;
        }
        parents.retain(|(start, _)| *start < indent);
        if content == "-" || content.starts_with("- ") {
            parents.push((indent, "[]".to_owned()));
            continue;
        }
        let split = match quoted(content) {
            Some((key, rest)) => rest.trim_start().strip_prefix(':').map(|rest| (key, rest)),
            None => content
                .split_once(": ")
                .or_else(|| content.strip_suffix(':').map(|key| (key, ""))),
        };
        let Some((key, value)) = split else { continue };
        let value = value.trim();
        let value = match quoted(value) {
            Some((value, _)) => value,
            None if value.starts_with('#') => "",
            None => value.split(" #").next().unwrap_or(value).trim(),
        };
        parents.push((indent, key.trim().to_owned()));
        if value.starts_with(['|', '>']) {
            block = Some(indent);
        } else if !value.is_empty()
            && let Some(document) = documents.last_mut()
        {
            let keys: Vec<&str> = parents.iter().map(|(_, key)| key.as_str()).collect();
            document.push((keys.join("."), value.to_owned()));
        }
    }
    documents
}
