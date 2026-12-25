use work_noti::is_own_page;

/// The menu of the web view can open a link in place of the page it is on.
#[test]
fn a_window_never_leaves_its_own_page() {
    let is_own = |url: &str| is_own_page(&url.parse().unwrap());
    for url in [
        "tauri://localhost",
        "tauri://localhost/index.html",
        "tauri://localhost/notes.html",
        "http://localhost:1420/cli.html",
        "about:blank",
    ] {
        assert!(is_own(url), "{url}");
    }
    for url in [
        "https://example.test/",
        "https://example.test/notes.html",
        "tauri://localhost/Other.md",
        "file:///etc/hosts",
        "http://localhost.example.test/index.html",
        // Other programs on this Mac.
        "http://localhost:8500/?x=1",
        "http://localhost/index.html",
        "https://localhost:1420/index.html",
    ] {
        assert!(!is_own(url), "{url}");
    }
}
