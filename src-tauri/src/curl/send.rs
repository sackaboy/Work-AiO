//! Sends a request with the curl of macOS, which knows the proxies and the
//! certificates of the user.

use std::{
    collections::HashMap,
    io::{Read, Write},
    process::{Child, Command, Stdio},
    sync::{Mutex, MutexGuard, PoisonError},
    thread,
};

use encoding_rs::Encoding;
use serde::{Deserialize, Serialize};

use crate::bookmarks::is_http_url;

/// More than this is no use on screen.
const MAX_BODY: usize = 5 * 1024 * 1024;
const METHODS: [&str; 7] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

/// A request as it goes out, with everything filled in.
#[derive(Clone, Debug, Deserialize)]
pub struct Outgoing {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: String,
}

impl Outgoing {
    /// Says why it cannot be sent, if so.
    pub fn check(&self) -> Result<(), String> {
        settings(self).map(|_| ())
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Answer {
    pub status: u16,
    /// Such as `Not Found`; empty with HTTP/2.
    pub reason: String,
    pub headers: Vec<(String, String)>,
    pub body: String,
    /// The body is not text and is left out.
    pub binary: bool,
    /// Only the start of the body is here.
    pub truncated: bool,
    /// In bytes, as far as it was read.
    pub size: usize,
    pub ms: u64,
}

/// The requests that are under way, by the id that the page gave them.
#[derive(Default)]
pub struct Requests(Mutex<HashMap<String, Child>>);

impl Requests {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, Child>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn stop(&self, id: &str) {
        if let Some(child) = self.lock().get_mut(id) {
            let _ = child.kill();
        }
    }

    pub fn stop_all(&self) {
        for child in self.lock().values_mut() {
            let _ = child.kill();
        }
    }

    /// Waits for the answer, for as long as it takes: the server may be stopped in a debugger.
    pub fn send(&self, id: &str, request: &Outgoing) -> Result<Answer, String> {
        let settings = settings(request)?;
        let mut child = Command::new("/usr/bin/curl")
            // Without the settings of the user, which could change what is printed.
            .args(["--disable", "--config", "-"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| error.to_string())?;
        let pipes = (child.stdin.take(), child.stdout.take(), child.stderr.take());
        let (Some(mut input), Some(output), Some(mut errors)) = pipes else {
            return Err("curl could not be started".to_owned());
        };
        self.lock().insert(id.to_owned(), child);
        // Apart from the output, so that neither waits for the other.
        let said = thread::spawn(move || {
            let mut said = Vec::new();
            let _ = errors.read_to_end(&mut said);
            String::from_utf8_lossy(&said).into_owned()
        });
        // Fails when curl gave up, which it says itself.
        let _ = input.write_all(settings.as_bytes());
        drop(input);
        let mut bytes = Vec::new();
        // The headers come first and count too.
        let limit = MAX_BODY + 256 * 1024;
        let read = output.take(limit as u64).read_to_end(&mut bytes);
        let truncated = bytes.len() == limit;
        let child = self.lock().remove(id);
        let status = child.map(|mut child| {
            if truncated {
                let _ = child.kill();
            }
            child.wait()
        });
        read.map_err(|error| error.to_string())?;
        let said = said.join().unwrap_or_default();
        let done = matches!(status, Some(Ok(status)) if status.success());
        if !done && !truncated {
            return Err(problem(&said));
        }
        Ok(answer(&bytes, &said, truncated))
    }
}

fn problem(said: &str) -> String {
    let line = said.lines().find(|line| line.starts_with("curl: "));
    match line.and_then(|line| line.split_once(") ")) {
        Some((_, reason)) => reason.to_owned(),
        None => "The request was stopped.".to_owned(),
    }
}

/// What curl reads from its input, so that tokens do not show up in the list of running programs.
fn settings(request: &Outgoing) -> Result<String, String> {
    if !METHODS.contains(&request.method.as_str()) {
        return Err(format!("{} is not supported", request.method));
    }
    if !is_http_url(&request.url) {
        return Err("enter an http(s) address".to_owned());
    }
    let mut lines = vec![
        "silent".to_owned(),
        "show-error".to_owned(),
        "include".to_owned(),
        // Brackets in an address are no patterns.
        "globoff".to_owned(),
        "compressed".to_owned(),
        // The headers of a proxy are printed too: `size_header` counts them in any case.
        option("proto", "=http,https"),
        option("connect-timeout", "30"),
        option(
            "write-out",
            "%{stderr}\ncarson %{size_header} %{time_total}\n",
        ),
        // Or curl asks first whether a large body is welcome, and waits.
        option("header", "Expect:"),
        option("url", &request.url),
    ];
    lines.push(if request.method == "HEAD" {
        "head".to_owned()
    } else {
        option("request", &request.method)
    });
    let mut has_type = false;
    for (name, value) in &request.headers {
        let is_token =
            |letter: char| letter.is_ascii_alphanumeric() || "!#$%&'*+-.^_`|~".contains(letter);
        if name.is_empty() || !name.chars().all(is_token) {
            return Err(format!("“{name}” cannot be the name of a header"));
        }
        if value.contains(['\r', '\n', '\0']) {
            return Err(format!("the header {name} has more than one line"));
        }
        has_type |= name.eq_ignore_ascii_case("content-type");
        // This is how curl sends a header without a value.
        let header = if value.trim().is_empty() {
            format!("{name};")
        } else {
            format!("{name}: {value}")
        };
        lines.push(option("header", &header));
    }
    if !request.body.is_empty() && request.method != "HEAD" {
        if request.body.contains('\0') {
            return Err("the body is not text".to_owned());
        }
        // Not `data`, which reads a file when the text starts with `@`.
        lines.push(option("data-raw", &request.body));
        if !has_type {
            // Or curl says that it is a form.
            lines.push(option("header", "Content-Type:"));
        }
    }
    Ok(lines.join("\n") + "\n")
}

fn option(name: &str, value: &str) -> String {
    let value = value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "\\r");
    format!("{name} = \"{value}\"")
}

fn answer(bytes: &[u8], said: &str, truncated: bool) -> Answer {
    let last = said
        .lines()
        .rev()
        .find_map(|line| line.strip_prefix("carson "));
    let (size, seconds) = last
        .and_then(|line| line.split_once(' '))
        .unwrap_or_default();
    let split = match size.parse::<usize>() {
        Ok(size) => size.min(bytes.len()),
        // It was stopped because it is too long, before curl could tell.
        Err(_) => head_end(bytes),
    };
    let (head, body) = bytes.split_at(split);
    let head = String::from_utf8_lossy(head);
    // A server can send several, such as `100 Continue`; the last one counts.
    let block = head
        .trim_end()
        .rsplit("\r\n\r\n")
        .next()
        .unwrap_or_default();
    let mut lines = block.lines();
    let mut first = lines.next().unwrap_or_default().splitn(3, ' ').skip(1);
    let status = first.next().and_then(|code| code.parse().ok()).unwrap_or(0);
    let truncated = truncated || body.len() > MAX_BODY;
    let body = &body[..body.len().min(MAX_BODY)];
    let headers: Vec<(String, String)> = lines
        .filter_map(|line| line.split_once(':'))
        .map(|(name, value)| (name.to_owned(), value.trim().to_owned()))
        .collect();
    let binary = body.iter().take(8000).any(|byte| *byte == 0);
    Answer {
        status,
        reason: first.next().unwrap_or_default().trim().to_owned(),
        body: if binary {
            String::new()
        } else {
            text_of(body, &headers)
        },
        headers,
        binary,
        truncated,
        size: body.len(),
        ms: (seconds.trim().parse::<f64>().unwrap_or(0.0) * 1000.0).round() as u64,
    }
}

/// Reads a body by the letters that `Content-Type` names, such as `charset=EUC-KR`.
fn text_of(body: &[u8], headers: &[(String, String)]) -> String {
    let encoding = headers
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("content-type"))
        .and_then(|(_, value)| {
            value.split(';').find_map(|part| {
                let (name, value) = part.split_once('=')?;
                name.trim()
                    .eq_ignore_ascii_case("charset")
                    .then(|| value.trim().trim_matches('"'))
            })
        })
        .and_then(|name| Encoding::for_label(name.as_bytes()));
    encoding
        .unwrap_or(encoding_rs::UTF_8)
        .decode_without_bom_handling(body)
        .0
        .into_owned()
}

/// Where the last block of headers ends.
fn head_end(bytes: &[u8]) -> usize {
    let mut end = 0;
    while bytes[end..].starts_with(b"HTTP/") {
        let Some(length) = bytes[end..].windows(4).position(|four| four == b"\r\n\r\n") else {
            break;
        };
        end += length + 4;
    }
    end
}
