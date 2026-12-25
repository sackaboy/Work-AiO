use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub mod confluence;
pub mod jira;

/// One page of results; `next_start` is the offset to request next, if any.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Page<T> {
    pub items: Vec<T>,
    pub total: Option<u32>,
    pub next_start: Option<u32>,
}

/// Whether a server feature is usable, with a user-facing reason when it is not.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Capability {
    pub available: bool,
    pub reason: Option<String>,
}

impl Capability {
    pub fn yes() -> Self {
        Self {
            available: true,
            reason: None,
        }
    }

    pub fn no(reason: impl Into<String>) -> Self {
        Self {
            available: false,
            reason: Some(reason.into()),
        }
    }
}

/// The items of an answer. One of another form must not look like an empty list, or
/// what happened meanwhile would count as seen.
fn items<'a>(answer: &'a Value, name: &str, total: &str) -> Result<&'a [Value], String> {
    match answer[name].as_array() {
        Some(items) => Ok(items),
        None if answer[total].as_u64() == Some(0) => Ok(&[]),
        None => Err(format!("the server gave no {name} in its answer")),
    }
}

/// Parses server timestamps such as `2026-11-30T13:32:17.000+0900` (Jira, offset
/// without colon) as well as strict RFC3339, normalising to UTC.
pub fn parse_server_time(value: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_str(value, "%Y-%m-%dT%H:%M:%S%.f%z")
        .or_else(|_| DateTime::parse_from_rfc3339(value))
        .ok()
        .map(|parsed| parsed.with_timezone(&Utc))
}
