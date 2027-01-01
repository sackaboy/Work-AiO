//! A program of a plugin that keeps running, for answers that have to come at once, such as while
//! the user types. All projects share one for each plugin. It is started by the first question
//! and stopped when there were none for a while, so what it knows does not stay in memory.
//!
//! A question is a line of JSON with an `id`, and so is its answer: `{"id": 1, "result": …}` or
//! `{"id": 1, "error": "…"}`.

use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::{Child, Stdio},
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        mpsc::{RecvTimeoutError, Sender, channel},
    },
    time::{Duration, Instant},
};

use serde_json::Value;

use super::run::{prepared, stop};
use crate::git_branches::Reader;

const IDLE: Duration = Duration::from_secs(2 * 60);
const PATIENCE: Duration = Duration::from_secs(120);
/// Of one answer, which can hold the code of a class.
const MAX_ANSWER: u64 = 16 * 1024 * 1024;
/// Of what it printed last: that tells why it ended, and not what it said when it began.
const MAX_REASON: usize = 1000;

type Answer = Result<Value, String>;

/// Who waits for which answer.
struct Waiting {
    last: u64,
    answers: HashMap<u64, Sender<Answer>>,
    used: Instant,
    /// Why it ended, once it has.
    ended: Option<String>,
}

struct Running {
    process: u32,
    /// Written aside: a program that does not read any more would hold up whoever asks.
    questions: Sender<String>,
    patience: Duration,
    waiting: Mutex<Waiting>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub struct Services {
    running: Mutex<HashMap<String, Arc<Running>>>,
    idle: Duration,
    patience: Duration,
}

impl Default for Services {
    fn default() -> Self {
        Self::with_limits(IDLE, PATIENCE)
    }
}

/// How a question went that got no answer.
enum Lost {
    /// The program had ended before it could read the question.
    Ended(String),
    Failed(String),
}

impl Services {
    /// How long a program stays that nobody asks, and how long an answer can take.
    pub fn with_limits(idle: Duration, patience: Duration) -> Self {
        Self {
            running: Mutex::default(),
            idle,
            patience,
        }
    }

    /// Asks the program of a plugin, and starts it when it does not run. `is_on` tells whether the
    /// plugin still is: that can have changed before there was a program to stop.
    pub fn ask(
        &self,
        plugin: &str,
        arguments: &[String],
        directory: &Path,
        question: Value,
        is_on: impl Fn() -> bool,
    ) -> Answer {
        let mut reason = String::new();
        // It can have ended just now, because nobody had asked for a while.
        for _ in 0..2 {
            let running = self.running(plugin, arguments, directory)?;
            if !is_on() {
                self.stop(Some(plugin));
                return Err(format!("{plugin} was turned off"));
            }
            match running.ask(question.clone()) {
                Ok(answer) => return Ok(answer),
                Err(Lost::Failed(error)) => return Err(error),
                Err(Lost::Ended(error)) => {
                    reason = error;
                    let mut all = lock(&self.running);
                    if all
                        .get(plugin)
                        .is_some_and(|now| Arc::ptr_eq(now, &running))
                    {
                        all.remove(plugin);
                    }
                }
            }
        }
        Err(reason)
    }

    fn running(
        &self,
        plugin: &str,
        arguments: &[String],
        directory: &Path,
    ) -> Result<Arc<Running>, String> {
        let mut all = lock(&self.running);
        if let Some(running) = all.get(plugin) {
            return Ok(running.clone());
        }
        let running = Running::start(arguments, directory, self.idle, self.patience)?;
        all.insert(plugin.to_owned(), running.clone());
        Ok(running)
    }

    /// Stops the program of one plugin, or of all of them.
    pub fn stop(&self, plugin: Option<&str>) {
        lock(&self.running).retain(|owner, running| {
            let stays = plugin.is_some_and(|plugin| plugin != owner);
            if !stays {
                running.stop();
            }
            stays
        });
    }

    /// Whether the program of a plugin runs now.
    pub fn is_running(&self, plugin: &str) -> bool {
        lock(&self.running)
            .get(plugin)
            .is_some_and(|running| lock(&running.waiting).ended.is_none())
    }
}

impl Running {
    fn start(
        arguments: &[String],
        directory: &Path,
        idle: Duration,
        patience: Duration,
    ) -> Result<Arc<Self>, String> {
        let mut child = prepared(arguments, directory)?
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| format!("{} could not be started: {error}", arguments[0]))?;
        let mut stdin = child.stdin.take().ok_or("it cannot be asked")?;
        let (questions, asked) = channel::<String>();
        std::thread::spawn(move || {
            for question in asked {
                // Then it has ended, or will be stopped for not answering.
                if writeln!(stdin, "{question}")
                    .and_then(|()| stdin.flush())
                    .is_err()
                {
                    return;
                }
            }
        });
        let running = Arc::new(Self {
            process: child.id(),
            questions,
            patience,
            waiting: Mutex::new(Waiting {
                last: 0,
                answers: HashMap::new(),
                used: Instant::now(),
                ended: None,
            }),
        });
        let reading = running.clone();
        std::thread::spawn(move || reading.read(child));
        let watched = running.clone();
        std::thread::spawn(move || watched.stop_when_idle(idle));
        Ok(running)
    }

    fn stop(&self) {
        // Its number can belong to another program once it has ended.
        if lock(&self.waiting).ended.is_none() {
            stop(self.process);
        }
    }

    fn ask(&self, mut question: Value) -> Result<Value, Lost> {
        let (sender, answer) = channel();
        let id = {
            let mut waiting = lock(&self.waiting);
            if let Some(reason) = &waiting.ended {
                return Err(Lost::Ended(reason.clone()));
            }
            waiting.last += 1;
            waiting.used = Instant::now();
            let id = waiting.last;
            waiting.answers.insert(id, sender);
            id
        };
        question["id"] = id.into();
        // When nobody writes it any more, there is no answer in time either.
        let _ = self.questions.send(question.to_string());
        let answer = answer.recv_timeout(self.patience);
        if matches!(answer, Err(RecvTimeoutError::Timeout)) {
            // It hangs. The next question starts a new one.
            self.stop();
        }
        let mut waiting = lock(&self.waiting);
        waiting.answers.remove(&id);
        waiting.used = Instant::now();
        match answer {
            Ok(answer) => answer.map_err(Lost::Failed),
            Err(RecvTimeoutError::Timeout) => {
                Err(Lost::Failed("there was no answer in time".to_owned()))
            }
            Err(RecvTimeoutError::Disconnected) => Err(Lost::Ended(
                waiting
                    .ended
                    .clone()
                    .unwrap_or_else(|| "it ended".to_owned()),
            )),
        }
    }

    /// Hands out the answers until the program ends.
    fn read(&self, mut child: Child) {
        let errors = child
            .stderr
            .take()
            .map(|pipe| Reader::last(pipe, MAX_REASON));
        if let Some(output) = child.stdout.take() {
            let mut output = BufReader::new(output);
            let mut line = Vec::new();
            loop {
                line.clear();
                let read = (&mut output).take(MAX_ANSWER).read_until(b'\n', &mut line);
                // What does not end with a line end is cut off, or too long.
                if !matches!(read, Ok(1..)) || line.last() != Some(&b'\n') {
                    break;
                }
                self.hand_out(&line);
            }
        }
        stop(self.process);
        let _ = child.wait();
        let said = errors.map(Reader::finish).unwrap_or_default();
        let said = String::from_utf8_lossy(&said);
        let mut waiting = lock(&self.waiting);
        waiting.ended = Some(match said.trim() {
            "" => "the program of this plugin ended".to_owned(),
            said => said.to_owned(),
        });
        // Whoever still waits is told by this.
        waiting.answers.clear();
    }

    fn hand_out(&self, line: &[u8]) {
        let Ok(mut answer) = serde_json::from_slice::<Value>(line) else {
            return;
        };
        let Some(id) = answer["id"].as_u64() else {
            return;
        };
        let result = match answer["error"].as_str() {
            Some(error) => Err(error.to_owned()),
            None => Ok(answer["result"].take()),
        };
        if let Some(sender) = lock(&self.waiting).answers.remove(&id) {
            let _ = sender.send(result);
        }
    }

    /// Wakes up about once in `idle`, and not to look all the time.
    fn stop_when_idle(&self, idle: Duration) {
        loop {
            let left = {
                let waiting = lock(&self.waiting);
                if waiting.ended.is_some() {
                    return;
                }
                if waiting.answers.is_empty() {
                    idle.saturating_sub(waiting.used.elapsed())
                } else {
                    idle
                }
            };
            if left.is_zero() {
                return self.stop();
            }
            std::thread::sleep(left);
        }
    }
}
