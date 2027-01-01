use std::{fs, path::PathBuf, process::Command};

use work_noti::{
    git_changes::{FileStatus, read_changes},
    git_worktree::{discard, ignore_extension, ignore_path},
};

struct Project(PathBuf);

impl Project {
    fn new(name: &str) -> Self {
        let path =
            std::env::temp_dir().join(format!("carson-worktree-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        let project = Self(path);
        project.git(&["init", "-q", "-b", "main"]);
        for (key, value) in [
            ("user.name", "t"),
            ("user.email", "t@example.test"),
            ("commit.gpgsign", "false"),
        ] {
            project.git(&["config", key, value]);
        }
        project
    }

    fn git(&self, arguments: &[&str]) -> String {
        let output = Command::new("git")
            .args(arguments)
            .current_dir(&self.0)
            .output()
            .unwrap();
        assert!(output.status.success(), "{arguments:?}: {output:?}");
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    }

    fn write(&self, path: &str, text: &str) {
        let path = self.0.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn read(&self, path: &str) -> String {
        fs::read_to_string(self.0.join(path)).unwrap()
    }

    fn commit(&self) {
        self.git(&["add", "-A"]);
        self.git(&["commit", "-q", "-m", "x"]);
    }

    fn changes(&self) -> Vec<(String, FileStatus)> {
        let files = read_changes(&self.0).unwrap().files;
        files
            .into_iter()
            .map(|file| (file.path, file.status))
            .collect()
    }

    /// Discards, and gets what was moved to the Trash out of there.
    fn discard(&self, path: &str, status: FileStatus) -> Result<Vec<String>, String> {
        let trashed = discard(&self.0, path, status)?;
        Ok(trashed
            .iter()
            .map(|place| {
                let text = fs::read_to_string(place).unwrap();
                fs::remove_file(place).unwrap();
                text
            })
            .collect())
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn puts_a_file_back_and_keeps_what_was_there_in_the_trash() {
    let project = Project::new("discard");
    // Looks like a pattern, and there is a file that would match it.
    project.write("src/[a].txt", "old\n");
    project.write("src/a.txt", "other\n");
    project.write("gone.txt", "gone\n");
    project.commit();
    project.write("src/[a].txt", "staged\n");
    project.git(&["add", "-A"]);
    project.write("src/[a].txt", "new\n");
    project.write("src/a.txt", "stays\n");
    fs::remove_file(project.0.join("gone.txt")).unwrap();
    project.write("new.txt", "untracked\n");
    project.write("added.txt", "added\n");
    project.git(&["add", "added.txt"]);

    let modified = project.discard("src/[a].txt", FileStatus::Modified);
    assert_eq!(modified.unwrap(), ["new\n"]);
    assert_eq!(project.read("src/[a].txt"), "old\n");
    let deleted = project.discard("gone.txt", FileStatus::Deleted);
    assert!(deleted.unwrap().is_empty());
    assert_eq!(project.read("gone.txt"), "gone\n");
    let untracked = project.discard("new.txt", FileStatus::Untracked);
    assert_eq!(untracked.unwrap(), ["untracked\n"]);
    let added = project.discard("added.txt", FileStatus::Added);
    assert_eq!(added.unwrap(), ["added\n"]);
    assert_eq!(
        project.changes(),
        [("src/a.txt".to_owned(), FileStatus::Modified)]
    );
    assert_eq!(project.read("src/a.txt"), "stays\n");

    // It is not in the list any more, or not in this way.
    assert!(project.discard("gone.txt", FileStatus::Deleted).is_err());
    assert!(project.discard("src/a.txt", FileStatus::Untracked).is_err());
    assert_eq!(project.read("src/a.txt"), "stays\n");
}

#[test]
fn undoes_a_rename_without_losing_a_new_file_at_the_old_place() {
    let project = Project::new("rename");
    project.write("old.txt", "1\n2\n3\n4\n");
    project.commit();
    project.git(&["mv", "old.txt", "new.txt"]);
    project.write("old.txt", "another\n");

    let trashed = project.discard("new.txt", FileStatus::Renamed).unwrap();
    assert_eq!(trashed, ["another\n", "1\n2\n3\n4\n"]);
    assert_eq!(project.read("old.txt"), "1\n2\n3\n4\n");
    assert_eq!(project.changes(), []);
}

#[test]
fn discards_before_the_first_commit_but_not_during_a_merge_or_a_whole_repository() {
    let project = Project::new("states");
    project.write("a.txt", "a\n");
    project.git(&["add", "a.txt"]);
    let added = project.discard("a.txt", FileStatus::Added);
    assert_eq!(added.unwrap(), ["a\n"]);
    assert_eq!(project.changes(), []);

    project.write("a.txt", "base\n");
    project.commit();
    fs::create_dir(project.0.join("inner")).unwrap();
    project.git(&["-C", "inner", "init", "-q"]);
    assert!(project.discard("inner/", FileStatus::Untracked).is_err());
    assert!(project.0.join("inner/.git").is_dir());

    // The index is locked, so nothing may be moved away.
    project.write("a.txt", "mine\n");
    project.write(".git/index.lock", "");
    assert!(project.discard("a.txt", FileStatus::Modified).is_err());
    assert_eq!(project.read("a.txt"), "mine\n");
    fs::remove_file(project.0.join(".git/index.lock")).unwrap();

    let head = project.git(&["rev-parse", "HEAD"]);
    project.write(".git/MERGE_HEAD", &format!("{head}\n"));
    let error = project.discard("a.txt", FileStatus::Modified).unwrap_err();
    assert!(error.contains("merge"), "{error}");
    assert_eq!(project.read("a.txt"), "mine\n");
}

#[test]
fn ignores_a_file_a_folder_and_an_extension() {
    let project = Project::new("ignore");
    // Without a line break at its end.
    project.write(".gitignore", "target");
    for path in [
        "a[1].xml",
        "a1.xml",
        "sub/a[1].xml",
        "build/x/y.txt",
        "sub/build/z.txt",
        "end ",
    ] {
        project.write(path, "x");
    }
    let ignored = || project.git(&["ls-files", "--others", "--ignored", "--exclude-standard"]);

    ignore_path(&project.0, "a[1].xml").unwrap();
    ignore_path(&project.0, "end ").unwrap();
    assert_eq!(ignored(), "a[1].xml\nend");
    ignore_path(&project.0, "build/").unwrap();
    // Asked for twice it is there once.
    ignore_path(&project.0.join("sub"), "build/").unwrap();
    assert_eq!(ignored(), "a[1].xml\nbuild/x/y.txt\nend");
    ignore_extension(&project.0, "xml").unwrap();
    assert_eq!(
        ignored(),
        "a1.xml\na[1].xml\nbuild/x/y.txt\nend \nsub/a[1].xml"
    );
    assert_eq!(
        project.read(".gitignore"),
        "target\n/a\\[1].xml\n/end\\ \n/build/\n*.xml\n"
    );

    assert!(ignore_path(&project.0, "/").is_err());
    assert!(ignore_path(&project.0, "a\nb").is_err());
    assert!(ignore_extension(&project.0, "").is_err());
}

#[test]
fn keeps_windows_line_ends_and_writes_through_no_link() {
    let project = Project::new("ignore-ends");
    project.write(".gitignore", "a\r\n");
    ignore_extension(&project.0, "log").unwrap();
    assert_eq!(project.read(".gitignore"), "a\r\n*.log\r\n");

    project.write("elsewhere", "text\n");
    fs::remove_file(project.0.join(".gitignore")).unwrap();
    std::os::unix::fs::symlink("elsewhere", project.0.join(".gitignore")).unwrap();
    assert!(ignore_extension(&project.0, "log").is_err());
    assert_eq!(project.read("elsewhere"), "text\n");
}
