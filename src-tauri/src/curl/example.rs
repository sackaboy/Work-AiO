//! JSON as a type of the project takes it, read from the source of the type.

use std::{
    cell::{Cell, LazyCell, RefCell},
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    rc::Rc,
    sync::LazyLock,
};

use regex::Regex;

use super::samples::{self, Sample};
use crate::{
    code_search::{grep, root_of},
    endpoints::{Constants, attribute, end_of_brackets, end_of_text, without_comments},
};

/// Types inside of one another, after which an example stops.
const MAX_DEPTH: usize = 12;
/// Types in one example. More than this nobody fills in.
const MAX_TYPES: usize = 1000;

// ---------- JSON ----------

/// Unlike the one of serde, it keeps the order of the fields.
#[derive(Clone, Debug, PartialEq)]
pub enum Json {
    /// As it is written.
    Plain(String),
    List(Vec<Json>),
    Object(Vec<(String, Json)>),
}

fn text(value: &str) -> Json {
    Json::Plain(serde_json::Value::from(value).to_string())
}

impl Json {
    pub fn pretty(&self) -> String {
        self.written(0)
    }

    /// Puts what the user keeps for the name of a field in the place of its example.
    pub fn fill(&mut self, samples: &[Sample]) {
        match self {
            Self::Plain(_) => {}
            Self::List(items) => items.iter_mut().for_each(|item| item.fill(samples)),
            Self::Object(fields) => {
                for (name, value) in fields {
                    let sample = samples::find(samples, name);
                    match sample.and_then(|sample| value.replaced(sample)) {
                        Some(sample) => *value = sample,
                        None => value.fill(samples),
                    }
                }
            }
        }
    }

    /// `sample` as JSON of the same kind as this one, or nothing when it is of another.
    fn replaced(&self, sample: &str) -> Option<Self> {
        use serde_json::Value;
        // As it is written, so that no digit of a long number is lost.
        let written = Self::Plain(sample.trim().to_owned());
        match (self, serde_json::from_str::<Value>(sample)) {
            (Self::Plain(example), _) if example.starts_with('"') => Some(text(sample)),
            (Self::Plain(example), parsed) => match (example.as_str(), parsed) {
                // Its type is not known.
                ("null", Ok(_)) => Some(written),
                ("null", Err(_)) => Some(text(sample)),
                ("true" | "false", Ok(value)) => value.is_boolean().then_some(written),
                (_, Ok(value)) => value.is_number().then_some(written),
                (_, Err(_)) => None,
            },
            (Self::List(_), Ok(Value::Array(_))) | (Self::Object(_), Ok(Value::Object(_))) => {
                Some(written)
            }
            (Self::List(items), _) => Some(Self::List(vec![items.first()?.replaced(sample)?])),
            (Self::Object(_), _) => None,
        }
    }

    fn written(&self, depth: usize) -> String {
        let (open, close, items): (_, _, Vec<String>) = match self {
            Self::Plain(value) => return value.clone(),
            Self::List(items) => (
                '[',
                ']',
                items.iter().map(|item| item.written(depth + 1)).collect(),
            ),
            Self::Object(fields) => (
                '{',
                '}',
                fields
                    .iter()
                    .map(|(name, value)| {
                        let name = serde_json::Value::from(name.as_str());
                        format!("{name}: {}", value.written(depth + 1))
                    })
                    .collect(),
            ),
        };
        if items.is_empty() {
            return format!("{open}{close}");
        }
        let space = "  ".repeat(depth);
        let items = items.join(&format!(",\n{space}  "));
        format!("{open}\n{space}  {items}\n{space}{close}")
    }
}

// ---------- reading code ----------

/// Splits at `separator`, but not inside texts, brackets and type arguments.
fn split(text: &str, separator: u8) -> Vec<&str> {
    let bytes = text.as_bytes();
    let (mut parts, mut start, mut at, mut angles) = (Vec::new(), 0, 0, 0_usize);
    while at < bytes.len() {
        match bytes[at] {
            b'"' | b'\'' => {
                at = end_of_text(bytes, at);
                continue;
            }
            b'(' | b'{' | b'[' => {
                at = end_of_brackets(bytes, at);
                continue;
            }
            b'<' => angles += 1,
            // Not the arrow of a lambda.
            b'>' if at == 0 || bytes[at - 1] != b'-' => angles = angles.saturating_sub(1),
            byte if byte == separator && angles == 0 => {
                parts.push(&text[start..at]);
                start = at + 1;
            }
            _ => {}
        }
        at += 1;
    }
    parts.push(&text[start..]);
    parts.retain(|part| !part.trim().is_empty());
    parts
}

/// The name of an annotation and what is between its brackets.
pub type Annotation = (String, String);

pub fn find<'a>(annotations: &'a [Annotation], names: &[&str]) -> Option<&'a Annotation> {
    annotations
        .iter()
        .find(|(name, _)| names.contains(&name.as_str()))
}

/// The first text that one of the attributes has.
fn argument(annotation: &Annotation, names: &[&str]) -> Option<String> {
    let texts = attribute(&annotation.1, names, &|_| None);
    texts.into_iter().find(|text| !text.is_empty())
}

/// `Names.PAGE` in `{Names.PAGE}`, which is how a constant looks whose text is not known.
pub fn unknown_constant(text: &str) -> Option<&str> {
    static CONSTANT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\{((?:\w+\.)*[A-Z][A-Z0-9_]*)\}").unwrap());
    CONSTANT
        .captures(text)
        .and_then(|found| found.get(1))
        .map(|name| name.as_str())
}

/// Reads an annotation at `start`, which is its `@`. Returns where it ends too.
fn annotation(source: &str, start: usize) -> (Annotation, usize) {
    let bytes = source.as_bytes();
    let length = |from: usize, part: fn(u8) -> bool| {
        bytes[from..]
            .iter()
            .position(|byte| !part(*byte))
            .unwrap_or(bytes.len() - from)
    };
    // Kotlin says what it is for: `@field:NotNull`.
    let end = start
        + 1
        + length(start + 1, |byte| {
            byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b':')
        });
    let name = source[start + 1..end].rsplit(['.', ':']).next();
    let name = name.unwrap_or_default().to_owned();
    let open = end + length(end, |byte| byte.is_ascii_whitespace());
    if bytes.get(open) != Some(&b'(') {
        return ((name, String::new()), end);
    }
    let end = end_of_brackets(bytes, open);
    let arguments = source.get(open + 1..end - 1).unwrap_or_default();
    ((name, arguments.to_owned()), end)
}

/// A field, method or type, or a parameter: without its annotations and its body.
#[derive(Clone, Debug, Default)]
struct Member {
    annotations: Vec<Annotation>,
    head: String,
    body: Option<String>,
}

/// Reads what stands next to each other in a file or between the brackets of a type.
fn members(source: &str, kotlin: bool) -> Vec<Member> {
    let bytes = source.as_bytes();
    let mut found = Vec::new();
    let mut member = Member::default();
    let mut at = 0;
    while at < bytes.len() {
        let mut end = at + 1;
        match bytes[at] {
            b'@' if !source[at..].starts_with("@interface") => {
                let (read, after) = annotation(source, at);
                member.annotations.push(read);
                member.head.push(' ');
                at = after;
                continue;
            }
            b';' => {
                found.push(std::mem::take(&mut member));
                at = end;
                continue;
            }
            // A line ends it in Kotlin, unless the next one goes on with it.
            b'\n' if kotlin && !member.head.trim().is_empty() => {
                let goes_on = member
                    .head
                    .trim_end()
                    .ends_with([',', '=', ':', '.', '&', '|'])
                    || source[at..]
                        .trim_start()
                        .starts_with(['{', '=', ':', '.', '?', '&', '|']);
                if !goes_on {
                    found.push(std::mem::take(&mut member));
                    at = end;
                    continue;
                }
            }
            b'"' | b'\'' => end = end_of_text(bytes, at),
            b'{' if value_start(&member.head).is_none() => {
                end = end_of_brackets(bytes, at);
                member.body = Some(source.get(at + 1..end - 1).unwrap_or_default().to_owned());
                found.push(std::mem::take(&mut member));
                at = end;
                continue;
            }
            b'(' | b'[' | b'{' => end = end_of_brackets(bytes, at),
            _ => {
                while !source.is_char_boundary(end) {
                    end += 1;
                }
            }
        }
        member
            .head
            .push_str(source.get(at..end).unwrap_or_default());
        at = end;
    }
    found.push(member);
    found.retain(|member| !member.head.trim().is_empty());
    found
}

/// Where the `=` of a field is.
fn value_start(head: &str) -> Option<usize> {
    let declaration = split(head, b'=').first().map_or(0, |part| part.len());
    (head.as_bytes().get(declaration) == Some(&b'=')).then_some(declaration)
}

/// A field or a parameter.
#[derive(Clone, Debug)]
pub struct Variable {
    pub annotations: Vec<Annotation>,
    pub name: String,
    /// Its type, as it is written.
    pub kind: String,
}

const MODIFIERS: [&str; 16] = [
    "private",
    "protected",
    "public",
    "final",
    "volatile",
    "static",
    "transient",
    "val",
    "var",
    "override",
    "open",
    "internal",
    "lateinit",
    "const",
    "vararg",
    "abstract",
];

/// Reads `private final String a = "x"`, or `val a: String = "x"`. Nothing for a method.
fn variables(member: &Member, kotlin: bool) -> Vec<Variable> {
    let head = value_start(&member.head).map_or(&member.head[..], |end| &member.head[..end]);
    let mut words: Vec<&str> = head.split_whitespace().collect();
    let given = words
        .iter()
        .take_while(|word| MODIFIERS.contains(word))
        .count();
    let modifiers: Vec<&str> = words.drain(..given).collect();
    if modifiers
        .iter()
        .any(|word| matches!(*word, "static" | "transient" | "const"))
    {
        return Vec::new();
    }
    let declared = words.join(" ");
    let variable = |name: &str, kind: &str| Variable {
        annotations: member.annotations.clone(),
        name: name.to_owned(),
        kind: kind.to_owned(),
    };
    let is_name = |text: &str| {
        !text.is_empty()
            && text
                .chars()
                .all(|letter| letter.is_alphanumeric() || letter == '_' || letter == '$')
    };
    if kotlin {
        return declared
            .split_once(':')
            .map(|(name, kind)| (name.trim(), kind.replace('?', "")))
            .filter(|(name, _)| is_name(name))
            .map(|(name, kind)| variable(name, kind.trim()))
            .into_iter()
            .collect();
    }
    // `int a, b` declares two of them.
    let all = split(&member.head, b',');
    let first = all.first().copied().unwrap_or_default();
    let declared = if all.len() > 1 {
        let end = value_start(first).unwrap_or(first.len());
        let words: Vec<&str> = first[..end].split_whitespace().skip(given).collect();
        words.join(" ")
    } else {
        declared
    };
    let Some((_, name)) = declared.rsplit_once([' ', '.', ']', '>']) else {
        return Vec::new();
    };
    let kind = &declared[..declared.len() - name.len()];
    let (kind, name) = match declared.trim_end().strip_suffix("[]") {
        // `String names[]`
        Some(rest) => match rest.trim_end().rsplit_once(' ') {
            Some((kind, name)) => (format!("{kind}[]"), name),
            None => return Vec::new(),
        },
        None => (kind.trim().replace("...", "[]"), name),
    };
    if !is_name(name) || kind.is_empty() || kind.contains('(') {
        return Vec::new();
    }
    let mut found = vec![variable(name, &kind)];
    for other in all.iter().skip(1) {
        let end = value_start(other).unwrap_or(other.len());
        let name = other[..end].trim();
        if is_name(name) {
            found.push(variable(name, &kind));
        }
    }
    found
}

/// The parameters of a method, or the fields that a record or a Kotlin class starts with.
pub fn parameters(source: &str, kotlin: bool) -> Vec<Variable> {
    split(source, b',')
        .into_iter()
        .flat_map(|part| members(part.trim(), kotlin))
        .flat_map(|member| variables(&member, kotlin))
        .collect()
}

/// `Map<String, Order>` is `Map` with `String` and `Order`; an array is `[]` of its type.
fn type_parts(kind: &str) -> (&str, Vec<String>) {
    let kind = kind.trim();
    let kind = kind
        .strip_prefix("? extends ")
        .or_else(|| kind.strip_prefix("? super "))
        .or_else(|| kind.strip_prefix("out "))
        .or_else(|| kind.strip_prefix("in "))
        .unwrap_or(kind)
        .trim();
    if let Some(element) = kind.strip_suffix("[]") {
        return ("[]", vec![element.to_owned()]);
    }
    match kind.split_once('<') {
        Some((name, arguments)) => {
            let arguments = arguments.trim_end().strip_suffix('>').unwrap_or(arguments);
            let arguments = split(arguments, b',');
            (
                name.trim(),
                arguments
                    .iter()
                    .map(|item| item.trim().to_owned())
                    .collect(),
            )
        }
        None => (kind, Vec::new()),
    }
}

// ---------- types of the project ----------

/// A type in the source, with what its type parameters stand for.
struct Declared {
    member: Member,
    keyword: String,
    /// What follows its name and its type parameters.
    rest: String,
    place: Rc<Place>,
}

/// Where a type is written, which says what the names in it mean.
#[derive(Default)]
pub struct Place {
    path: String,
    /// The type that each type parameter stands for, and where that was written.
    bound: HashMap<String, (String, Rc<Place>)>,
}

impl Place {
    pub fn new(path: &str) -> Rc<Self> {
        Rc::new(Self {
            path: path.to_owned(),
            bound: HashMap::new(),
        })
    }

    fn is_kotlin(&self) -> bool {
        self.path.ends_with(".kt")
    }
}

/// How a type is written as JSON when it needs nothing from the project.
enum Known {
    Value(Json),
    List,
    Map,
    /// Holds another type and is not seen in the JSON.
    Wrapper,
    Anything,
}

fn known(name: &str) -> Option<Known> {
    let plain = |value: &str| Known::Value(Json::Plain(value.to_owned()));
    Some(match name {
        "String" | "CharSequence" => Known::Value(text("string")),
        "char" | "Character" | "Char" => Known::Value(text("a")),
        "int" | "long" | "short" | "byte" | "Integer" | "Int" | "Long" | "Short" | "Byte"
        | "BigInteger" | "AtomicInteger" | "AtomicLong" => plain("1"),
        "float" | "double" | "Float" | "Double" | "BigDecimal" | "Number" => plain("1.0"),
        "boolean" | "Boolean" => plain("true"),
        "LocalDate" => Known::Value(text("2026-01-01")),
        "LocalTime" => Known::Value(text("00:00:00")),
        "LocalDateTime" => Known::Value(text("2026-01-01T00:00:00")),
        "Instant" | "Date" | "Timestamp" => Known::Value(text("2026-01-01T00:00:00Z")),
        "ZonedDateTime" | "OffsetDateTime" => Known::Value(text("2026-01-01T00:00:00+00:00")),
        "YearMonth" => Known::Value(text("2026-01")),
        "Duration" => Known::Value(text("PT1M")),
        "UUID" => Known::Value(text("00000000-0000-0000-0000-000000000000")),
        "URI" | "URL" => Known::Value(text("https://example.com")),
        "List" | "Set" | "Collection" | "Iterable" | "ArrayList" | "LinkedList" | "HashSet"
        | "LinkedHashSet" | "SortedSet" | "TreeSet" | "Queue" | "Deque" | "Stream"
        | "MutableList" | "MutableSet" | "Array" | "[]" | "Flux" | "Multi" => Known::List,
        "Map" | "HashMap" | "LinkedHashMap" | "TreeMap" | "SortedMap" | "ConcurrentHashMap"
        | "ConcurrentMap" | "MutableMap" => Known::Map,
        "Optional" | "Mono" | "Uni" | "HttpEntity" | "RequestEntity" | "JsonNullable"
        | "AtomicReference" => Known::Wrapper,
        "Object" | "Any" | "JsonNode" | "ObjectNode" | "JsonObject" | "?" | "*" => Known::Anything,
        _ => return None,
    })
}

type Index = HashMap<String, Vec<String>>;

/// The types of a project. They are only looked for when one is needed.
pub struct Types<'a> {
    root: PathBuf,
    index: LazyCell<Index, Box<dyn FnOnce() -> Index + 'a>>,
    constants: LazyCell<Constants, Box<dyn FnOnce() -> Constants + 'a>>,
    /// Without comments, by path.
    sources: RefCell<HashMap<String, Rc<String>>>,
    /// How field names are written when their type does not say.
    naming: String,
    /// The JSON is sent, not received.
    client: bool,
    /// Types that are not in the project.
    pub missing: RefCell<Vec<String>>,
    /// How many types may be inside of one another.
    depth: Cell<usize>,
    /// How many more types this example may have.
    left: Cell<usize>,
    /// A type was left out because it is too deep.
    cut: Cell<bool>,
    /// A type was left out because there are too many.
    over: Cell<bool>,
    /// How many types inside of one another the example shows, when that is not all.
    pub stopped_at: Cell<Option<usize>>,
    /// What else the code did not tell, in words.
    pub unsure: RefCell<Vec<String>>,
}

impl<'a> Types<'a> {
    /// `source` is the text of the file that is open, which may not be saved.
    pub fn new(directory: &'a Path, path: &str, source: &str, naming: &str, client: bool) -> Self {
        let own = HashMap::from([(path.to_owned(), Rc::new(without_comments(source)))]);
        Self {
            root: root_of(directory).0,
            index: LazyCell::new(Box::new(move || read_index(directory))),
            constants: LazyCell::new(Box::new(move || {
                Constants::read(directory, &["*.java".to_owned(), "*.kt".to_owned()])
            })),
            sources: RefCell::new(own),
            naming: naming.to_owned(),
            client,
            missing: RefCell::default(),
            depth: Cell::new(MAX_DEPTH),
            left: Cell::new(MAX_TYPES),
            cut: Cell::default(),
            over: Cell::default(),
            stopped_at: Cell::default(),
            unsure: RefCell::default(),
        }
    }

    /// Like the function of that name, and also knows constants.
    pub fn argument(
        &self,
        annotation: &Annotation,
        names: &[&str],
        place: &Place,
    ) -> Option<String> {
        let lookup = |name: &str| self.constants.value(name, &place.path, 0);
        let texts = attribute(&annotation.1, names, &lookup);
        texts.into_iter().find(|text| !text.is_empty())
    }

    fn source(&self, path: &str) -> Rc<String> {
        if let Some(source) = self.sources.borrow().get(path) {
            return source.clone();
        }
        let source = fs::read_to_string(self.root.join(path)).unwrap_or_default();
        let source = Rc::new(without_comments(&source));
        self.sources
            .borrow_mut()
            .insert(path.to_owned(), source.clone());
        source
    }

    /// The file that declares what `name` means in the file at `path`.
    fn file_of(&self, name: &str, path: &str) -> Option<String> {
        static IMPORT: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"(?m)^\s*import\s+([\w.]+(?:\.\*)?)").unwrap());
        let source = self.source(path);
        let is_here = Regex::new(&format!(
            r"\b(?:class|interface|enum|record|object)\s+{}\b",
            regex::escape(name)
        ))
        .is_ok_and(|declaration| declaration.is_match(&source));
        if is_here {
            return Some(path.to_owned());
        }
        let files = self.index.get(name)?;
        let folder = |path: &str| path.rsplit_once('/').map_or("", |parts| parts.0).to_owned();
        let is_in = |file: &str, package: &str| {
            let place = package.replace('.', "/");
            folder(file).ends_with(&place) || file.contains(&format!("{place}."))
        };
        let imports: Vec<&str> = IMPORT
            .captures_iter(&source)
            .map(|found| found.extract::<1>().1[0])
            .collect();
        for import in &imports {
            if let Some((package, imported)) = import.rsplit_once('.')
                && imported == name
            {
                // Another type of the project can have the name of one in a library.
                return files.iter().find(|file| is_in(file, package)).cloned();
            }
        }
        let near = files.iter().find(|file| folder(file) == folder(path));
        near.or_else(|| {
            let packages = imports
                .iter()
                .filter_map(|import| import.strip_suffix(".*"));
            packages
                .flat_map(|package| files.iter().filter(move |file| is_in(file, package)))
                .next()
        })
        // Inherited, written with its package or of the same package in another module.
        .or_else(|| {
            files.iter().max_by_key(|file| {
                let pairs = file.bytes().zip(path.bytes());
                pairs.take_while(|(a, b)| a == b).count()
            })
        })
        .cloned()
    }

    /// Finds the type that `kind` names at `place`, and gives its parameters their types.
    fn declared(&self, kind: &str, place: &Rc<Place>) -> Option<Declared> {
        let (full, arguments) = type_parts(kind);
        let name = full.rsplit('.').next().unwrap_or(full);
        // `Order.Item` is where `Order` is.
        let outer = full
            .split('.')
            .find(|part| part.starts_with(|letter: char| letter.is_uppercase()))
            .filter(|outer| *outer != name);
        let path = outer
            .and_then(|outer| self.file_of(outer, &place.path))
            .or_else(|| self.file_of(name, &place.path))?;
        let kotlin = path.ends_with(".kt");
        let (member, keyword, after) = find_type(&self.source(&path), name, kotlin)?;
        let mut rest = after.trim_start();
        let mut bound = HashMap::new();
        if rest.starts_with('<') {
            let end = angles_end(rest);
            let own = split(&rest[1..end - 1], b',');
            for (own, argument) in own.iter().zip(arguments) {
                let own = own.split([' ', ':']).find(|word| !word.is_empty());
                bound.insert(
                    own.unwrap_or_default().to_owned(),
                    (argument, place.clone()),
                );
            }
            rest = &rest[end..];
        }
        Some(Declared {
            keyword,
            rest: rest.trim().to_owned(),
            member,
            place: Rc::new(Place { path, bound }),
        })
    }

    /// The type that `declared` extends.
    fn parent(&self, declared: &Declared) -> Option<Declared> {
        let rest = &declared.rest;
        let parent = if declared.place.is_kotlin() {
            let after = if rest.starts_with('(') {
                &rest[end_of_brackets(rest.as_bytes(), 0)..]
            } else {
                rest
            };
            let list = after.trim_start().strip_prefix(':')?;
            // Only a class is called: `: Base(id), Marker`.
            split(list, b',')
                .into_iter()
                .find_map(|item| item.split_once('(').map(|(name, _)| name.trim().to_owned()))?
        } else {
            let after = rest.strip_prefix("extends ")?;
            let end = after
                .find(" implements ")
                .or_else(|| after.find(" permits "));
            after[..end.unwrap_or(after.len())].trim().to_owned()
        };
        self.declared(&parent, &declared.place)
    }

    /// The fields of a type with those it inherits, and how it writes their names.
    fn fields(&self, declared: Declared) -> (Vec<(Variable, Rc<Place>)>, Option<String>) {
        let mut found = Vec::new();
        let (mut naming, mut ignored) = (None, Vec::new());
        let mut next = Some(declared);
        for _ in 0..MAX_DEPTH {
            let Some(declared) = next else { break };
            let place = declared.place.clone();
            let kotlin = place.is_kotlin();
            let annotations = &declared.member.annotations;
            if naming.is_none() {
                naming = find(annotations, &["JsonNaming"]).map(|(_, arguments)| arguments.clone());
            }
            if let Some((_, arguments)) = find(annotations, &["JsonIgnoreProperties"]) {
                ignored.extend(attribute(arguments, &["", "value"], &|_| None));
            }
            let mut own = Vec::new();
            if declared.rest.starts_with('(') {
                let end = end_of_brackets(declared.rest.as_bytes(), 0);
                own.extend(parameters(&declared.rest[1..end - 1], kotlin));
            }
            if declared.keyword != "record" {
                let body = declared.member.body.as_deref().unwrap_or_default();
                for member in members(body, kotlin) {
                    if member.body.is_none() {
                        own.extend(variables(&member, kotlin));
                    }
                }
            }
            let own = own.into_iter().map(|mut field| {
                if !kotlin && declared.keyword != "record" {
                    let explicit = find(&field.annotations, &["JsonProperty", "SerializedName"]);
                    if explicit.is_none() {
                        field.name = property_name(&field.name, &field.kind);
                    }
                }
                (field, place.clone())
            });
            found.splice(0..0, own);
            next = self.parent(&declared);
        }
        found.retain(|(field, _)| {
            let hidden = if self.client {
                "WRITE_ONLY"
            } else {
                "READ_ONLY"
            };
            !ignored.contains(&field.name)
                && find(&field.annotations, &["JsonIgnore"]).is_none()
                && !find(&field.annotations, &["JsonProperty"])
                    .is_some_and(|(_, arguments)| arguments.contains(hidden))
        });
        (found, naming)
    }

    /// An object whose fields are parameters of a request, by the names they have in the code.
    pub fn plain_fields(&self, kind: &str, place: &Rc<Place>) -> Vec<Variable> {
        let declared = match known(type_parts(kind).0) {
            Some(_) => None,
            None => self.declared(kind, place),
        };
        declared
            .filter(|declared| declared.keyword != "enum")
            .map(|declared| self.fields(declared).0)
            .unwrap_or_default()
            .into_iter()
            .map(|(field, _)| field)
            .collect()
    }

    /// Whether `kind` is a single value that fits into an address.
    pub fn is_plain(&self, kind: &str, place: &Rc<Place>) -> bool {
        match known(type_parts(kind).0) {
            Some(known) => !matches!(known, Known::Map | Known::Anything),
            None => self
                .declared(kind, place)
                .is_some_and(|declared| declared.keyword == "enum"),
        }
    }

    /// Whether `kind` is a type of the project, or made of what JSON knows.
    pub fn has(&self, kind: &str, place: &Rc<Place>) -> bool {
        known(type_parts(kind).0).is_some() || self.declared(kind, place).is_some()
    }

    /// Goes as deep as the types do, but stops when they refer to each other so much
    /// that there would be no end.
    pub fn example(&self, kind: &str, place: &Rc<Place>) -> Json {
        let mut last = None;
        for depth in 1..=MAX_DEPTH {
            self.depth.set(depth);
            self.left.set(MAX_TYPES);
            self.cut.set(false);
            self.over.set(false);
            let value = self.value(kind, place, &mut Vec::new());
            if self.over.get() {
                self.stopped_at.set(Some(depth - 1));
                break;
            }
            last = value;
            if !self.cut.get() {
                break;
            }
        }
        last.unwrap_or_else(|| Json::Plain("null".to_owned()))
    }

    /// Nothing for a type that contains itself.
    fn value(&self, kind: &str, place: &Rc<Place>, within: &mut Vec<String>) -> Option<Json> {
        let (name, arguments) = type_parts(kind);
        if let Some((kind, place)) = place.bound.get(name) {
            return self.value(kind, place, within);
        }
        let inner = |types: &Self, index: usize, within: &mut Vec<String>| {
            let Some(argument) = arguments.get(index) else {
                return Some(Json::Object(Vec::new()));
            };
            types.value(argument, place, within)
        };
        match known(name) {
            Some(Known::Value(value)) => return Some(value),
            Some(Known::List) if matches!(arguments.first().map(String::as_str), Some("byte")) => {
                // Sent as Base64.
                return Some(text(""));
            }
            Some(Known::List) => {
                let item = arguments.first().and_then(|_| inner(self, 0, within));
                return Some(Json::List(item.into_iter().collect()));
            }
            Some(Known::Map) => {
                let value = inner(self, 1, within);
                let key = arguments
                    .first()
                    .and_then(|key| self.value(key, place, within));
                let key = match key {
                    Some(Json::Plain(key)) if key != "\"string\"" => {
                        key.trim_matches('"').to_owned()
                    }
                    _ => "key".to_owned(),
                };
                return Some(Json::Object(
                    value.map(|value| (key, value)).into_iter().collect(),
                ));
            }
            Some(Known::Wrapper) => return inner(self, 0, within),
            Some(Known::Anything) => return Some(Json::Object(Vec::new())),
            None => {}
        }
        if self.left.get() == 0 {
            self.over.set(true);
            return None;
        }
        let Some(declared) = self.declared(kind, place) else {
            // A type parameter that was left out.
            if name.len() == 1 {
                return Some(Json::Object(Vec::new()));
            }
            let mut missing = self.missing.borrow_mut();
            if !missing.iter().any(|known| known == name) {
                missing.push(name.to_owned());
            }
            return Some(Json::Plain("null".to_owned()));
        };
        if declared.keyword == "enum" {
            return Some(self.first_constant(name, &declared));
        }
        let id = format!("{}#{name}", declared.place.path);
        if within.contains(&id) {
            return None;
        }
        if within.len() >= self.depth.get() {
            self.cut.set(true);
            return None;
        }
        self.left.set(self.left.get() - 1);
        within.push(id);
        let (fields, naming) = self.fields(declared);
        let naming = naming.unwrap_or_else(|| self.naming.clone());
        let single = fields
            .iter()
            .find(|(field, _)| find(&field.annotations, &["JsonValue"]).is_some());
        let value = if let Some((field, place)) = single {
            self.value(&field.kind, place, within)
        } else {
            let fields = fields.iter().map(|(field, place)| {
                let explicit = find(&field.annotations, &["JsonProperty", "SerializedName"])
                    .and_then(|found| self.argument(found, &["", "value"], place));
                let name = explicit.unwrap_or_else(|| renamed(&field.name, &naming));
                let value = self.value(&field.kind, place, within);
                let null = Json::Plain("null".to_owned());
                (name, documented(field, value.unwrap_or(null)))
            });
            Some(Json::Object(fields.collect()))
        };
        within.pop();
        value
    }
}

fn read_index(directory: &Path) -> Index {
    static DECLARATION: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\b(?:class|interface|enum|record|object)\s+([\p{L}_$][\p{L}\p{N}_$]*)")
            .unwrap()
    });
    let mut index = Index::new();
    // Without it the types only seem to be missing, which the request says.
    let _ = grep(
        directory,
        &["--extended-regexp"],
        "(class|interface|enum|record|object)[[:space:]]+[[:alpha:]_$]",
        &["*.java".to_owned(), "*.kt".to_owned()],
        |path, _, _, line| {
            for found in DECLARATION.captures_iter(line) {
                let files = index.entry(found[1].to_owned()).or_default();
                if files.last().is_none_or(|last| last != path) {
                    files.push(path.to_owned());
                }
            }
            true
        },
    );
    index
}

/// Where the type parameters end that `text` starts with.
fn angles_end(text: &str) -> usize {
    let mut depth = 0;
    for (at, letter) in text.char_indices() {
        match letter {
            '<' => depth += 1,
            '>' => {
                depth -= 1;
                if depth == 0 {
                    return at + 1;
                }
            }
            _ => {}
        }
    }
    text.len()
}

/// Finds a type by name, also inside of others. Returns its keyword and what follows its name.
fn find_type(source: &str, name: &str, kotlin: bool) -> Option<(Member, String, String)> {
    static HEAD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"^[\w\s-]*?\b(class|interface|enum|record|object)\s+(?:class\s+)?([\p{L}\p{N}_$]+)",
        )
        .unwrap()
    });
    for member in members(source, kotlin) {
        let Some(head) = HEAD.captures(&member.head) else {
            continue;
        };
        if &head[2] == name {
            let keyword = head[1].to_owned();
            let rest = member.head[head[0].len()..].to_owned();
            return Some((member, keyword, rest));
        }
        let inner = member.body.as_deref();
        if let Some(found) = inner.and_then(|body| find_type(body, name, kotlin)) {
            return Some(found);
        }
    }
    None
}

/// Where the argument is that a constant of an enum gives to `field`. `count` is how many it gives.
fn argument_place(
    name: &str,
    declared: &Declared,
    rest: &[Member],
    field: &str,
    count: usize,
) -> Option<usize> {
    let kotlin = declared.place.is_kotlin();
    for member in rest {
        let head = member.head.trim();
        let Some(start) = head.find('(') else {
            continue;
        };
        // A constructor has the name of the type and no other one.
        if head[..start].split_whitespace().last() != Some(name) {
            continue;
        }
        let end = end_of_brackets(head.as_bytes(), start);
        let given = parameters(&head[start + 1..end - 1], kotlin);
        if given.len() != count {
            continue;
        }
        let body = member.body.as_deref().unwrap_or_default();
        let set = Regex::new(&format!(
            r"\bthis\.{}\s*=\s*(\w+)\s*;",
            regex::escape(field)
        ));
        let set = set.ok()?.captures(body)?;
        return given.iter().position(|parameter| parameter.name == set[1]);
    }
    // Lombok takes the fields in their order.
    let fields = rest
        .iter()
        .filter(|member| member.body.is_none() && value_start(&member.head).is_none())
        .flat_map(|member| variables(member, kotlin));
    let names: Vec<String> = fields.map(|field| field.name).collect();
    (names.len() == count)
        .then(|| names.iter().position(|name| name == field))
        .flatten()
}

/// A text, number or boolean as it is written in the code.
fn literal(code: &str) -> Option<Json> {
    let code = code.trim();
    if let Some(inner) = code
        .strip_prefix('"')
        .and_then(|code| code.strip_suffix('"'))
    {
        return Some(text(inner));
    }
    let plain = code.trim_end_matches(['L', 'l', 'f', 'F', 'd', 'D']);
    [code, plain]
        .into_iter()
        .find(|code| {
            serde_json::from_str::<serde_json::Value>(code)
                .is_ok_and(|value| value.is_number() || value.is_boolean())
        })
        .map(|code| Json::Plain(code.to_owned()))
}

impl Types<'_> {
    /// The first constant of an enum, as JSON writes it.
    fn first_constant(&self, name: &str, declared: &Declared) -> Json {
        let kotlin = declared.place.is_kotlin();
        let name = name.rsplit('.').next().unwrap_or(name);
        let body = declared.member.body.as_deref().unwrap_or_default();
        let constants = split(body, b';').first().map_or("", |part| *part);
        let first = split(constants, b',')
            .first()
            .map(|first| members(first, false));
        let Some(constant) = first.and_then(|members| members.into_iter().next()) else {
            return Json::Plain("null".to_owned());
        };
        let head = constant.head.trim();
        let end = head.find(|letter: char| !letter.is_alphanumeric() && letter != '_');
        let (own, given) = head.split_at(end.unwrap_or(head.len()));

        let rest = members(body.get(constants.len()..).unwrap_or_default(), kotlin);
        let is_value = |annotations: &[Annotation]| find(annotations, &["JsonValue"]).is_some();
        let own_parameters = if declared.rest.starts_with('(') {
            let end = end_of_brackets(declared.rest.as_bytes(), 0);
            parameters(&declared.rest[1..end - 1], kotlin)
        } else {
            Vec::new()
        };
        let in_head = own_parameters
            .iter()
            .position(|parameter| is_value(&parameter.annotations));
        let member = rest.iter().find(|member| is_value(&member.annotations));
        if in_head.is_some() || member.is_some() {
            let given = given.trim();
            let given = given
                .strip_prefix('(')
                .and_then(|given| given.strip_suffix(')'));
            let given = split(given.unwrap_or_default(), b',');
            let place = in_head.or_else(|| {
                static RETURNED: LazyLock<Regex> =
                    LazyLock::new(|| Regex::new(r"^\s*return\s+(?:this\.)?(\w+)\s*;\s*$").unwrap());
                let member = member?;
                let field = match &member.body {
                    Some(body) => RETURNED.captures(body)?[1].to_owned(),
                    None => variables(member, kotlin).first()?.name.clone(),
                };
                let own = own_parameters.iter().position(|known| known.name == field);
                own.or_else(|| argument_place(name, declared, &rest, &field, given.len()))
            });
            let value = place.and_then(|place| given.get(place));
            if let Some(value) = value.and_then(|value| literal(value)) {
                return value;
            }
            let note = format!("The code of {name} works out its JSON value, so check it.");
            let mut unsure = self.unsure.borrow_mut();
            if !unsure.contains(&note) {
                unsure.push(note);
            }
            return text(own);
        }
        let explicit = find(&constant.annotations, &["JsonProperty", "SerializedName"])
            .and_then(|found| self.argument(found, &["", "value"], &declared.place));
        text(&explicit.unwrap_or_else(|| own.to_owned()))
    }
}

/// Uses the example that the documentation of a field gives, and the pattern of its date.
fn documented(field: &Variable, value: Json) -> Json {
    let Json::Plain(plain) = &value else {
        return value;
    };
    let is_text = plain.starts_with('"');
    let documented = find(
        &field.annotations,
        &["Schema", "ApiModelProperty", "Parameter"],
    )
    .and_then(|found| argument(found, &["example"]))
    .map(|example| example.replace("\\\"", "\""));
    if let Some(example) = documented {
        if is_text {
            return text(&example);
        }
        let fits = serde_json::from_str::<serde_json::Value>(&example)
            .is_ok_and(|parsed| parsed.is_number() || parsed.is_boolean());
        return if fits { Json::Plain(example) } else { value };
    }
    let pattern = find(&field.annotations, &["JsonFormat"])
        .and_then(|found| argument(found, &["pattern"]))
        .filter(|_| is_text);
    match pattern {
        Some(pattern) => text(&filled_pattern(&pattern)),
        None => value,
    }
}

/// The start of 2026 as `yyyy-MM-dd HH:mm:ss` writes it.
fn filled_pattern(pattern: &str) -> String {
    static PART: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"'([^']*)'|y+|u+|M+|d+|H+|h+|m+|s+|S+|X+|Z+|a").unwrap());
    PART.replace_all(pattern, |found: &regex::Captures| {
        if let Some(text) = found.get(1) {
            return text.as_str().to_owned();
        }
        let part = &found[0];
        let number = |value: &str| format!("{value:0>width$}", width = part.len());
        match part.as_bytes()[0] {
            b'y' | b'u' if part.len() == 2 => "26".to_owned(),
            b'y' | b'u' => "2026".to_owned(),
            b'M' if part.len() == 3 => "Jan".to_owned(),
            b'M' | b'd' => number("1"),
            b'h' => "12".to_owned(),
            b'X' => "Z".to_owned(),
            b'Z' => "+0000".to_owned(),
            b'a' => "AM".to_owned(),
            _ => number("0"),
        }
    })
    .into_owned()
}

/// The property that Jackson sees behind the getter that Lombok or an editor writes for a field.
fn property_name(field: &str, kind: &str) -> String {
    let is_upper = |text: &str| text.starts_with(|letter: char| letter.is_uppercase());
    let name = match field.strip_prefix("is") {
        Some(rest) if kind == "boolean" && is_upper(rest) => rest,
        _ => field,
    };
    // `getXLang` gives `xlang`: every capital letter at the start becomes small.
    let mut start = true;
    name.char_indices()
        .map(|(at, letter)| {
            start &= at == 0 || letter.is_uppercase();
            if start {
                letter.to_ascii_lowercase()
            } else {
                letter
            }
        })
        .collect()
}

/// Writes a name as a strategy of Jackson does, such as `SnakeCaseStrategy` or `SNAKE_CASE`.
fn renamed(name: &str, strategy: &str) -> String {
    let strategy: String = strategy
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|letter| letter.to_ascii_uppercase())
        .collect();
    let has = |part: &str| strategy.contains(part);
    let apart = |separator: char| {
        let mut done = String::new();
        let mut after_capital = false;
        for letter in name.trim_start_matches('_').chars() {
            if letter.is_uppercase()
                && !after_capital
                && !done.is_empty()
                && !done.ends_with(separator)
            {
                done.push(separator);
            }
            after_capital = letter.is_uppercase();
            done.extend(letter.to_lowercase());
        }
        done
    };
    if has("UPPERSNAKE") {
        apart('_').to_uppercase()
    } else if has("SNAKECASE") || has("LOWERCASEWITHUNDERSCORES") {
        apart('_')
    } else if has("KEBAB") {
        apart('-')
    } else if has("LOWERDOT") {
        apart('.')
    } else if has("UPPERCAMEL") || has("PASCAL") {
        let first = name.chars().next().map(|first| first.to_ascii_uppercase());
        first.into_iter().chain(name.chars().skip(1)).collect()
    } else if has("LOWERCASE") {
        name.to_lowercase()
    } else {
        name.to_owned()
    }
}
