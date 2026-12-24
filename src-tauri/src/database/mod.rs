//! Databases of the DB panel: drivers that the user downloads, groups with one
//! connection for each environment, and what is read through them.

pub mod bridge;
pub mod changes;
pub mod details;
pub mod drivers;
pub mod engine;
pub mod redis;
pub mod store;

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Instant,
};

use serde_json::Value;

use self::{
    bridge::{Address, Bridge, find_java},
    engine::Engine,
    store::ConnectionInput,
};
use crate::repository::Repository;

/// The session of the tree on the right; tabs have their own.
pub const TREE: &str = "tree";

/// Locked while it is opened, which takes some time. Others are not held up.
type Slot = Arc<Mutex<Option<Arc<Bridge>>>>;

#[derive(Default)]
struct Starting {
    /// How many requests wait.
    requests: usize,
    /// How often the session was stopped meanwhile.
    stops: usize,
}

pub struct Databases {
    folder: PathBuf,
    /// By connection.
    open: Mutex<HashMap<i64, Slot>>,
    /// Sessions that wait for their connection to be opened.
    starting: Mutex<HashMap<(i64, String), Starting>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Databases {
    /// `folder` is where the app keeps its data.
    pub fn new(folder: PathBuf) -> Self {
        Self {
            folder,
            open: Mutex::default(),
            starting: Mutex::default(),
        }
    }

    pub fn driver_folder(&self) -> PathBuf {
        self.folder.join("drivers")
    }

    /// The program for a connection, started when it is not running.
    pub fn connect(&self, repository: &Repository, id: i64) -> Result<Arc<Bridge>, String> {
        let slot = lock(&self.open).entry(id).or_default().clone();
        let mut slot = lock(&slot);
        if let Some(bridge) = slot.as_ref().filter(|bridge| bridge.is_running()) {
            return Ok(bridge.clone());
        }
        let connection = repository.database_connection(id)?;
        let engine = repository.database_engine(connection.group_id)?;
        let bridge = Arc::new(self.start(engine, &connection)?);
        *slot = Some(bridge.clone());
        Ok(bridge)
    }

    /// The same for a statement of a session, which fails when that is stopped or
    /// closed before the program could know of it.
    pub fn connect_for(
        &self,
        repository: &Repository,
        id: i64,
        session: &str,
    ) -> Result<Arc<Bridge>, String> {
        let key = (id, session.to_owned());
        let before = {
            let mut starting = lock(&self.starting);
            let session = starting.entry(key.clone()).or_default();
            session.requests += 1;
            session.stops
        };
        let bridge = self.connect(repository, id);
        let mut starting = lock(&self.starting);
        let session = starting.entry(key.clone()).or_default();
        session.requests -= 1;
        let is_stopped = session.stops != before;
        if session.requests == 0 {
            starting.remove(&key);
        }
        if is_stopped {
            return Err("Stopped before it ran.".to_owned());
        }
        bridge
    }

    /// Ends everything that runs on these connections, such as after a change of the password.
    pub fn disconnect(&self, ids: &[i64]) {
        for id in ids {
            let slot = lock(&self.open).remove(id);
            if let Some(bridge) = slot.and_then(|slot| lock(&slot).take()) {
                bridge.stop();
            }
        }
    }

    /// Stops what runs in a session, and with `close` ends the session too. A
    /// connection that is not open has none.
    pub fn stop_session(&self, id: i64, session: &str, close: bool) -> Result<(), String> {
        let asked = Instant::now();
        if let Some(session) = lock(&self.starting).get_mut(&(id, session.to_owned())) {
            session.stops += 1;
        }
        let slot = lock(&self.open).get(&id).cloned();
        let Some(bridge) = slot.and_then(|slot| lock(&slot).clone()) else {
            return Ok(());
        };
        // It has only started meanwhile, so what it runs was asked for after this.
        if !close && bridge.ready > asked {
            return Ok(());
        }
        let command = if close { "close" } else { "cancel" };
        bridge.call(session, command, &[]).map(drop)
    }

    /// Connects once with what the user typed and tells what is there.
    pub fn test(
        &self,
        repository: &Repository,
        mut input: ConnectionInput,
    ) -> Result<Value, String> {
        if let (None, Some(id)) = (&input.password, input.id) {
            input.password = repository.database_connection(id)?.password;
        }
        let engine = repository.database_engine(input.group_id)?;
        self.start(engine, &input)?.call(TREE, "product", &[])
    }

    fn start(&self, engine: Engine, connection: &ConnectionInput) -> Result<Bridge, String> {
        let url = engine.url(&connection.host, connection.port, &connection.database)?;
        let mut properties = engine.properties(&connection.parameters)?;
        properties.push(("user".to_owned(), connection.username.trim().to_owned()));
        if let Some(password) = &connection.password {
            properties.push(("password".to_owned(), password.clone()));
        }
        let driver = drivers::installed(&self.driver_folder(), engine)?;
        let address = Address {
            family: engine.family(),
            url,
            uses_catalogs: engine.uses_catalogs(),
            read_only: connection.read_only || !engine.can_write(),
            properties,
        };
        Bridge::start(
            &find_java()?,
            &self.folder.join("bridge"),
            &driver,
            &address,
        )
    }
}
