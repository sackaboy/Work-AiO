use std::{fs, path::PathBuf, process::Command};

use work_noti::{
    git_changes::{
        FileStatus,
        LineKind::{self, Added, Context, Removed},
    },
    git_history::{Commit, read_commit, read_commit_diff, read_commit_versions, read_commits},
};

/// A real repository, removed at the end of the test.
struct TestRepository(PathBuf);

impl TestRepository {
    fn new(name: &str) -> Self {
        let path =
            std::env::temp_dir().join(format!("carson-history-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        let repository = Self(path);
        repository.git(&["init", "-q", "-b", "main"]);
        repository
    }

    fn git(&self, arguments: &[&str]) {
        let status = Command::new("git")
            .args([
                "-c",
                "user.name=Lê Văn A",
                "-c",
                "user.email=a@example.test",
            ])
            .args(["-c", "commit.gpgsign=false"])
            .args(["-c", "core.hooksPath=/dev/null"])
            .args(arguments)
            .current_dir(&self.0)
            .status()
            .unwrap();
        assert!(status.success(), "{arguments:?}");
    }

    fn write(&self, path: &str, text: impl AsRef<[u8]>) {
        let path = self.0.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn commit(&self, message: &str) {
        self.git(&["add", "-A"]);
        self.git(&["commit", "-q", "--allow-empty", "-m", message]);
    }

    fn commits(&self) -> Vec<Commit> {
        read_commits(&self.0, 100).unwrap().commits
    }

    fn last(&self) -> String {
        self.commits()[0].id.clone()
    }

    /// Status, path and old path of every file in a commit.
    fn files(&self, id: &str) -> Vec<(FileStatus, String, Option<String>)> {
        let files = read_commit(&self.0, id).unwrap().files;
        files
            .into_iter()
            .map(|file| (file.status, file.path, file.old_path))
            .collect()
    }

    /// Without the line that starts a changed part.
    fn diff(&self, id: &str, path: &str) -> Vec<(LineKind, String)> {
        let lines = read_commit_diff(&self.0, id, path).unwrap().lines;
        lines
            .into_iter()
            .skip(1)
            .map(|line| (line.kind, line.text))
            .collect()
    }
}

impl Drop for TestRepository {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn lists_commits_from_the_newest_and_says_whether_there_are_more() {
    let repository = TestRepository::new("list");
    for message in ["one", "two", "ba: sửa lỗi\n\nVì sao\nlại thế"] {
        repository.commit(message);
    }
    let commits = repository.commits();
    let subjects: Vec<&str> = commits.iter().map(|item| item.subject.as_str()).collect();
    assert_eq!(subjects, ["ba: sửa lỗi", "two", "one"]);
    let newest = &commits[0];
    assert_eq!(newest.author, "Lê Văn A");
    assert_eq!(newest.id.len(), 40);
    assert!(newest.id.starts_with(&newest.short) && newest.short.len() >= 7);
    assert!(newest.date.contains('T'));

    let part = read_commits(&repository.0, 2).unwrap();
    assert_eq!((part.commits.len(), part.more), (2, true));
    let all = read_commits(&repository.0, 3).unwrap();
    assert_eq!((all.commits.len(), all.more), (3, false));
    let details = read_commit(&repository.0, &newest.id).unwrap();
    assert_eq!(details.message, "ba: sửa lỗi\n\nVì sao\nlại thế");
}

#[test]
fn names_the_tags_of_a_commit() {
    let repository = TestRepository::new("tags");
    repository.commit("one");
    repository.git(&["tag", "v1,0"]);
    repository.git(&["tag", "-a", "bản-1", "-m", "annotated"]);
    repository.git(&["branch", "side"]);
    repository.commit("two");
    repository.git(&["config", "log.excludeDecoration", "refs/tags/*"]);
    let commits = repository.commits();
    assert!(commits[0].tags.is_empty());
    let mut tags = commits[1].tags.clone();
    tags.sort();
    assert_eq!(tags, ["bản-1", "v1,0"]);
}

#[test]
fn marks_commits_that_no_remote_has() {
    let repository = TestRepository::new("unpushed");
    let unpushed = || -> Vec<bool> {
        let commits = repository.commits();
        commits.iter().map(|commit| commit.unpushed).collect()
    };
    repository.commit("one");
    // There is nowhere to push to.
    assert_eq!(unpushed(), [false]);
    repository.git(&["init", "-q", "--bare", "remote.git"]);
    repository.git(&["remote", "add", "origin", "remote.git"]);
    assert_eq!(unpushed(), [true]);
    repository.git(&["push", "-q", "origin", "main"]);
    assert_eq!(unpushed(), [false]);
    repository.git(&["switch", "-q", "-c", "side"]);
    repository.git(&["commit", "-q", "--allow-empty", "-m", "two"]);
    repository.git(&["commit", "-q", "--allow-empty", "-m", "three"]);
    assert_eq!(unpushed(), [true, true, false]);
}

#[test]
fn names_everyone_who_wrote_a_commit_with_pictures_from_github_only() {
    let repository = TestRepository::new("people");
    repository.commit(
        "one\n\nWhy\n\nCo-Authored-By: Bot <bot+1@example.test>\n\
         co-authored-by: Bot <BOT+1@example.test>\n\
         Co-authored-by: Lê Văn A <a@example.test>\n\
         Co-authored-by: Hidden <12+hidden@users.noreply.github.com>\n\
         Co-authored-by: No Address",
    );
    let people = || {
        let commit = repository.commits().remove(0);
        let mut people = vec![(commit.author, commit.avatar)];
        people.extend(
            commit
                .co_authors
                .into_iter()
                .map(|person| (person.name, person.avatar)),
        );
        people
    };
    let names = ["Lê Văn A", "Bot", "Hidden", "No Address"];
    let without: Vec<_> = names.map(|name| (name.to_owned(), None)).into();
    assert_eq!(people(), without);
    let address = "https://gitlab.example.test/team/app.git";
    repository.git(&["remote", "add", "origin", address]);
    assert_eq!(people(), without);

    let address = "git@github.com:team/app.git";
    repository.git(&["remote", "set-url", "origin", address]);
    let pictures = [
        Some("https://avatars.githubusercontent.com/u/e?email=a%40example.test&s=64"),
        Some("https://avatars.githubusercontent.com/u/e?email=bot%2B1%40example.test&s=64"),
        Some("https://avatars.githubusercontent.com/u/12?s=64"),
        None,
    ];
    let with: Vec<_> = names
        .into_iter()
        .zip(pictures)
        .map(|(name, picture)| (name.to_owned(), picture.map(str::to_owned)))
        .collect();
    assert_eq!(people(), with);
}

#[test]
fn is_empty_before_the_first_commit_and_outside_of_a_repository() {
    let repository = TestRepository::new("empty");
    let log = read_commits(&repository.0, 100).unwrap();
    assert!(log.commits.is_empty() && !log.more);
    fs::remove_dir_all(repository.0.join(".git")).unwrap();
    let log = read_commits(&repository.0, 100).unwrap();
    assert!(log.commits.is_empty() && !log.more);
}

#[test]
fn shows_what_a_commit_changed_and_not_what_came_later() {
    let repository = TestRepository::new("files");
    repository.write("a.txt", "one\ntwo\n");
    repository.write("cũ tên.txt", "some text\nthat stays\nthe same\n");
    repository.write("gone.txt", "x\n");
    repository.commit("first");
    let first = repository.last();
    repository.write("a.txt", "one\n2\n");
    repository.write("thư mục/mới.txt", "new\n");
    fs::rename(
        repository.0.join("cũ tên.txt"),
        repository.0.join("đổi tên.txt"),
    )
    .unwrap();
    fs::remove_file(repository.0.join("gone.txt")).unwrap();
    repository.commit("second");
    let second = repository.last();
    repository.write("a.txt", "later\n");

    // The first commit has no parent to compare with.
    let files = repository.files(&first);
    assert_eq!(files.len(), 3);
    assert!(files.iter().all(|file| file.0 == FileStatus::Added));
    assert_eq!(
        repository.diff(&first, "a.txt"),
        [(Added, "one".to_owned()), (Added, "two".to_owned())]
    );

    let mut files = repository.files(&second);
    files.sort_by(|a, b| a.1.cmp(&b.1));
    assert_eq!(
        files,
        [
            (FileStatus::Modified, "a.txt".to_owned(), None),
            (FileStatus::Deleted, "gone.txt".to_owned(), None),
            (FileStatus::Added, "thư mục/mới.txt".to_owned(), None),
            (
                FileStatus::Renamed,
                "đổi tên.txt".to_owned(),
                Some("cũ tên.txt".to_owned())
            ),
        ]
    );
    assert_eq!(
        repository.diff(&second, "a.txt"),
        [
            (Context, "one".to_owned()),
            (Removed, "two".to_owned()),
            (Added, "2".to_owned())
        ]
    );
    // Only renamed, so no line is different.
    let renamed = read_commit_diff(&repository.0, &second, "đổi tên.txt").unwrap();
    assert!(renamed.lines.is_empty());

    // The whole files, whatever is on disk by now.
    let versions = |id: &str, path: &str| {
        let found = read_commit_versions(&repository.0, id, path).unwrap();
        (found.before, found.after)
    };
    let text = |text: &str| Some(text.to_owned());
    assert_eq!(versions(&first, "a.txt"), (None, text("one\ntwo\n")));
    assert_eq!(
        versions(&second, "a.txt"),
        (text("one\ntwo\n"), text("one\n2\n"))
    );
    assert_eq!(versions(&second, "gone.txt"), (text("x\n"), None));
    assert_eq!(versions(&second, "thư mục/mới.txt"), (None, text("new\n")));
    let same = text("some text\nthat stays\nthe same\n");
    assert_eq!(versions(&second, "đổi tên.txt"), (same.clone(), same));
}

#[test]
fn shows_what_a_merge_brought() {
    let repository = TestRepository::new("merge");
    repository.write("a.txt", "a\n");
    repository.commit("base");
    repository.git(&["switch", "-q", "-c", "side"]);
    repository.write("side.txt", "side\n");
    repository.commit("side");
    repository.git(&["switch", "-q", "main"]);
    repository.write("main.txt", "main\n");
    repository.commit("main");
    repository.git(&["merge", "-q", "--no-edit", "side"]);
    assert_eq!(repository.commits().len(), 4);
    assert_eq!(
        repository.files(&repository.last()),
        [(FileStatus::Added, "side.txt".to_owned(), None)]
    );
}

#[test]
fn takes_only_ids_of_commits_and_files_that_are_in_them() {
    let repository = TestRepository::new("ids");
    repository.write("a.txt", "a\n");
    repository.commit("first");
    let output = repository.0.join("written");
    let option = format!("--output={}", output.display());
    let unknown = "0".repeat(40);
    for id in ["", "HEAD", "main", "abc", &option, &unknown] {
        assert!(read_commit(&repository.0, id).is_err(), "{id}");
        assert!(
            read_commit_diff(&repository.0, id, "a.txt").is_err(),
            "{id}"
        );
        assert!(
            read_commit_versions(&repository.0, id, "a.txt").is_err(),
            "{id}"
        );
    }
    assert!(!output.exists());
    let id = repository.last();
    for path in ["*", ":/", "../a.txt", "none.txt"] {
        let diff = read_commit_diff(&repository.0, &id, path).unwrap();
        assert!(diff.lines.is_empty(), "{path}");
        assert!(
            read_commit_versions(&repository.0, &id, path).is_err(),
            "{path}"
        );
    }
}

#[test]
fn ignores_configuration_that_changes_the_output() {
    let repository = TestRepository::new("configuration");
    repository.write("a.txt", "a\n");
    repository.commit("sửa");
    for (name, value) in [
        ("log.showSignature", "true"),
        ("i18n.logOutputEncoding", "ISO-8859-1"),
        ("color.ui", "always"),
        ("diff.renames", "false"),
        ("diff.external", "false"),
    ] {
        repository.git(&["config", name, value]);
    }
    fs::rename(repository.0.join("a.txt"), repository.0.join("b.txt")).unwrap();
    repository.commit("đổi");
    let id = repository.last();
    assert_eq!(repository.commits()[0].subject, "đổi");
    assert_eq!(read_commit(&repository.0, &id).unwrap().message, "đổi");
    assert_eq!(
        repository.files(&id),
        [(
            FileStatus::Renamed,
            "b.txt".to_owned(),
            Some("a.txt".to_owned())
        )]
    );
}
