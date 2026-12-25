use std::{fs, os::unix::fs::PermissionsExt, path::PathBuf, process::Command};

use work_noti::{
    git_branches::{Branches, GitAction, read_branches, run_action},
    git_host::{Account, Remote, parse_github, parse_gitlab},
};

/// A server and two clones of it, all in a folder of this test.
struct World(PathBuf);

impl World {
    fn new(name: &str) -> Self {
        let path =
            std::env::temp_dir().join(format!("carson-branches-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        let world = Self(path);
        world.git("", &["init", "-q", "--bare", "-b", "main", "server"]);
        world.git("", &["clone", "-q", "server", "mine"]);
        world.commit("mine", "a.txt", "base\n");
        world.git("mine", &["push", "-q", "-u", "origin", "main"]);
        world.git("", &["clone", "-q", "server", "other"]);
        world.identify("other");
        world
    }

    fn identify(&self, clone: &str) {
        for (key, value) in [
            ("user.name", "t"),
            ("user.email", "t@example.test"),
            ("commit.gpgsign", "false"),
        ] {
            self.git(clone, &["config", key, value]);
        }
    }

    fn git(&self, folder: &str, arguments: &[&str]) -> String {
        let output = Command::new("git")
            .args(arguments)
            .current_dir(self.0.join(folder))
            .output()
            .unwrap();
        assert!(output.status.success(), "{arguments:?}: {output:?}");
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    }

    fn commit(&self, clone: &str, file: &str, text: &str) {
        self.identify(clone);
        fs::write(self.0.join(clone).join(file), text).unwrap();
        self.git(clone, &["add", "-A"]);
        self.git(clone, &["commit", "-q", "-m", file]);
    }

    fn read(&self) -> Branches {
        read_branches(&self.0.join("mine")).unwrap()
    }

    fn run(&self, action: GitAction) -> Result<(), String> {
        run_action(&self.0.join("mine"), &action, Account::Automatic)
    }

    fn names(&self) -> Vec<(String, Option<String>)> {
        let mut names: Vec<_> = self
            .read()
            .branches
            .into_iter()
            .map(|branch| (branch.name, branch.remote))
            .collect();
        names.sort();
        names
    }
}

impl Drop for World {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn switch(name: &str) -> GitAction {
    GitAction::Switch {
        name: name.to_owned(),
        remote: None,
    }
}

fn create(name: &str) -> GitAction {
    GitAction::Create {
        name: name.to_owned(),
    }
}

fn merge(name: &str) -> GitAction {
    GitAction::Merge {
        name: name.to_owned(),
        remote: None,
    }
}

#[test]
fn creates_publishes_and_switches_branches() {
    let world = World::new("basic");
    world.run(create("tính-năng/mới")).unwrap();
    let state = world.read();
    assert_eq!(state.current.as_deref(), Some("tính-năng/mới"));
    assert_eq!(state.default.as_deref(), Some("main"));
    assert!(state.has_remote && !state.published);

    world.commit("mine", "b.txt", "b");
    world.run(GitAction::Push).unwrap();
    let state = world.read();
    assert!(state.published && state.ahead == 0);
    world.git("server", &["rev-parse", "refs/heads/tính-năng/mới"]);

    world.commit("mine", "c.txt", "c");
    assert_eq!(world.read().ahead, 1);
    world.run(GitAction::Push).unwrap();
    assert_eq!(world.read().ahead, 0);

    world.run(switch("main")).unwrap();
    assert_eq!(world.read().current.as_deref(), Some("main"));
}

#[test]
fn gets_branches_and_commits_from_the_server() {
    let world = World::new("remote");
    world.git("other", &["switch", "-q", "-c", "theirs"]);
    world.commit("other", "t.txt", "t");
    world.git("other", &["push", "-q", "-u", "origin", "theirs"]);
    world.git("other", &["switch", "-q", "main"]);
    world.commit("other", "m.txt", "m");
    world.git("other", &["push", "-q"]);

    world.run(GitAction::Fetch).unwrap();
    assert_eq!(
        world.names(),
        [
            ("main".to_owned(), None),
            ("theirs".to_owned(), Some("origin".to_owned()))
        ]
    );
    assert_eq!(world.read().behind, 1);

    // Both sides have a new commit: pulling merges, without a question from git.
    world.commit("mine", "mine.txt", "x");
    world.run(GitAction::Pull).unwrap();
    let state = world.read();
    assert_eq!((state.behind, state.ahead), (0, 2));

    world
        .run(GitAction::Switch {
            name: "theirs".to_owned(),
            remote: Some("origin".to_owned()),
        })
        .unwrap();
    let state = world.read();
    assert_eq!(state.current.as_deref(), Some("theirs"));
    assert!(state.published);
    assert_eq!(
        world
            .names()
            .iter()
            .filter(|(name, _)| name == "theirs")
            .count(),
        1
    );
}

#[test]
fn merges_and_can_abort_at_conflicts() {
    let world = World::new("merge");
    world.run(create("clean")).unwrap();
    world.commit("mine", "new.txt", "n");
    world.run(switch("main")).unwrap();
    world.run(create("clash")).unwrap();
    world.commit("mine", "a.txt", "clash\n");
    world.run(switch("main")).unwrap();
    world.commit("mine", "a.txt", "main\n");

    world.run(merge("clean")).unwrap();
    assert!(world.0.join("mine/new.txt").exists());

    let error = world.run(merge("clash")).unwrap_err();
    assert!(
        error.contains("a.txt") && error.contains("abort"),
        "{error}"
    );
    assert!(world.read().merging);
    world.run(GitAction::AbortMerge).unwrap();
    assert!(!world.read().merging);
    assert_eq!(
        fs::read_to_string(world.0.join("mine/a.txt")).unwrap(),
        "main\n"
    );
}

#[test]
fn never_loses_uncommitted_work_or_takes_a_name_for_an_option() {
    let world = World::new("safe");
    world.run(create("changed")).unwrap();
    world.commit("mine", "a.txt", "changed\n");
    fs::write(world.0.join("mine/a.txt"), "not committed").unwrap();

    assert_eq!(world.read().changed, 1);
    let error = world.run(switch("main")).unwrap_err();
    assert!(error.contains("a.txt"), "{error}");
    assert_eq!(
        fs::read_to_string(world.0.join("mine/a.txt")).unwrap(),
        "not committed"
    );

    for name in ["--force", "-", "@{-1}", "a b", ""] {
        assert!(world.run(switch(name)).is_err(), "switch {name:?}");
        assert!(world.run(create(name)).is_err(), "create {name:?}");
        assert!(world.run(merge(name)).is_err(), "merge {name:?}");
    }
    let foreign = GitAction::Merge {
        name: "main".to_owned(),
        remote: Some("--upload-pack=x".to_owned()),
    };
    assert!(world.run(foreign).is_err());
    assert_eq!(world.read().current.as_deref(), Some("changed"));
}

#[test]
fn checks_out_a_pull_request_of_the_same_repository() {
    let world = World::new("pull");
    world.git("other", &["switch", "-q", "-c", "fix"]);
    world.commit("other", "f.txt", "f");
    world.git("other", &["push", "-q", "-u", "origin", "fix"]);
    let pull = || GitAction::CheckoutPull {
        number: 7,
        branch: "fix".to_owned(),
        fork: false,
    };

    world.run(pull()).unwrap();
    assert!(world.0.join("mine/f.txt").exists());
    world.run(switch("main")).unwrap();
    world.commit("other", "later.txt", "l");
    world.git("other", &["push", "-q"]);
    world.run(pull()).unwrap();
    assert_eq!(world.read().current.as_deref(), Some("fix"));
    assert!(
        world.0.join("mine/later.txt").exists(),
        "still the old commit"
    );
}

#[test]
fn understands_addresses_of_servers() {
    let remote = |address: &str| Remote::parse(address).map(|remote| (remote.host, remote.path));
    let expected = Some(("git.example.test".to_owned(), "group/sub/app".to_owned()));
    for address in [
        "https://git.example.test/group/sub/app.git",
        "https://user:secret@git.example.test/group/sub/app",
        "ssh://git@git.example.test:2222/group/sub/app.git",
        "git@git.example.test:group/sub/app.git",
    ] {
        assert_eq!(remote(address), expected, "{address}");
    }
    for address in [
        "/srv/app.git",
        "../server",
        "file:///srv/a/b",
        "git@host'; x:a/b",
        "https://host/a$(x)/b",
    ] {
        assert_eq!(remote(address), None, "{address}");
    }

    let gitlab = Remote::parse("https://git.example.test/a/b").unwrap();
    let github = Remote::parse("git@github.com:a/b.git").unwrap();
    assert_eq!(gitlab.pull_reference(3), "refs/merge-requests/3/head");
    assert_eq!(
        github.new_pull_url("fix/a#1"),
        "https://github.com/a/b/compare/fix%2Fa%231?expand=1"
    );
    let setting =
        |account: Account, remote: &Remote| account.credential_setting(remote).unwrap_or_default();
    assert!(setting(Account::Automatic, &gitlab).contains("glab auth"));
    assert!(setting(Account::Automatic, &github).contains("https://api.github.com"));
    assert!(
        setting(Account::GithubDesktop, &gitlab).contains("GitHub - https://git.example.test/")
    );
    assert_eq!(setting(Account::Glab, &github), "");

    // A port belongs to the address of the web server, and the token to that server only.
    let port = Remote::parse("https://git.example.test:8443/a/b.git").unwrap();
    assert_eq!(port.host, "git.example.test:8443");
    assert!(
        port.new_pull_url("x")
            .starts_with("https://git.example.test:8443/a/b/-/")
    );
    let prefix = "credential.https://git.example.test:8443.helper=!glab";
    assert!(setting(Account::Automatic, &port).starts_with(prefix));
    let plain = Remote::parse("http://git.example.test/a/b.git").unwrap();
    assert!(
        setting(Account::Automatic, &plain)
            .starts_with("credential.http://git.example.test.helper=")
    );
}

#[test]
fn reads_pull_requests_of_both_servers() {
    let github = r#"[{"number":5,"title":"Sửa lỗi","draft":true,"html_url":"https://github.com/a/b/pull/5",
        "updated_at":"2026-12-23T03:00:00Z","user":{"login":"carson"},
        "head":{"ref":"fix","repo":{"full_name":"a/b"}},"base":{"repo":{"full_name":"a/b"}}},
        {"number":6,"title":"Gone fork","html_url":"u","updated_at":"t","user":null,
        "head":{"ref":"x","repo":null},"base":{"repo":{"full_name":"a/b"}}}]"#;
    let pulls = parse_github(github).unwrap();
    assert_eq!(
        (
            pulls[0].number,
            pulls[0].title.as_str(),
            pulls[0].branch.as_str()
        ),
        (5, "Sửa lỗi", "fix")
    );
    assert!(pulls[0].draft && !pulls[0].fork && pulls[1].fork);

    let gitlab = r#"[{"iid":9,"title":"MR","draft":false,"web_url":"w","updated_at":"t","source_branch":"s",
        "author":{"username":"alex"},"source_project_id":1,"target_project_id":2}]"#;
    let pulls = parse_gitlab(gitlab).unwrap();
    assert_eq!(
        (pulls[0].number, pulls[0].author.as_str(), pulls[0].fork),
        (9, "alex", true)
    );
    assert!(parse_gitlab(r#"{"message":"401"}"#).is_err());
}

/// Hooks see the user's git as usual, and what they leave running holds nothing up.
#[test]
fn runs_hooks_like_a_terminal_does() {
    use std::{os::unix::fs::PermissionsExt, time::Instant};

    let world = World::new("hooks");
    let hook = world.0.join("mine/.git/hooks/post-checkout");
    fs::create_dir_all(hook.parent().unwrap()).unwrap();
    let script =
        "#!/bin/sh\ngit ls-files -- '*.txt' > ../seen\nlocale charmap >> ../seen\nsleep 20 &\n";
    fs::write(&hook, script).unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    let started = Instant::now();

    world.run(create("hooked")).unwrap();

    assert!(
        started.elapsed().as_secs() < 10,
        "waited for the hook's child"
    );
    assert_eq!(
        fs::read_to_string(world.0.join("seen")).unwrap(),
        "a.txt\nUTF-8\n"
    );
}

fn commit_files(paths: Option<&[&str]>, summary: &str, description: &str) -> GitAction {
    GitAction::Commit {
        paths: paths.map(|paths| paths.iter().map(|path| (*path).to_owned()).collect()),
        summary: summary.to_owned(),
        description: description.to_owned(),
    }
}

#[test]
fn commits_only_the_chosen_files() {
    let world = World::new("commit");
    for file in ["gone.txt", "cũ.txt", "staged.txt", "left.txt"] {
        world.commit("mine", file, "1\n2\n3\n");
    }
    let mine = world.0.join("mine");
    fs::remove_file(mine.join("gone.txt")).unwrap();
    world.git("mine", &["mv", "cũ.txt", "tên mới.txt"]);
    fs::write(mine.join("staged.txt"), "staged by an agent").unwrap();
    world.git("mine", &["add", "staged.txt"]);
    fs::write(mine.join("left.txt"), "not chosen").unwrap();
    // As a pattern this name would also match the next one.
    fs::write(mine.join("[ab].md"), "x").unwrap();
    fs::write(mine.join("a.md"), "x").unwrap();

    let chosen = ["gone.txt", "tên mới.txt", "[ab].md", "never-changed.txt"];
    world
        .run(commit_files(
            Some(&chosen),
            "-m Sửa lỗi",
            "Dòng một\n\nDòng hai",
        ))
        .unwrap();

    let message = world.git("mine", &["log", "-1", "--format=%B"]);
    assert_eq!(message, "-m Sửa lỗi\n\nDòng một\n\nDòng hai");
    let list = [
        "-c",
        "core.quotePath=false",
        "show",
        "--format=",
        "--name-status",
        "-M",
    ];
    let mut committed: Vec<_> = world
        .git("mine", &list)
        .lines()
        .map(str::to_owned)
        .collect();
    committed.sort();
    assert_eq!(
        committed,
        ["A\t[ab].md", "D\tgone.txt", "R100\tcũ.txt\ttên mới.txt"]
    );
    let left = world.git("mine", &["status", "--porcelain"]);
    assert_eq!(left, "M left.txt\nM  staged.txt\n?? a.md");

    world.run(commit_files(None, "Rest", "")).unwrap();
    assert_eq!(world.read().changed, 0);
    assert!(
        world
            .run(commit_files(Some(&["a.md"]), "Nothing", ""))
            .is_err()
    );
    fs::write(mine.join("a.md"), "y").unwrap();
    assert!(world.run(commit_files(None, "  ", "")).is_err());
}

#[test]
fn commits_a_merge_once_the_conflicts_are_gone() {
    let world = World::new("commit-merge");
    world.run(create("clash")).unwrap();
    world.commit("mine", "a.txt", "clash\n");
    world.run(switch("main")).unwrap();
    world.commit("mine", "a.txt", "main\n");
    world.run(merge("clash")).unwrap_err();

    let error = world.run(commit_files(None, "Merge", "")).unwrap_err();
    assert!(error.contains("conflict markers: a.txt"), "{error}");
    assert!(world.read().merging);

    fs::write(world.0.join("mine/a.txt"), "both\n").unwrap();
    world
        .run(commit_files(Some(&["a.txt"]), "Merge", ""))
        .unwrap();
    let state = world.read();
    assert!(!state.merging && state.changed == 0);
    assert_eq!(
        world
            .git("mine", &["log", "-1", "--format=%P"])
            .split(' ')
            .count(),
        2
    );
}

#[test]
fn commits_first_and_reports_what_a_hook_says() {
    use std::os::unix::fs::PermissionsExt;

    let world = World::new("commit-hook");
    world.git("", &["init", "-q", "-b", "main", "mine2"]);
    world.identify("mine2");
    fs::write(world.0.join("mine2/first.txt"), "1").unwrap();
    run_action(
        &world.0.join("mine2"),
        &commit_files(Some(&["first.txt"]), "First", ""),
        Account::Automatic,
    )
    .unwrap();

    let hook = world.0.join("mine/.git/hooks/pre-commit");
    fs::create_dir_all(hook.parent().unwrap()).unwrap();
    // Patterns work in hooks, and the hook sees the chosen file only.
    let script =
        "#!/bin/sh\necho \"Kiểm tra: $(git diff --cached --name-only -- '*.txt')\" >&2\nexit 1\n";
    fs::write(&hook, script).unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    fs::write(world.0.join("mine/a.txt"), "x").unwrap();
    fs::write(world.0.join("mine/b.txt"), "x").unwrap();
    let error = world
        .run(commit_files(Some(&["a.txt"]), "Refused", ""))
        .unwrap_err();
    assert!(error.contains("Kiểm tra: a.txt"), "{error}");
    assert_eq!(world.read().changed, 2);
}

#[test]
fn a_merge_takes_nothing_that_is_not_part_of_it() {
    let world = World::new("merge-only");
    world.commit("mine", "own.txt", "own\n");
    world.run(create("clash")).unwrap();
    world.commit("mine", "a.txt", "clash\n");
    world.commit("mine", "new.txt", "new\n");
    world.run(switch("main")).unwrap();
    world.commit("mine", "a.txt", "main\n");
    let mine = world.0.join("mine");
    fs::write(mine.join("own.txt"), "not ready\n").unwrap();
    fs::write(mine.join("notes.txt"), "mine\n").unwrap();
    world.run(merge("clash")).unwrap_err();

    fs::write(mine.join("a.txt"), "both\n").unwrap();
    world.run(commit_files(None, "Merge", "")).unwrap();
    assert_eq!(
        world.git("mine", &["diff", "--name-only", "HEAD^1", "HEAD"]),
        "a.txt\nnew.txt"
    );
    assert_eq!(
        world.git("mine", &["status", "--porcelain"]),
        "M own.txt\n?? notes.txt"
    );
}

#[test]
fn a_merge_never_chooses_a_side_by_itself() {
    let world = World::new("merge-sides");
    let mine = world.0.join("mine");
    world.commit("mine", "logo.bin", "\0base");
    world.commit("mine", "old.txt", "old\n");
    world.run(create("clash")).unwrap();
    world.commit("mine", "logo.bin", "\0theirs");
    fs::remove_file(mine.join("old.txt")).unwrap();
    world.commit("mine", "c.txt", "c\n");
    world.run(switch("main")).unwrap();
    world.commit("mine", "logo.bin", "\0ours");
    world.commit("mine", "old.txt", "changed\n");
    world.run(merge("clash")).unwrap_err();

    let error = world.run(commit_files(None, "Merge", "")).unwrap_err();
    assert!(
        error.contains("logo.bin") && error.contains("old.txt"),
        "{error}"
    );
    assert!(world.read().merging);

    // A file that is gone was decided on, and so was one that is staged.
    fs::remove_file(mine.join("old.txt")).unwrap();
    let error = world.run(commit_files(None, "Merge", "")).unwrap_err();
    assert!(!error.contains("old.txt"), "{error}");
    world.git("mine", &["checkout", "--theirs", "logo.bin"]);
    world.git("mine", &["add", "logo.bin"]);
    world.run(commit_files(None, "Merge", "")).unwrap();
    assert!(!world.read().merging && !mine.join("old.txt").exists());
    assert_eq!(fs::read(mine.join("logo.bin")).unwrap(), b"\0theirs");
}

#[test]
fn finishes_or_aborts_a_rebase_that_a_pull_began() {
    let world = World::new("rebase");
    world.commit("other", "a.txt", "theirs\n");
    world.git("other", &["push", "-q"]);
    world.commit("mine", "a.txt", "mine\n");
    // Set for this branch only, which counts as well.
    world.git("mine", &["config", "branch.main.rebase", "true"]);

    let error = world.run(GitAction::Pull).unwrap_err();
    assert!(
        error.contains("a.txt") && error.contains("rebase"),
        "{error}"
    );
    assert!(world.read().rebasing && !world.read().merging);
    world.run(GitAction::AbortRebase).unwrap();
    assert!(!world.read().rebasing);

    world.run(GitAction::Pull).unwrap_err();
    let error = world.run(GitAction::ContinueRebase).unwrap_err();
    assert!(error.contains("conflict markers: a.txt"), "{error}");
    fs::write(world.0.join("mine/a.txt"), "both\n").unwrap();
    let error = world.run(commit_files(None, "Both", "")).unwrap_err();
    assert!(error.contains("rebase"), "{error}");
    world.run(GitAction::ContinueRebase).unwrap();
    let state = world.read();
    assert!(!state.rebasing && state.changed == 0);
    assert_eq!(state.current.as_deref(), Some("main"));
    assert_eq!((state.ahead, state.behind), (1, 0));
}

#[test]
fn commits_all_but_some_files() {
    let world = World::new("all-but");
    let mine = world.0.join("mine");
    for file in ["b.txt", "c.txt", "d.txt"] {
        fs::write(mine.join(file), "x").unwrap();
    }
    world
        .run(GitAction::CommitAllBut {
            except: vec!["c.txt".to_owned()],
            summary: "Most".to_owned(),
            description: String::new(),
        })
        .unwrap();
    assert_eq!(world.git("mine", &["status", "--porcelain"]), "?? c.txt");
}

#[test]
fn commits_a_rename_that_only_changes_case() {
    let world = World::new("case");
    let mine = world.0.join("mine");
    world.commit("mine", "readme.md", "1\n");
    world.git("mine", &["config", "core.ignorecase", "true"]);
    world.git("mine", &["mv", "readme.md", "README.md"]);
    fs::write(mine.join("README.md"), "1\n2\n").unwrap();
    fs::write(mine.join("a.txt"), "changed\n").unwrap();

    // Git can only commit it with everything that is staged.
    world.git("mine", &["add", "a.txt"]);
    let error = world
        .run(commit_files(Some(&["README.md"]), "Case", ""))
        .unwrap_err();
    assert!(error.contains("a.txt"), "{error}");
    world
        .run(commit_files(Some(&["README.md", "a.txt"]), "Case", ""))
        .unwrap();
    assert_eq!(world.read().changed, 0);
    assert_eq!(
        world.git("mine", &["ls-tree", "--name-only", "HEAD"]),
        "README.md\na.txt"
    );
}

#[test]
fn says_why_a_pull_request_that_was_checked_out_before_cannot_be_again() {
    let world = World::new("pull-again");
    world.git(
        "mine",
        &["push", "-q", "origin", "HEAD:refs/merge-requests/5/head"],
    );
    let pull = || GitAction::CheckoutPull {
        number: 5,
        branch: "theirs".to_owned(),
        fork: true,
    };
    // A server by its address, which still is the folder of this test.
    let ssh = world.0.join("ssh");
    let server = world.0.join("server");
    let script = format!("#!/bin/sh\nexec git upload-pack '{}'\n", server.display());
    fs::write(&ssh, script).unwrap();
    fs::set_permissions(&ssh, fs::Permissions::from_mode(0o755)).unwrap();
    world.git(
        "mine",
        &["config", "core.sshCommand", ssh.to_str().unwrap()],
    );
    let address = "git@git.example.test:group/app.git";
    world.git("mine", &["config", "remote.origin.url", address]);
    world.run(pull()).unwrap();
    world.commit("mine", "a.txt", "pull\n");
    world.run(switch("main")).unwrap();
    fs::write(world.0.join("mine/a.txt"), "not saved\n").unwrap();
    let error = world.run(pull()).unwrap_err();
    assert!(error.contains("would be overwritten"), "{error}");
}
