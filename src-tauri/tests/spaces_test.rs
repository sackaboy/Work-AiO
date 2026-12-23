use std::{
    fs,
    path::{Path, PathBuf},
};

use work_noti::{
    repository::Repository,
    spaces::{SpaceKind, current_branch},
};

/// A folder of its own for each test, removed at the end.
struct TestFolder(PathBuf);

impl TestFolder {
    fn new(name: &str) -> Self {
        let path =
            std::env::temp_dir().join(format!("carson-spaces-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn repository(&self, name: &str, head: &str) -> PathBuf {
        let path = self.0.join(name);
        fs::create_dir_all(path.join(".git")).unwrap();
        fs::write(path.join(".git/HEAD"), head).unwrap();
        path
    }
}

impl Drop for TestFolder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn a_folder_lists_the_repositories_directly_inside_it() {
    let folder = TestFolder::new("folder");
    folder.repository("web", "ref: refs/heads/feature/COMMUNITY-1\n");
    folder.repository("Dự án", "ref: refs/heads/main\n");
    folder.repository("notes/nested", "ref: refs/heads/main\n");
    let repository = Repository::in_memory().unwrap();
    let id = repository.add_space(&folder.0, SpaceKind::Folder).unwrap();

    let space = repository.space(id).unwrap();
    let view = space.view();

    let found: Vec<_> = view
        .projects
        .iter()
        .map(|project| (project.name.as_str(), project.branch.as_deref().unwrap()))
        .collect();
    assert_eq!(found, [("Dự án", "main"), ("web", "feature/COMMUNITY-1")]);
    assert_eq!(space.directory(Some("web")).unwrap(), folder.0.join("web"));
    for wrong in [
        None,
        Some(".."),
        Some("notes"),
        Some("notes/nested"),
        Some("/"),
    ] {
        assert!(space.directory(wrong).is_err(), "{wrong:?}");
    }
}

#[test]
fn a_project_can_be_renamed_and_removed_without_touching_the_disk() {
    let folder = TestFolder::new("project");
    let path = folder.repository("app", "ref: refs/heads/main\n");
    let repository = Repository::in_memory().unwrap();
    let id = repository.add_space(&path, SpaceKind::Project).unwrap();
    assert_eq!(repository.add_space(&path, SpaceKind::Project).unwrap(), id);

    repository.rename_space(id, "  Ứng dụng ").unwrap();
    assert!(repository.rename_space(id, "  ").is_err());

    let space = repository.space(id).unwrap();
    assert_eq!(space.name, "Ứng dụng");
    assert_eq!(space.directory(None).unwrap(), path);
    assert!(space.directory(Some("app")).is_err());

    repository.remove_space(id).unwrap();
    assert!(repository.list_spaces().unwrap().is_empty());
    assert!(repository.space(id).is_err());
    assert!(path.join(".git/HEAD").exists());
}

#[test]
fn a_deleted_folder_stays_listed_as_missing() {
    let folder = TestFolder::new("missing");
    let path = folder.repository("app", "ref: refs/heads/main\n");
    let repository = Repository::in_memory().unwrap();
    let id = repository.add_space(&path, SpaceKind::Project).unwrap();
    assert!(!repository.space(id).unwrap().view().missing);

    fs::remove_dir_all(&path).unwrap();

    let space = repository.space(id).unwrap();
    assert!(space.view().missing);
    assert!(
        space
            .directory(None)
            .unwrap_err()
            .contains("does not exist")
    );
    assert!(repository.add_space(&path, SpaceKind::Project).is_err());
}

#[test]
fn spaces_are_still_there_after_a_restart() {
    let folder = TestFolder::new("restart");
    let open =
        || Repository::new(rusqlite::Connection::open(folder.0.join("db")).unwrap()).unwrap();
    open().add_space(&folder.0, SpaceKind::Folder).unwrap();

    let spaces = open().list_spaces().unwrap();

    assert_eq!(spaces.len(), 1);
    assert_eq!(
        (spaces[0].path.as_path(), spaces[0].kind),
        (folder.0.as_path(), SpaceKind::Folder)
    );
}

/// Checked against git itself, including a worktree, where `.git` is a file.
#[test]
fn branch_matches_git() {
    let folder = TestFolder::new("git");
    let main = folder.0.join("main");
    let git = |directory: &Path, arguments: &[&str]| {
        let output = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@example.test"])
            .args([
                "-c",
                "commit.gpgsign=false",
                "-c",
                "core.hooksPath=/dev/null",
            ])
            .args(arguments)
            .current_dir(directory)
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    };
    fs::create_dir_all(main.join("src")).unwrap();
    git(&main, &["init", "-q", "-b", "feature/đăng-nhập"]);
    git(&main, &["commit", "-q", "--allow-empty", "-m", "first"]);
    git(&main, &["worktree", "add", "-q", "-b", "fix", "../tree"]);

    assert_eq!(current_branch(&main).unwrap(), "feature/đăng-nhập");
    assert_eq!(
        current_branch(&main.join("src")).unwrap(),
        "feature/đăng-nhập"
    );
    assert_eq!(current_branch(&folder.0.join("tree")).unwrap(), "fix");

    git(&main, &["checkout", "-q", "--detach"]);
    let commit = git(&main, &["rev-parse", "HEAD"]);
    assert_eq!(current_branch(&main).unwrap(), commit[..7]);
}
