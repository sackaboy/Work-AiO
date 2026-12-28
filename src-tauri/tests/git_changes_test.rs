use std::{fs, path::PathBuf, process::Command};

use work_noti::git_changes::{
    ChangedFile, FileStatus,
    LineKind::{Added, Context, Hunk, Removed},
    read_changes, read_diff, read_versions,
};

/// A real repository, removed at the end of the test.
struct TestRepository(PathBuf);

impl TestRepository {
    fn new(name: &str) -> Self {
        let path = std::env::temp_dir().join(format!("carson-git-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        let repository = Self(path);
        repository.git(&["init", "-q", "-b", "main"]);
        repository
    }

    fn git(&self, arguments: &[&str]) -> bool {
        Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@example.test"])
            .args([
                "-c",
                "commit.gpgsign=false",
                "-c",
                "core.hooksPath=/dev/null",
            ])
            .args(arguments)
            .current_dir(&self.0)
            .output()
            .unwrap()
            .status
            .success()
    }

    fn write(&self, path: &str, text: impl AsRef<[u8]>) {
        let path = self.0.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn commit(&self) {
        assert!(self.git(&["add", "-A"]) && self.git(&["commit", "-q", "-m", "x"]));
    }

    fn files(&self) -> Vec<ChangedFile> {
        read_changes(&self.0).unwrap().files
    }

    /// Kinds, line numbers and texts of a file's diff.
    fn diff(
        &self,
        path: &str,
        status: FileStatus,
    ) -> Vec<(work_noti::git_changes::LineKind, Option<u32>, String)> {
        read_diff(&self.0, path, status)
            .unwrap()
            .lines
            .into_iter()
            .map(|line| (line.kind, line.number, line.text))
            .collect()
    }
}

impl Drop for TestRepository {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn lists_every_kind_of_change() {
    let repository = TestRepository::new("kinds");
    let long = "one\ntwo\nthree\nfour\nfive\n";
    for (path, text) in [
        ("both.txt", "a\n"),
        ("gone.txt", "gone\n"),
        ("cũ.txt", long),
        ("same.txt", "same\n"),
    ] {
        repository.write(path, text);
    }
    repository.commit();
    assert!(repository.files().is_empty());

    repository.write("both.txt", "b\n");
    assert!(repository.git(&["add", "both.txt"]));
    repository.write("both.txt", "c\n");
    fs::remove_file(repository.0.join("gone.txt")).unwrap();
    assert!(repository.git(&["mv", "cũ.txt", "tên mới.txt"]));
    repository.write("staged.txt", "s\n");
    assert!(repository.git(&["add", "staged.txt"]));
    repository.write("thư mục/ghi chú.md", "n\n");

    let found: Vec<_> = repository
        .files()
        .into_iter()
        .map(|file| {
            (
                file.path,
                file.old_path,
                file.status,
                file.staged,
                file.unstaged,
            )
        })
        .collect();
    let row = |path: &str, old: Option<&str>, status, staged, unstaged| {
        (
            path.to_owned(),
            old.map(str::to_owned),
            status,
            staged,
            unstaged,
        )
    };
    assert_eq!(
        found,
        [
            row("both.txt", None, FileStatus::Modified, true, true),
            row("gone.txt", None, FileStatus::Deleted, false, true),
            row("staged.txt", None, FileStatus::Added, true, false),
            row(
                "tên mới.txt",
                Some("cũ.txt"),
                FileStatus::Renamed,
                true,
                false
            ),
            row(
                "thư mục/ghi chú.md",
                None,
                FileStatus::Untracked,
                false,
                true
            ),
        ]
    );
}

#[test]
fn shows_the_difference_from_the_last_commit() {
    let repository = TestRepository::new("diff");
    repository.write("a.txt", "một\nhai\nba\n");
    repository.write("old.txt", "1\n2\n3\n4\n5\n6\n");
    repository.commit();
    repository.write("a.txt", "một\nHAI\nba\nbốn");
    assert!(repository.git(&["mv", "old.txt", "new.txt"]));
    repository.write("new.txt", "1\n2\n3\n4\n5\nsix\n");
    repository.write("[x] *.md", "+mới\n");

    let line = |kind, number, text: &str| (kind, Some(number), text.to_owned());
    let hunk = || (Hunk, None, String::new());
    assert_eq!(
        repository.diff("a.txt", FileStatus::Modified),
        [
            hunk(),
            line(Context, 1, "một"),
            line(Removed, 2, "hai"),
            line(Added, 2, "HAI"),
            line(Context, 3, "ba"),
            line(Added, 4, "bốn"),
        ]
    );
    let renamed = repository.diff("new.txt", FileStatus::Renamed);
    assert_eq!(renamed.len(), 6, "{renamed:?}");
    assert_eq!(renamed[4..], [line(Removed, 6, "6"), line(Added, 6, "six")]);
    assert_eq!(
        repository.diff("[x] *.md", FileStatus::Untracked),
        [hunk(), line(Added, 1, "+mới")]
    );
}

#[test]
fn works_before_the_first_commit_and_from_a_subfolder() {
    let repository = TestRepository::new("first");
    repository.write("src/a.txt", "a\n");
    assert!(repository.git(&["add", "-A"]));

    let folder = repository.0.join("src");
    let changes = read_changes(&folder).unwrap();

    assert_eq!(changes.branch.as_deref(), Some("main"));
    assert_eq!(changes.files[0].path, "src/a.txt");
    let diff = read_diff(&folder, "src/a.txt", FileStatus::Added).unwrap();
    assert_eq!(diff.lines[1].text, "a");
}

#[test]
fn reads_the_whole_file_before_and_after() {
    let repository = TestRepository::new("versions");
    let long = "one\ntwo\nthree\nfour\nfive\n";
    repository.write("src/a.txt", "a\n");
    assert_eq!(
        versions(&repository, "src/a.txt", None),
        (None, some("a\n"))
    );

    repository.write("gone.txt", "gone\n");
    repository.write("cũ.txt", long);
    repository.commit();
    repository.write("src/a.txt", "b\n");
    fs::remove_file(repository.0.join("gone.txt")).unwrap();
    assert!(repository.git(&["mv", "cũ.txt", "mới.txt"]));
    repository.write("raw.bin", [0, 1, 2]);

    let changed = (some("a\n"), some("b\n"));
    assert_eq!(versions(&repository, "src/a.txt", None), changed);
    let folder = read_versions(&repository.0.join("src"), "src/a.txt", None).unwrap();
    assert_eq!((folder.before, folder.after), changed);
    let gone = (some("gone\n"), None);
    assert_eq!(versions(&repository, "gone.txt", None), gone);
    let renamed = (some(long), some(long));
    assert_eq!(versions(&repository, "mới.txt", Some("cũ.txt")), renamed);
    let error = read_versions(&repository.0, "raw.bin", None).unwrap_err();
    assert_eq!(error, "this is not a text file");
    assert!(
        read_versions(&repository.0, "../outside.txt", None)
            .is_ok_and(|found| found.after.is_none())
    );
    assert!(read_versions(&repository.0, ".git/config", None).is_err());
}

#[test]
fn reads_a_committed_rename_and_a_link() {
    let repository = TestRepository::new("versions-later");
    repository.write("old.txt", "a\n");
    repository.commit();
    assert!(repository.git(&["mv", "old.txt", "new.txt"]));
    repository.commit();
    let same = (some("a\n"), some("a\n"));
    assert_eq!(versions(&repository, "new.txt", Some("old.txt")), same);

    std::os::unix::fs::symlink("new.txt", repository.0.join("link")).unwrap();
    repository.commit();
    let link = (some("new.txt"), some("new.txt"));
    assert_eq!(versions(&repository, "link", None), link);
}

fn some(text: &str) -> Option<String> {
    Some(text.to_owned())
}

fn versions(
    repository: &TestRepository,
    path: &str,
    old_path: Option<&str>,
) -> (Option<String>, Option<String>) {
    let found = read_versions(&repository.0, path, old_path).unwrap();
    (found.before, found.after)
}

#[test]
fn shows_conflicts() {
    let repository = TestRepository::new("conflict");
    repository.write("a.txt", "base\n");
    repository.commit();
    assert!(repository.git(&["checkout", "-q", "-b", "other"]));
    repository.write("a.txt", "other\n");
    repository.commit();
    assert!(repository.git(&["checkout", "-q", "main"]));
    repository.write("a.txt", "main\n");
    repository.commit();
    assert!(!repository.git(&["merge", "other"]));

    assert_eq!(repository.files()[0].status, FileStatus::Conflicted);
    let diff = repository.diff("a.txt", FileStatus::Conflicted);
    assert!(diff.iter().any(|(_, _, text)| text == "other"), "{diff:?}");
}

#[test]
fn reads_only_files_that_have_changes() {
    let repository = TestRepository::new("outside");
    repository.write("same.txt", "same\n");
    repository.commit();
    for path in ["same.txt", "/etc/hosts", "../../etc/hosts"] {
        for status in [FileStatus::Untracked, FileStatus::Modified] {
            assert!(repository.diff(path, status).is_empty(), "{path}");
        }
    }
}

#[test]
fn limits_large_and_binary_files() {
    let repository = TestRepository::new("large");
    repository.write("many.txt", "line\n".repeat(5000));
    repository.write("huge.txt", "x".repeat(6 * 1024 * 1024));
    repository.write("image.png", b"\x89PNG\0\0\0");

    let many = read_diff(&repository.0, "many.txt", FileStatus::Untracked).unwrap();
    assert!(many.truncated && many.lines.len() == 3000);
    let huge = read_diff(&repository.0, "huge.txt", FileStatus::Untracked).unwrap();
    assert!(huge.truncated && huge.lines.iter().all(|line| line.text.len() <= 2000));
    let image = read_diff(&repository.0, "image.png", FileStatus::Untracked).unwrap();
    assert!(image.binary && image.lines.is_empty());

    for index in 0..600 {
        repository.write(&format!("generated/{index}"), "");
    }
    let changes = read_changes(&repository.0).unwrap();
    assert_eq!((changes.files.len(), changes.total), (500, 603));
}

/// Settings of the repository or user must not change what is read, nor start programs.
#[test]
fn ignores_configuration_that_changes_the_output() {
    let repository = TestRepository::new("config");
    repository.write("a.txt", "a\n");
    repository.write(".gitattributes", "*.txt diff=evil\n");
    repository.commit();
    let marker = repository.0.join(".git/started");
    let script = repository.0.join(".git/evil.sh");
    fs::write(
        &script,
        format!("#!/bin/sh\ntouch '{}'\n", marker.display()),
    )
    .unwrap();
    assert!(
        Command::new("chmod")
            .arg("+x")
            .arg(&script)
            .status()
            .unwrap()
            .success()
    );
    let script = script.to_str().unwrap();
    for (key, value) in [
        ("diff.external", script),
        ("diff.evil.textconv", script),
        ("core.fsmonitor", script),
        ("color.ui", "always"),
        ("diff.noprefix", "true"),
        ("status.showUntrackedFiles", "no"),
    ] {
        assert!(repository.git(&["config", key, value]));
    }
    let _ = fs::remove_file(&marker);
    repository.write("a.txt", "b\n");
    repository.write("new.txt", "n\n");
    let index = fs::read(repository.0.join(".git/index")).unwrap();

    assert_eq!(repository.files().len(), 2);
    assert_eq!(repository.diff("a.txt", FileStatus::Modified).len(), 3);

    assert!(!marker.exists(), "a configured program was started");
    assert_eq!(fs::read(repository.0.join(".git/index")).unwrap(), index);
}

#[test]
fn a_plain_folder_is_not_a_repository() {
    let folder = std::env::temp_dir().join(format!("carson-git-plain-{}", std::process::id()));
    fs::create_dir_all(&folder).unwrap();

    let changes = read_changes(&folder).unwrap();

    assert!(!changes.repository && changes.files.is_empty());
    fs::remove_dir(&folder).unwrap();
}
