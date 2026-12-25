//! What is in the notes of a vault: links, tags and words. It is kept in memory and
//! only files that changed are read again, so there is nothing to build or to repair.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    ops::Range,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
};

use regex::Regex;
use serde::Serialize;
use sha2::{Digest, Sha256};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

use super::vault::{self, Entry, Stamp, is_note};
use crate::files::version_of;

/// Longer lines are cut around what was found.
const MAX_LINE: usize = 240;
const MAX_MATCHES: usize = 20;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Link {
    /// What it names, without the heading: `Folder/Note`.
    pub target: String,
    /// `[[wiki]]`, and otherwise `[Markdown](link.md)`.
    pub wiki: bool,
    /// Counted from 1.
    pub line: usize,
    /// Where the target is in the text, as it is written there.
    place: Range<usize>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Note {
    pub text: String,
    pub links: Vec<Link>,
    pub tags: BTreeSet<String>,
    pub aliases: Vec<String>,
}

static WIKI: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\[\[([^\[\]|#\n]*?)(?:#[^\[\]|\n]*?)?(?:\\?\|[^\[\]\n]*)?\]\]").unwrap()
});
static MARKDOWN: LazyLock<Regex> = LazyLock::new(|| {
    // An address can have brackets, as long as each is closed.
    Regex::new(r#"\]\((?:<([^>\n]+)>|((?:[^()\s<>]|\([^()\s<>]*\))+))(?:[ \t]+"[^"\n]*")?\)"#)
        .unwrap()
});
static SCHEME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[A-Za-z][A-Za-z0-9+.-]*:").unwrap());
/// A tag has at least one sign that is not a digit: `#1` is not one.
static TAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?m)(?:^|[\s(])#([\p{L}\p{M}\p{N}_/-]*[\p{L}\p{M}_/-][\p{L}\p{M}\p{N}_/-]*)")
        .unwrap()
});

impl Note {
    pub fn parse(text: String) -> Self {
        let prose = without_code(&text);
        let header = header(&text);
        let mut links = Vec::new();
        let mut line = Lines::new(&text);
        for found in WIKI.captures_iter(&prose) {
            let place = found.get(1).unwrap().range();
            // In a table the sign before the alias is escaped.
            links.push(Link {
                target: text[place.clone()].trim().to_owned(),
                wiki: true,
                line: line.of(place.start),
                place,
            });
        }
        let mut line = Lines::new(&text);
        for found in MARKDOWN.captures_iter(&prose) {
            let place = found.get(1).or(found.get(2)).unwrap().range();
            let url = &text[place.clone()];
            let path = &url[..url.find('#').unwrap_or(url.len())];
            if path.is_empty() || SCHEME.is_match(path) || path.starts_with("//") {
                continue;
            }
            links.push(Link {
                target: decode(path),
                wiki: false,
                line: line.of(place.start),
                place: place.start..place.start + path.len(),
            });
        }

        // The `#` of a link to a heading is no tag.
        let body = MARKDOWN.replace_all(&prose[header.end..], "]");
        let mut tags: BTreeSet<String> = TAG
            .captures_iter(&body)
            .map(|found| found[1].nfc().collect::<String>())
            .collect();
        let properties = &text[header];
        tags.extend(
            property(properties, &["tags", "tag"])
                .iter()
                .flat_map(|value| value.split_whitespace())
                .map(|tag| tag.trim_start_matches('#').nfc().collect())
                .filter(|tag: &String| !tag.is_empty()),
        );
        let aliases = property(properties, &["aliases", "alias"]);
        Self {
            text,
            links,
            tags,
            aliases,
        }
    }

    fn line(&self, number: usize) -> &str {
        self.text.lines().nth(number - 1).unwrap_or_default()
    }
}

/// Counts lines while going forward through a text.
struct Lines<'a> {
    text: &'a str,
    at: usize,
    line: usize,
}

impl<'a> Lines<'a> {
    fn new(text: &'a str) -> Self {
        Self {
            text,
            at: 0,
            line: 1,
        }
    }

    fn of(&mut self, place: usize) -> usize {
        self.line += self.text[self.at..place].matches('\n').count();
        self.at = place;
        self.line
    }
}

/// The properties between `---` at the start, both lines included.
fn header(text: &str) -> Range<usize> {
    let mut end = 0;
    for (index, line) in text.split_inclusive('\n').enumerate() {
        end += line.len();
        // The first line can begin with a byte order mark.
        let line = line.strip_prefix('\u{feff}').unwrap_or(line);
        let is_mark = line.trim_end() == "---";
        if index == 0 && !is_mark {
            break;
        }
        if index > 0 && is_mark {
            return 0..end;
        }
    }
    0..0
}

/// Values of a property: `tags: a`, `tags: [a, b]`, `tags: a, b`, or a list below it.
fn property(header: &str, names: &[&str]) -> Vec<String> {
    let clean = |value: &str| value.trim().trim_matches(['"', '\'']).trim().to_owned();
    let mut values = Vec::new();
    let mut lines = header.lines().peekable();
    while let Some(line) = lines.next() {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        if !names.iter().any(|wanted| name.eq_ignore_ascii_case(wanted)) {
            continue;
        }
        let value = value.trim();
        let value = value.strip_prefix('[').unwrap_or(value);
        let value = value.strip_suffix(']').unwrap_or(value);
        values.extend(value.split(',').map(clean));
        while let Some(item) = lines.peek().and_then(|line| line.trim().strip_prefix("- ")) {
            values.push(clean(item));
            lines.next();
        }
    }
    values.retain(|value| !value.is_empty());
    values
}

/// Without the marks of lists that a line starts with: code can begin right behind them.
fn after_marks(line: &str) -> &str {
    let mut rest = line;
    loop {
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        let mark = match rest.as_bytes().get(digits) {
            Some(b'-' | b'*' | b'+') if digits == 0 => 1,
            Some(b'.' | b')') if (1..=9).contains(&digits) => digits + 1,
            _ => return rest,
        };
        if !rest[mark..].starts_with([' ', '\t']) {
            return rest;
        }
        rest = rest[mark..].trim_start_matches([' ', '\t', '>']);
    }
}

/// How far a line is moved in. A tab goes to the next multiple of four.
fn indent(line: &str) -> usize {
    line.bytes()
        .take_while(|byte| matches!(byte, b' ' | b'\t'))
        .fold(0, |width, byte| match byte {
            b' ' => width + 1,
            _ => (width / 4 + 1) * 4,
        })
}

/// The text with spaces in place of code, so that every other byte stays where it is.
fn without_code(text: &str) -> String {
    let blank = |text: &str| -> String {
        text.bytes()
            .map(|byte| if byte == b'\n' { '\n' } else { ' ' })
            .collect()
    };
    let mut prose = String::with_capacity(text.len());
    // Its sign, its length and how deep it is in quotes.
    let mut fence: Option<(char, usize, usize)> = None;
    // Text that is moved in is code after a blank line, but in a list it belongs to its item.
    // Neither is it between the properties, and nothing of them goes on below.
    let header = header(text).end;
    let mut at = 0;
    let (mut after_blank, mut in_code, mut in_list) = (true, false, header > 0);
    for line in text.split_inclusive('\n') {
        if at == header {
            (fence, after_blank, in_list) = (None, true, false);
        }
        at += line.len();
        // Code can be in a quote, such as a callout, and ends with it.
        let mut start = line.trim_start_matches([' ', '\t', '>']);
        let quotes = line[..line.len() - start.len()].matches('>').count();
        if fence.is_some_and(|(_, _, depth)| quotes < depth) {
            (fence, after_blank) = (None, true);
        }
        if line.trim().is_empty() {
            after_blank = true;
        } else if fence.is_none() {
            in_code = !in_list && indent(line) >= 4 && (after_blank || in_code);
            if in_code {
                after_blank = false;
                prose.push_str(&blank(line));
                continue;
            }
            let inner = after_marks(start);
            if inner.len() < start.len() || start.starts_with("[^") {
                in_list = true;
            } else if after_blank && indent(line) == 0 {
                in_list = false;
            }
            after_blank = false;
            start = inner;
        }
        let sign = start.chars().next().unwrap_or(' ');
        let run = start.chars().take_while(|other| *other == sign).count();
        match fence {
            Some((mark, length, _)) => {
                if sign == mark && run >= length && start[run..].trim().is_empty() {
                    fence = None;
                    // No text goes on behind it, just as after a blank line.
                    after_blank = true;
                }
                prose.push_str(&blank(line));
            }
            None if matches!(sign, '`' | '~')
                && run >= 3
                && !(sign == '`' && start[run..].contains('`')) =>
            {
                fence = Some((sign, run, quotes));
                prose.push_str(&blank(line));
            }
            None => {
                let mut rest = line;
                while let Some(from) = rest.find('`') {
                    let ticks = rest[from..]
                        .bytes()
                        .take_while(|byte| *byte == b'`')
                        .count();
                    let code = from + ticks;
                    let Some(end) = closing(&rest[code..], ticks) else {
                        prose.push_str(&rest[..code]);
                        rest = &rest[code..];
                        continue;
                    };
                    prose.push_str(&rest[..from]);
                    prose.push_str(&blank(&rest[from..code + end]));
                    rest = &rest[code + end..];
                }
                prose.push_str(rest);
            }
        }
    }
    prose
}

/// The end of the next run of exactly `ticks` backticks.
fn closing(text: &str, ticks: usize) -> Option<usize> {
    let mut at = 0;
    while let Some(start) = text[at..].find('`') {
        let start = at + start;
        let run = text[start..]
            .bytes()
            .take_while(|byte| *byte == b'`')
            .count();
        at = start + run;
        if run == ticks {
            return Some(at);
        }
    }
    None
}

// ---------- where links lead ----------

/// macOS keeps accents of a name as they were typed, composed or not.
fn fold(name: &str) -> String {
    name.nfc().collect::<String>().to_lowercase()
}

fn parent(path: &str) -> &str {
    path.rfind('/').map_or("", |slash| &path[..slash])
}

fn file_name(path: &str) -> &str {
    path.rfind('/').map_or(path, |slash| &path[slash + 1..])
}

pub fn title(path: &str) -> &str {
    let name = file_name(path);
    if is_note(name) {
        &name[..name.len() - 3]
    } else {
        name
    }
}

/// Finds files by what a link names, as Obsidian does.
#[derive(Default)]
pub struct Places {
    by_path: HashMap<String, String>,
    by_name: HashMap<String, Vec<String>>,
}

impl Places {
    fn new<'a>(files: impl Iterator<Item = &'a str>) -> Self {
        let mut places = Self::default();
        for path in files {
            places.by_path.insert(fold(path), path.to_owned());
            places
                .by_name
                .entry(fold(file_name(path)))
                .or_default()
                .push(path.to_owned());
        }
        places
    }

    /// The file that a link in `source` leads to. A name that several files have means
    /// the one next to the source, and then the one that is the least deep.
    pub fn resolve(&self, source: &str, target: &str, wiki: bool) -> Option<&str> {
        if target.is_empty() {
            return self.by_path.get(&fold(source)).map(String::as_str);
        }
        let near = joined(parent(source), target);
        let relative = target.starts_with("./") || target.starts_with("../");
        let wanted = joined("", target);
        for ending in [".md", ""] {
            let at = |path: &Option<String>| {
                let path = path.as_ref()?;
                self.by_path.get(&fold(&format!("{path}{ending}")))
            };
            let direct = if relative || !wiki { at(&near) } else { None };
            if let Some(path) = direct.or_else(|| at(&wanted).filter(|_| !relative)) {
                return Some(path);
            }
        }
        if relative {
            return None;
        }
        let wanted = wanted?;
        for ending in [".md", ""] {
            let wanted = fold(&format!("{wanted}{ending}"));
            let end = format!("/{wanted}");
            let best = self
                .by_name
                .get(file_name(&wanted))
                .into_iter()
                .flatten()
                .filter(|path| fold(path).ends_with(&end))
                .min_by_key(|path| {
                    let depth = path.matches('/').count();
                    // Counted as the window does.
                    let length = path.encode_utf16().count();
                    (parent(path) != parent(source), depth, length, *path)
                });
            if best.is_some() {
                return best.map(String::as_str);
            }
        }
        None
    }
}

/// `path` seen from `folder`, without `.` and `..`; nothing when it leads out.
fn joined(folder: &str, path: &str) -> Option<String> {
    let mut parts: Vec<&str> = folder.split('/').filter(|part| !part.is_empty()).collect();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

fn decode(url: &str) -> String {
    let bytes = url.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let code = (bytes[at] == b'%')
            .then(|| url.get(at + 1..at + 3))
            .flatten()
            .and_then(|code| u8::from_str_radix(code, 16).ok());
        decoded.push(code.unwrap_or(bytes[at]));
        at += if code.is_some() { 3 } else { 1 };
    }
    String::from_utf8(decoded).unwrap_or_else(|_| url.to_owned())
}

fn encode(path: &str) -> String {
    path.chars()
        .map(|sign| match sign {
            ' ' | '(' | ')' | '<' | '>' | '%' | '#' | '"' => format!("%{:02X}", sign as u32),
            _ => sign.to_string(),
        })
        .collect()
}

/// How to write a link from `source` to `target`.
fn written(places: &Places, source: &str, target: &str, wiki: bool) -> String {
    let short = |path: &str| {
        let end = if is_note(path) { 3 } else { 0 };
        path[..path.len() - end].to_owned()
    };
    if wiki {
        let name = short(file_name(target));
        return if places.resolve(source, &name, true) == Some(target) {
            name
        } else {
            short(target)
        };
    }
    let from: Vec<&str> = parent(source)
        .split('/')
        .filter(|part| !part.is_empty())
        .collect();
    let to: Vec<&str> = target.split('/').collect();
    let shared = from
        .iter()
        .zip(&to[..to.len() - 1])
        .take_while(|(a, b)| a == b)
        .count();
    let up = "../".repeat(from.len() - shared);
    encode(&format!("{up}{}", to[shared..].join("/")))
}

// ---------- the vault as a whole ----------

type Known = BTreeMap<String, (Stamp, Arc<Note>)>;

#[derive(Default)]
pub struct Index {
    vaults: Mutex<HashMap<PathBuf, Known>>,
}

pub struct Snapshot {
    /// Changes whenever a file does.
    pub version: String,
    pub entries: Vec<Entry>,
    pub notes: BTreeMap<String, Arc<Note>>,
    /// Notes that could not be read, which are empty here.
    pub unread: Vec<String>,
    pub places: Places,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Line {
    pub line: usize,
    pub text: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Backlink {
    pub path: String,
    pub lines: Vec<Line>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub struct Moved {
    /// Notes whose links were changed.
    pub updated: Vec<String>,
    /// Notes whose links should have been changed, but could not be, or could not be read.
    pub failed: Vec<String>,
}

impl Index {
    pub fn read(&self, root: &Path) -> Result<Snapshot, String> {
        let entries = vault::list(root)?;
        let mut vaults = self
            .vaults
            .lock()
            .map_err(|_| "the notes are locked".to_owned())?;
        let mut known = vaults.remove(root).unwrap_or_default();
        let mut next = Known::new();
        let mut notes = BTreeMap::new();
        let mut unread = Vec::new();
        for entry in entries.iter().filter(|e| !e.folder && is_note(&e.path)) {
            let note = match known.remove(&entry.path) {
                Some((stamp, note)) if stamp == entry.stamp => note,
                _ => match vault::read_note(root, &entry.path) {
                    Ok(file) => Arc::new(Note::parse(file.text)),
                    // Still listed, only empty. The next time it may be there.
                    Err(_) => {
                        unread.push(entry.path.clone());
                        notes.insert(entry.path.clone(), Arc::default());
                        continue;
                    }
                },
            };
            notes.insert(entry.path.clone(), note.clone());
            next.insert(entry.path.clone(), (entry.stamp, note));
        }
        let mut hash = Sha256::new();
        for entry in &entries {
            hash.update(format!("{}\n{:?}\n", entry.path, entry.stamp));
        }
        hash.update(format!("{unread:?}"));
        vaults.insert(root.to_owned(), next);
        let files = entries.iter().filter(|entry| !entry.folder);
        Ok(Snapshot {
            version: format!("{:x}", hash.finalize()),
            places: Places::new(files.map(|entry| entry.path.as_str())),
            entries,
            notes,
            unread,
        })
    }

    /// Moves or renames a file or a folder, and changes the links that would no
    /// longer lead to where they did.
    pub fn move_entry(&self, root: &Path, from: &str, to: &str) -> Result<Moved, String> {
        let before = self.read(root)?;
        vault::move_entry(root, from, to)?;
        let moved = |path: &str| match path.strip_prefix(from) {
            Some(rest) if rest.is_empty() || rest.starts_with('/') => format!("{to}{rest}"),
            _ => path.to_owned(),
        };
        let files: Vec<String> = before
            .entries
            .iter()
            .filter(|entry| !entry.folder)
            .map(|entry| moved(&entry.path))
            .collect();
        let places = Places::new(files.iter().map(String::as_str));

        let mut result = Moved {
            updated: Vec::new(),
            failed: before.unread.iter().map(|path| moved(path)).collect(),
        };
        for (path, note) in &before.notes {
            let source = moved(path);
            let mut edits: Vec<(Range<usize>, String)> = Vec::new();
            for link in note.links.iter().filter(|link| !link.target.is_empty()) {
                let Some(old) = before.places.resolve(path, &link.target, link.wiki) else {
                    continue;
                };
                let new = moved(old);
                if places.resolve(&source, &link.target, link.wiki) != Some(new.as_str()) {
                    let text = written(&places, &source, &new, link.wiki);
                    edits.push((link.place.clone(), text));
                }
            }
            if edits.is_empty() {
                continue;
            }
            edits.sort_by_key(|(place, _)| std::cmp::Reverse(place.start));
            let mut text = note.text.clone();
            for (place, new) in edits {
                text.replace_range(place, &new);
            }
            let known = version_of(note.text.as_bytes());
            match vault::write_note(root, &source, &text, Some(&known)) {
                Ok(Some(_)) => result.updated.push(source),
                _ => result.failed.push(source),
            }
        }
        Ok(result)
    }
}

impl Snapshot {
    pub fn backlinks(&self, path: &str) -> Vec<Backlink> {
        let mut found = Vec::new();
        for (source, note) in self.notes.iter().filter(|(source, _)| *source != path) {
            let mut numbers: Vec<usize> = note
                .links
                .iter()
                .filter(|link| self.places.resolve(source, &link.target, link.wiki) == Some(path))
                .map(|link| link.line)
                .collect();
            numbers.sort_unstable();
            numbers.dedup();
            if numbers.is_empty() {
                continue;
            }
            let lines = numbers.into_iter().map(|line| Line {
                line,
                text: note.line(line).trim().chars().take(MAX_LINE).collect(),
            });
            found.push(Backlink {
                path: source.clone(),
                lines: lines.collect(),
            });
        }
        found
    }

    /// Notes that have every word of `query`, with or without accents. `"two words"`
    /// belong together, `-word` must be missing, and `tag:`, `path:` and `file:` look
    /// at one thing only.
    pub fn search(&self, query: &str, limit: usize) -> Found {
        let terms = terms(query);
        let mut hits: Vec<(u8, i64, Hit)> = Vec::new();
        if terms.is_empty() {
            return Found::default();
        }
        for entry in self.entries.iter().filter(|entry| !entry.folder) {
            let Some(note) = self.notes.get(&entry.path) else {
                continue;
            };
            let names = std::iter::once(title(&entry.path))
                .chain(note.aliases.iter().map(String::as_str))
                .collect::<Vec<_>>()
                .join("\n");
            let fits = terms.iter().all(|term| {
                let found = match term.field {
                    Field::Any => term.is_in(&names) || term.is_in(&note.text),
                    Field::Path => term.is_in(&entry.path),
                    Field::File => term.is_in(&names),
                    Field::Tag => note.tags.iter().any(|tag| term.is_tag(tag)),
                };
                found != term.negated
            });
            if !fits {
                continue;
            }
            let words: Vec<&Term> = terms
                .iter()
                .filter(|term| term.field == Field::Any && !term.negated)
                .collect();
            let mut matches = Vec::new();
            let mut count = 0;
            for (index, line) in note.text.lines().enumerate() {
                let Some((from, to)) = words.iter().find_map(|word| word.find(line)) else {
                    continue;
                };
                count += 1;
                if matches.len() < MAX_MATCHES {
                    matches.push(excerpt(index + 1, line, from, to));
                }
            }
            let named = !words.is_empty() && words.iter().all(|word| word.is_in(&names));
            let rank = match named {
                true if fold(title(&entry.path)) == fold(query.trim()) => 0,
                true => 1,
                false => 2,
            };
            hits.push((
                rank,
                entry.modified,
                Hit {
                    path: entry.path.clone(),
                    count,
                    matches,
                },
            ));
        }
        hits.sort_by(|(rank_a, time_a, a), (rank_b, time_b, b)| {
            (rank_a, b.count, time_b, &a.path).cmp(&(rank_b, a.count, time_a, &b.path))
        });
        let total = hits.len();
        Found {
            total,
            hits: hits
                .into_iter()
                .take(limit)
                .map(|(_, _, hit)| hit)
                .collect(),
        }
    }
}

// ---------- search ----------

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Match {
    pub line: usize,
    pub text: String,
    /// Where the match is in `text`, counted as JavaScript does.
    pub from: usize,
    pub to: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Hit {
    pub path: String,
    /// Lines that match; can be more than `matches` holds.
    pub count: usize,
    pub matches: Vec<Match>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub struct Found {
    /// Can be more than `hits` holds.
    pub total: usize,
    pub hits: Vec<Hit>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Field {
    Any,
    Path,
    File,
    Tag,
}

#[derive(Debug)]
struct Term {
    field: Field,
    negated: bool,
    text: String,
    /// Typed without accents, so it finds words with and without them.
    plain: bool,
}

fn spread(sign: char, plain: bool, into: &mut String) {
    if sign.is_ascii() {
        into.push(sign.to_ascii_lowercase());
        return;
    }
    for part in sign.nfd().flat_map(char::to_lowercase) {
        match part {
            'đ' if plain => into.push('d'),
            _ if plain && is_combining_mark(part) => {}
            _ => into.push(part),
        }
    }
}

fn spread_text(text: &str, plain: bool) -> String {
    let mut spreaded = String::with_capacity(text.len());
    for sign in text.chars() {
        spread(sign, plain, &mut spreaded);
    }
    spreaded
}

impl Term {
    fn is_in(&self, text: &str) -> bool {
        spread_text(text, self.plain).contains(&self.text)
    }

    /// `tag:a` finds `a` and `a/b`.
    fn is_tag(&self, tag: &str) -> bool {
        spread_text(tag, self.plain)
            .strip_prefix(&self.text)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    }

    /// Bytes of `line` that match.
    fn find(&self, line: &str) -> Option<(usize, usize)> {
        let start = spread_text(line, self.plain).find(&self.text)?;
        let end = start + self.text.len();
        let mut spreaded = String::new();
        let mut from = None;
        for (at, sign) in line.char_indices() {
            let before = spreaded.len();
            spread(sign, self.plain, &mut spreaded);
            if from.is_none() && spreaded.len() > start {
                from = Some(at);
            }
            // Accents that follow belong to the last letter.
            if before >= end && spreaded.len() > before {
                return Some((from?, at));
            }
        }
        Some((from?, line.len()))
    }
}

fn terms(query: &str) -> Vec<Term> {
    static PART: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"(-?)((?:tag|path|file):)?(?:"([^"]*)"?|(\S+))"#).unwrap());
    PART.captures_iter(query)
        .filter_map(|part| {
            let field = match part.get(2).map(|field| field.as_str()) {
                Some("tag:") => Field::Tag,
                Some("path:") => Field::Path,
                Some("file:") => Field::File,
                _ => Field::Any,
            };
            let text = part.get(3).or(part.get(4))?.as_str();
            let text = match field {
                Field::Tag => text.trim_start_matches('#').trim_end_matches('/'),
                _ => text,
            };
            let full = spread_text(text, false);
            let plain = full == spread_text(text, true);
            (!full.is_empty()).then_some(Term {
                field,
                negated: !part[1].is_empty(),
                text: full,
                plain,
            })
        })
        .collect()
}

/// One line as it is shown in a list, with the match in it.
fn excerpt(line: usize, text: &str, from: usize, to: usize) -> Match {
    let start = text.len() - text.trim_start().len();
    let start = if text.len() - start > MAX_LINE && from > start + MAX_LINE / 4 {
        text.floor_char_boundary(from - MAX_LINE / 4)
    } else {
        start.min(from)
    };
    let end = text.floor_char_boundary((start + MAX_LINE).max(to));
    let units = |text: &str| text.encode_utf16().count();
    let from_units = units(&text[start..from]);
    Match {
        line,
        text: text[start..end].trim_end_matches(['\r', '\n']).to_owned(),
        from: from_units,
        to: from_units + units(&text[from..to]),
    }
}
