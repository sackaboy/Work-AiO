use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};

use crate::{
    credentials::{ConnectionProfile, ConnectionView},
    models::EventKind,
};

pub const DEFAULT_POLL_INTERVAL_SECONDS: u32 = 300;
pub const MIN_POLL_INTERVAL_SECONDS: u32 = 60;
pub const MAX_POLL_INTERVAL_SECONDS: u32 = 3600;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct NotificationSettings {
    pub assignment_since_utc: String,
    pub poll_interval_seconds: u32,
    pub enabled_types: Vec<EventKind>,
}

/// Settings as typed by the user; the cutoff is RFC3339 with an explicit offset.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct SettingsInput {
    pub assignment_since: String,
    pub poll_interval_seconds: u32,
    pub enabled_types: Vec<EventKind>,
}

/// Where a ticket or wiki page opens when the user clicks a notification or
/// an Activity entry.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OpenTarget {
    #[default]
    App,
    Browser,
}

impl OpenTarget {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::App => "app",
            Self::Browser => "browser",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AssignmentStatus {
    Active,
    Scheduled,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct SettingsView {
    pub notifications: NotificationSettings,
    pub assignment_status: AssignmentStatus,
    pub connections: Vec<ConnectionView>,
}

impl NotificationSettings {
    pub fn defaults_at(now: DateTime<Utc>) -> Self {
        Self {
            assignment_since_utc: format_utc(now),
            poll_interval_seconds: DEFAULT_POLL_INTERVAL_SECONDS,
            enabled_types: EventKind::ALL.to_vec(),
        }
    }

    pub fn assignment_since(&self) -> Result<DateTime<Utc>, String> {
        parse_cutoff(&self.assignment_since_utc)
    }
}

impl SettingsInput {
    pub fn validate(self) -> Result<NotificationSettings, String> {
        let since = parse_cutoff(&self.assignment_since)?;
        if !(MIN_POLL_INTERVAL_SECONDS..=MAX_POLL_INTERVAL_SECONDS)
            .contains(&self.poll_interval_seconds)
        {
            return Err(format!(
                "poll interval must be between {MIN_POLL_INTERVAL_SECONDS} and {MAX_POLL_INTERVAL_SECONDS} seconds"
            ));
        }
        let mut enabled_types = Vec::new();
        for kind in self.enabled_types {
            if !enabled_types.contains(&kind) {
                enabled_types.push(kind);
            }
        }
        Ok(NotificationSettings {
            assignment_since_utc: format_utc(since),
            poll_interval_seconds: self.poll_interval_seconds,
            enabled_types,
        })
    }
}

impl SettingsView {
    pub fn build(
        notifications: NotificationSettings,
        profiles: Vec<ConnectionProfile>,
        now: DateTime<Utc>,
        has_secret: impl Fn(&ConnectionProfile) -> bool,
    ) -> Result<Self, String> {
        let assignment_status = if notifications.assignment_since()? > now {
            AssignmentStatus::Scheduled
        } else {
            AssignmentStatus::Active
        };
        let connections = profiles
            .iter()
            .map(|profile| profile.view(has_secret(profile)))
            .collect();
        Ok(Self {
            notifications,
            assignment_status,
            connections,
        })
    }
}

/// Parses an RFC3339 timestamp and normalises it to UTC. A value without an
/// offset is rejected because it would silently depend on the machine timezone.
pub fn parse_cutoff(value: &str) -> Result<DateTime<Utc>, String> {
    DateTime::parse_from_rfc3339(value.trim())
        .map(|parsed| parsed.with_timezone(&Utc))
        .map_err(|_| "assignment start must be an RFC3339 date-time with timezone".to_owned())
}

pub fn format_utc(value: DateTime<Utc>) -> String {
    value.to_rfc3339_opts(SecondsFormat::Secs, true)
}
