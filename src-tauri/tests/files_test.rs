use std::{
    fs,
    os::unix::fs::{PermissionsExt, symlink},
    path::PathBuf,
};

use work_noti::files::{list_directory, read_file, write_file};

/// A folder that holds a project (`repo`) and a file next to it.
struct TestFolder(PathBuf);

impl TestFolder {
    fn new(name: &str) -> Self {
        let path = std::env::temp_dir().join(format!("carson-files-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(path.join("repo/.git")).unwrap();
        fs::create_dir_all(path.join("repo/thư mục")).unwrap();
        fs::write(path.join("secret.txt"), "secret").unwrap();
        fs::write(path.join("repo/.git/config"), "[core]").unwrap();
        fs::write(path.join("repo/thư mục/tệp.ts"), "một\r\nhai").unwrap();
        Self(path)
    }

    fn repo(&self) -> PathBuf {
        self.0.join("repo")
    }
}

impl Drop for TestFolder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

const FILE: &str = "thư mục/tệp.ts";

#[test]
fn saves_exactly_the_text_and_keeps_permissions() {
    let folder = TestFolder::new("save");
    let file = folder.repo().join(FILE);
    fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
    // The project may be a folder inside of the repository.
    let opened = read_file(&folder.repo().join("thư mục"), FILE).unwrap();
    assert_eq!(opened.text, "một\r\nhai");

    let saved = write_file(&folder.repo(), FILE, "một\r\nba\r\n", Some(&opened.version)).unwrap();

    assert_eq!(fs::read_to_string(&file).unwrap(), "một\r\nba\r\n");
    assert_eq!(file.metadata().unwrap().permissions().mode() & 0o777, 0o755);
    assert_eq!(
        saved,
        Some(read_file(&folder.repo(), FILE).unwrap().version)
    );
}

#[test]
fn does_not_overwrite_a_newer_file_unless_told_to() {
    let folder = TestFolder::new("newer");
    let file = folder.repo().join(FILE);
    let opened = read_file(&folder.repo(), FILE).unwrap();
    fs::write(&file, "from an agent").unwrap();

    let refused = write_file(&folder.repo(), FILE, "mine", Some(&opened.version)).unwrap();
    assert_eq!(refused, None);
    assert_eq!(fs::read_to_string(&file).unwrap(), "from an agent");

    assert!(
        write_file(&folder.repo(), FILE, "mine", None)
            .unwrap()
            .is_some()
    );
    assert_eq!(fs::read_to_string(&file).unwrap(), "mine");
}

#[test]
fn stays_inside_the_project_and_out_of_git() {
    let folder = TestFolder::new("inside");
    let repo = folder.repo();
    symlink(folder.0.join("secret.txt"), repo.join("link.txt")).unwrap();
    symlink(repo.join(".git/config"), repo.join("git-link")).unwrap();
    let absolute = folder.0.join("secret.txt");

    for path in [
        "../secret.txt",
        absolute.to_str().unwrap(),
        "link.txt",
        ".git/config",
        ".GIT/config",
        "git-link",
        "thư mục",
        "missing.txt",
    ] {
        assert!(read_file(&repo, path).is_err(), "read {path}");
        assert!(write_file(&repo, path, "x", None).is_err(), "write {path}");
    }
    assert_eq!(fs::read_to_string(absolute).unwrap(), "secret");
    assert_eq!(
        fs::read_to_string(repo.join(".git/config")).unwrap(),
        "[core]"
    );
    assert!(!repo.join("missing.txt").exists());
}

#[test]
fn refuses_binary_and_very_large_files() {
    let folder = TestFolder::new("kinds");
    fs::write(folder.repo().join("a.png"), b"\x89PNG\0\0").unwrap();
    fs::write(folder.repo().join("zero"), b"a\0b").unwrap();
    fs::write(folder.repo().join("big.txt"), vec![b'x'; 3 * 1024 * 1024]).unwrap();
    for (path, reason) in [
        ("a.png", "not a text"),
        ("zero", "not a text"),
        ("big.txt", "too large"),
    ] {
        let error = read_file(&folder.repo(), path).unwrap_err();
        assert!(error.contains(reason), "{path}: {error}");
    }
}

#[test]
fn lists_a_folder_with_paths_that_can_be_opened() {
    let folder = TestFolder::new("list");
    let repo = folder.repo();
    fs::write(repo.join(".env.example"), "").unwrap();
    fs::write(repo.join("b.txt"), "").unwrap();
    fs::write(repo.join("A.txt"), "").unwrap();
    symlink(&folder.0, repo.join("up")).unwrap();
    let names = |directory: PathBuf, path: Option<&str>| {
        let list = list_directory(&directory, path).unwrap();
        list.entries
            .into_iter()
            .map(|entry| (entry.path, entry.folder))
            .collect::<Vec<_>>()
    };
    let row = |path: &str, folder| (path.to_owned(), folder);

    assert_eq!(
        names(repo.clone(), None),
        [
            row("thư mục", true),
            row("up", true),
            row(".env.example", false),
            row("A.txt", false),
            row("b.txt", false),
        ]
    );
    assert_eq!(names(repo.clone(), Some("thư mục")), [row(FILE, false)]);
    // A project inside of a repository starts at its own folder.
    assert_eq!(names(repo.join("thư mục"), None), [row(FILE, false)]);
    // Below a link that leads up, every path gets longer instead of going in circles.
    symlink(".", repo.join("loop")).unwrap();
    let below = names(repo.clone(), Some("loop"));
    assert!(below.contains(&row("loop/loop", true)) && below.contains(&row("loop/b.txt", false)));
    assert_eq!(read_file(&repo, "loop/loop/b.txt").unwrap().text, "");
    for path in ["up", "..", ".git", "b.txt", "missing"] {
        assert!(list_directory(&repo, Some(path)).is_err(), "{path}");
    }
}

/// A Java project: rows and what a click on them leads to.
#[test]
fn joins_folders_that_hold_only_the_next_one() {
    let folder = TestFolder::new("packages");
    let repo = folder.repo();
    let app = "src/main/java/com/stove/social/coffice";
    for path in [
        &format!("{app}/api/v1/Api.java"),
        &format!("{app}/Application.java"),
        "src/main/resources/application.yml",
        "src/test/java/com/stove/ATest.java",
        "docs/api/v2/index.md",
        "java/com/readme.md",
    ] {
        fs::create_dir_all(repo.join(path).parent().unwrap()).unwrap();
        fs::write(repo.join(path), "").unwrap();
    }
    fs::write(repo.join("src/main/java/com/.DS_Store"), "").unwrap();
    fs::create_dir_all(repo.join("empty/inner")).unwrap();
    fs::create_dir(repo.join("linked")).unwrap();
    symlink("..", repo.join("linked/up")).unwrap();
    let rows = |path: Option<&str>| -> Vec<(String, String)> {
        let list = list_directory(&repo, path).unwrap();
        list.entries
            .into_iter()
            .map(|entry| (entry.name, entry.path))
            .collect()
    };
    let row = |name: &str, path: &str| (name.to_owned(), path.to_owned());

    assert_eq!(
        rows(None),
        [
            row("docs/api/v2", "docs/api/v2"),
            row("empty/inner", "empty/inner"),
            row("java/com", "java/com"),
            row("linked", "linked"),
            row("src", "src"),
            row("thư mục", "thư mục"),
        ]
    );
    // `java` stays a row of its own, also when it is the only folder in `test`.
    assert_eq!(
        rows(Some("src")),
        [row("main", "src/main"), row("test/java", "src/test/java")]
    );
    assert_eq!(rows(Some("src/main"))[0], row("java", "src/main/java"));
    assert_eq!(
        rows(Some("src/main/java")),
        [row("com.stove.social.coffice", app)]
    );
    assert_eq!(
        rows(Some(app)),
        [
            row("api.v1", &format!("{app}/api/v1")),
            row("Application.java", &format!("{app}/Application.java")),
        ]
    );
}
