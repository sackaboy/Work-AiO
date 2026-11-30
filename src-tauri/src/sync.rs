use crate::{
    adapters::FetchResult,
    models::{DomainEvent, SyncHealth},
    repository::Repository,
};
use std::{collections::HashSet, sync::Arc};
#[derive(Clone, Debug, PartialEq)]
pub struct SyncRun {
    pub events: Vec<DomainEvent>,
    pub health: SyncHealth,
}
pub struct SyncService {
    repository: Arc<Repository>,
}
impl SyncService {
    pub fn new(repository: Arc<Repository>) -> Self {
        Self { repository }
    }
    pub fn run_once(&self, results: Vec<FetchResult>) -> Result<SyncRun, String> {
        let health = if results.iter().any(|r| r.health == SyncHealth::Failed) {
            SyncHealth::Failed
        } else if results.iter().any(|r| r.health == SyncHealth::Degraded) {
            SyncHealth::Degraded
        } else {
            SyncHealth::Available
        };
        let all = results
            .into_iter()
            .flat_map(|r| r.events)
            .collect::<Vec<_>>();
        let old = self.repository.read_snapshot()?;
        let initial = !self.repository.is_sync_initialized()?;
        let new_events = if initial {
            vec![]
        } else {
            all.iter()
                .filter(|e| !old.contains(&e.fingerprint()))
                .cloned()
                .collect()
        };
        let mut snapshots: HashSet<String> = old;
        snapshots.extend(all.iter().map(DomainEvent::fingerprint));
        self.repository.write_snapshot(snapshots)?;
        self.repository.mark_sync_initialized()?;
        Ok(SyncRun {
            events: new_events,
            health,
        })
    }
}
