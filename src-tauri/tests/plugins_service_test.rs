//! Programs of plugins that keep running, and the breakpoints that plugins read.

use std::{
    fs,
    path::PathBuf,
    time::{Duration, Instant},
};

use serde_json::{Value, json};
use work_noti::plugins::{Plugins, manifest::Manifest, service::Services};

/// Answers with its own process number and what it was asked. `end` ends it, `wait` is not answered.
const PROGRAM: &str = r#"
while IFS= read -r line; do
  id="$(printf '%s' "$line" | sed 's/.*"id":\([0-9]*\).*/\1/')"
  case "$line" in
    *'"do":"end"'*) echo "it is broken" >&2; exit 3 ;;
    *'"do":"chatty"'*) for i in $(seq 300); do echo "INFO line $i is not why" >&2; done; echo "the real reason" >&2; exit 3 ;;
    *'"do":"fail"'*) echo "{\"id\":$id,\"error\":\"not like this\"}" ;;
    *'"do":"slow"'*) (sleep 0.3; echo "{\"id\":$id,\"result\":\"slow\"}") & ;;
    *) echo "noise"; echo "{\"id\":$id,\"result\":$$}" ;;
  esac
done
"#;

fn arguments() -> Vec<String> {
    ["/bin/bash", "-c", PROGRAM].map(str::to_owned).to_vec()
}

fn ask(services: &Services, what: &str) -> Result<Value, String> {
    let folder = std::env::temp_dir();
    services.ask("a", &arguments(), &folder, json!({ "do": what }), || true)
}

fn until(done: impl Fn() -> bool) -> bool {
    let started = Instant::now();
    while started.elapsed() < Duration::from_secs(5) {
        if done() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    false
}

#[test]
fn one_program_answers_all_questions() {
    let services = Services::default();
    let first = ask(&services, "number").unwrap();
    assert_eq!(ask(&services, "number"), Ok(first));
    assert_eq!(ask(&services, "fail"), Err("not like this".to_owned()));

    // A slow answer does not hold up another one, nor is it mixed up with it.
    std::thread::scope(|scope| {
        let slow = scope.spawn(|| ask(&services, "slow"));
        std::thread::sleep(Duration::from_millis(50));
        assert!(ask(&services, "number").unwrap().is_u64());
        assert!(!slow.is_finished());
        assert_eq!(slow.join().unwrap(), Ok(json!("slow")));
    });
}

#[test]
fn a_program_that_ends_says_why_and_is_started_again() {
    let services = Services::default();
    let first = ask(&services, "number").unwrap();
    assert_eq!(ask(&services, "end"), Err("it is broken".to_owned()));
    let next = ask(&services, "number").unwrap();
    assert_ne!(first, next);
}

#[test]
fn the_last_words_of_a_program_are_shown() {
    let said = ask(&Services::default(), "chatty").unwrap_err();
    assert!(said.ends_with("the real reason"), "{said}");
    assert!(!said.contains("line 1 is"), "{said}");
}

#[test]
fn a_program_that_hangs_is_stopped() {
    let services = Services::with_limits(Duration::from_secs(60), Duration::from_millis(300));
    let deaf = ["/bin/sleep", "60"].map(str::to_owned);
    // More than there is room for between two programs.
    let question = json!({ "text": "x".repeat(1024 * 1024) });
    let started = Instant::now();
    for _ in 0..2 {
        let folder = std::env::temp_dir();
        let answer = services.ask("a", &deaf, &folder, question.clone(), || true);
        assert!(answer.unwrap_err().contains("no answer in time"));
        assert!(until(|| !services.is_running("a")));
    }
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[test]
fn it_ends_when_nobody_asks_and_when_the_plugin_is_turned_off() {
    let services = Services::with_limits(Duration::from_millis(150), Duration::from_secs(5));
    let first = ask(&services, "number").unwrap();
    assert!(services.is_running("a"));
    assert!(until(|| !services.is_running("a")));
    assert_ne!(ask(&services, "number").unwrap(), first);

    let services = Services::default();
    ask(&services, "number").unwrap();
    services.stop(Some("b"));
    assert!(services.is_running("a"));
    services.stop(Some("a"));
    assert!(!services.is_running("a"));

    let folder = std::env::temp_dir();
    let off = services.ask("a", &arguments(), &folder, json!({}), || false);
    assert!(off.unwrap_err().contains("turned off"));
    assert!(!services.is_running("a"));
}

#[test]
fn a_program_that_cannot_be_started_is_an_error() {
    let services = Services::default();
    let missing = ["/not/there".to_owned()];
    let answer = services.ask("a", &missing, &std::env::temp_dir(), json!({}), || true);
    assert!(answer.unwrap_err().contains("could not be started"));
}

struct Folder(PathBuf);

impl Folder {
    fn new(name: &str) -> Self {
        let path =
            std::env::temp_dir().join(format!("carson-service-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn manifest(&self, more: &Value) -> Result<Manifest, String> {
        let mut manifest = json!({ "api": 1, "name": "Tools" });
        for (name, value) in more.as_object().unwrap() {
            manifest[name] = value.clone();
        }
        fs::write(self.0.join("plugin.json"), manifest.to_string()).unwrap();
        Manifest::read(&self.0)
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn a_service_is_checked_and_shown_like_other_programs() {
    let folder = Folder::new("manifest");
    let service = |run: &[&str], files: &[&str], gives: &[&str]| json!({ "service": { "title": "Code", "run": run, "files": files, "gives": gives } });
    let good = service(
        &["${plugin}/serve"],
        &["*.java"],
        &["problems", "completions", "source"],
    );
    let manifest = folder.manifest(&good).unwrap();
    assert_eq!(
        manifest.programs(),
        [("Code", &["${plugin}/serve".to_owned()][..])]
    );

    for (bad, reason) in [
        (
            service(&[], &["*.java"], &["problems"]),
            "without a program",
        ),
        (
            service(&["a", "${project}"], &["*.java"], &["problems"]),
            "only use ${plugin}",
        ),
        (service(&["a"], &[], &["problems"]), "name its files"),
        (service(&["a"], &["*.java"], &[]), "name its files"),
        (
            service(&["a"], &["a/b"], &["problems"]),
            "must be a file name",
        ),
        (service(&["a"], &["*.java"], &["money"]), "unknown variant"),
        (
            json!({ "breakpoints": ["a/*.java"] }),
            "must be a file name",
        ),
        (
            json!({ "checks": [{ "id": "a", "title": "A", "run": ["a", "${breakpoints}"], "files": ["*.a"],
                "pattern": "(?<line>1)(?<message>2)" }] }),
            "cannot use ${breakpoints}",
        ),
    ] {
        let error = folder.manifest(&bad).unwrap_err();
        assert!(error.contains(reason), "{error}");
    }
    let run = json!(["a", "${breakpoints}"]);
    let debug = json!({ "breakpoints": ["*.java"], "commands": [{ "id": "a", "title": "A", "kind": "debug", "run": run }] });
    assert!(folder.manifest(&debug).is_ok());
}

#[test]
fn breakpoints_are_kept_for_each_project_and_follow_their_files() {
    let folder = Folder::new("breakpoints");
    let breakpoints = Plugins::new(&folder.0).breakpoints;
    let (one, two) = (folder.0.join("one"), folder.0.join("two"));
    let (shop, other) = (one.join("src/Cửa hàng.java"), one.join("src/Other.java"));
    let file = breakpoints.file_of(&one);
    assert!(!file.exists());
    assert_ne!(file, breakpoints.file_of(&two));

    breakpoints.set(&one, &shop, &[12, 3, 12]).unwrap();
    breakpoints.set(&one, &other, &[1]).unwrap();
    assert_eq!(breakpoints.lines(&one, &shop), [3, 12]);
    assert!(breakpoints.lines(&two, &shop).is_empty());
    let text = fs::read_to_string(&file).unwrap();
    assert!(
        text.contains(&format!("12\t{}\n", shop.display())),
        "{text}"
    );

    breakpoints.set(&one, &shop, &[4]).unwrap();
    assert_eq!(breakpoints.lines(&one, &shop), [4]);
    assert_eq!(breakpoints.lines(&one, &other), [1]);

    // A folder takes along what is in it, but not one whose name only begins the same.
    let beside = one.join("src2/A.java");
    breakpoints.set(&one, &beside, &[7]).unwrap();
    breakpoints
        .moved(&one, &one.join("src"), Some(&one.join("code")))
        .unwrap();
    assert_eq!(breakpoints.lines(&one, &one.join("code/Other.java")), [1]);
    assert_eq!(breakpoints.lines(&one, &beside), [7]);
    breakpoints
        .moved(&one, &one.join("code/Other.java"), Some(&other))
        .unwrap();
    assert_eq!(breakpoints.lines(&one, &other), [1]);
    breakpoints.moved(&one, &one.join("src"), None).unwrap();
    assert!(breakpoints.lines(&one, &other).is_empty());
    assert!(file.exists());
    breakpoints.moved(&one, &one.join("code"), None).unwrap();
    breakpoints.set(&one, &beside, &[]).unwrap();
    assert!(!file.exists());
    breakpoints.set(&one, &beside, &[]).unwrap();
}
