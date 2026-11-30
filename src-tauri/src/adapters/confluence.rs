use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::{
    adapters::{Capability, parse_server_time},
    mcp::client::{ReadTools, ServerCapabilities},
    models::SyncHealth,
    settings::format_utc,
};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct MentionHit {
    pub page_id: String,
    pub title: String,
    /// Path relative to the wiki base URL, e.g. `/pages/viewpage.action?pageId=42`.
    pub web_path: String,
    /// Last modification of the page; the API does not expose the mention time.
    pub modified_utc: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ConfluenceCapabilities {
    pub mentions: Capability,
}

pub struct ConfluenceAdapter {
    capabilities: ServerCapabilities,
}

impl ConfluenceAdapter {
    pub fn from_capabilities(capabilities: ServerCapabilities) -> Self {
        Self { capabilities }
    }

    pub fn capabilities(&self) -> ConfluenceCapabilities {
        let mentions = if self.capabilities.accepts_param("cql_search", "cql") {
            Capability::yes()
        } else {
            Capability::no("the server does not expose CQL search, so mentions cannot be found")
        };
        ConfluenceCapabilities { mentions }
    }

    pub fn health(&self) -> SyncHealth {
        if self.capabilities().mentions.available {
            SyncHealth::Available
        } else {
            SyncHealth::Degraded
        }
    }

    /// Pages that mention `username` and were modified since `since`. CQL dates
    /// follow the server timezone, so the query is widened by a day and the
    /// exact cut is applied here in UTC.
    pub fn mentions_since(
        &self,
        tools: &mut impl ReadTools,
        username: &str,
        since: DateTime<Utc>,
        limit: u32,
    ) -> Result<Vec<MentionHit>, String> {
        let cql = format!(
            "mention = \"{}\" AND lastmodified >= \"{}\" ORDER BY lastmodified DESC",
            escape_cql(username),
            (since - Duration::hours(24)).format("%Y-%m-%d %H:%M")
        );
        let result = tools.call_read_tool(
            "cql_search",
            json!({"cql": cql, "limit": limit, "start": 0}),
        )?;

        let mut hits = Vec::new();
        for entry in result["results"].as_array().into_iter().flatten() {
            let content = &entry["content"];
            let (Some(page_id), Some(modified)) = (
                content["id"].as_str(),
                entry["lastModified"].as_str().and_then(parse_server_time),
            ) else {
                continue;
            };
            if modified < since {
                continue;
            }
            hits.push(MentionHit {
                page_id: page_id.to_owned(),
                title: content["title"]
                    .as_str()
                    .or_else(|| entry["title"].as_str())
                    .unwrap_or_default()
                    .to_owned(),
                web_path: content["_links"]["webui"]
                    .as_str()
                    .or_else(|| entry["url"].as_str())
                    .unwrap_or_default()
                    .to_owned(),
                modified_utc: format_utc(modified),
            });
        }
        Ok(hits)
    }
}

fn escape_cql(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}
