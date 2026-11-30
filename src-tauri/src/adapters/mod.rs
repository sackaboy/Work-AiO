use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::models::{DomainEvent, SyncHealth};
pub mod confluence;
pub mod jira;
#[derive(Clone, Debug)]
pub struct FetchResult {
    pub events: Vec<DomainEvent>,
    pub health: SyncHealth,
}
impl FetchResult {
    pub fn available(events: Vec<DomainEvent>) -> Self {
        Self {
            events,
            health: SyncHealth::Available,
        }
    }
    pub fn degraded(_reason: impl Into<String>) -> Self {
        Self {
            events: vec![],
            health: SyncHealth::Degraded,
        }
    }
}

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

/// Parses server timestamps such as `2026-11-30T13:32:17.000+0900` (Jira, offset
/// without colon) as well as strict RFC3339, normalising to UTC.
pub fn parse_server_time(value: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_str(value, "%Y-%m-%dT%H:%M:%S%.f%z")
        .or_else(|_| DateTime::parse_from_rfc3339(value))
        .ok()
        .map(|parsed| parsed.with_timezone(&Utc))
}
