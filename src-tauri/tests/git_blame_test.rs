use std::{fs, path::PathBuf, process::Command};

use work_noti::git_blame::read_blame;

/// A real repository, removed at the end of the test.
struct TestRepository(PathBuf);

impl TestRepository {
    fn new(name: &str) -> Self {
        let path = std::env::temp_dir().join(format!("carson-blame-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(path.join("src")).unwrap();
        let repository = Self(path);
        repository.git("A", &["init", "-q", "-b", "main"]);
        repository
    }

    fn git(&self, author: &str, arguments: &[&str]) {
        let name = format!("user.name={author}");
        let status = Command::new("git")
            .args(["-c", &name, "-c", "user.email=a@example.test"])
            .args(["-c", "commit.gpgsign=false"])
            .args(["-c", "core.hooksPath=/dev/null"])
            .args(arguments)
            .current_dir(&self.0)
            .status()
            .unwrap();
        assert!(status.success(), "{arguments:?}");
    }

    fn commit(&self, author: &str, message: &str, text: &str) {
        fs::write(self.0.join("src/Cửa hàng.java"), text).unwrap();
        self.git(author, &["add", "-A"]);
        self.git(author, &["commit", "-q", "-m", message]);
    }
}

impl Drop for TestRepository {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

const FILE: &str = "src/Cửa hàng.java";

#[test]
fn each_line_has_the_commit_that_wrote_it() {
    let repository = TestRepository::new("lines");
    repository.commit("Lê Văn A", "first: một", "a\nb\nc\n");
    repository.commit("Bình", "second", "a\nB\nc\n");

    let blame = read_blame(&repository.0, FILE, "a\nB\nc\n".to_owned())
        .unwrap()
        .unwrap();

    let names: Vec<_> = blame
        .commits
        .iter()
        .map(|commit| (commit.author.as_str(), commit.subject.as_str()))
        .collect();
    assert_eq!(names, [("Lê Văn A", "first: một"), ("Bình", "second")]);
    assert!(
        blame
            .commits
            .iter()
            .all(|commit| commit.time > 1_600_000_000)
    );
    assert_eq!(blame.runs, [(1, Some(0)), (1, Some(1)), (1, Some(0))]);
}

#[test]
fn what_is_only_on_screen_is_not_committed() {
    let repository = TestRepository::new("screen");
    repository.commit("A", "first", "a\nb\n");

    let blame = read_blame(&repository.0, FILE, "a\nnew\nnew\nb\n".to_owned())
        .unwrap()
        .unwrap();

    assert_eq!(blame.runs, [(1, Some(0)), (2, None), (1, Some(0))]);
    // Nothing was written.
    assert_eq!(
        fs::read_to_string(repository.0.join(FILE)).unwrap(),
        "a\nb\n"
    );
}

#[test]
fn a_file_that_git_does_not_know_has_no_authors() {
    let repository = TestRepository::new("unknown");
    repository.commit("A", "first", "a\n");
    fs::write(repository.0.join("new.txt"), "x\n").unwrap();
    assert_eq!(
        read_blame(&repository.0, "new.txt", "x\n".to_owned()),
        Ok(None)
    );

    // One that was only added has lines, but nobody has committed them.
    repository.git("A", &["add", "-A"]);
    let added = read_blame(&repository.0, "new.txt", "x\n".to_owned())
        .unwrap()
        .unwrap();
    assert_eq!((added.commits.len(), added.runs), (0, vec![(1, None)]));

    assert!(read_blame(&repository.0, "../outside", String::new()).is_err());
    let empty = read_blame(&repository.0, FILE, String::new())
        .unwrap()
        .unwrap();
    assert!(empty.runs.is_empty());
}
