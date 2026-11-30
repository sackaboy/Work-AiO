use std::{
    collections::HashSet,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, AtomicUsize, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use work_noti::scheduler::Scheduler;

fn wait_until(deadline: Duration, condition: impl Fn() -> bool) -> bool {
    let started = Instant::now();
    while started.elapsed() < deadline {
        if condition() {
            return true;
        }
        thread::sleep(Duration::from_millis(5));
    }
    condition()
}

#[test]
fn runs_immediately_then_repeats_on_a_single_thread() {
    let runs = Arc::new(AtomicUsize::new(0));
    let threads = Arc::new(Mutex::new(HashSet::new()));
    let scheduler = {
        let (runs, threads) = (runs.clone(), threads.clone());
        Scheduler::spawn(
            || Duration::from_millis(20),
            move || {
                runs.fetch_add(1, Ordering::SeqCst);
                threads.lock().unwrap().insert(thread::current().id());
            },
        )
    };

    assert!(wait_until(Duration::from_secs(3), || runs
        .load(Ordering::SeqCst)
        >= 4));
    scheduler.stop();

    assert_eq!(
        threads.lock().unwrap().len(),
        1,
        "exactly one loop may exist"
    );
}

#[test]
fn trigger_runs_now_and_picks_up_a_changed_interval_without_a_second_loop() {
    let runs = Arc::new(AtomicUsize::new(0));
    let interval_ms = Arc::new(AtomicU64::new(3_600_000));
    let threads = Arc::new(Mutex::new(HashSet::new()));
    let scheduler = {
        let (runs, threads, interval_ms) = (runs.clone(), threads.clone(), interval_ms.clone());
        Scheduler::spawn(
            move || Duration::from_millis(interval_ms.load(Ordering::SeqCst)),
            move || {
                runs.fetch_add(1, Ordering::SeqCst);
                threads.lock().unwrap().insert(thread::current().id());
            },
        )
    };
    assert!(wait_until(Duration::from_secs(3), || runs
        .load(Ordering::SeqCst)
        == 1));
    thread::sleep(Duration::from_millis(100));
    assert_eq!(
        runs.load(Ordering::SeqCst),
        1,
        "a one hour interval must not tick"
    );

    scheduler.trigger();
    assert!(wait_until(Duration::from_secs(3), || runs
        .load(Ordering::SeqCst)
        == 2));

    interval_ms.store(20, Ordering::SeqCst);
    scheduler.trigger();
    assert!(wait_until(Duration::from_secs(3), || runs
        .load(Ordering::SeqCst)
        >= 5));
    scheduler.stop();

    assert_eq!(threads.lock().unwrap().len(), 1);
}

#[test]
fn stop_returns_promptly_even_with_a_long_interval_and_halts_the_job() {
    let runs = Arc::new(AtomicUsize::new(0));
    let scheduler = {
        let runs = runs.clone();
        Scheduler::spawn(
            || Duration::from_secs(3600),
            move || {
                runs.fetch_add(1, Ordering::SeqCst);
            },
        )
    };
    assert!(wait_until(Duration::from_secs(3), || runs
        .load(Ordering::SeqCst)
        == 1));

    let started = Instant::now();
    scheduler.stop();

    assert!(started.elapsed() < Duration::from_secs(2));
    thread::sleep(Duration::from_millis(50));
    assert_eq!(runs.load(Ordering::SeqCst), 1);
}
