use work_noti::{
    models::EventKind,
    notify::{ClickAction, click_action},
    repository::Repository,
    settings::OpenTarget,
};

const URL: &str = "https://jira.example.test/browse/PROJ-1";

#[test]
fn app_target_shows_the_ticket_in_the_app() {
    let action = click_action(OpenTarget::App, Some(EventKind::NewComment), "PROJ-1", URL);
    assert_eq!(action, ClickAction::ShowTicket("PROJ-1".to_owned()));
}

#[test]
fn browser_target_opens_the_link() {
    let action = click_action(
        OpenTarget::Browser,
        Some(EventKind::NewComment),
        "PROJ-1",
        URL,
    );
    assert_eq!(action, ClickAction::OpenBrowser(URL.to_owned()));
}

#[test]
fn browser_target_without_a_link_falls_back_to_the_app() {
    let action = click_action(
        OpenTarget::Browser,
        Some(EventKind::NewComment),
        "PROJ-1",
        "",
    );
    assert_eq!(action, ClickAction::ShowTicket("PROJ-1".to_owned()));
}

#[test]
fn wiki_and_summary_notifications_open_activity_in_the_app() {
    let wiki = click_action(
        OpenTarget::App,
        Some(EventKind::ConfluenceMention),
        "123",
        URL,
    );
    assert_eq!(wiki, ClickAction::ShowActivity);
    let summary = click_action(OpenTarget::App, Some(EventKind::NewAssignment), "", "");
    assert_eq!(summary, ClickAction::ShowActivity);
    assert_eq!(
        click_action(OpenTarget::App, None, "", ""),
        ClickAction::ShowActivity
    );
}

#[test]
fn non_http_links_are_never_opened_in_the_browser() {
    let action = click_action(OpenTarget::Browser, None, "", "file:///etc/passwd");
    assert_eq!(action, ClickAction::ShowActivity);
}

#[test]
fn open_target_defaults_to_app_and_persists() {
    let repository = Repository::in_memory().unwrap();
    assert_eq!(repository.open_target().unwrap(), OpenTarget::App);
    repository.set_open_target(OpenTarget::Browser).unwrap();
    assert_eq!(repository.open_target().unwrap(), OpenTarget::Browser);
    repository.set_open_target(OpenTarget::App).unwrap();
    assert_eq!(repository.open_target().unwrap(), OpenTarget::App);
}
