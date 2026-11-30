use crate::{mcp::client::ServerCapabilities, models::SyncHealth};
pub struct ConfluenceAdapter {
    capabilities: ServerCapabilities,
}
impl ConfluenceAdapter {
    pub fn from_capabilities(capabilities: ServerCapabilities) -> Self {
        Self { capabilities }
    }
    pub fn health(&self) -> SyncHealth {
        if self
            .capabilities
            .readable_tools
            .iter()
            .any(|t| t.contains("mention"))
        {
            SyncHealth::Available
        } else {
            SyncHealth::Degraded
        }
    }
}
