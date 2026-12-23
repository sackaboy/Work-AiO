//! The HTTP endpoints that Spring controllers declare, with the path of the
//! class and the path of the method put together.

use std::{cell::LazyCell, collections::HashMap, fs, path::Path, sync::LazyLock};

use regex::Regex;
use serde::Serialize;

use crate::code_search::{grep, root_of};

const MAX_ENDPOINTS: usize = 20_000;

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Endpoint {
    /// `GET`, or `ANY` when the mapping names none.
    pub method: String,
    pub url: String,
    /// The method in the code.
    pub name: String,
    pub path: String,
    pub line: usize,
    /// Declared by a Feign client: a call to another service.
    pub client: bool,
}

pub fn list_endpoints(directory: &Path) -> Result<Vec<Endpoint>, String> {
    let sources = ["*.java".to_owned(), "*.kt".to_owned()];
    let mut files: Vec<String> = Vec::new();
    grep(
        directory,
        &["--extended-regexp"],
        "@(Get|Post|Put|Delete|Patch|Request)Mapping",
        &sources,
        |path, _, _, _| {
            if files.last().is_none_or(|last| last != path) {
                files.push(path.to_owned());
            }
            true
        },
    )?;
    let constants = LazyCell::new(|| Constants::read(directory, &sources));
    let (root, _) = root_of(directory);
    let mut endpoints = Vec::new();
    for path in files {
        // A file can be gone by now, or not be text.
        if let Ok(source) = fs::read_to_string(root.join(&path)) {
            read_source(
                &path,
                &source,
                &|name| constants.value(name, &path, 0),
                &mut endpoints,
            );
        }
        if endpoints.len() >= MAX_ENDPOINTS {
            break;
        }
    }
    endpoints.truncate(MAX_ENDPOINTS);
    Ok(endpoints)
}

// ---------- constants ----------

fn stem(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.split('.').next().unwrap_or(name)
}

/// Text constants by name, each with the class it is in and its expression.
struct Constants(HashMap<String, Vec<(String, String)>>);

impl Constants {
    fn read(directory: &Path, sources: &[String]) -> Self {
        static CONSTANT: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"(?:\bString\s+|\bval\s+)([A-Z][A-Z0-9_]*)\s*(?::\s*String\s*)?=\s*([^;]+)")
                .unwrap()
        });
        let mut found: HashMap<String, Vec<(String, String)>> = HashMap::new();
        // Without them only the paths that use constants are incomplete.
        let _ = grep(
            directory,
            &["--extended-regexp"],
            "(String|val)[[:space:]]+[A-Z][A-Z0-9_]*[[:space:]]*(:[[:space:]]*String[[:space:]]*)?=",
            sources,
            |path, _, _, text| {
                if let Some(parts) = CONSTANT.captures(text) {
                    let place = (stem(path).to_owned(), parts[2].trim().to_owned());
                    found.entry(parts[1].to_owned()).or_default().push(place);
                }
                true
            },
        );
        Self(found)
    }

    /// `name` can be qualified, as in `Paths.ORDERS`.
    fn value(&self, name: &str, path: &str, depth: usize) -> Option<String> {
        let mut parts: Vec<&str> = name.split('.').map(str::trim).collect();
        let places = self.0.get(parts.pop()?)?;
        if parts.is_empty() {
            parts.push(stem(path));
        }
        let (class, expression) = places
            .iter()
            .find(|(class, _)| parts.contains(&class.as_str()))
            // Imported, inherited or in a nested class: only when there is no doubt.
            .or_else(|| (places.len() == 1).then(|| &places[0]))?;
        // Constants can be made of others; a circle has to end.
        (depth < 5).then(|| evaluate(expression, &|name| self.value(name, class, depth + 1)))
    }
}

type Lookup<'a> = dyn Fn(&str) -> Option<String> + 'a;

/// The text of `BASE + "/list"`. What is not known stays as a variable.
fn evaluate(expression: &str, lookup: &Lookup) -> String {
    split(expression, b'+')
        .into_iter()
        .map(|part| {
            let part = part.trim();
            if part.starts_with('"') {
                part.trim_matches('"').to_owned()
            } else {
                lookup(part).unwrap_or_else(|| format!("{{{part}}}"))
            }
        })
        .collect()
}

// ---------- reading a file ----------

/// Where the text or character that starts at `start` ends.
fn end_of_text(source: &[u8], start: usize) -> usize {
    let quote = source[start];
    if source[start..].starts_with(b"\"\"\"") {
        let rest = &source[start + 3..];
        let end = rest.windows(3).position(|three| three == b"\"\"\"");
        return end.map_or(source.len(), |end| start + 3 + end + 3);
    }
    let mut at = start + 1;
    while at < source.len() && source[at] != quote && source[at] != b'\n' {
        at += if source[at] == b'\\' { 2 } else { 1 };
    }
    (at + 1).min(source.len())
}

/// Blanks comments, so that every other byte stays where it is.
fn without_comments(source: &str) -> String {
    let mut bytes = source.as_bytes().to_vec();
    let mut at = 0;
    while at < bytes.len() {
        let end = match bytes[at] {
            b'"' | b'\'' => {
                at = end_of_text(&bytes, at);
                continue;
            }
            b'/' if bytes.get(at + 1) == Some(&b'/') => bytes[at..]
                .iter()
                .position(|byte| *byte == b'\n')
                .map(|length| at + length),
            b'/' if bytes.get(at + 1) == Some(&b'*') => bytes[at + 2..]
                .windows(2)
                .position(|two| two == b"*/")
                .map(|length| at + 2 + length + 2),
            _ => {
                at += 1;
                continue;
            }
        }
        .unwrap_or(bytes.len());
        for byte in &mut bytes[at..end] {
            if *byte != b'\n' {
                *byte = b' ';
            }
        }
        at = end;
    }
    String::from_utf8(bytes).unwrap_or_default()
}

/// Where the bracket that opens at `start` is closed; past it.
fn end_of_brackets(source: &[u8], start: usize) -> usize {
    let mut depth = 0;
    let mut at = start;
    while at < source.len() {
        match source[at] {
            b'"' | b'\'' => {
                at = end_of_text(source, at);
                continue;
            }
            b'(' | b'{' | b'[' => depth += 1,
            b')' | b'}' | b']' => {
                depth -= 1;
                if depth == 0 {
                    return at + 1;
                }
            }
            _ => {}
        }
        at += 1;
    }
    source.len()
}

/// Splits at `separator`, but not inside texts and brackets.
fn split(text: &str, separator: u8) -> Vec<&str> {
    let bytes = text.as_bytes();
    let (mut parts, mut start, mut at) = (Vec::new(), 0, 0);
    while at < bytes.len() {
        match bytes[at] {
            b'"' | b'\'' => at = end_of_text(bytes, at),
            b'(' | b'{' | b'[' => at = end_of_brackets(bytes, at),
            byte => {
                if byte == separator {
                    parts.push(&text[start..at]);
                    start = at + 1;
                }
                at += 1;
            }
        }
    }
    parts.push(&text[start..]);
    parts.retain(|part| !part.trim().is_empty());
    parts
}

#[derive(Clone, Default)]
struct Mapping {
    methods: Vec<String>,
    urls: Vec<String>,
}

/// The texts that the attributes called `names` have, without a name too if that is listed as "".
fn attribute(arguments: &str, names: &[&str], lookup: &Lookup) -> Vec<String> {
    static NAMED: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\s*(\w+)\s*=\s*([\s\S]*)$").unwrap());
    let mut values = Vec::new();
    for part in split(arguments, b',') {
        let (name, value) = NAMED.captures(part).map_or(("", part), |parts| {
            let (_, [name, value]) = parts.extract();
            (name, value)
        });
        if names.contains(&name) {
            let value = value.trim();
            let list = value.strip_prefix("arrayOf").unwrap_or(value).trim();
            let inner = list
                .strip_prefix(['{', '[', '('])
                .and_then(|list| list.strip_suffix(['}', ']', ')']));
            values.extend(
                split(inner.unwrap_or(value), b',')
                    .into_iter()
                    .map(|text| evaluate(text, lookup)),
            );
        }
    }
    values
}

fn mapping(annotation: &str, arguments: &str, lookup: &Lookup) -> Option<Mapping> {
    let methods = match annotation {
        "GetMapping" | "PostMapping" | "PutMapping" | "DeleteMapping" | "PatchMapping" => {
            vec![annotation.trim_end_matches("Mapping").to_uppercase()]
        }
        "RequestMapping" => attribute(arguments, &["method"], &|name| {
            Some(name.rsplit('.').next().unwrap_or(name).to_owned())
        }),
        _ => return None,
    };
    Some(Mapping {
        methods,
        urls: attribute(arguments, &["", "value", "path"], lookup),
    })
}

fn joined(base: &str, url: &str) -> String {
    let parts = [base, url].map(|part| part.trim().trim_matches('/'));
    let parts: Vec<&str> = parts.into_iter().filter(|part| !part.is_empty()).collect();
    format!("/{}", parts.join("/"))
}

struct Type {
    mapping: Mapping,
    client: bool,
    /// How many braces were open before its own.
    depth: usize,
}

fn read_source(path: &str, source: &str, lookup: &Lookup, endpoints: &mut Vec<Endpoint>) {
    let source = without_comments(source);
    let bytes = source.as_bytes();
    let is_word = |byte: u8| byte.is_ascii_alphanumeric() || byte == b'_' || byte >= 0x80;
    let word_end = |start: usize| {
        let length = bytes[start..].iter().position(|byte| !is_word(*byte));
        length.map_or(bytes.len(), |length| start + length)
    };
    let after_space = |start: usize| {
        let length = bytes[start..]
            .iter()
            .position(|byte| !byte.is_ascii_whitespace());
        length.map_or(bytes.len(), |length| start + length)
    };

    let mut types: Vec<Type> = Vec::new();
    // Read, but the class or method they belong to has not come yet.
    let mut pending: Vec<Mapping> = Vec::new();
    let mut feign: Option<String> = None;
    // Its body has not started yet.
    let mut declared: Option<Type> = None;
    let mut depth = 0;
    let mut word = (0, 0);
    let mut at = 0;
    while at < bytes.len() {
        match bytes[at] {
            b'"' | b'\'' => {
                at = end_of_text(bytes, at);
                continue;
            }
            b'@' => {
                let mut end = word_end(at + 1);
                let mut name = &source[at + 1..end];
                // Written with its package.
                while bytes.get(end) == Some(&b'.') {
                    let start = end + 1;
                    end = word_end(start);
                    name = &source[start..end];
                }
                let open = after_space(end);
                let mut arguments = "";
                if name != "interface" && bytes.get(open) == Some(&b'(') {
                    end = end_of_brackets(bytes, open);
                    arguments = source.get(open + 1..end - 1).unwrap_or_default();
                }
                if name == "FeignClient" {
                    feign = Some(attribute(arguments, &["path"], lookup).concat());
                } else {
                    pending.extend(mapping(name, arguments, lookup));
                }
                at = end;
                continue;
            }
            byte if is_word(byte) => {
                let end = word_end(at);
                word = (at, end);
                let next = after_space(end);
                let names_type = matches!(
                    &source[at..end],
                    "class" | "interface" | "record" | "object" | "enum"
                ) && next > end
                    && bytes.get(next).is_some_and(|byte| is_word(*byte))
                    && !matches!(bytes[..at].last(), Some(b'.' | b':'));
                if names_type {
                    let mut own = Mapping::default();
                    for mapping in pending.drain(..) {
                        own.methods.extend(mapping.methods);
                        own.urls.extend(mapping.urls);
                    }
                    let client = feign.take();
                    if let Some(base) = client.as_deref().filter(|base| !base.is_empty()) {
                        own.urls = vec![base.to_owned()];
                    }
                    declared = Some(Type {
                        mapping: own,
                        client: client.is_some(),
                        depth,
                    });
                }
                at = end;
                continue;
            }
            // The first one after the annotations follows the name of the method.
            b'(' if !pending.is_empty() => {
                let owner = types.last();
                let base = owner.map(|owner| owner.mapping.clone()).unwrap_or_default();
                let or_empty = |urls: &[String]| {
                    if urls.is_empty() {
                        vec![String::new()]
                    } else {
                        urls.to_vec()
                    }
                };
                let line = source[..word.0].matches('\n').count() + 1;
                for mapping in pending.drain(..) {
                    let mut methods = mapping.methods;
                    methods.extend(base.methods.iter().cloned());
                    if methods.is_empty() {
                        methods.push("ANY".to_owned());
                    }
                    for base in or_empty(&base.urls) {
                        for url in or_empty(&mapping.urls) {
                            endpoints.push(Endpoint {
                                method: methods.join(","),
                                url: joined(&base, &url),
                                name: source[word.0..word.1].to_owned(),
                                path: path.to_owned(),
                                line,
                                client: owner.is_some_and(|owner| owner.client),
                            });
                        }
                    }
                }
            }
            b'{' => {
                types.extend(declared.take());
                depth += 1;
            }
            b'}' => {
                depth = usize::saturating_sub(depth, 1);
                types.retain(|item| item.depth < depth);
            }
            _ => {}
        }
        at += 1;
    }
}
