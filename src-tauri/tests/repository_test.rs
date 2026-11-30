use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::Connection;
use work_noti::{
    bookmarks::{BookmarkAction, resolve_action},
    credentials::ConnectionKind,
    models::{BookmarkKind, DomainEvent, EventKind},
    repository::{BookmarkDraft, Repository},
};

fn draft(kind: BookmarkKind, title: &str, target: &str, folder_id: Option<i64>) -> BookmarkDraft {
    BookmarkDraft {
        folder_id,
        kind,
        title: title.to_owned(),
        target: target.to_owned(),
    }
}

#[test]
fn rejects_empty_jql_bookmark() {
    let repository = Repository::in_memory().unwrap();
    let result = repository.save_bookmark(BookmarkDraft {
        folder_id: None,
        kind: BookmarkKind::JiraJql,
        title: "Empty query".to_owned(),
        target: "   ".to_owned(),
    });

    assert_eq!(result.unwrap_err(), "JQL bookmark cannot be empty");
}

#[test]
fn snapshot_round_trips_event_fingerprints() {
    let repository = Repository::in_memory().unwrap();
    let event = DomainEvent {
        kind: EventKind::NewAssignment,
        source_id: "PROJ-42".to_owned(),
        title: "Review".to_owned(),
        url: "https://jira.example.test/browse/PROJ-42".to_owned(),
        actor: None,
        occurred_at: "2026-11-30T10:00:00Z".to_owned(),
    };

    repository.write_snapshot([event.fingerprint()]).unwrap();

    assert!(
        repository
            .read_snapshot()
            .unwrap()
            .contains(&event.fingerprint())
    );
}

#[test]
fn bookmark_targets_are_validated_per_kind() {
    let repository = Repository::in_memory().unwrap();
    let save = |kind, target: &str| repository.save_bookmark(draft(kind, "Item", target, None));

    assert!(save(BookmarkKind::JiraIssue, "ABC-12").is_ok());
    assert!(save(BookmarkKind::JiraIssue, "proj-1").is_err());
    assert!(save(BookmarkKind::JiraIssue, "ABC-").is_err());
    assert!(save(BookmarkKind::WebPage, "https://example.test/a?b=1#c").is_ok());
    assert!(save(BookmarkKind::WebPage, "http://example.test").is_ok());
    assert!(save(BookmarkKind::WebPage, "ftp://example.test").is_err());
    assert!(save(BookmarkKind::WebPage, "javascript:alert(1)").is_err());
    assert!(save(BookmarkKind::WebPage, "https://").is_err());
    assert!(save(BookmarkKind::WebPage, "not a url").is_err());
    assert!(
        save(
            BookmarkKind::ConfluencePage,
            "https://wiki.example.test/pages/1"
        )
        .is_ok()
    );
    assert!(save(BookmarkKind::ConfluencePage, "file:///etc/passwd").is_err());
    assert!(
        repository
            .save_bookmark(draft(BookmarkKind::JiraJql, "  ", "project = X", None))
            .is_err()
    );
}

#[test]
fn folders_and_bookmarks_persist_across_reopening_sqlite() {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let path = std::env::temp_dir().join(format!("work-noti-bookmarks-{nanos}.sqlite"));
    {
        let repository = Repository::new(Connection::open(&path).unwrap()).unwrap();
        let folder = repository.create_folder("Project A", None).unwrap();
        repository
            .save_bookmark(draft(
                BookmarkKind::JiraJql,
                "Open bugs",
                "project = A AND type = Bug",
                Some(folder),
            ))
            .unwrap();
    }

    let reopened = Repository::new(Connection::open(&path).unwrap()).unwrap();
    let folders = reopened.list_folders().unwrap();
    let bookmarks = reopened.list_bookmarks().unwrap();
    let _ = std::fs::remove_file(&path);

    assert_eq!(folders.len(), 1);
    assert_eq!(folders[0].name, "Project A");
    assert_eq!(bookmarks.len(), 1);
    assert_eq!(bookmarks[0].folder_id, Some(folders[0].id));
    assert_eq!(bookmarks[0].target, "project = A AND type = Bug");
}

#[test]
fn folder_names_and_parents_are_validated() {
    let repository = Repository::in_memory().unwrap();

    assert!(repository.create_folder("   ", None).is_err());
    assert!(repository.create_folder("Child", Some(999)).is_err());
    assert!(
        repository
            .save_bookmark(draft(BookmarkKind::JiraJql, "q", "x = 1", Some(999)))
            .is_err()
    );

    let folder = repository.create_folder("  Docs  ", None).unwrap();
    repository.rename_folder(folder, "Wiki").unwrap();
    assert_eq!(repository.list_folders().unwrap()[0].name, "Wiki");
    assert!(repository.rename_folder(folder, "").is_err());
    assert!(repository.rename_folder(999, "Ghost").is_err());
}

#[test]
fn moving_a_folder_into_itself_or_a_descendant_is_rejected() {
    let repository = Repository::in_memory().unwrap();
    let root = repository.create_folder("Root", None).unwrap();
    let child = repository.create_folder("Child", Some(root)).unwrap();
    let grandchild = repository.create_folder("Grandchild", Some(child)).unwrap();
    let other = repository.create_folder("Other", None).unwrap();

    assert!(repository.move_folder(root, Some(root)).is_err());
    assert!(repository.move_folder(root, Some(grandchild)).is_err());
    assert!(repository.move_folder(child, Some(grandchild)).is_err());

    repository.move_folder(grandchild, Some(other)).unwrap();
    repository.move_folder(child, None).unwrap();
    let folders = repository.list_folders().unwrap();
    let parent_of = |id| folders.iter().find(|f| f.id == id).unwrap().parent_id;
    assert_eq!(parent_of(grandchild), Some(other));
    assert_eq!(parent_of(child), None);
}

#[test]
fn deleting_a_folder_moves_its_contents_to_the_parent_without_losing_bookmarks() {
    let repository = Repository::in_memory().unwrap();
    let parent = repository.create_folder("Parent", None).unwrap();
    let doomed = repository.create_folder("Doomed", Some(parent)).unwrap();
    let nested = repository.create_folder("Nested", Some(doomed)).unwrap();
    let bookmark = repository
        .save_bookmark(draft(
            BookmarkKind::JiraJql,
            "Query",
            "project = X",
            Some(doomed),
        ))
        .unwrap();

    repository.delete_folder(doomed).unwrap();

    let folders = repository.list_folders().unwrap();
    assert!(folders.iter().all(|f| f.id != doomed));
    assert_eq!(
        folders.iter().find(|f| f.id == nested).unwrap().parent_id,
        Some(parent)
    );
    let moved = repository.get_bookmark(bookmark).unwrap().unwrap();
    assert_eq!(moved.folder_id, Some(parent));

    // Deleting a top-level folder moves contents to the root.
    repository.delete_folder(parent).unwrap();
    assert_eq!(
        repository
            .get_bookmark(bookmark)
            .unwrap()
            .unwrap()
            .folder_id,
        None
    );
    assert_eq!(
        repository
            .list_folders()
            .unwrap()
            .iter()
            .find(|f| f.id == nested)
            .unwrap()
            .parent_id,
        None
    );
    assert!(repository.delete_folder(999).is_err());
}

#[test]
fn bookmark_update_move_and_delete() {
    let repository = Repository::in_memory().unwrap();
    let folder = repository.create_folder("Folder", None).unwrap();
    let id = repository
        .save_bookmark(draft(BookmarkKind::JiraIssue, "Old", "ABC-1", None))
        .unwrap();

    repository
        .update_bookmark(
            id,
            draft(BookmarkKind::JiraJql, "New", "project = ABC", None),
        )
        .unwrap();
    let updated = repository.get_bookmark(id).unwrap().unwrap();
    assert_eq!(updated.title, "New");
    assert_eq!(updated.kind, BookmarkKind::JiraJql);

    assert!(
        repository
            .update_bookmark(id, draft(BookmarkKind::JiraJql, "Bad", "", None))
            .is_err()
    );
    assert_eq!(repository.get_bookmark(id).unwrap().unwrap().title, "New");
    assert!(
        repository
            .update_bookmark(999, draft(BookmarkKind::JiraJql, "x", "y = 1", None))
            .is_err()
    );

    repository.move_bookmark(id, Some(folder)).unwrap();
    assert_eq!(
        repository.get_bookmark(id).unwrap().unwrap().folder_id,
        Some(folder)
    );
    assert!(repository.move_bookmark(id, Some(999)).is_err());

    repository.delete_bookmark(id).unwrap();
    assert!(repository.get_bookmark(id).unwrap().is_none());
    assert!(repository.delete_bookmark(id).is_err());
}

#[test]
fn web_base_urls_are_stored_per_connection_kind_and_validated() {
    let repository = Repository::in_memory().unwrap();

    assert_eq!(repository.web_url(ConnectionKind::Jira).unwrap(), None);
    repository
        .set_web_url(ConnectionKind::Jira, " https://jira.example.test/ ")
        .unwrap();

    assert_eq!(
        repository.web_url(ConnectionKind::Jira).unwrap().as_deref(),
        Some("https://jira.example.test")
    );
    assert_eq!(
        repository.web_url(ConnectionKind::Confluence).unwrap(),
        None
    );
    assert!(
        repository
            .set_web_url(ConnectionKind::Jira, "javascript:alert(1)")
            .is_err()
    );
}

fn stored(kind: BookmarkKind, target: &str) -> work_noti::models::Bookmark {
    work_noti::models::Bookmark {
        id: 1,
        folder_id: None,
        kind,
        title: "Item".to_owned(),
        target: target.to_owned(),
    }
}

#[test]
fn bookmark_actions_depend_on_the_kind() {
    assert_eq!(
        resolve_action(
            &stored(BookmarkKind::WebPage, "https://example.test/x"),
            None
        ),
        BookmarkAction::OpenUrl("https://example.test/x".to_owned())
    );
    assert_eq!(
        resolve_action(
            &stored(
                BookmarkKind::ConfluencePage,
                "https://wiki.example.test/p/1"
            ),
            None
        ),
        BookmarkAction::OpenUrl("https://wiki.example.test/p/1".to_owned())
    );
    assert_eq!(
        resolve_action(&stored(BookmarkKind::JiraJql, "project = X"), None),
        BookmarkAction::RunJql("project = X".to_owned())
    );
    assert_eq!(
        resolve_action(
            &stored(BookmarkKind::JiraIssue, "ABC-1"),
            Some("https://jira.example.test")
        ),
        BookmarkAction::ShowIssue {
            key: "ABC-1".to_owned(),
            web_url: Some("https://jira.example.test/browse/ABC-1".to_owned())
        }
    );
    assert_eq!(
        resolve_action(&stored(BookmarkKind::JiraIssue, "ABC-1"), None),
        BookmarkAction::ShowIssue {
            key: "ABC-1".to_owned(),
            web_url: None
        }
    );
}
