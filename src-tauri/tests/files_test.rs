use std::{
    fs,
    os::unix::fs::{PermissionsExt, symlink},
    path::PathBuf,
};

use work_noti::files::{
    copy_entry, create_entry, find_files, list_directory, locate_entry, read_file, read_image,
    rename_entry, trash_entry, write_file,
};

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
fn finds_the_files_that_a_terminal_names() {
    let folder = TestFolder::new("find");
    let repo = folder.repo();
    let secret = folder.0.join("secret.txt").canonicalize().unwrap();
    // The terminal is in a folder of the repository.
    let place = repo.join("thư mục");
    let paths = [
        "tệp.ts",
        FILE,
        repo.join(FILE).to_str().unwrap(),
        "~/secret.txt",
        secret.to_str().unwrap(),
        ".git/config",
        "thư mục",
        "missing.txt",
    ]
    .map(str::to_owned);

    let found = find_files(&place, &folder.0, &paths);

    let inside: Vec<_> = found
        .iter()
        .map(|file| file.as_ref().map(|file| file.inside.as_deref()))
        .collect();
    assert_eq!(
        inside,
        [
            Some(Some(FILE)),
            Some(Some(FILE)),
            Some(Some(FILE)),
            Some(None),
            Some(None),
            Some(None),
            None,
            None
        ]
    );
    let outside = found[3].as_ref().unwrap();
    assert_eq!(outside.path, secret.to_str().unwrap());
    assert!(outside.modified > 0);
}

#[test]
fn reads_images_and_nothing_else() {
    let folder = TestFolder::new("image");
    let image = folder.0.join("a.png");
    fs::write(&image, b"\x89PNG\0\0").unwrap();
    assert_eq!(read_image(&image).unwrap(), b"\x89PNG\0\0");
    let fake = folder.0.join("b.png");
    fs::write(&fake, "secret").unwrap();
    for file in [fake, folder.0.clone(), folder.0.join("missing.png")] {
        assert!(read_image(&file).is_err(), "read {}", file.display());
    }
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
    let place = |directory: PathBuf, path| list_directory(&directory, path).unwrap().path;
    assert_eq!(place(repo.clone(), None), "");
    assert_eq!(place(repo.clone(), Some("")), "");
    assert_eq!(place(repo.join("thư mục"), None), "thư mục");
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
    let app = "src/main/java/com/carson/social/coffice";
    for path in [
        &format!("{app}/api/v1/Api.java"),
        &format!("{app}/Application.java"),
        "src/main/resources/application.yml",
        "src/test/java/com/carson/ATest.java",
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
        [row("com.carson.social.coffice", app)]
    );
    assert_eq!(
        rows(Some(app)),
        [
            row("api.v1", &format!("{app}/api/v1")),
            row("Application.java", &format!("{app}/Application.java")),
        ]
    );
}

#[test]
fn copies_next_to_what_is_there_and_never_over_it() {
    let folder = TestFolder::new("copy");
    let repo = folder.repo();
    fs::set_permissions(repo.join(FILE), fs::Permissions::from_mode(0o755)).unwrap();
    fs::write(repo.join(".env"), "a").unwrap();
    let copy = |path: &str, to: &str| copy_entry(&repo, path, &repo, to);

    assert_eq!(copy(FILE, "").unwrap(), "tệp.ts");
    assert_eq!(copy(FILE, "thư mục").unwrap(), "thư mục/tệp copy.ts");
    assert_eq!(copy(FILE, "thư mục").unwrap(), "thư mục/tệp copy 2.ts");
    assert_eq!(copy(".env", "").unwrap(), ".env copy");
    let copied = repo.join("thư mục/tệp copy.ts");
    assert_eq!(fs::read_to_string(&copied).unwrap(), "một\r\nhai");
    assert_eq!(
        copied.metadata().unwrap().permissions().mode() & 0o777,
        0o755
    );

    // A folder with everything in it; links stay links.
    fs::create_dir(repo.join("thư mục/v1.2")).unwrap();
    symlink("../missing", repo.join("thư mục/v1.2/link")).unwrap();
    assert_eq!(copy("thư mục", "").unwrap(), "thư mục copy");
    let link = fs::read_link(repo.join("thư mục copy/v1.2/link")).unwrap();
    assert_eq!(link, PathBuf::from("../missing"));
    assert_eq!(
        copy("thư mục/v1.2", "thư mục").unwrap(),
        "thư mục/v1.2 copy"
    );

    for inside in ["thư mục", "thư mục/v1.2"] {
        assert!(copy("thư mục", inside).is_err(), "{inside}");
    }

    // From one project to another.
    let other = folder.0.join("other");
    fs::create_dir_all(other.join(".git")).unwrap();
    assert_eq!(copy_entry(&repo, FILE, &other, "").unwrap(), "tệp.ts");
    assert!(other.join("tệp.ts").exists());
}

#[test]
fn creates_files_and_folders_without_replacing_anything() {
    let folder = TestFolder::new("create");
    let repo = folder.repo();
    symlink("missing", repo.join("link")).unwrap();
    let create =
        |place: &str, name: &str, folder| create_entry(&repo, place, &[], name, folder, "");

    assert_eq!(create("", "a.ts", false).unwrap(), "a.ts");
    assert_eq!(fs::read_to_string(repo.join("a.ts")).unwrap(), "");
    assert_eq!(create("thư mục", "mới", true).unwrap(), "thư mục/mới");
    assert_eq!(
        create("thư mục/mới", "b.ts", false).unwrap(),
        "thư mục/mới/b.ts"
    );
    assert!(repo.join("thư mục/mới/b.ts").is_file());

    for is_folder in [false, true] {
        for name in ["tệp.ts", "mới"] {
            let error = create("thư mục", name, is_folder).unwrap_err();
            assert!(error.contains("already exists"), "{error}");
        }
        // Also not through a link that leads nowhere yet.
        assert!(create("", "link", is_folder).is_err());
        for name in ["", "  ", ".", "..", "x/y", "../x", ".git", ".GIT", "x\0"] {
            assert!(create("", name, is_folder).is_err(), "{name:?}");
        }
        for place in ["..", ".git", "no folder", FILE] {
            assert!(create(place, "x", is_folder).is_err(), "{place}");
        }
    }
    assert_eq!(fs::read_to_string(repo.join(FILE)).unwrap(), "một\r\nhai");
    assert!(!repo.join("missing").exists());
}

#[test]
fn creates_the_folders_above_a_new_file() {
    let folder = TestFolder::new("create-above");
    let repo = folder.repo();
    symlink(&folder.0, repo.join("up")).unwrap();
    let create = |above: &[&str], name: &str, is_folder, text: &str| {
        let above: Vec<String> = above.iter().map(|part| part.to_string()).collect();
        create_entry(&repo, "thư mục", &above, name, is_folder, text)
    };

    let path = "thư mục/com/shop/A.java";
    assert_eq!(
        create(&["com", "shop"], "A.java", false, "a\n"),
        Ok(path.to_owned())
    );
    assert_eq!(fs::read_to_string(repo.join(path)).unwrap(), "a\n");
    // Those that are there already are used, and nothing in them is replaced.
    assert!(create(&["com"], "order", true, "").is_ok());
    let error = create(&["com", "shop"], "A.java", false, "b").unwrap_err();
    assert!(error.contains("already exists"), "{error}");
    assert_eq!(fs::read_to_string(repo.join(path)).unwrap(), "a\n");

    // A wrong name leaves no folders behind.
    for (above, name) in [
        (["new", ".."], "a"),
        (["new", ""], "a"),
        (["new", "b"], ".git"),
    ] {
        assert!(create(&above, name, false, "").is_err());
    }
    assert!(!repo.join("thư mục/new").exists());
    // Neither a file nor a link can lead somewhere else.
    assert!(create(&["tệp.ts"], "a", false, "").is_err());
    assert!(create_entry(&repo, "", &["up".to_owned()], "a", false, "").is_err());
    assert!(create_entry(&repo, "", &[".git".to_owned()], "a", false, "").is_err());
    assert!(!folder.0.join("a").exists());
}

#[test]
fn renames_without_replacing_another_file() {
    let folder = TestFolder::new("rename");
    let repo = folder.repo();
    fs::write(repo.join("a.ts"), "a").unwrap();
    fs::write(repo.join("b.ts"), "b").unwrap();

    for name in [
        "b.ts", "", "  ", ".", "..", "x/y", "../a.ts", ".git", ".GIT", "x\0",
    ] {
        assert!(rename_entry(&repo, "a.ts", name).is_err(), "{name:?}");
    }
    assert_eq!(fs::read_to_string(repo.join("b.ts")).unwrap(), "b");

    // Only the case changes, which is the same file on most Macs.
    assert_eq!(rename_entry(&repo, "a.ts", "A.ts").unwrap(), "A.ts");
    let names: Vec<_> = list_directory(&repo, None)
        .unwrap()
        .entries
        .into_iter()
        .map(|entry| entry.name)
        .collect();
    assert_eq!(names, ["thư mục", "A.ts", "b.ts"]);
    assert_eq!(
        rename_entry(&repo, FILE, "mới.ts").unwrap(),
        "thư mục/mới.ts"
    );
    assert_eq!(rename_entry(&repo, "thư mục", "src").unwrap(), "src");
    assert!(repo.join("src/mới.ts").exists());
}

#[test]
fn moves_to_the_trash_and_leaves_what_a_link_leads_to() {
    let folder = TestFolder::new("trash");
    let repo = folder.repo();
    symlink(repo.join(FILE), repo.join("link.ts")).unwrap();

    let trashed = [
        trash_entry(&repo, "link.ts").unwrap(),
        trash_entry(&repo, "thư mục").unwrap(),
    ];

    assert!(repo.join("link.ts").symlink_metadata().is_err());
    assert!(!repo.join("thư mục").exists());
    assert!(trashed[0].is_symlink());
    assert!(trashed[1].join("tệp.ts").is_file());
    fs::remove_file(&trashed[0]).unwrap();
    fs::remove_dir_all(&trashed[1]).unwrap();
}

#[test]
fn changes_nothing_outside_of_the_project_or_in_git() {
    let folder = TestFolder::new("entries");
    let repo = folder.repo();
    symlink(&folder.0, repo.join("up")).unwrap();
    symlink(repo.join(".git"), repo.join("git-link")).unwrap();
    let absolute = folder.0.join("secret.txt");

    for path in [
        "",
        ".",
        "..",
        "../secret.txt",
        "thư mục/..",
        "up/secret.txt",
        absolute.to_str().unwrap(),
        ".git",
        ".GIT",
        ".git/config",
        "git-link/config",
        "missing.txt",
    ] {
        assert!(locate_entry(&repo, path).is_err(), "locate {path}");
        assert!(copy_entry(&repo, path, &repo, "").is_err(), "copy {path}");
        assert!(rename_entry(&repo, path, "x").is_err(), "rename {path}");
        assert!(trash_entry(&repo, path).is_err(), "trash {path}");
    }
    for to in ["..", "up", ".git", "git-link", "missing", FILE] {
        assert!(copy_entry(&repo, FILE, &repo, to).is_err(), "to {to}");
    }
    assert!(absolute.exists() && repo.join(".git/config").exists());
    // The link itself belongs to the project.
    assert!(locate_entry(&repo, "up").unwrap().is_symlink());
}
