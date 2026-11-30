use crate::{mcp::client::ServerCapabilities, models::SyncHealth};
pub struct JiraAdapter {
    capabilities: ServerCapabilities,
}
impl JiraAdapter {
    pub fn from_capabilities(capabilities: ServerCapabilities) -> Self {
        Self { capabilities }
    }
    pub fn health(&self) -> SyncHealth {
        if self
            .capabilities
            .readable_tools
            .iter()
            .any(|t| t.contains("issue"))
        {
            SyncHealth::Available
        } else {
            SyncHealth::Degraded
        }
    }
}
