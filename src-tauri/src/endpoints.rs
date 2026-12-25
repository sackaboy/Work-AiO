//! The HTTP endpoints that Spring controllers declare, with the path of the
//! class and the path of the method put together.

use std::{borrow::Cow, cell::LazyCell, collections::HashMap, fs, path::Path, sync::LazyLock};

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
            for handler in read_source(&source, &path, &|name| constants.value(name, &path, 0)) {
                endpoints.extend(handler.urls.iter().map(|url| Endpoint {
                    method: handler.method.clone(),
                    url: url.clone(),
                    name: handler.name.clone(),
                    path: path.clone(),
                    line: handler.line,
                    client: handler.client.is_some(),
                }));
            }
        }
        if endpoints.len() >= MAX_ENDPOINTS {
            break;
        }
    }
    endpoints.truncate(MAX_ENDPOINTS);
    Ok(endpoints)
}

/// A method that answers HTTP requests, or sends them when it belongs to a client.
#[derive(Clone, Debug)]
pub(crate) struct Handler {
    /// `GET`, `GET,HEAD`, or `ANY`.
    pub method: String,
    /// The paths of the class and of the method put together.
    pub urls: Vec<String>,
    /// The class or interface that it is in.
    pub class: String,
    pub name: String,
    pub line: usize,
    /// The line where the annotation starts.
    pub annotation: usize,
    /// What is between the brackets of the method.
    pub parameters: String,
    pub headers: Vec<(String, String)>,
    /// The content types it takes, as they are written.
    pub consumes: String,
    /// Declared with the annotations of JAX-RS, as in Quarkus.
    pub jax_rs: bool,
    /// Where the client finds its server, such as `${orders.url}`; empty when the code does not tell.
    pub client: Option<String>,
}

/// The endpoints of one file, whose text may not be saved yet.
pub(crate) fn handlers(directory: &Path, path: &str, source: &str) -> Vec<Handler> {
    let sources = ["*.java".to_owned(), "*.kt".to_owned()];
    let constants = LazyCell::new(|| Constants::read(directory, &sources));
    read_source(source, path, &|name| constants.value(name, path, 0))
}

// ---------- constants ----------

fn stem(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.split('.').next().unwrap_or(name)
}

/// Text constants by name, each with the class it is in and its expression.
pub(crate) struct Constants(HashMap<String, Vec<(String, String)>>);

impl Constants {
    pub fn read(directory: &Path, sources: &[String]) -> Self {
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
                    let value = without_templates(parts[2].trim(), path);
                    let place = (stem(path).to_owned(), value.into_owned());
                    found.entry(parts[1].to_owned()).or_default().push(place);
                }
                true
            },
        );
        Self(found)
    }

    /// `name` can be qualified, as in `Paths.ORDERS`.
    pub fn value(&self, name: &str, path: &str, depth: usize) -> Option<String> {
        let mut parts: Vec<&str> = name.split('.').map(str::trim).collect();
        let last = parts.pop()?;
        let Some(places) = self.0.get(last) else {
            // Those of Spring and of JAX-RS are called like the headers.
            return (parts.last() == Some(&"HttpHeaders")).then(|| header_name(last));
        };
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

/// `CONTENT_TYPE` stands for `Content-Type`.
fn header_name(constant: &str) -> String {
    let words = constant.split('_').map(|word| {
        let (first, rest) = word.split_at(word.len().min(1));
        first.to_owned() + &rest.to_lowercase()
    });
    words.collect::<Vec<_>>().join("-")
}

pub(crate) type Lookup<'a> = dyn Fn(&str) -> Option<String> + 'a;

/// The text of `BASE + "/list"`. What is not known stays as a variable.
fn evaluate(expression: &str, lookup: &Lookup) -> String {
    split(expression, b'+')
        .into_iter()
        .map(|part| {
            let part = part.trim();
            if part.starts_with('"') {
                // Kotlin writes a dollar sign that is only text with a backslash.
                part.trim_matches('"').replace("\\$", "$")
            } else {
                lookup(part).unwrap_or_else(|| format!("{{{part}}}"))
            }
        })
        .collect()
}

/// Writes `"$BASE/{id}"` of Kotlin as Java has it: `BASE+"/{id}"`.
fn without_templates<'a>(text: &'a str, path: &str) -> Cow<'a, str> {
    static TEMPLATE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\\.|\$\{([^{}]*)\}|\$([A-Za-z_]\w*)").unwrap());
    if !path.ends_with(".kt") || !text.contains('$') {
        return Cow::Borrowed(text);
    }
    let mut done = String::new();
    let mut at = 0;
    while let Some(start) = text[at..].find('"').map(|start| at + start) {
        let end = end_of_text(text.as_bytes(), start);
        done.push_str(&text[at..start]);
        let inner = text[start..end].trim_matches('"');
        let (mut parts, mut from) = (Vec::new(), 0);
        for found in TEMPLATE.captures_iter(inner) {
            // A dollar sign behind a backslash is only text.
            let Some(name) = found.get(1).or(found.get(2)) else {
                continue;
            };
            let place = found.get(0).unwrap().range();
            parts.push(format!("\"{}\"", &inner[from..place.start]));
            parts.push(name.as_str().trim().to_owned());
            from = place.end;
        }
        parts.push(format!("\"{}\"", &inner[from..]));
        done.push_str(&parts.join("+"));
        at = end;
    }
    done.push_str(&text[at..]);
    Cow::Owned(done)
}

// ---------- reading a file ----------

/// Where the text or character that starts at `start` ends.
pub(crate) fn end_of_text(source: &[u8], start: usize) -> usize {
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
pub(crate) fn without_comments(source: &str) -> String {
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
pub(crate) fn end_of_brackets(source: &[u8], start: usize) -> usize {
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
    headers: Vec<(String, String)>,
    consumes: String,
    /// Where the annotation starts.
    at: usize,
    jax_rs: bool,
    /// Only a client is written with it.
    exchange: bool,
    /// Adds to another annotation: alone it does not make an endpoint.
    partial: bool,
}

impl Mapping {
    fn add(&mut self, other: Mapping) {
        self.methods.extend(other.methods);
        self.urls.extend(other.urls);
        self.headers.extend(other.headers);
        self.consumes.push_str(&other.consumes);
        self.exchange |= other.exchange;
    }
}

/// The texts that the attributes called `names` have, without a name too if that is listed as "".
pub(crate) fn attribute(arguments: &str, names: &[&str], lookup: &Lookup) -> Vec<String> {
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
    let texts = |names: &[&str]| attribute(arguments, names, lookup);
    let mut found = Mapping::default();
    match annotation {
        // Those of Retrofit have the path in them, and are not known here.
        "GET" | "POST" | "PUT" | "DELETE" | "PATCH" | "HEAD" | "OPTIONS"
            if !arguments.trim().is_empty() =>
        {
            return None;
        }
        "GET" | "POST" | "PUT" | "DELETE" | "PATCH" | "HEAD" | "OPTIONS" => {
            found.methods = vec![annotation.to_owned()];
            found.jax_rs = true;
            return Some(found);
        }
        "Path" | "Consumes" | "ClientHeaderParam" => {
            found.partial = true;
            match annotation {
                "Path" => found.urls = texts(&["", "value"]),
                "Consumes" => found.consumes = texts(&["", "value"]).join(","),
                _ => {
                    let value = texts(&["value"]).join(",");
                    found.headers = vec![(texts(&["name"]).concat(), value)];
                }
            }
            return Some(found);
        }
        "GetMapping" | "PostMapping" | "PutMapping" | "DeleteMapping" | "PatchMapping" => {
            found.methods = vec![annotation.trim_end_matches("Mapping").to_uppercase()];
        }
        "GetExchange" | "PostExchange" | "PutExchange" | "DeleteExchange" | "PatchExchange" => {
            found.methods = vec![annotation.trim_end_matches("Exchange").to_uppercase()];
            found.exchange = true;
        }
        "HttpExchange" => {
            found.methods = texts(&["method"]);
            found.exchange = true;
        }
        "RequestMapping" => {
            found.methods = attribute(arguments, &["method"], &|name| {
                Some(name.rsplit('.').next().unwrap_or(name).to_owned())
            });
        }
        _ => return None,
    }
    found.urls = texts(&["", "value", "path", "url"]);
    found.consumes = texts(&["consumes", "contentType"]).join(",");
    found.headers = texts(&["headers"])
        .iter()
        .filter_map(|header| header.split_once('='))
        .filter(|(name, _)| !name.ends_with('!'))
        .map(|(name, value)| (name.trim().to_owned(), value.trim().to_owned()))
        .collect();
    Some(found)
}

/// Where a Feign client finds its server. Without an address it goes by the name of the service.
fn feign_server(arguments: &str, lookup: &Lookup) -> String {
    let url = attribute(arguments, &["url"], lookup).concat();
    if !url.is_empty() {
        return url;
    }
    let name = attribute(arguments, &["", "value", "name"], lookup);
    let name = name.first().map_or("", String::as_str);
    format!(
        "${{spring.cloud.openfeign.client.config.{name}.url:${{feign.client.config.{name}.url:http://{name}}}}}"
    )
}

/// Where a client of Quarkus finds its server. `rest` is the source after the annotation.
fn rest_server(arguments: &str, source: &str, rest: &str, lookup: &Lookup) -> String {
    static PACKAGE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?m)^\s*package\s+([\w.]+)").unwrap());
    static NAME: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\b(?:interface|class)\s+(\w+)").unwrap());
    let mut keys = attribute(arguments, &["configKey"], lookup);
    if keys.is_empty() {
        let name = NAME
            .captures(rest)
            .map_or("", |found| found.extract::<1>().1[0]);
        if let Some(package) = PACKAGE.captures(source) {
            keys.push(format!("{}.{name}", &package[1]));
        }
        keys.push(name.to_owned());
    }
    let mut server = attribute(arguments, &["baseUri"], lookup).concat();
    for key in keys.iter().rev() {
        for name in [
            format!("{key}/mp-rest/uri"),
            format!("{key}/mp-rest/url"),
            format!("quarkus.rest-client.{key}.uri"),
            format!("quarkus.rest-client.{key}.url"),
        ] {
            server = if server.is_empty() {
                format!("${{{name}}}")
            } else {
                format!("${{{name}:{server}}}")
            };
        }
    }
    server
}

pub(crate) fn joined(base: &str, url: &str) -> String {
    let parts = [base, url].map(|part| part.trim().trim_matches('/'));
    let parts: Vec<&str> = parts.into_iter().filter(|part| !part.is_empty()).collect();
    // Spring 6 tells `/orders/` from `/orders`.
    let end = if !parts.is_empty() && url.trim().ends_with('/') {
        "/"
    } else {
        ""
    };
    format!("/{}{end}", parts.join("/"))
}

struct Type {
    name: String,
    mapping: Mapping,
    /// Where a client finds its server.
    client: Option<String>,
    /// How many braces were open before its own.
    depth: usize,
}

fn read_source(source: &str, path: &str, lookup: &Lookup) -> Vec<Handler> {
    let mut handlers = Vec::new();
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
    let mut client: Option<String> = None;
    // The path that a Feign client puts before those of its methods.
    let mut base = String::new();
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
                let mut arguments = Cow::Borrowed("");
                if name != "interface" && bytes.get(open) == Some(&b'(') {
                    end = end_of_brackets(bytes, open);
                    let text = source.get(open + 1..end - 1).unwrap_or_default();
                    arguments = without_templates(text, path);
                }
                let arguments = &*arguments;
                if name == "FeignClient" {
                    client = Some(feign_server(arguments, lookup));
                    base = attribute(arguments, &["path"], lookup).concat();
                } else if name == "RegisterRestClient" {
                    client = Some(rest_server(arguments, &source, &source[end..], lookup));
                } else {
                    pending.extend(
                        mapping(name, arguments, lookup).map(|found| Mapping { at, ..found }),
                    );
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
                    pending.drain(..).for_each(|mapping| own.add(mapping));
                    if !base.is_empty() {
                        own.urls = vec![std::mem::take(&mut base)];
                    }
                    let mut client = client.take();
                    if own.exchange && client.is_none() {
                        // The address of the server and the path share one attribute.
                        let is_server = |url: &String| url.contains("://") || url.starts_with("${");
                        client = Some(own.urls.pop_if(|url| is_server(url)).unwrap_or_default());
                    }
                    declared = Some(Type {
                        name: source[next..word_end(next)].to_owned(),
                        mapping: own,
                        client,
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
                let line_of = |place: usize| source[..place].matches('\n').count() + 1;
                let end = end_of_brackets(bytes, at);
                let (partial, mappings): (Vec<_>, Vec<_>) =
                    pending.drain(..).partition(|mapping| mapping.partial);
                for mut mapping in mappings {
                    partial.iter().for_each(|more| mapping.add(more.clone()));
                    let mut methods = mapping.methods;
                    methods.extend(base.methods.iter().cloned());
                    if methods.is_empty() {
                        methods.push("ANY".to_owned());
                    }
                    let urls = or_empty(&mapping.urls);
                    handlers.push(Handler {
                        method: methods.join(","),
                        urls: or_empty(&base.urls)
                            .iter()
                            .flat_map(|base| urls.iter().map(|url| joined(base, url)))
                            .collect(),
                        class: owner.map(|owner| owner.name.clone()).unwrap_or_default(),
                        name: source[word.0..word.1].to_owned(),
                        line: line_of(word.0),
                        annotation: line_of(mapping.at),
                        parameters: source.get(at + 1..end - 1).unwrap_or_default().to_owned(),
                        headers: [&base.headers[..], &mapping.headers].concat(),
                        consumes: if mapping.consumes.is_empty() {
                            base.consumes.clone()
                        } else {
                            mapping.consumes
                        },
                        jax_rs: mapping.jax_rs,
                        client: owner
                            .and_then(|owner| owner.client.clone())
                            .or_else(|| mapping.exchange.then(String::new)),
                    });
                }
                at = end;
                continue;
            }
            // Whatever is left belonged to a parameter.
            b';' => pending.clear(),
            b'{' => {
                types.extend(declared.take());
                pending.clear();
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
    handlers
}
