fn main() {
    // Claude Code and Codex start the app like this to work with the notes.
    if std::env::args().nth(1).as_deref() == Some(work_noti::notes::agents::SERVER_ARGUMENT) {
        return work_noti::mcp::server::run();
    }
    work_noti::run();
}
