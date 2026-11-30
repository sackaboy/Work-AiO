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
