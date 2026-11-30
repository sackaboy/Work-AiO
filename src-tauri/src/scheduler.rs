use std::{
    sync::{Arc, Condvar, Mutex},
    thread::JoinHandle,
    time::{Duration, Instant},
};

#[derive(Default)]
struct State {
    stop: bool,
    trigger: bool,
}

struct Shared {
    state: Mutex<State>,
    wake: Condvar,
}

/// Runs a job now and then every `interval()`, on exactly one background thread.
/// The interval is read again after every run, so changing it (and calling
/// `trigger`) never creates a second loop.
pub struct Scheduler {
    shared: Arc<Shared>,
    handle: Mutex<Option<JoinHandle<()>>>,
}

impl Scheduler {
    pub fn spawn(
        interval: impl Fn() -> Duration + Send + 'static,
        mut job: impl FnMut() + Send + 'static,
    ) -> Self {
        let shared = Arc::new(Shared {
            state: Mutex::new(State::default()),
            wake: Condvar::new(),
        });
        let worker = shared.clone();
        let handle = std::thread::spawn(move || {
            loop {
                if worker.state.lock().map_or(true, |state| state.stop) {
                    return;
                }
                job();

                let deadline = Instant::now() + interval();
                let Ok(mut state) = worker.state.lock() else {
                    return;
                };
                loop {
                    if state.stop {
                        return;
                    }
                    if state.trigger {
                        state.trigger = false;
                        break;
                    }
                    let remaining = deadline.saturating_duration_since(Instant::now());
                    if remaining.is_zero() {
                        break;
                    }
                    state = match worker.wake.wait_timeout(state, remaining) {
                        Ok((state, _)) => state,
                        Err(_) => return,
                    };
                }
            }
        });
        Self {
            shared,
            handle: Mutex::new(Some(handle)),
        }
    }

    /// Runs the job as soon as the loop is idle (or right after the current run).
    pub fn trigger(&self) {
        if let Ok(mut state) = self.shared.state.lock() {
            state.trigger = true;
            self.shared.wake.notify_all();
        }
    }

    /// Asks the loop to stop without waiting for an in-flight run.
    pub fn request_stop(&self) {
        if let Ok(mut state) = self.shared.state.lock() {
            state.stop = true;
            self.shared.wake.notify_all();
        }
    }

    /// Stops the loop and waits for the current run to finish.
    pub fn shutdown(&self) {
        self.request_stop();
        if let Some(handle) = self.handle.lock().ok().and_then(|mut handle| handle.take()) {
            let _ = handle.join();
        }
    }

    pub fn stop(self) {
        self.shutdown();
    }
}

impl Drop for Scheduler {
    fn drop(&mut self) {
        self.shutdown();
    }
}
