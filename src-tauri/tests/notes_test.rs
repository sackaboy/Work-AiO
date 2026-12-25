//! The files of a vault, and the links, tags and words in them.

use std::{
    fs,
    os::unix::fs::{MetadataExt, PermissionsExt, symlink},
    path::{Path, PathBuf},
};

use work_noti::{
    notes::{
        create_folder,
        index::{Index, Moved, Note},
        vault,
    },
    repository::Repository,
};

struct Folder(PathBuf);

impl Folder {
    fn new(files: &[(&str, &str)]) -> Self {
        let path = std::env::temp_dir().join(format!("carson-notes-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        let folder = Self(path.canonicalize().unwrap());
        for (path, text) in files {
            let file = folder.0.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        }
        folder
    }

    fn read(&self, path: &str) -> String {
        fs::read_to_string(self.0.join(path)).unwrap()
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn paths(root: &Path) -> Vec<String> {
    let entries = vault::list(root).unwrap();
    entries.into_iter().map(|entry| entry.path).collect()
}

#[test]
fn lists_what_is_visible() {
    let vault = Folder::new(&[
        ("b.md", ""),
        ("Folder/a.md", ""),
        ("Folder/picture.png", ""),
        (".obsidian/plugins/x/data.json", "secret"),
        (".hidden.md", ""),
    ]);
    symlink("/etc", vault.0.join("etc")).unwrap();
    assert_eq!(
        paths(&vault.0),
        ["Folder", "Folder/a.md", "Folder/picture.png", "b.md"]
    );
}

#[test]
fn never_leaves_the_vault_or_touches_hidden_files() {
    let outside = Folder::new(&[("secret.md", "secret")]);
    let vault = Folder::new(&[("a.md", "a"), (".git/config.md", "x")]);
    symlink(&outside.0, vault.0.join("out")).unwrap();
    symlink(outside.0.join("secret.md"), vault.0.join("link.md")).unwrap();
    symlink(vault.0.join(".git"), vault.0.join("git")).unwrap();
    let absolute = outside.0.join("secret.md");

    for path in [
        "../secret.md",
        "Folder/../../secret.md",
        "out/secret.md",
        "link.md",
        ".git/config.md",
        "git/config.md",
        absolute.to_str().unwrap(),
    ] {
        assert!(vault::read_note(&vault.0, path).is_err(), "read {path}");
        assert!(
            vault::write_note(&vault.0, path, "changed", None).is_err(),
            "write {path}"
        );
        assert!(vault::read_attachment(&vault.0, path).is_err(), "{path}");
    }
    for path in [
        "../new.md",
        "out/new.md",
        ".git/new.md",
        "git/new.md",
        "x/.y/new.md",
    ] {
        assert!(vault::create_note(&vault.0, path, "").is_err(), "{path}");
        assert!(vault::move_entry(&vault.0, "a.md", path).is_err(), "{path}");
    }
    assert!(vault::trash(&vault.0, "").is_err());
    assert_eq!(outside.read("secret.md"), "secret");
    assert_eq!(fs::read_dir(&outside.0).unwrap().count(), 1);
    assert_eq!(vault.read(".git/config.md"), "x");
}

#[test]
fn saves_only_over_the_version_that_was_read() {
    let vault = Folder::new(&[("Ghi chú.md", "một")]);
    let note = vault::read_note(&vault.0, "Ghi chú.md").unwrap();
    assert_eq!(note.text, "một");
    let next = vault::write_note(&vault.0, "Ghi chú.md", "hai", Some(&note.version)).unwrap();
    assert!(next.is_some());
    let late = vault::write_note(&vault.0, "Ghi chú.md", "ba", Some(&note.version)).unwrap();
    assert_eq!(late, None);
    assert_eq!(vault.read("Ghi chú.md"), "hai");
}

#[test]
fn saving_replaces_the_file_as_a_whole_and_keeps_what_belongs_to_it() {
    let vault = Folder::new(&[("a.md", "old")]);
    let file = vault.0.join("a.md");
    fs::set_permissions(&file, fs::Permissions::from_mode(0o640)).unwrap();
    let tagged = std::process::Command::new("/usr/bin/xattr")
        .args(["-w", "carson.test", "kept"])
        .arg(&file)
        .status();
    assert!(tagged.unwrap().success());
    let before = file.metadata().unwrap();
    // Whoever has the old file open still reads all of it: nothing was cut off in between.
    let mut open = fs::File::open(&file).unwrap();

    vault::write_note(&vault.0, "a.md", "new", None).unwrap();
    let mut seen = String::new();
    std::io::Read::read_to_string(&mut open, &mut seen).unwrap();
    assert_eq!((seen.as_str(), vault.read("a.md").as_str()), ("old", "new"));
    let after = file.metadata().unwrap();
    assert_eq!(after.mode() & 0o777, 0o640);
    assert_eq!(after.created().unwrap(), before.created().unwrap());
    let tag = std::process::Command::new("/usr/bin/xattr")
        .args(["-p", "carson.test"])
        .arg(&file)
        .output();
    assert_eq!(tag.unwrap().stdout, b"kept\n");
    // Nothing is left behind, also when saving fails.
    fs::set_permissions(&file, fs::Permissions::from_mode(0o440)).unwrap();
    assert!(vault::write_note(&vault.0, "a.md", "x", None).is_err());
    assert_eq!(vault.read("a.md"), "new");
    fs::set_permissions(&file, fs::Permissions::from_mode(0o640)).unwrap();
    // Locked in Finder.
    let lock = |flag| {
        let mut change = std::process::Command::new("/usr/bin/chflags");
        assert!(change.arg(flag).arg(&file).status().unwrap().success());
    };
    lock("uchg");
    let saved = vault::write_note(&vault.0, "a.md", "x", None);
    lock("nouchg");
    assert!(saved.is_err());
    assert_eq!(fs::read_dir(&vault.0).unwrap().count(), 1);
}

#[test]
fn makes_and_moves_without_replacing() {
    let vault = Folder::new(&[("a.md", "a"), ("b.md", "b"), ("Folder/c.md", "c")]);
    vault::create_note(&vault.0, "New/Deep/d.md", "d").unwrap();
    assert_eq!(vault.read("New/Deep/d.md"), "d");
    assert!(vault::create_note(&vault.0, "a.md", "x").is_err());
    assert!(vault::create_note(&vault.0, "a.txt", "x").is_err());
    for name in ["a#b.md", "a|b.md", "[a].md", ".md", " .md", " a.md"] {
        assert!(vault::create_note(&vault.0, name, "").is_err(), "{name}");
    }
    assert!(vault::move_entry(&vault.0, "a.md", "b.md").is_err());
    assert!(vault::move_entry(&vault.0, "a.md", "a.txt").is_err());
    assert!(vault::move_entry(&vault.0, "Folder", "Folder/Inner").is_err());
    vault::move_entry(&vault.0, "a.md", "A.md").unwrap();
    assert!(paths(&vault.0).contains(&"A.md".to_owned()));
    assert_eq!(
        (vault.read("A.md"), vault.read("b.md")),
        ("a".into(), "b".into())
    );
}

#[test]
fn moves_what_has_a_name_that_links_cannot_have() {
    let vault = Folder::new(&[("[Draft] C#.md", "x"), ("Folder/a.md", "")]);
    vault::move_entry(&vault.0, "[Draft] C#.md", "Folder/[Draft] C#.md").unwrap();
    assert_eq!(vault.read("Folder/[Draft] C#.md"), "x");
    assert!(vault::move_entry(&vault.0, "Folder/a.md", "Folder/b#.md").is_err());
    assert!(vault::move_entry(&vault.0, "Folder/a.md", "../a.md").is_err());
}

#[test]
fn a_heading_in_a_link_is_no_tag() {
    let note = Note::parse("[Jump](#Setup) [x](<a.md#Part>) (#real)".to_owned());
    let tags: Vec<&str> = note.tags.iter().map(String::as_str).collect();
    assert_eq!(tags, ["real"]);
}

#[test]
fn reads_links_tags_and_properties() {
    let note = Note::parse(
        "---\ntags: [work, \"plan/2026\"]\naliases:\n  - Kế hoạch\n  - Plan\nup: \"[[Home]]\"\n---\n\
         # Title #1\n\
         See [[Note]], [[Folder/Other#Part|this]] and ![[picture.png]]. #việc #not-a-1\n\
         | [[Table\\|alias]] | [web](https://a.b/c.md) | [file](My%20note.md#x) |\n\
         `[[code]]` ``a ` [[code]]`` http://a.b/#nope\n\
         ```\n[[code]] #code\n```\n\
         > ```js\n> [[code]]\n> ```\n\
         [[After]]\n"
            .to_owned(),
    );
    let links: Vec<(&str, usize)> = note
        .links
        .iter()
        .map(|link| (link.target.as_str(), link.line))
        .collect();
    assert_eq!(
        links,
        [
            ("Home", 6),
            ("Note", 9),
            ("Folder/Other", 9),
            ("picture.png", 9),
            ("Table", 10),
            ("After", 18),
            ("My note.md", 10),
        ]
    );
    let tags: Vec<&str> = note.tags.iter().map(String::as_str).collect();
    assert_eq!(tags, ["not-a-1", "plan/2026", "việc", "work"]);
    assert_eq!(note.aliases, ["Kế hoạch", "Plan"]);
}

#[test]
fn follows_links_as_obsidian_does() {
    // The name on disk has its accents apart, as some programs write it.
    let vault = Folder::new(&[
        ("Note.md", ""),
        ("Deep/Er/Same.md", ""),
        ("A/Same.md", ""),
        ("B/Same.md", ""),
        ("B/from.md", ""),
        ("Gia\u{323}\u{302}.md", ""),
        ("B/picture.png", ""),
    ]);
    let snapshot = Index::default().read(&vault.0).unwrap();
    let places = &snapshot.places;
    let to = |target: &str| places.resolve("B/from.md", target, true);
    assert_eq!(to("note"), Some("Note.md"));
    assert_eq!(to("Note.md"), Some("Note.md"));
    assert_eq!(to("Same"), Some("B/Same.md"));
    assert_eq!(to("Er/Same"), Some("Deep/Er/Same.md"));
    assert_eq!(places.resolve("Note.md", "Same", true), Some("A/Same.md"));
    assert_eq!(to("Gi\u{1ead}").is_some(), true);
    assert_eq!(to("picture.png"), Some("B/picture.png"));
    assert_eq!(to("picture"), None);
    assert_eq!(to(""), Some("B/from.md"));
    let markdown = |target: &str| places.resolve("B/from.md", target, false);
    assert_eq!(markdown("../Note.md"), Some("Note.md"));
    assert_eq!(markdown("Same.md"), Some("B/Same.md"));
    assert_eq!(markdown("../../Note.md"), None);
}

#[test]
fn renaming_changes_only_links_that_would_break() {
    let vault = Folder::new(&[
        ("Old.md", "to myself [[Old#Part]]"),
        (
            "a.md",
            "[[Old]] [[old#Part|text]] ![[Old]] `[[Old]]` [x](Old.md#Part) [[Other]]",
        ),
        ("Folder/b.md", "[x](../Old.md) [[Old]]"),
        ("Other.md", "[[a]]"),
    ]);
    let index = Index::default();
    let moved = index
        .move_entry(&vault.0, "Old.md", "Folder/Tên mới.md")
        .unwrap();
    assert_eq!(
        moved,
        Moved {
            updated: vec![
                "Folder/b.md".into(),
                "Folder/Tên mới.md".into(),
                "a.md".into()
            ],
            failed: vec![],
        }
        .sorted()
    );
    assert_eq!(
        vault.read("a.md"),
        "[[Tên mới]] [[Tên mới#Part|text]] ![[Tên mới]] `[[Old]]` [x](Folder/Tên%20mới.md#Part) [[Other]]"
    );
    assert_eq!(vault.read("Folder/b.md"), "[x](Tên%20mới.md) [[Tên mới]]");
    assert_eq!(
        vault.read("Folder/Tên mới.md"),
        "to myself [[Tên mới#Part]]"
    );
    assert_eq!(vault.read("Other.md"), "[[a]]");

    // A name says enough after a folder moves; a path does not.
    fs::write(vault.0.join("Other.md"), "[[b]] [[Folder/b]]").unwrap();
    index.move_entry(&vault.0, "Folder", "New").unwrap();
    assert_eq!(vault.read("Other.md"), "[[b]] [[b]]");
    assert_eq!(vault.read("New/b.md"), "[x](Tên%20mới.md) [[Tên mới]]");
}

trait Sorted {
    fn sorted(self) -> Self;
}

impl Sorted for Moved {
    /// In the order of the paths before the move.
    fn sorted(mut self) -> Self {
        self.updated.sort_by_key(|path| match path.as_str() {
            "Folder/Tên mới.md" => "Old.md".to_owned(),
            path => path.to_owned(),
        });
        self
    }
}

#[test]
fn a_note_never_grows_beyond_what_can_be_read() {
    let folder = Folder::new(&[("a.md", "short")]);
    let huge = "x".repeat(2 * 1024 * 1024 + 1);
    let error = vault::write_note(&folder.0, "a.md", &huge, None).unwrap_err();
    assert!(error.contains("2 MB"), "{error}");
    assert_eq!(folder.read("a.md"), "short");
    assert!(vault::create_note(&folder.0, "b.md", &huge).is_err());
    assert_eq!(paths(&folder.0), ["a.md"]);
    vault::write_note(&folder.0, "a.md", &huge[1..], None).unwrap();
    assert!(vault::read_note(&folder.0, "a.md").is_ok());
}

#[test]
fn a_link_can_have_brackets_in_its_address() {
    let vault = Folder::new(&[
        ("Note (1).md", ""),
        (
            "a.md",
            "([x](Note%20(1).md#part)) [y](https://a.b/c_(d)) #tag",
        ),
    ]);
    Index::default()
        .move_entry(&vault.0, "Note (1).md", "New.md")
        .unwrap();
    assert_eq!(
        vault.read("a.md"),
        "([x](New.md#part)) [y](https://a.b/c_(d)) #tag"
    );
}

#[test]
fn code_in_a_quote_ends_with_the_quote() {
    let note = Note::parse("> [!note]\n> ```\n> [[code]]\n\n[[A]] #tag\n".to_owned());
    assert_eq!(note.links.len(), 1);
    assert_eq!(note.links[0].target, "A");
    assert_eq!(note.tags.iter().collect::<Vec<_>>(), ["tag"]);
}

/// Windows programs begin a file with a sign that says how it is encoded.
#[test]
fn a_note_can_begin_with_a_byte_order_mark() {
    let start = "\u{feff}---\ntags: [a]\nup: \"[[Old]]\"\n---\n";
    let note = Note::parse(start.to_owned());
    assert_eq!(note.tags.iter().collect::<Vec<_>>(), ["a"]);
    let vault = Folder::new(&[("Old.md", ""), ("a.md", start)]);
    Index::default()
        .move_entry(&vault.0, "Old.md", "New.md")
        .unwrap();
    assert_eq!(vault.read("a.md"), start.replace("Old", "New"));
}

#[test]
fn code_in_lists_and_indented_code_ends_where_it_should() {
    let text = "- ```bash\n  ls [[code]]\n  ```\n\n1. ~~~\n   [[code]]\n   ~~~\nxem [[Kế hoạch]] #du-an\n\n    [[code]] #code\n\n    [[code]]\ntext\n    [[same paragraph]]\n\n- item\n\n    [[in the item]]\n";
    let note = Note::parse(text.to_owned());
    let links: Vec<_> = note.links.iter().map(|link| link.target.as_str()).collect();
    assert_eq!(links, ["Kế hoạch", "same paragraph", "in the item"]);
    assert_eq!(note.tags.iter().collect::<Vec<_>>(), ["du-an"]);

    // Properties have links, and end before the code below them.
    for start in [
        "---\ntags:\n  - a\n\n    x: \"[[a]]\"\n---\n\n",
        "---\nx: \"[[a]]\"\n---\n",
    ] {
        let note = Note::parse(format!("{start}    [[code]]\n"));
        let links: Vec<_> = note.links.iter().map(|link| link.target.as_str()).collect();
        assert_eq!(links, ["a"]);
    }

    let vault = Folder::new(&[("Old.md", ""), ("a.md", "[[Old]]\n\n    [[Old]]\n")]);
    Index::default()
        .move_entry(&vault.0, "Old.md", "New.md")
        .unwrap();
    assert_eq!(vault.read("a.md"), "[[New]]\n\n    [[Old]]\n");
}

#[test]
fn the_shortest_path_is_counted_in_letters_as_in_the_window() {
    let vault = Folder::new(&[
        ("Dự án/Plan.md", ""),
        ("Archive/Plan.md", ""),
        ("Other/a.md", "[[Plan]]"),
    ]);
    let snapshot = Index::default().read(&vault.0).unwrap();
    assert_eq!(
        snapshot.places.resolve("Other/a.md", "Plan", true),
        Some("Dự án/Plan.md")
    );
}

#[test]
fn a_note_that_could_not_be_read_is_tried_again() {
    let vault = Folder::new(&[("Old.md", ""), ("a.md", "[[Old]]")]);
    let file = vault.0.join("a.md");
    let index = Index::default();
    let allow = |mode| fs::set_permissions(&file, fs::Permissions::from_mode(mode)).unwrap();
    allow(0o000);
    let first = index.read(&vault.0).unwrap();
    assert!(first.notes["a.md"].links.is_empty());
    let moved = index.move_entry(&vault.0, "Old.md", "New.md").unwrap();
    assert_eq!(
        (moved.updated.len(), moved.failed),
        (0, vec!["a.md".into()])
    );
    let unread = index.read(&vault.0).unwrap();
    allow(0o644);
    // The file itself is the same as before.
    let second = index.read(&vault.0).unwrap();
    assert_ne!(second.version, unread.version);
    assert_eq!(second.notes["a.md"].links.len(), 1);
}

#[test]
fn a_moved_note_keeps_its_own_links() {
    let vault = Folder::new(&[
        ("A/note.md", "[[Same]] [x](Same.md)"),
        ("A/Same.md", ""),
        ("B/Same.md", ""),
    ]);
    Index::default()
        .move_entry(&vault.0, "A/note.md", "B/note.md")
        .unwrap();
    assert_eq!(vault.read("B/note.md"), "[[A/Same]] [x](../A/Same.md)");
}

#[test]
fn lists_backlinks_with_their_lines() {
    let vault = Folder::new(&[
        ("Target.md", "[[Target]]"),
        (
            "a.md",
            "first\n- see [[Target|it]] and [[Target]]\n\n[[target#x]]",
        ),
        ("b.md", "`[[Target]]`"),
    ]);
    let found = Index::default()
        .read(&vault.0)
        .unwrap()
        .backlinks("Target.md");
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].path, "a.md");
    let lines: Vec<(usize, &str)> = found[0]
        .lines
        .iter()
        .map(|line| (line.line, line.text.as_str()))
        .collect();
    assert_eq!(
        lines,
        [
            (2, "- see [[Target|it]] and [[Target]]"),
            (4, "[[target#x]]")
        ]
    );
}

#[test]
fn searches_with_and_without_accents() {
    let vault = Folder::new(&[
        (
            "Đơn hàng.md",
            "---\ntags: work/orders\n---\nHủy đơn hàng khi quá hạn",
        ),
        (
            "Folder/khác.md",
            "một dòng\n  don hang cũ, xem ĐƠN HÀNG 😀 mới #work",
        ),
        ("empty.md", "nothing here"),
    ]);
    let snapshot = Index::default().read(&vault.0).unwrap();
    let search = |query: &str| -> Vec<String> {
        let found = snapshot.search(query, 10);
        found.hits.into_iter().map(|hit| hit.path).collect()
    };
    assert_eq!(search("don hang"), ["Đơn hàng.md", "Folder/khác.md"]);
    assert_eq!(search("đơn hàng"), ["Đơn hàng.md", "Folder/khác.md"]);
    assert_eq!(search("hủy"), ["Đơn hàng.md"]);
    assert_eq!(search("\"đơn hàng khi\""), ["Đơn hàng.md"]);
    assert_eq!(search("hàng -hạn"), ["Folder/khác.md"]);
    assert_eq!(search("tag:work").len(), 2);
    assert_eq!(search("tag:#work/orders"), ["Đơn hàng.md"]);
    assert_eq!(search("tag:wor"), Vec::<String>::new());
    assert_eq!(search("path:folder don"), ["Folder/khác.md"]);
    assert_eq!(search("  "), Vec::<String>::new());

    let found = snapshot.search("đơn", 10);
    let hit = found.hits.iter().find(|hit| hit.path == "Folder/khác.md");
    let line = &hit.unwrap().matches[0];
    let units: Vec<u16> = line.text.encode_utf16().collect();
    assert_eq!(line.line, 2);
    assert_eq!(
        String::from_utf16(&units[line.from..line.to]).unwrap(),
        "ĐƠN"
    );
}

#[test]
fn cuts_long_lines_around_the_match() {
    let long = format!("{} tìm thấy {}", "é".repeat(400), "ớ".repeat(400));
    let vault = Folder::new(&[("a.md", &long)]);
    let found = Index::default()
        .read(&vault.0)
        .unwrap()
        .search("tìm thấy", 10);
    let line = &found.hits[0].matches[0];
    let units: Vec<u16> = line.text.encode_utf16().collect();
    assert!(units.len() < 300);
    // The words are looked for one by one, and the first one is marked.
    assert_eq!(
        String::from_utf16(&units[line.from..line.to]).unwrap(),
        "tìm"
    );
}

#[test]
fn notices_what_changed() {
    let vault = Folder::new(&[("a.md", "one")]);
    let index = Index::default();
    let first = index.read(&vault.0).unwrap();
    assert_eq!(index.read(&vault.0).unwrap().version, first.version);
    fs::write(vault.0.join("a.md"), "two #new").unwrap();
    let second = index.read(&vault.0).unwrap();
    assert_ne!(second.version, first.version);
    assert!(second.notes["a.md"].tags.contains("new"));
}

#[test]
fn vaults_keep_apart_by_name_and_are_only_taken_off_the_list() {
    let (one, two) = (Folder::new(&[]), Folder::new(&[]));
    let first = create_folder(&one.0, "Ghi chú").unwrap();
    let second = create_folder(&two.0, "Ghi chú").unwrap();
    assert!(create_folder(&one.0, "Ghi chú").is_err());
    for name in ["", "..", ".x", "a/b", "../x"] {
        assert!(create_folder(&one.0, name).is_err(), "{name}");
    }

    let repository = Repository::in_memory().unwrap();
    let a = repository.add_vault(&first).unwrap();
    let b = repository.add_vault(&second).unwrap();
    assert_eq!(repository.add_vault(&first).unwrap(), a);
    assert_eq!((a.name.as_str(), b.name.as_str()), ("Ghi chú", "Ghi chú 2"));
    repository.remove_vault(b.id).unwrap();
    assert!(second.is_dir());
    assert!(repository.vault(b.id).is_err());
    assert_ne!(repository.add_vault(&second).unwrap().id, b.id);
}
