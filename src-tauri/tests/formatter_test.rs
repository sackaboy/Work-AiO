use std::{
    fs,
    os::unix::fs::{PermissionsExt, symlink},
    path::PathBuf,
};

use work_noti::formatter::Formatter;

/// A project, a folder for the formatter, and a program instead of IntelliJ.
struct TestFolder(PathBuf);

impl TestFolder {
    fn new(name: &str) -> Self {
        let path =
            std::env::temp_dir().join(format!("carson-formatter-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(path.join("repo/.git")).unwrap();
        fs::create_dir_all(path.join("repo/src/lõi")).unwrap();
        fs::write(path.join("repo/src/lõi/A.java"), "saved").unwrap();
        fs::write(path.join("repo/.editorconfig"), "outer").unwrap();
        fs::write(path.join("repo/src/lõi/.editorconfig"), "inner").unwrap();
        fs::write(path.join("secret"), "secret").unwrap();
        symlink(
            path.join("secret"),
            path.join("repo/src").join(".editorconfig"),
        )
        .unwrap();
        Self(path)
    }

    fn repo(&self) -> PathBuf {
        self.0.join("repo")
    }

    /// `script` gets the file as `$file`, and the style as `$style`.
    fn with(&self, script: &str) -> Formatter {
        let program = self.0.join("idea");
        let text = format!(
            "#!/bin/sh\n[ \"$1 $2 $3 $4\" = 'format -charset UTF-8 -s' ] || exit 9\nstyle=$5 file=$6\n{script}\n"
        );
        fs::write(&program, text).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
        Formatter::with_program(self.0.join("cache"), program)
    }
}

impl Drop for TestFolder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

const FILE: &str = "src/lõi/A.java";

#[test]
fn gives_the_text_on_screen_with_the_settings_of_the_project() {
    let folder = TestFolder::new("text");
    let formatter = folder.with(
        "top=$(dirname \"$file\")\n\
         printf ' %s' \"$(cat \"$style\")\" \"$(cat \"$top/.editorconfig\")\" \"$(cat \"$top/../../.editorconfig\")\" >> \"$file\"\n\
         [ -e \"$top/../.editorconfig\" ] && printf ' link' >> \"$file\"\n\
         grep -q \"^idea.config.path=.*/cache/config$\" \"$IDEA_PROPERTIES\" || exit 8\n\
         echo \"Formatting $file...OK\"",
    );
    // The project may be a folder inside of the repository.
    for directory in [folder.repo(), folder.repo().join("src")] {
        let text = formatter.format(&directory, FILE, "một", "<style/>");
        assert_eq!(text.unwrap(), "một <style/> inner outer");
    }
    assert_eq!(
        fs::read_to_string(folder.repo().join(FILE)).unwrap(),
        "saved"
    );
    assert!(!folder.0.join("cache/work").exists());
}

#[test]
fn says_why_it_could_not() {
    let folder = TestFolder::new("why");
    let error = |script: &str| {
        folder
            .with(script)
            .format(&folder.repo(), FILE, "", "")
            .unwrap_err()
    };
    let skipped = error("echo \"Formatting $file...Skipped, not supported.\"");
    assert!(skipped.contains("this kind of file"), "{skipped}");
    let failed = error("echo; echo 'Bad style' >&2; exit 1");
    assert!(failed.ends_with(": Bad style"), "{failed}");
    // It can end well without having done anything.
    assert!(error("exit 0").contains("could not"));
}

#[test]
fn only_for_files_of_the_project() {
    let folder = TestFolder::new("outside");
    let formatter = folder.with("echo ...OK");
    for path in ["../secret", ".git/config", "gone.java"] {
        assert!(
            formatter.format(&folder.repo(), path, "", "").is_err(),
            "{path}"
        );
    }
}

/// Run it with `cargo test --test formatter_test -- --ignored`.
#[test]
#[ignore = "needs IntelliJ IDEA in Applications"]
fn reformats_with_intellij() {
    let folder = TestFolder::new("intellij");
    for config in [
        ".editorconfig",
        "src/.editorconfig",
        "src/lõi/.editorconfig",
    ] {
        fs::remove_file(folder.repo().join(config)).unwrap();
    }
    let google = include_str!("../../src/cli/google-java-style.xml");
    let formatter = Formatter::new(folder.0.join("cache"));
    let code = "class A{\n      String a( int b ){return \"ế\"+b;}\n}\n";
    let format = |style: &str| formatter.format(&folder.repo(), FILE, code, style);
    let expected = |indent: &str| {
        format!(
            "class A {{\n\n{indent}String a(int b) {{\n{indent}{indent}return \"ế\" + b;\n{indent}}}\n}}\n"
        )
    };
    assert_eq!(format(google).unwrap(), expected("  "));
    // What the project says goes first, unless the style turns that off.
    let config = "root = true\n[*]\nindent_style = space\nindent_size = 3\n";
    fs::write(folder.repo().join(".editorconfig"), config).unwrap();
    assert_eq!(format(google).unwrap(), expected("   "));
    let off =
        "<editorconfig><option name=\"ENABLED\" value=\"false\" /></editorconfig></code_scheme>";
    assert_eq!(
        format(&google.replace("</code_scheme>", off)).unwrap(),
        expected("  ")
    );
}
