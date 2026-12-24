//! Finding and copying vaults of Obsidian.

use std::{
    fs,
    os::unix::fs::{PermissionsExt, symlink},
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

use serde_json::json;
use work_noti::notes::obsidian::{find_vaults, import};

struct Folder(PathBuf);

impl Folder {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("carson-import-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path.canonicalize().unwrap())
    }

    fn write(&self, path: &str, text: &str) -> PathBuf {
        let file = self.0.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, text).unwrap();
        file
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Every file with its content, hidden ones too.
fn everything(folder: &Path) -> Vec<(String, String)> {
    let mut found = Vec::new();
    let mut folders = vec![folder.to_owned()];
    while let Some(place) = folders.pop() {
        for entry in fs::read_dir(place).unwrap().flatten() {
            let path = entry.path();
            if path.is_symlink() {
                continue;
            }
            if path.is_dir() {
                folders.push(path);
                continue;
            }
            let name = path.strip_prefix(folder).unwrap();
            found.push((
                name.to_str().unwrap().to_owned(),
                fs::read_to_string(&path).unwrap_or_default(),
            ));
        }
    }
    found.sort();
    found
}

#[test]
fn finds_the_vaults_that_still_exist() {
    let home = Folder::new();
    assert_eq!(find_vaults(&home.0).unwrap(), []);

    home.write("Notes/Work/a.md", "");
    home.write("Notes/Work/Folder/b.md", "");
    home.write("Notes/Work/picture.png", "");
    let list = json!({"vaults": {
        "aa": {"path": home.0.join("Notes/Work"), "ts": 1, "open": true},
        "bb": {"path": home.0.join("Gone"), "ts": 2},
        "cc": {"ts": 3},
    }, "cli": true});
    let settings = "Library/Application Support/obsidian/obsidian.json";
    home.write(settings, &list.to_string());
    let found = find_vaults(&home.0).unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(
        (found[0].id.as_str(), found[0].name.as_str(), found[0].notes),
        ("aa", "Work", 2)
    );

    home.write(settings, "{ broken");
    assert!(find_vaults(&home.0).is_err());
}

#[test]
fn copies_notes_but_no_secrets_and_leaves_the_original_alone() {
    let (from, place) = (Folder::new(), Folder::new());
    let note = from.write("Vault/Thư mục/Ghi chú.md", "nội dung");
    let old = SystemTime::UNIX_EPOCH + Duration::from_secs(1_600_000_000);
    let file = fs::File::options().write(true).open(&note).unwrap();
    file.set_modified(old).unwrap();
    from.write("Vault/board.canvas", "{}");
    from.write("Vault/.obsidian/daily-notes.json", "{\"folder\":\"Days\"}");
    from.write("Vault/.obsidian/plugins/rest/data.json", "secret");
    from.write("Vault/.obsidian/workspace.json", "{}");
    from.write("Vault/.git/config", "secret");
    from.write("Vault/.trash/old.md", "deleted");
    from.write("Vault/.env", "secret");
    symlink("/etc", from.0.join("Vault/etc")).unwrap();
    let before = everything(&from.0);

    let copied = import(&from.0.join("Vault"), &place.0.join("Carson Notes")).unwrap();
    assert_eq!(copied.path, place.0.join("Carson Notes/Vault"));
    assert_eq!(copied.skipped, ["etc"]);
    let names: Vec<String> = everything(&copied.path)
        .into_iter()
        .map(|(name, _)| name)
        .collect();
    assert_eq!(
        names,
        [
            ".obsidian/daily-notes.json",
            "Thư mục/Ghi chú.md",
            "board.canvas"
        ]
    );
    let copy = copied.path.join("Thư mục/Ghi chú.md");
    assert_eq!(copy.metadata().unwrap().modified().unwrap(), old);
    assert_eq!(everything(&from.0), before);

    // Again: a second copy, and the first one stays as it is.
    fs::write(&copy, "changed").unwrap();
    let again = import(&from.0.join("Vault"), &place.0.join("Carson Notes")).unwrap();
    assert_eq!(again.path, place.0.join("Carson Notes/Vault 2"));
    assert_eq!(fs::read_to_string(&copy).unwrap(), "changed");
}

#[test]
fn leaves_nothing_behind_when_copying_stops() {
    let (from, place) = (Folder::new(), Folder::new());
    from.write("Vault/a.md", "a");
    let locked = from.write("Vault/z.md", "z");
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
    let error = import(&from.0.join("Vault"), &place.0).unwrap_err();
    assert!(error.contains("z.md"), "{error}");
    assert_eq!(fs::read_dir(&place.0).unwrap().count(), 0);

    assert!(import(&from.0.join("Vault"), &from.0.join("Vault/Inner")).is_err());
}
