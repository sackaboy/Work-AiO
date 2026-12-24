use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    thread,
    time::{Duration, Instant},
};

use serde_json::{Value, json};
use work_noti::{
    database::{
        Databases,
        bridge::{Address, Bridge, find_java},
        changes::TableChanges,
        details::{self, Part},
        drivers,
        engine::{Engine, Kind, TablePage},
        store::{ConnectionInput, GroupInput},
    },
    repository::Repository,
    spaces::SpaceKind,
};

struct TestFolder(PathBuf);

impl TestFolder {
    fn new(name: &str) -> Self {
        let path =
            std::env::temp_dir().join(format!("carson-database-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TestFolder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn group(name: &str) -> GroupInput {
    GroupInput {
        id: None,
        name: name.to_owned(),
        engine: Engine::Mysql,
        description: String::new(),
        shared: false,
    }
}

fn environment(group_id: i64, name: &str) -> ConnectionInput {
    ConnectionInput {
        id: None,
        group_id,
        environment: name.to_owned(),
        host: "db.example.test".to_owned(),
        port: 3306,
        username: "carson".to_owned(),
        password: Some("s3cret".to_owned()),
        database: "shop".to_owned(),
        parameters: String::new(),
        read_only: true,
    }
}

#[test]
fn a_group_holds_one_connection_for_each_environment() {
    let folder = TestFolder::new("groups");
    let open =
        || Repository::new(rusqlite::Connection::open(folder.0.join("db")).unwrap()).unwrap();
    let repository = open();
    let space = repository.add_space(&folder.0, SpaceKind::Project).unwrap();
    let save = |input: &GroupInput| repository.save_database_group(space, None, input);
    assert_eq!(save(&group("  ")).unwrap_err(), "Name is required");
    let orders = save(&group("Đơn hàng")).unwrap();
    let users = save(&group("Users")).unwrap();
    let dev = repository
        .save_database_connection(&environment(orders, "dev"))
        .unwrap();
    let live = repository
        .save_database_connection(&environment(orders, "production"))
        .unwrap();

    for (name, reason) in [
        ("", "Environment is required"),
        ("DEV", "“DEV” already exists in this DB group"),
    ] {
        let error = repository.save_database_connection(&environment(orders, name));
        assert_eq!(error.unwrap_err(), reason);
    }
    repository
        .save_database_connection(&environment(users, "dev"))
        .unwrap();
    repository
        .reorder_database_groups(&[users, orders])
        .unwrap();
    repository
        .reorder_database_connections(&[live, dev])
        .unwrap();

    let groups = open().list_databases(space, None).unwrap();
    let names: Vec<_> = groups.iter().map(|group| group.name.as_str()).collect();
    assert_eq!(names, ["Users", "Đơn hàng"]);
    let environments: Vec<_> = groups[1]
        .connections
        .iter()
        .map(|item| item.environment.as_str())
        .collect();
    assert_eq!(environments, ["production", "dev"]);
    // The page gets everything but the password.
    let page = serde_json::to_string(&groups).unwrap();
    assert!(page.contains("\"has_password\":true") && !page.contains("s3cret"));

    let removed = repository.remove_database_group(orders).unwrap();
    assert_eq!(removed, [live, dev]);
    assert!(repository.database_connection(dev).is_err());
}

#[test]
fn a_password_stays_until_another_one_is_given() {
    let repository = Repository::in_memory().unwrap();
    let id = repository
        .save_database_group(
            1,
            None,
            &GroupInput {
                shared: true,
                ..group("a")
            },
        )
        .unwrap();
    let mut input = environment(id, "dev");
    let connection = repository.save_database_connection(&input).unwrap();
    let password = || repository.database_connection(connection).unwrap().password;
    input.id = Some(connection);
    input.environment = "Dev".to_owned();
    input.password = None;
    repository.save_database_connection(&input).unwrap();
    assert_eq!(password().as_deref(), Some("s3cret"));
    input.password = Some("new".to_owned());
    repository.save_database_connection(&input).unwrap();
    assert_eq!(password().as_deref(), Some("new"));
    input.password = Some(String::new());
    repository.save_database_connection(&input).unwrap();
    assert_eq!(password(), None);
}

#[test]
fn groups_belong_to_a_project_until_it_is_removed() {
    let folder = TestFolder::new("scope");
    let repository = Repository::in_memory().unwrap();
    let space = repository.add_space(&folder.0, SpaceKind::Folder).unwrap();
    repository
        .save_database_group(space, Some("api"), &group("api only"))
        .unwrap();
    let shared = GroupInput {
        shared: true,
        ..group("everywhere")
    };
    repository
        .save_database_group(space, Some("api"), &shared)
        .unwrap();
    let names = |space, project| {
        let groups = repository.list_databases(space, project).unwrap();
        groups
            .into_iter()
            .map(|group| group.name)
            .collect::<Vec<_>>()
    };
    assert_eq!(names(space, Some("api")), ["api only", "everywhere"]);
    assert_eq!(names(space, Some("web")), ["everywhere"]);

    repository.remove_space(space).unwrap();
    // What was typed in is not lost with the project.
    assert_eq!(names(99, None), ["api only", "everywhere"]);
}

#[test]
fn a_driver_is_kept_only_when_it_is_the_published_one() {
    let folder = TestFolder::new("drivers");
    let installed = || {
        let drivers = drivers::list(&folder.0);
        drivers.iter().filter(|driver| driver.installed).count()
    };
    let wrong = drivers::install(&folder.0, Engine::Mysql, |url, file| {
        assert!(url.starts_with("https://repo1.maven.org/maven2/com/mysql/"));
        fs::write(file, "not a driver").map_err(|error| error.to_string())
    });
    assert!(
        wrong
            .unwrap_err()
            .contains("not the one that Oracle published")
    );
    let failed = drivers::install(&folder.0, Engine::Mysql, |_, _| Err("offline".to_owned()));
    assert_eq!(failed.unwrap_err(), "offline");
    assert_eq!(installed(), 0);
    assert_eq!(fs::read_dir(&folder.0).unwrap().count(), 0);
    let missing = drivers::installed(&folder.0, Engine::Mysql).unwrap_err();
    assert!(missing.contains("not downloaded yet"), "{missing}");

    // Changed after it was downloaded, it does not run either.
    let list = drivers::list(&folder.0);
    let name = list[0].url.rsplit('/').next().unwrap();
    fs::write(folder.0.join(name), "changed").unwrap();
    let changed = drivers::installed(&folder.0, Engine::Mysql).unwrap_err();
    assert!(changed.contains("changed on disk"), "{changed}");
    drivers::remove(&folder.0, Engine::Mysql).unwrap();
    drivers::remove(&folder.0, Engine::Mysql).unwrap();
    assert_eq!(installed(), 0);
}

#[test]
fn only_one_statement_that_reads_is_let_through() {
    let read = |engine: Engine, sql: &str| engine.read_statement(sql);
    for sql in [
        "select 1",
        "  -- why\n /* because */ SELECT ';' , \"a;b\" FROM `x;y`;  \n",
        "(SELECT 1) UNION (SELECT 2)",
        "WITH a AS (SELECT 1) SELECT * FROM a",
        "show create table a",
        "EXPLAIN SELECT 1",
        "SELECT 'it\\'s; fine'",
    ] {
        assert!(read(Engine::Mysql, sql).is_ok(), "{sql}");
    }
    assert_eq!(read(Engine::Oracle, " SELECT 1 ; ").unwrap(), "SELECT 1");
    for sql in [
        "DELETE FROM a",
        "/* SELECT */ UPDATE a SET b = 1",
        "/*!50000 DELETE FROM a */",
        "SET SESSION TRANSACTION READ WRITE",
        "START TRANSACTION READ WRITE",
        "CALL work()",
        "SELECT 1; DELETE FROM a",
        "SELECT '\\'; DELETE FROM a -- '",
        "SELECT 1 -- x\n; DROP TABLE a",
        "SELECTED",
        "",
        " ; ",
        "-- nothing",
    ] {
        let engine = if sql.contains("'\\'") {
            // There a backslash is an ordinary character, so the quote ends here.
            Engine::Postgresql
        } else {
            Engine::Mysql
        };
        assert!(read(engine, sql).is_err(), "{sql}");
    }
    assert_eq!(
        read(Engine::Mysql, "SELECT 1; SELECT 2").unwrap_err(),
        "run one statement at a time"
    );
}

#[test]
fn builds_pages_and_addresses_for_each_engine() {
    let page = TablePage {
        schema: "shop".to_owned(),
        table: "odd`]\"name".to_owned(),
        filter: "id > 5 -- not all".to_owned(),
        order: "`id` DESC".to_owned(),
        page: 2,
        key: vec![],
    };
    assert_eq!(
        Engine::Mysql.page_sql(&page),
        "SELECT * FROM `shop`.`odd``]\"name`\nWHERE (id > 5 -- not all\n)\nORDER BY `id` DESC\n\nLIMIT 501 OFFSET 1000"
    );
    let plain = TablePage {
        schema: "dbo".to_owned(),
        table: "a]b".to_owned(),
        ..TablePage::default()
    };
    assert_eq!(
        Engine::Sqlserver.page_sql(&plain),
        "SELECT * FROM [dbo].[a]]b]\nORDER BY (SELECT NULL)\nOFFSET 0 ROWS FETCH NEXT 501 ROWS ONLY"
    );
    // A filter cannot smuggle in a second statement.
    let smuggled = TablePage {
        filter: "1 = 1); DELETE FROM a; SELECT (1".to_owned(),
        ..plain
    };
    let sql = Engine::Mysql.page_sql(&smuggled);
    assert!(Engine::Mysql.read_statement(&sql).is_err());

    let url = |engine: Engine, host, database| engine.url(host, 99, database);
    assert_eq!(
        url(Engine::Sqlserver, "db", "shop").unwrap(),
        "jdbc:sqlserver://db:99;databaseName=shop"
    );
    assert!(url(Engine::Mysql, "db/x?allowMultiQueries=true#", "").is_err());
    assert!(url(Engine::Mysql, "db", "x?allowMultiQueries=true").is_err());

    let properties = Engine::Mysql
        .properties("sslMode=REQUIRED&allowMultiQueries=true")
        .unwrap();
    let value = |name: &str| {
        let found = properties.iter().rfind(|(key, _)| key == name);
        found.map(|(_, value)| value.as_str())
    };
    assert_eq!(value("sslMode"), Some("REQUIRED"));
    assert_eq!(value("allowMultiQueries"), Some("false"));
    assert!(Engine::Mysql.properties("oops").is_err());
}

#[test]
fn tells_what_a_statement_does_and_warns_before_it_is_too_late() {
    use Engine::{Mysql, Postgresql};
    let look = |engine: Engine, sql: &str, pending| engine.statement(sql, pending).unwrap();
    for (engine, sql, kind) in [
        (Mysql, "SELECT 1", Kind::Read),
        (Mysql, "show tables;", Kind::Read),
        (Mysql, "SELECT `update` FROM a", Kind::Read),
        (Mysql, "SELECT 'delete'", Kind::Read),
        (Mysql, "SELECT * FROM a FOR UPDATE", Kind::Write),
        (Mysql, "INSERT INTO a VALUES (1)", Kind::Change),
        (Mysql, "REPLACE INTO a VALUES (1)", Kind::Change),
        (Mysql, "CALL a()", Kind::Change),
        // It may announce something, of which nothing tells.
        (Postgresql, "CALL a()", Kind::Write),
        (Postgresql, "NOTIFY a", Kind::Write),
        (Mysql, "CREATE TEMPORARY TABLE a (b INT)", Kind::Write),
        (Mysql, "create table a (b int)", Kind::Commits),
        (Mysql, "SET @a = 1", Kind::Session),
        (Mysql, "COMMIT", Kind::Commit),
        (Mysql, "rollback;", Kind::Rollback),
        (Mysql, "ROLLBACK TO here", Kind::Write),
        (Postgresql, "CREATE TABLE a (b INT)", Kind::Write),
        (
            Postgresql,
            "WITH x AS (DELETE FROM a WHERE b = 1 RETURNING *) SELECT * FROM x",
            Kind::Change,
        ),
        (
            Postgresql,
            "EXPLAIN ANALYZE DELETE FROM a WHERE b = 1",
            Kind::Change,
        ),
        (Postgresql, "SELECT * INTO b FROM a", Kind::Change),
        (Postgresql, "DO $x$ BEGIN PERFORM 1; END $x$", Kind::Write),
    ] {
        assert_eq!(look(engine, sql, false).kind, kind, "{sql}");
    }
    let warning = |engine, sql, pending| look(engine, sql, pending).warning;
    for sql in [
        "UPDATE a SET b = 1",
        "DELETE FROM a -- WHERE b = 1",
        "DELETE FROM a ORDER BY 'where' LIMIT 1",
        "EXPLAIN ANALYZE DELETE FROM a",
    ] {
        let text = warning(Postgresql, sql, false).unwrap();
        assert!(text.contains("every row"), "{sql}");
    }
    for sql in [
        "UPDATE a SET b = 1 WHERE c = 2",
        "INSERT INTO a VALUES (1) ON DUPLICATE KEY UPDATE b = 1",
        "CREATE TABLE a (b INT REFERENCES c ON DELETE CASCADE)",
        "SELECT * FROM a FOR UPDATE",
    ] {
        assert_eq!(warning(Mysql, sql, false), None, "{sql}");
    }
    let truncate = warning(Mysql, "TRUNCATE a", false).unwrap();
    assert!(truncate.contains("cannot undo"));
    let drop = warning(Postgresql, "DROP TABLE a", false).unwrap();
    assert!(!drop.contains("cannot undo"));
    // MySQL would commit what waits, which the user may not expect.
    let alter = warning(Mysql, "ALTER TABLE a ADD b INT", true).unwrap();
    assert!(alter.contains("together with"));
    assert_eq!(warning(Postgresql, "ALTER TABLE a ADD b INT", true), None);

    for sql in [
        "BEGIN",
        "START TRANSACTION",
        "SET autocommit = 1",
        "DELETE FROM a; DELETE FROM b",
        "",
    ] {
        assert!(Mysql.statement(sql, false).is_err(), "{sql}");
    }
}

/// What looks like one statement to us must be one for the server too.
#[test]
fn quotes_and_comments_end_where_the_server_ends_them() {
    use Engine::{Mariadb, Mysql, Oracle, Postgresql, Sqlserver};
    for (engine, sql) in [
        (Postgresql, r"SELECT E'\''; COMMIT; DELETE FROM t; --'"),
        (Postgresql, r"SELECT e'\''; COMMIT; DELETE FROM t; --'"),
        (
            Postgresql,
            "SELECT 1 /* /* */ ' */; COMMIT; DELETE FROM t; --'",
        ),
        (
            Postgresql,
            "SELECT a$b$ FROM c; COMMIT; DELETE FROM t; --$b$",
        ),
        (Sqlserver, "SELECT 1 DELETE FROM t COMMIT"),
        (Sqlserver, "SELECT 1 exec work"),
        (Sqlserver, "SELECT [a]]b] FROM c; DELETE FROM t"),
        (Sqlserver, "SELECT [it's] FROM c DELETE FROM t --'"),
        (Mariadb, "/*M! DELETE FROM t */"),
    ] {
        assert!(engine.read_statement(sql).is_err(), "{sql}");
    }
    for (engine, sql) in [
        (Postgresql, r"SELECT 'a\' AS b"),
        (Postgresql, r"SELECT date '2026-01-01', E'it\'s; fine'"),
        (Postgresql, "SELECT $x$ it's; fine $x$, a$b FROM c"),
        (Postgresql, "SELECT 1 /* a /* b; */ c; */"),
        (Sqlserver, "SELECT [delete; it's] FROM [a]]b] -- update"),
        (Mysql, "SELECT 5--1"),
        (Oracle, "SELECT 1 FROM dual"),
    ] {
        assert!(engine.read_statement(sql).is_ok(), "{sql}");
    }
}

#[test]
fn a_where_in_a_subquery_does_not_limit_the_statement() {
    let warning = |sql: &str| {
        let statement = Engine::Postgresql.statement(sql, false).unwrap();
        statement
            .warning
            .is_some_and(|text| text.contains("every row"))
    };
    for sql in [
        "UPDATE t SET a = (SELECT b FROM u WHERE u.id = 1)",
        "DELETE FROM t USING (SELECT id FROM u WHERE x = 1) AS v",
        "WITH gone AS (DELETE FROM t RETURNING *) SELECT * FROM gone WHERE id = 1",
        "WITH a AS (SELECT 1 WHERE true) UPDATE t SET b = 1",
    ] {
        assert!(warning(sql), "{sql}");
    }
    for sql in [
        "UPDATE t SET a = (SELECT b FROM u) WHERE id = 1",
        "WITH gone AS (DELETE FROM t WHERE id = 1 RETURNING *) SELECT * FROM gone",
        "WITH a AS (SELECT 1) INSERT INTO t SELECT * FROM a ON CONFLICT (id) DO UPDATE SET b = 1",
        "WITH a AS (SELECT * FROM t FOR UPDATE) SELECT * FROM a",
        // It only tells what would happen.
        "EXPLAIN DELETE FROM t",
    ] {
        assert!(!warning(sql), "{sql}");
    }
}

#[test]
fn pages_follow_the_key_unless_the_user_orders_them() {
    let mut page = TablePage {
        schema: "shop".to_owned(),
        table: "a".to_owned(),
        key: vec!["x".to_owned(), "y".to_owned()],
        ..TablePage::default()
    };
    let sql = Engine::Mysql.page_sql(&page);
    assert!(sql.contains("\nORDER BY `x`, `y`\n"), "{sql}");
    let sql = Engine::Sqlserver.page_sql(&page);
    assert!(
        sql.contains("ORDER BY [x], [y]") && !sql.contains("NULL"),
        "{sql}"
    );
    page.order = "z DESC".to_owned();
    assert!(
        Engine::Mysql
            .page_sql(&page)
            .contains("\nORDER BY z DESC\n")
    );
}

/// A tab names the server it was opened with, so it may not write to another one.
#[test]
fn a_tab_from_before_a_change_of_the_connection_is_refused() {
    let repository = Repository::in_memory().unwrap();
    let mut group = GroupInput {
        shared: true,
        ..group("a")
    };
    let group_id = repository.save_database_group(1, None, &group).unwrap();
    let mut input = environment(group_id, "dev");
    let id = repository.save_database_connection(&input).unwrap();
    let revision = || {
        let groups = repository.list_databases(1, None).unwrap();
        groups[0].connections[0].revision
    };
    let opened = revision();
    repository.check_database_revision(id, opened).unwrap();

    input.id = Some(id);
    input.host = "production.example.test".to_owned();
    repository.save_database_connection(&input).unwrap();
    let error = repository.check_database_revision(id, opened).unwrap_err();
    assert!(error.contains("open it again"), "{error}");
    let opened = revision();
    repository.check_database_revision(id, opened).unwrap();
    group.id = Some(group_id);
    group.engine = Engine::Mariadb;
    repository.save_database_group(1, None, &group).unwrap();
    assert!(repository.check_database_revision(id, opened).is_err());
    repository.remove_database_connection(id).unwrap();
    let removed = repository.check_database_revision(id, opened + 1);
    assert_eq!(removed.unwrap_err(), "this connection was removed");
}

fn changes(value: Value) -> TableChanges {
    serde_json::from_value(value).unwrap()
}

#[test]
fn shows_the_statements_before_they_run() {
    let changes = changes(json!({ "schema": "shop", "table": "a", "changes": [
        { "type": "update", "label": "Row 1", "key": [["id", "1"]], "old": [["note", null]], "set": [["note", "it's \\ ok"]] },
        { "type": "delete", "label": "Row 2", "key": [["a", "1"], ["b", "2"]], "old": [["a", "1"]] },
        { "type": "insert", "label": "Row 3", "set": [["note", null]] },
        { "type": "insert", "label": "Row 4", "set": [] },
    ]}));
    let lines = [
        r"UPDATE `shop`.`a` SET `note` = 'it''s \\ ok' WHERE `id` = '1';",
        "DELETE FROM `shop`.`a` WHERE `a` = '1' AND `b` = '2';",
        "INSERT INTO `shop`.`a` (`note`) VALUES (NULL);",
        "INSERT INTO `shop`.`a` () VALUES ();",
    ];
    let preview = changes.preview(Engine::Mysql).unwrap();
    assert_eq!(preview.lines().collect::<Vec<_>>(), lines);
    let other = changes.preview(Engine::Postgresql).unwrap();
    assert!(other.contains(r"'it''s \ ok'") && other.contains("DEFAULT VALUES"));
}

#[test]
fn a_change_needs_a_key_and_something_to_change() {
    for change in [
        json!({ "type": "delete", "label": "", "key": [], "old": [["a", "1"]] }),
        json!({ "type": "delete", "label": "", "key": [["id", null]], "old": [["a", "1"]] }),
        json!({ "type": "delete", "label": "", "key": [["id", "1"]], "old": [] }),
        json!({ "type": "update", "label": "", "key": [["id", "1"]], "old": [["a", "1"]], "set": [] }),
    ] {
        let changes = changes(json!({ "schema": "a", "table": "b", "changes": [change] }));
        assert!(changes.arguments(Engine::Mysql).is_err(), "{changes:?}");
    }
}

/// The driver of H2, a database that needs no server, when Maven has it on this computer.
fn h2() -> Option<PathBuf> {
    let home = std::env::var_os("HOME")?;
    let versions = Path::new(&home).join(".m2/repository/com/h2database/h2");
    fs::read_dir(versions)
        .ok()?
        .flatten()
        .filter_map(|version| {
            let name = version.file_name().into_string().ok()?;
            Some(version.path().join(format!("h2-{name}.jar")))
        })
        .filter(|jar| jar.is_file())
        .max()
}

fn start_h2(folder: &TestFolder) -> Option<Bridge> {
    let (Some(driver), Ok(java)) = (h2(), find_java()) else {
        eprintln!("skipped: needs a JDK, and H2 in ~/.m2");
        return None;
    };
    let address = Address {
        url: "jdbc:h2:mem:shop;DB_CLOSE_DELAY=-1".to_owned(),
        uses_catalogs: false,
        read_only: false,
        properties: vec![("user".to_owned(), "sa".to_owned())],
    };
    Some(Bridge::start(&java, &folder.0, &driver, &address).unwrap())
}

#[test]
fn reads_through_a_driver_and_undoes_what_changes() {
    let folder = TestFolder::new("bridge");
    let Some(bridge) = start_h2(&folder) else {
        return;
    };
    let query = |sql: &str| bridge.call("tab", "query", &["PUBLIC", sql, "2"]);
    query(
        "CREATE TABLE \"đơn_hàng\" (ID BIGINT PRIMARY KEY, NOTE VARCHAR(20), DATA VARBINARY(40),
         PAID BOOLEAN, AT TIMESTAMP) AS VALUES
         (9007199254740993, 'Xin chào \"\\\t', X'00ff', TRUE, TIMESTAMP '2026-12-24 01:02:03'),
         (2, NULL, NULL, NULL, NULL), (3, '', X'', FALSE, NULL)",
    )
    .unwrap();
    query("CREATE INDEX BY_NOTE ON \"đơn_hàng\" (NOTE, ID)").unwrap();
    query("CREATE TABLE \"đơnxhàng\" (OTHER INT)").unwrap();

    let answer = query("SELECT * FROM \"đơn_hàng\" ORDER BY ID DESC").unwrap();
    assert_eq!(answer["columns"][0]["name"], "ID");
    assert_eq!(
        answer["rows"],
        json!([
            [
                "9007199254740993",
                "Xin chào \"\\\t",
                "0x00ff",
                "true",
                "2026-12-24 01:02:03"
            ],
            ["3", "", "0x", "false", null],
        ])
    );
    assert_eq!(answer["more"], true);

    // Should a change get this far, it is not kept.
    query("DELETE FROM \"đơn_hàng\"").unwrap();
    let count = query("SELECT COUNT(*) FROM \"đơn_hàng\"").unwrap();
    assert_eq!(count["rows"], json!([["3"]]));

    let tree = |command: &str, arguments: &[&str]| bridge.call("tree", command, arguments).unwrap();
    assert_eq!(tree("schemas", &[])["current"], "PUBLIC");
    assert_eq!(
        tree("tables", &["PUBLIC"]),
        json!([{ "name": "đơn_hàng", "view": false }, { "name": "đơnxhàng", "view": false }])
            .as_array()
            .map(|tables| sorted(tables.clone()))
            .map(Value::Array)
            .unwrap()
    );
    // `_` in the name stands for itself.
    let table = tree("table", &["PUBLIC", "đơn_hàng"]);
    let columns = table["columns"].as_array().unwrap();
    assert_eq!(columns.len(), 5);
    assert_eq!(
        (&columns[0]["key"], &columns[0]["nullable"]),
        (&json!(true), &json!(false))
    );
    assert_eq!(columns[1]["type"], "CHARACTER VARYING(20)");
    let index = table["indexes"].as_array().unwrap().iter();
    let index = index.into_iter().find(|index| index["name"] == "BY_NOTE");
    assert_eq!(index.unwrap()["columns"], json!(["NOTE", "ID"]));
    assert_eq!(tree("names", &["PUBLIC"])["đơnxhàng"], json!(["OTHER"]));
    // Servers whose own tables were never tried tell what their driver does.
    let parts = details::read(&bridge, Engine::Oracle, "PUBLIC", "đơn_hàng").unwrap();
    assert_eq!(detail(&parts, "table", "đơn_hàng", "Schema"), "PUBLIC");
    assert_eq!(detail(&parts, "columns", "ID", "Primary key"), "yes");
    assert_eq!(detail(&parts, "indexes", "BY_NOTE", "Columns"), "NOTE, ID");

    let error = query("SELECT * FROM nowhere").unwrap_err();
    assert!(error.contains("NOWHERE"), "{error}");
    assert!(query("SELECT 1").is_ok());
    bridge.stop();
    assert!(query("SELECT 1").unwrap_err().contains("closed"));
}

fn sorted(mut tables: Vec<Value>) -> Vec<Value> {
    tables.sort_by_key(|table| table["name"].to_string());
    tables
}

#[test]
fn a_long_query_can_be_stopped_and_holds_up_no_other_tab() {
    let folder = TestFolder::new("cancel");
    let Some(bridge) = start_h2(&folder).map(Arc::new) else {
        return;
    };
    let long = "SELECT COUNT(*) FROM SYSTEM_RANGE(1, 100000) A, SYSTEM_RANGE(1, 100000) B";
    let running = bridge.clone();
    let query = thread::spawn(move || running.call("long", "query", &["", long, "5"]));
    thread::sleep(Duration::from_millis(1500));

    let started = Instant::now();
    bridge
        .call("other", "query", &["", "SELECT 1", "5"])
        .unwrap();
    assert!(!query.is_finished());
    bridge.call("long", "cancel", &[]).unwrap();
    let error = query.join().unwrap().unwrap_err();
    assert!(error.contains("cancel"), "{error}");
    assert!(started.elapsed() < Duration::from_secs(10));
    // The tab goes on, and may be closed.
    bridge
        .call("long", "query", &["", "SELECT 1", "5"])
        .unwrap();
    bridge.call("long", "close", &[]).unwrap();
}

/// A property of an item in the details of a table.
fn detail(parts: &[Part], part: &str, item: &str, label: &str) -> String {
    let part = parts.iter().find(|found| found.name == part).unwrap();
    assert_eq!(part.error, None, "{}", part.name);
    let row = part.rows.iter().find(|row| row[0].as_deref() == Some(item));
    let row = row.unwrap_or_else(|| panic!("{item} is not in {part:?}"));
    let index = part.labels.iter().position(|found| found == label);
    row[index.unwrap_or_else(|| panic!("{label} is not in {part:?}"))]
        .clone()
        .unwrap_or_else(|| "NULL".to_owned())
}

/// Submits changes like the page does.
fn submit(bridge: &Bridge, engine: Engine, value: Value) -> Result<Value, String> {
    let arguments = changes(value).arguments(engine).unwrap();
    let arguments: Vec<_> = arguments.iter().map(String::as_str).collect();
    bridge.call("tab", "change", &arguments)
}

/// Runs a statement in a console, like the command does.
fn run_in(bridge: &Bridge, engine: Engine, session: &str, sql: &str, pending: bool) -> Value {
    let statement = engine.statement(sql, pending).unwrap();
    let (kind, pending) = (statement.kind.as_str(), pending.to_string());
    let arguments = ["", &statement.sql, "500", kind, &pending];
    bridge.call(session, "run", &arguments).unwrap()
}

#[test]
fn changes_rows_all_together_or_not_at_all() {
    let folder = TestFolder::new("change");
    let Some(bridge) = start_h2(&folder) else {
        return;
    };
    // H2 quotes names like PostgreSQL.
    let engine = Engine::Postgresql;
    let query = |sql: &str| {
        let answer = bridge.call("other", "query", &["", sql, "500"]).unwrap();
        answer["rows"].clone()
    };
    query(
        "CREATE TABLE T (ID BIGINT PRIMARY KEY, NOTE VARCHAR(20) DEFAULT 'new', DATA VARBINARY(4))
         AS VALUES (1, 'a', NULL), (2, NULL, X'00ff'), (3, 'c', NULL)",
    );
    let send = |changes: Value| {
        let all = json!({ "schema": "PUBLIC", "table": "T", "changes": changes });
        submit(&bridge, engine, all)
    };
    let rows = || query("SELECT * FROM T ORDER BY ID");

    send(json!([
        { "type": "delete", "label": "Row 3", "key": [["ID", "3"]],
          "old": [["ID", "3"], ["NOTE", "c"], ["DATA", null]] },
        { "type": "update", "label": "Row 1", "key": [["ID", "1"]],
          "old": [["NOTE", "a"], ["DATA", null]], "set": [["NOTE", null], ["DATA", "0xbeef"]] },
        { "type": "insert", "label": "Row 4", "set": [["ID", "4"]] },
    ]))
    .unwrap();
    let expected = json!([
        ["1", null, "0xbeef"],
        ["2", null, "0x00ff"],
        ["4", "new", null]
    ]);
    assert_eq!(rows(), expected);

    let update = |id: &str, old: Value, set: &str| {
        json!({ "type": "update", "label": format!("Row {id}"), "key": [["ID", id]],
                "old": [["NOTE", old]], "set": [["NOTE", set]] })
    };
    let insert = |set: Value| json!({ "type": "insert", "label": "Row 5", "set": set });
    for (change, reason) in [
        (
            update("2", json!("else"), "x"),
            "Row 2: somebody changed “NOTE” to null meanwhile",
        ),
        (
            update("9", json!(null), "x"),
            "Row 9: somebody deleted this row",
        ),
        (
            update("4", json!("new"), "much too long for the column"),
            "Row 4: ",
        ),
        (insert(json!([["ID", "1"]])), "Row 5: "),
        (
            insert(json!([["ID", "7"], ["DATA", "beef"]])),
            "write binary values",
        ),
        (insert(json!([["NOPE", "7"]])), "NOPE"),
    ] {
        // The first change is fine, and is not kept either.
        let error = send(json!([update("1", json!(null), "first"), change])).unwrap_err();
        assert!(error.contains(reason), "{error}");
        assert_eq!(rows(), expected);
    }
}

#[test]
fn notices_a_change_in_the_part_of_a_value_that_is_not_shown() {
    let folder = TestFolder::new("cut");
    let Some(bridge) = start_h2(&folder) else {
        return;
    };
    let engine = Engine::Postgresql;
    let query = |sql: &str| bridge.call("other", "query", &["", sql, "500"]).unwrap();
    query(
        "CREATE TABLE T (ID INT PRIMARY KEY, TEXT VARCHAR, DATA VARBINARY) AS VALUES
         (1, REPEAT('a', 10001), REPEAT(X'01', 40)), (2, REPEAT('b', 10001), NULL)",
    );
    let page = query("SELECT * FROM T ORDER BY ID");
    let cut = page["cut"].as_array().unwrap();
    assert_eq!(cut.len(), 3);
    assert_eq!((&cut[0][0], &cut[0][1]), (&json!(0), &json!(1)));
    let remove = |id: &str, cut: Value| {
        let change = json!({ "type": "delete", "label": "Row", "key": [["ID", id]],
            "old": [["ID", id]], "cut": cut });
        let all = json!({ "schema": "PUBLIC", "table": "T", "changes": [change] });
        submit(&bridge, engine, all)
    };
    // As long as before, and the same at the beginning.
    let other = json!([["TEXT", cut[0][2]], ["DATA", cut[0][2]]]);
    let error = remove("1", other).unwrap_err();
    assert!(error.contains("changed “DATA” meanwhile"), "{error}");
    remove("1", json!([["TEXT", cut[0][2]], ["DATA", cut[1][2]]])).unwrap();
    remove("2", json!([["TEXT", cut[2][2]]])).unwrap();
}

#[test]
fn a_page_with_large_values_stays_within_limits() {
    let folder = TestFolder::new("large");
    let Some(bridge) = start_h2(&folder) else {
        return;
    };
    // 500 rows of 8 columns with 10000 letters each would be 40 million.
    let columns = vec!["REPEAT('x', 10000)"; 8].join(", ");
    let sql = format!("SELECT {columns} FROM SYSTEM_RANGE(1, 500)");
    let page = bridge.call("tab", "query", &["", &sql, "500"]).unwrap();
    let rows = page["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 500);
    assert!(rows[499][0].as_str().unwrap().len() < 200);
    assert!(page["cut"].as_array().unwrap().len() > 1000);
    assert!(page.to_string().len() < 20_000_000);
}

#[test]
fn a_console_keeps_changes_open_until_they_are_committed() {
    let folder = TestFolder::new("transaction");
    let Some(bridge) = start_h2(&folder) else {
        return;
    };
    let run = |sql: &str, pending| run_in(&bridge, Engine::Postgresql, "console", sql, pending);
    let count = || {
        let sql = "SELECT COUNT(*) FROM T";
        let answer = bridge.call("other", "query", &["", sql, "5"]).unwrap();
        answer["rows"][0][0].clone()
    };
    let made = run("CREATE TABLE T (ID INT PRIMARY KEY)", false);
    assert_eq!(made["error"], Value::Null);
    run("COMMIT", true);

    assert_eq!(run("SELECT 1", false)["pending"], false);
    let answer = run("INSERT INTO T VALUES (1), (2)", false);
    assert_eq!(answer["updated"], 2);
    assert_eq!(answer["pending"], true);
    // Seen here, but by nobody else yet.
    assert_eq!(run("SELECT COUNT(*) FROM T", true)["rows"][0][0], "2");
    assert_eq!(count(), "0");
    let failed = run("INSERT INTO T VALUES (1)", true);
    assert!(failed["error"].is_string(), "{failed}");
    assert_eq!(failed["pending"], true);
    assert_eq!(run("COMMIT", true)["pending"], false);
    assert_eq!(count(), "2");

    run("DELETE FROM T WHERE ID = 1", false);
    assert_eq!(run("ROLLBACK", true)["pending"], false);
    assert_eq!(count(), "2");

    // Another session has no idea of what waited, so it must not go on as if nothing was lost.
    run("DELETE FROM T WHERE ID = 1", false);
    bridge.call("console", "close", &[]).unwrap();
    let lost = run("DELETE FROM T WHERE ID = 2", true);
    assert!(
        lost["error"].as_str().unwrap().contains("are gone"),
        "{lost}"
    );
    assert_eq!(lost["pending"], false);
    assert_eq!(count(), "2");
}

/// Changes a table that it makes itself on a real server. Started like
/// `reads_other_servers_and_cannot_change_them`, for MySQL, MariaDB or PostgreSQL.
#[test]
#[ignore = "needs a server"]
fn changes_rows_of_a_server() {
    let value = std::env::var("CARSON_TEST_SERVER").expect("engine:port:password");
    let mut parts = value.splitn(3, ':');
    let mut part = || parts.next().expect("engine:port:password");
    let engine = Engine::parse(part()).unwrap();
    let port: u16 = part().parse().unwrap();
    let password = Some(part().to_owned());
    let folder = TestFolder::new(&format!("write-{port}"));
    let databases = Databases::new(folder.0.clone());
    drivers::install(&databases.driver_folder(), engine, drivers::download).unwrap();
    let repository = Repository::in_memory().unwrap();
    let group = GroupInput {
        engine,
        shared: true,
        ..group("shop")
    };
    let group_id = repository.save_database_group(1, None, &group).unwrap();
    let is_postgresql = engine == Engine::Postgresql;
    let pick = |postgresql: &'static str, mysql: &'static str| {
        if is_postgresql { postgresql } else { mysql }
    };
    let input = ConnectionInput {
        host: "127.0.0.1".to_owned(),
        port,
        username: pick("postgres", "root").to_owned(),
        password,
        database: pick("postgres", "shop").to_owned(),
        read_only: false,
        ..environment(group_id, "test")
    };
    let id = repository.save_database_connection(&input).unwrap();
    let bridge = databases.connect(&repository, id).unwrap();
    let run = |sql: &str, pending| {
        let answer = run_in(&bridge, engine, "console", sql, pending);
        assert_eq!(answer["error"], Value::Null, "{sql}");
        answer
    };
    let columns = pick(
        "id BIGINT PRIMARY KEY, note TEXT, big DECIMAL(40,9), ratio REAL, at TIMESTAMPTZ,
         day DATE, ok BOOLEAN, raw BYTEA, doc JSONB, mood UUID",
        "id BIGINT UNSIGNED PRIMARY KEY, note VARCHAR(50) CHARACTER SET utf8mb4,
         big DECIMAL(40,9), ratio FLOAT, at TIMESTAMP(3) NULL, day DATE, ok BIT(1),
         raw VARBINARY(8), doc JSON, mood ENUM('a','b')",
    );
    run("DROP TABLE IF EXISTS shop.edits", false);
    let made = run(
        &format!("CREATE TABLE shop.edits ({columns})"),
        is_postgresql,
    );
    // MySQL has committed it already.
    assert_eq!(made["pending"], is_postgresql);
    if is_postgresql {
        run("COMMIT", true);
    }

    let send = |changes: Vec<Value>| {
        let all = json!({ "schema": "shop", "table": "edits", "changes": changes });
        submit(&bridge, engine, all)
    };
    let read = || {
        let sql = "SELECT * FROM shop.edits ORDER BY id";
        let answer = bridge.call("tab", "query", &["shop", sql, "500"]).unwrap();
        answer["rows"].clone()
    };
    // Two ids that are the same number in floating point.
    let ids = ["9007199254740992", "9007199254740993"];
    let note = "Tiếng Việt 🎉 'x' \\ ?";
    let inserts = ids.map(|id| {
        json!({ "type": "insert", "label": id, "set": [
            ["id", id], ["note", note], ["big", "12345678901234567890.123456789"],
            ["ratio", "0.1"], ["at", "2026-12-24 01:02:03"], ["day", "2026-12-24"],
            ["ok", "true"], ["raw", "0xdeadbeef"], ["doc", "{\"a\": 1}"],
            ["mood", pick("01a27775-fbbc-7153-b266-5ac8346c2743", "a")],
        ]})
    });
    send(inserts.to_vec()).unwrap();
    let rows = read();
    println!("{rows}");
    assert_eq!(rows[1][0], ids[1]);
    assert_eq!(rows[1][1], note);
    assert_eq!(rows[1][7], "0xdeadbeef");

    // Every value that is shown is recognised again, whatever its type.
    let names = [
        "id", "note", "big", "ratio", "at", "day", "ok", "raw", "doc", "mood",
    ];
    let shown = |rows: &Value, row: usize| -> Vec<Value> {
        let named = names.iter().enumerate();
        named
            .map(|(index, name)| json!([name, rows[row][index]]))
            .collect()
    };
    let update = || {
        json!({ "type": "update", "label": "Row 2", "key": [["id", ids[1]]],
        "old": shown(&rows, 1),
        "set": [
            ["note", null], ["big", "-1"], ["ratio", "2.5"], ["at", "2027-01-01 00:00:00"],
            ["day", null], ["ok", "false"], ["raw", null], ["doc", "[]"],
            ["mood", pick("11a27775-fbbc-7153-b266-5ac8346c2743", "b")],
        ]})
    };
    send(vec![update()]).unwrap();
    let changed = read();
    println!("{changed}");
    assert_eq!(changed[0], rows[0], "the row next to it stays");
    assert_eq!(changed[1][1], Value::Null);
    assert_eq!(changed[1][6], "false");
    // The same change again: what the page showed is no longer there.
    let error = send(vec![update()]).unwrap_err();
    assert!(error.contains("somebody changed"), "{error}");

    // Nothing stays of changes of which one fails.
    let delete = || json!({ "type": "delete", "label": "Row 1", "key": [["id", ids[0]]], "old": shown(&changed, 0) });
    let twice = json!({ "type": "insert", "label": "Row 3", "set": [["id", ids[1]]] });
    let error = send(vec![delete(), twice]).unwrap_err();
    assert!(error.starts_with("Row 3: "), "{error}");
    assert_eq!(read(), changed);
    send(vec![delete()]).unwrap();
    assert_eq!(read(), json!([changed[1]]));

    // A console: open until it is committed or rolled back.
    let count = || read().as_array().unwrap().len();
    let deleted = run("DELETE FROM shop.edits WHERE id > 0", false);
    assert_eq!(deleted["updated"], 1);
    assert_eq!(count(), 1);
    run("ROLLBACK", true);
    assert_eq!(count(), 1);
    run("INSERT INTO shop.edits (id) VALUES (5)", false);
    run("INSERT INTO shop.edits (id) VALUES (6)", true);
    run("COMMIT", true);
    assert_eq!(count(), 3);

    // Numbers that look the same every time, however often the same statement runs.
    let floats: Vec<_> = (100..112).map(|id| format!("({id}, 1)")).collect();
    let sql = format!(
        "INSERT INTO shop.edits (id, ratio) VALUES {}",
        floats.join(", ")
    );
    run(&sql, false);
    run("COMMIT", true);
    let now = read();
    let ones = now.as_array().unwrap().iter().enumerate();
    let ones = ones.filter(|(_, row)| row[0].as_str().unwrap().len() == 3);
    let gone = ones.map(|(index, row)| {
        json!({ "type": "delete", "label": row[0], "key": [["id", row[0]]], "old": shown(&now, index) })
    });
    let gone: Vec<_> = gone.collect();
    assert_eq!(gone.len(), 12);
    send(gone).unwrap();
    assert_eq!(count(), 3);

    // Nothing waits for Commit when no row was there to change.
    for sql in [
        "UPDATE shop.edits SET note = 'x' WHERE id = 404",
        "DELETE FROM shop.edits WHERE id = 404",
    ] {
        let missed = run(sql, false);
        assert_eq!(missed["updated"], 0, "{sql}");
        assert_eq!(missed["pending"], false, "{sql}");
    }
    let same = run("UPDATE shop.edits SET id = 5 WHERE id = 5", false);
    // PostgreSQL writes the row anew all the same.
    assert_eq!(same["pending"], is_postgresql);
    assert_eq!(same["updated"], i32::from(is_postgresql));
    if is_postgresql {
        run("ROLLBACK", true);
    }

    // A function that writes: its changes wait for Commit instead of being undone in silence.
    if is_postgresql {
        let made = run(
            "CREATE OR REPLACE FUNCTION shop.touch() RETURNS INT LANGUAGE SQL AS
             $$ UPDATE shop.edits SET note = 'called' WHERE id = 5 RETURNING 1 $$",
            false,
        );
        assert_eq!(made["pending"], true);
        run("COMMIT", true);
        assert_eq!(run("SELECT 1", false)["pending"], false);
        assert_eq!(run("SELECT shop.touch()", false)["pending"], true);
        run("ROLLBACK", true);
        run("DELETE FROM shop.edits WHERE id = 5", false);
        assert_eq!(run("SELECT shop.touch()", true)["pending"], true);
        run("ROLLBACK", true);
        let locked = run("SELECT id FROM shop.edits WHERE id = 5 FOR UPDATE", false);
        assert_eq!(locked["pending"], true);
        run("ROLLBACK", true);
    } else {
        run("DROP FUNCTION IF EXISTS shop.touch", false);
        run(
            "CREATE FUNCTION shop.touch() RETURNS INT DETERMINISTIC RETURN 1",
            false,
        );
        assert_eq!(run("SELECT COUNT(*), 1", false)["pending"], false);
        // It changes nothing, so there is nothing to commit. Sorting makes the server write a temporary table.
        for sql in [
            "SELECT shop.`touch`()",
            "SELECT note, shop.touch(), COUNT(*) FROM shop.edits GROUP BY note ORDER BY 3",
        ] {
            assert_eq!(run(sql, false)["pending"], false, "{sql}");
        }
        for (body, writes) in [
            ("UPDATE shop.edits SET note = 'called' WHERE id = 5", true),
            (
                "UPDATE shop.edits SET note = 'called' WHERE id = 404",
                false,
            ),
            ("INSERT INTO shop.edits (id) VALUES (7)", true),
            ("DELETE FROM shop.edits WHERE id = 5", true),
            ("DELETE FROM shop.edits", true),
        ] {
            run("DROP FUNCTION IF EXISTS shop.touch", false);
            run("DROP PROCEDURE IF EXISTS shop.touch_all", false);
            let function = format!(
                "CREATE FUNCTION shop.touch() RETURNS INT DETERMINISTIC BEGIN {body}; RETURN 1; END"
            );
            // The semicolons in it are not for a console, which runs one statement.
            for sql in [
                function,
                format!("CREATE PROCEDURE shop.touch_all() BEGIN {body}; END"),
            ] {
                let made = bridge.call("console", "run", &["", &sql, "500", "commits", "false"]);
                assert_eq!(made.unwrap()["error"], Value::Null, "{sql}");
            }
            for sql in ["SELECT shop.touch()", "CALL shop.touch_all()"] {
                assert_eq!(run(sql, false)["pending"], writes, "{sql}: {body}");
                if writes {
                    run("ROLLBACK", true);
                }
            }
        }
        assert_eq!(count(), 3);
        let locked = run("SELECT id FROM shop.edits WHERE id = 5 FOR UPDATE", false);
        assert_eq!(locked["pending"], true);
        run("ROLLBACK", true);

        // Statements that MySQL commits by itself take along what waits, also when they fail.
        run("DELETE FROM shop.edits WHERE id = 6", false);
        let failed = run_in(
            &bridge,
            engine,
            "console",
            "ALTER TABLE shop.edits ADD id INT",
            true,
        );
        assert!(failed["error"].is_string());
        assert_eq!(failed["pending"], false);
        assert_eq!(count(), 2);
        run("INSERT INTO shop.edits (id) VALUES (6)", false);
        run("COMMIT", true);

        // A table without transactions.
        run("DROP TABLE IF EXISTS shop.old_table", false);
        run(
            "CREATE TABLE shop.old_table (id INT PRIMARY KEY) ENGINE = MyISAM",
            false,
        );
        let details = bridge
            .call("tree", "table", &["shop", "old_table"])
            .unwrap();
        assert_eq!(details["transactional"], false);
        let change = json!({ "schema": "shop", "table": "old_table", "changes": [
            { "type": "insert", "label": "Row 1", "set": [["id", "1"]] },
        ]});
        let error = submit(&bridge, engine, change).unwrap_err();
        assert!(error.contains("no transactions"), "{error}");
        run("INSERT INTO shop.old_table VALUES (1)", false);
        let undone = run("ROLLBACK", true);
        println!("{undone}");
        assert!(undone["note"].is_string());
        // MySQL empties such a table without counting rows.
        let emptied = run("DELETE FROM shop.old_table", false);
        assert_eq!(emptied["updated"], 1);
        assert_eq!(emptied["pending"], true);
        run("ROLLBACK", true);
    }
    let details = bridge.call("tree", "table", &["shop", "edits"]).unwrap();
    assert_eq!(details["transactional"], true);

    // Everything about a table with an odd name.
    let quoted = engine.table("shop", "chi tiết's");
    let remark = |text: &str| {
        if is_postgresql {
            String::new()
        } else {
            format!("COMMENT '{text}'")
        }
    };
    run(
        &format!(
            "CREATE TABLE {quoted} (id INT NOT NULL {}, part INT NOT NULL DEFAULT 7, edit_id {},
             code VARCHAR(9) DEFAULT '', PRIMARY KEY (id, part), CONSTRAINT one_code UNIQUE (code),
             CONSTRAINT to_edit FOREIGN KEY (edit_id) REFERENCES shop.edits (id) ON DELETE CASCADE,
             CONSTRAINT positive CHECK (part > 0)) {}",
            remark("배너 id"),
            pick("BIGINT", "BIGINT UNSIGNED"),
            remark("관리 테이블"),
        ),
        false,
    );
    if is_postgresql {
        for sql in [
            format!("COMMENT ON TABLE {quoted} IS '관리 테이블'"),
            format!("COMMENT ON COLUMN {quoted}.id IS '배너 id'"),
            "CREATE OR REPLACE FUNCTION shop.keep() RETURNS TRIGGER LANGUAGE plpgsql AS
             $$ BEGIN RETURN NEW; END $$"
                .to_owned(),
            format!(
                "CREATE TRIGGER look BEFORE INSERT ON {quoted} FOR EACH ROW EXECUTE FUNCTION shop.keep()"
            ),
            format!("CREATE INDEX by_part ON {quoted} (part DESC, code)"),
            format!("GRANT SELECT ON {quoted} TO PUBLIC"),
        ] {
            run(&sql, true);
        }
        run("COMMIT", true);
    } else {
        for sql in [
            format!(
                "CREATE TRIGGER shop.look BEFORE INSERT ON {quoted} FOR EACH ROW SET NEW.code = 'x'"
            ),
            format!("CREATE INDEX by_part ON {quoted} (part, code(3))"),
        ] {
            run(&sql, false);
        }
    }
    let read_details = |table: &str| details::read(&bridge, engine, "shop", table);
    let parts = read_details("chi tiết's");
    let gone = read_details("nowhere").unwrap_err();
    run(&format!("DROP TABLE {quoted}"), false);
    if is_postgresql {
        run("COMMIT", true);
    }
    assert!(gone.contains("nowhere"), "{gone}");
    let parts = parts.unwrap();
    println!("{parts:#?}");
    assert!(parts.iter().all(|part| part.error.is_none()));
    let about = |part: &str, item: &str, label: &str| detail(&parts, part, item, label);
    assert_eq!(about("table", "chi tiết's", "Comment"), "관리 테이블");
    assert_eq!(about("columns", "id", "Comment"), "배너 id");
    assert_eq!(about("columns", "id", "Primary key"), "yes");
    assert_eq!(about("columns", "code", "Primary key"), "no");
    assert_eq!(about("columns", "part", "Default"), "7");
    assert_eq!(about("columns", "part", "Nullable"), "no");
    assert_eq!(
        about("columns", "code", "Default"),
        pick("''::character varying", "''")
    );
    assert_eq!(about("indexes", "one_code", "Unique"), "yes");
    assert_eq!(
        about("indexes", "by_part", "Columns"),
        pick("part, code", "part, code(3)")
    );
    let foreign = about("foreign keys", "to_edit", pick("Definition", "On delete"));
    assert!(foreign.to_lowercase().contains("cascade"), "{foreign}");
    if is_postgresql {
        assert_eq!(
            about("keys", "chi tiết's_pkey", "Definition"),
            "PRIMARY KEY (id, part)"
        );
        assert_eq!(about("triggers", "look", "Function"), "keep()");
        assert_eq!(about("grants", "PUBLIC", "Privileges"), "select");
        about("checks", "positive", "Definition");
    } else {
        assert_eq!(about("table", "chi tiết's", "Engine"), "InnoDB");
        assert_eq!(about("keys", "PRIMARY", "Columns"), "id, part");
        assert_eq!(about("foreign keys", "to_edit", "To table"), "shop.edits");
        assert_eq!(about("triggers", "look", "Event"), "insert");
        // MySQL 5.7 accepts checks but drops them.
        let version = bridge.call("tree", "product", &[]).unwrap();
        if !version.as_str().unwrap().contains(" 5.7") {
            about("checks", "positive", "Expression");
        }
    }

    // Two that wait for each other: the server undoes one of them, and that is said.
    let other = bridge.clone();
    let ask = move |bridge: &Bridge, session: &str, id: i32, pending| {
        let sql = format!("UPDATE shop.edits SET note = 'x' WHERE id = {id}");
        run_in(bridge, engine, session, &sql, pending)
    };
    assert_eq!(ask(&bridge, "one", 5, false)["pending"], true);
    assert_eq!(ask(&bridge, "two", 6, false)["pending"], true);
    let waiting = thread::spawn(move || ask(&other, "one", 6, true));
    thread::sleep(Duration::from_millis(700));
    let answers = [ask(&bridge, "two", 5, true), waiting.join().unwrap()];
    println!("{answers:?}");
    let undone: Vec<_> = answers
        .iter()
        .filter(|answer| answer["pending"] == false)
        .collect();
    assert_eq!(undone.len(), 1);
    let error = undone[0]["error"].as_str().unwrap();
    assert!(error.contains("were rolled back"), "{error}");
    databases.disconnect(&[id]);

    // Read-only again, the server refuses even what gets past us.
    let input = ConnectionInput {
        id: Some(id),
        read_only: true,
        password: None,
        ..input
    };
    repository.save_database_connection(&input).unwrap();
    let bridge = databases.connect(&repository, id).unwrap();
    let sql = "DELETE FROM shop.edits";
    let refused = bridge
        .call("tab", "query", &["shop", sql, "5"])
        .unwrap_err();
    let refused = refused.to_lowercase().replace('-', " ");
    assert!(refused.contains("read only"), "{refused}");
    if is_postgresql {
        // Not even after the transaction that was read-only has ended.
        let sql = "SELECT 1; COMMIT; DELETE FROM shop.edits";
        let error = bridge
            .call("tab", "query", &["shop", sql, "5"])
            .unwrap_err();
        assert!(error.contains("read-only"), "{error}");
    }
}

/// Against a real server, such as one in Docker:
/// `CARSON_TEST_MYSQL=3307:password cargo test --test database_test -- --ignored`
#[test]
#[ignore = "needs a MySQL server"]
fn reads_mysql_and_cannot_change_it() {
    let (port, password) = std::env::var("CARSON_TEST_MYSQL")
        .ok()
        .and_then(|value| {
            let (port, password) = value.split_once(':')?;
            Some((port.parse().ok()?, password.to_owned()))
        })
        .expect("CARSON_TEST_MYSQL is port:password");
    let folder = TestFolder::new(&format!("mysql-{port}"));
    let databases = Databases::new(folder.0.clone());
    let repository = Repository::in_memory().unwrap();
    let group_id = repository
        .save_database_group(
            1,
            None,
            &GroupInput {
                shared: true,
                ..group("shop")
            },
        )
        .unwrap();
    let input = ConnectionInput {
        host: "127.0.0.1".to_owned(),
        port,
        username: "root".to_owned(),
        password: Some(password),
        ..environment(group_id, "test")
    };
    let missing = databases.test(&repository, input.clone()).unwrap_err();
    assert!(missing.contains("not downloaded yet"), "{missing}");
    drivers::install(&databases.driver_folder(), Engine::Mysql, drivers::download).unwrap();
    let product = databases.test(&repository, input.clone()).unwrap();
    assert!(product.as_str().unwrap().starts_with("MySQL"), "{product}");
    let wrong = ConnectionInput {
        password: Some("wrong".to_owned()),
        ..input.clone()
    };
    let error = databases.test(&repository, wrong).unwrap_err();
    assert!(error.contains("Access denied"), "{error}");
    let nowhere = ConnectionInput {
        port: 1,
        ..input.clone()
    };
    let error = databases.test(&repository, nowhere).unwrap_err();
    assert!(error.contains("refused"), "{error}");

    let id = repository.save_database_connection(&input).unwrap();
    let bridge = databases.connect(&repository, id).unwrap();
    let query = |sql: &str| bridge.call("tab", "query", &["shop", sql, "500"]);
    let answer = query("SELECT * FROM `các loại` ORDER BY id DESC").unwrap();
    println!("{}", serde_json::to_string_pretty(&answer).unwrap());
    let first = &answer["rows"][0];
    assert_eq!(first[0], "18446744073709551615");
    assert_eq!(first[1], "Tiếng Việt 🎉");
    assert_eq!(first[2], "2026-12-24 01:02:03");
    assert_eq!(first[3], "2026-12-24 01:02:03");
    assert_eq!(first[4], "0000-00-00");
    assert_eq!(first[5], "12345678901234567890.123456789");
    assert_eq!(first[6], "0xdeadbeef");
    assert_eq!(first[7], "5");
    assert_eq!(first[8], "true");
    assert_eq!(first[9], "2026");
    assert_eq!(answer["rows"][1][1], Value::Null);

    // The server refuses, whatever the text looks like to us.
    for sql in [
        "INSERT INTO `các loại` (id) VALUES (7)",
        "DELETE FROM `các loại`",
        "CREATE TABLE made (id INT)",
        "DROP TABLE `các loại`",
        "TRUNCATE TABLE `các loại`",
    ] {
        let error = query(sql).unwrap_err();
        assert!(
            error.to_lowercase().contains("read-only") || error.contains("READ ONLY"),
            "{sql}: {error}"
        );
    }
    let count = query("SELECT COUNT(*) FROM `các loại`").unwrap();
    assert_eq!(count["rows"], json!([["2"]]));

    let tree = |command: &str, arguments: &[&str]| bridge.call("tree", command, arguments).unwrap();
    let schemas = tree("schemas", &[]);
    assert_eq!(schemas["current"], "shop");
    assert!(
        schemas["names"]
            .as_array()
            .unwrap()
            .contains(&json!("shop"))
    );
    let tables = tree("tables", &["shop"]);
    assert_eq!(
        tables,
        json!([{ "name": "các loại", "view": false }, { "name": "nhìn", "view": true }])
    );
    let table = tree("table", &["shop", "các loại"]);
    println!("{}", serde_json::to_string_pretty(&table).unwrap());
    assert_eq!(table["columns"][0]["key"], true);
    assert_eq!(table["indexes"].as_array().unwrap().len(), 2);
    let page = Engine::Mysql.page_sql(&TablePage {
        schema: "shop".to_owned(),
        table: "các loại".to_owned(),
        filter: "id > 5 # all but one".to_owned(),
        order: "id".to_owned(),
        page: 0,
        key: vec![],
    });
    assert_eq!(query(&page).unwrap()["rows"].as_array().unwrap().len(), 1);
    for name in ["các loại", "nhìn"] {
        let ddl = query(&Engine::Mysql.ddl_sql("shop", name).unwrap()).unwrap();
        assert!(ddl["rows"][0][1].as_str().unwrap().starts_with("CREATE"));
    }

    let running = bridge.clone();
    let sleeping =
        thread::spawn(move || running.call("long", "query", &["", "SELECT SLEEP(60)", "5"]));
    thread::sleep(Duration::from_millis(1500));
    let started = Instant::now();
    databases.stop_session(id, "long", false).unwrap();
    println!("stopped: {:?}", sleeping.join().unwrap());
    assert!(started.elapsed() < Duration::from_secs(10));
    databases.disconnect(&[id]);
    assert!(!bridge.is_running());
}

/// Like the one above for other engines: `CARSON_TEST_SERVER=postgresql:5433:password`.
/// The server has a schema `shop` with a table `odd_name` of the rows 1 and 2.
#[test]
#[ignore = "needs a server"]
fn reads_other_servers_and_cannot_change_them() {
    let value = std::env::var("CARSON_TEST_SERVER").expect("engine:port:password");
    let mut parts = value.splitn(3, ':');
    let mut part = || parts.next().expect("engine:port:password");
    let engine = Engine::parse(part()).unwrap();
    let port = part().parse().unwrap();
    let password = Some(part().to_owned());
    let folder = TestFolder::new(engine.as_str());
    let databases = Databases::new(folder.0.clone());
    drivers::install(&databases.driver_folder(), engine, drivers::download).unwrap();
    let repository = Repository::in_memory().unwrap();
    let group = GroupInput {
        engine,
        shared: true,
        ..group("shop")
    };
    let group_id = repository.save_database_group(1, None, &group).unwrap();
    let is_postgresql = engine == Engine::Postgresql;
    let input = ConnectionInput {
        host: "127.0.0.1".to_owned(),
        port,
        username: if is_postgresql { "postgres" } else { "root" }.to_owned(),
        password,
        database: if is_postgresql { "postgres" } else { "shop" }.to_owned(),
        ..environment(group_id, "test")
    };
    println!("{}", databases.test(&repository, input.clone()).unwrap());
    let id = repository.save_database_connection(&input).unwrap();
    let bridge = databases.connect(&repository, id).unwrap();
    let query = |sql: &str| bridge.call("tab", "query", &["shop", sql, "500"]);
    let tree = |command: &str, arguments: &[&str]| bridge.call("tree", command, arguments).unwrap();

    println!("{}", tree("schemas", &[]));
    assert_eq!(
        tree("tables", &["shop"]),
        json!([{ "name": "odd_name", "view": false }])
    );
    let table = tree("table", &["shop", "odd_name"]);
    println!("{table}");
    assert_eq!(table["columns"][0]["key"], true);
    let page = TablePage {
        schema: "shop".to_owned(),
        table: "odd_name".to_owned(),
        filter: "id > 1".to_owned(),
        ..TablePage::default()
    };
    let rows = query(&engine.page_sql(&page)).unwrap();
    println!("{rows}");
    assert_eq!(rows["rows"].as_array().unwrap().len(), 1);
    // The schema that was chosen is where a name without one is looked for.
    assert!(query("SELECT * FROM odd_name").is_ok());
    for sql in [
        "INSERT INTO odd_name (id) VALUES (7)",
        "DELETE FROM shop.odd_name",
        "CREATE TABLE shop.made (id INT)",
        "DROP TABLE shop.odd_name",
    ] {
        let error = query(sql).unwrap_err();
        let error = error.to_lowercase().replace('-', " ");
        assert!(error.contains("read only"), "{sql}: {error}");
    }
    let count = query("SELECT COUNT(*) FROM odd_name").unwrap();
    assert_eq!(count["rows"], json!([["2"]]));
}

/// One page of this table holds more than the Java process may use. Started like
/// `changes_rows_of_a_server`.
#[test]
#[ignore = "needs a server"]
fn a_page_of_huge_values_does_not_fill_the_memory() {
    let value = std::env::var("CARSON_TEST_SERVER").expect("engine:port:password");
    let parts: Vec<_> = value.splitn(3, ':').collect();
    let engine = Engine::parse(parts[0]).unwrap();
    let folder = TestFolder::new(&format!("huge-{}", parts[1]));
    let databases = Databases::new(folder.0.clone());
    drivers::install(&databases.driver_folder(), engine, drivers::download).unwrap();
    let repository = Repository::in_memory().unwrap();
    let group = GroupInput {
        engine,
        shared: true,
        ..group("shop")
    };
    let group_id = repository.save_database_group(1, None, &group).unwrap();
    let is_postgresql = engine == Engine::Postgresql;
    let input = ConnectionInput {
        host: "127.0.0.1".to_owned(),
        port: parts[1].parse().unwrap(),
        username: if is_postgresql { "postgres" } else { "root" }.to_owned(),
        password: Some(parts[2].to_owned()),
        database: if is_postgresql { "postgres" } else { "shop" }.to_owned(),
        read_only: false,
        ..environment(group_id, "test")
    };
    let id = repository.save_database_connection(&input).unwrap();
    let bridge = databases.connect(&repository, id).unwrap();
    let kind = if is_postgresql { "TEXT" } else { "LONGTEXT" };
    for sql in [
        "DROP TABLE IF EXISTS shop.huge".to_owned(),
        format!("CREATE TABLE shop.huge (id INT PRIMARY KEY, body {kind})"),
        "INSERT INTO shop.huge VALUES (1, REPEAT('x', 5000000))".to_owned(),
    ] {
        let answer = run_in(&bridge, engine, "console", &sql, false);
        assert_eq!(answer["error"], Value::Null, "{sql}");
        run_in(&bridge, engine, "console", "COMMIT", false);
    }
    for step in [1, 2, 4, 8, 16, 32, 64] {
        let sql = format!("INSERT INTO shop.huge SELECT id + {step}, body FROM shop.huge");
        run_in(&bridge, engine, "console", &sql, false);
        let answer = run_in(&bridge, engine, "console", "COMMIT", true);
        assert_eq!(answer["error"], Value::Null);
    }
    let page = engine.page_sql(&TablePage {
        schema: "shop".to_owned(),
        table: "huge".to_owned(),
        key: vec!["id".to_owned()],
        ..TablePage::default()
    });
    let answer = bridge
        .call("tab", "query", &["shop", &page, "500"])
        .unwrap();
    println!("{} ms", answer["ms"]);
    assert_eq!(answer["rows"].as_array().unwrap().len(), 128);
    assert_eq!(answer["cut"].as_array().unwrap().len(), 128);
    run_in(&bridge, engine, "console", "DROP TABLE shop.huge", false);
    run_in(&bridge, engine, "console", "COMMIT", is_postgresql);
}
