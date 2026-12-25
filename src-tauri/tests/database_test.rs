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
        engine::{Engine, Family, Kind, TablePage},
        redis,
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
        (Mysql, "SELECT * FROM a FOR SHARE", Kind::Write),
        (Mysql, "SELECT * FROM a LOCK IN SHARE MODE", Kind::Write),
        (Postgresql, "SELECT * FROM a FOR KEY SHARE", Kind::Write),
        (
            Postgresql,
            "SELECT substring(b FROM 1 FOR 2) FROM a",
            Kind::Read,
        ),
        (Mysql, "INSERT INTO a VALUES (1)", Kind::Change),
        (Mysql, "REPLACE INTO a VALUES (1)", Kind::Change),
        (Mysql, "CALL a()", Kind::Change),
        // It may announce something, of which nothing tells.
        (Postgresql, "CALL a()", Kind::Write),
        (Postgresql, "NOTIFY a", Kind::Write),
        (Postgresql, "end;", Kind::Commit),
        (Postgresql, "ABORT", Kind::Rollback),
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
        (Postgresql, r"SELECT E'a''b\''; COMMIT; DELETE FROM t; --'"),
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
        family: Family::Sql,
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

#[test]
fn nothing_runs_that_was_stopped_while_it_still_connected() {
    let folder = TestFolder::new("early-stop");
    let (Some(driver), Ok(java)) = (h2(), find_java()) else {
        return;
    };
    let address = Address {
        family: Family::Sql,
        url: "jdbc:h2:mem:slow;DB_CLOSE_DELAY=-1;INIT=CREATE ALIAS IF NOT EXISTS WAIT FOR \
              'java.lang.Thread.sleep(long)'\\;CALL WAIT(1200)"
            .to_owned(),
        uses_catalogs: false,
        read_only: false,
        properties: vec![("user".to_owned(), "sa".to_owned())],
    };
    let begun = Instant::now();
    let bridge = Bridge::start(&java, &folder.0, &driver, &address).unwrap();
    // Java takes most of that time, and a stop until then is not for what follows.
    assert!(bridge.ready.elapsed() < begun.elapsed() / 2);
    let create = ["", "CREATE TABLE LATE (A INT)", "5", "commits", "false"];
    thread::scope(|scope| {
        let run = scope.spawn(|| bridge.call("console", "run", &create).unwrap());
        thread::sleep(Duration::from_millis(500));
        bridge.call("console", "cancel", &[]).unwrap();
        let answer = run.join().unwrap();
        assert!(
            answer["error"].as_str().unwrap().contains("Stopped"),
            "{answer}"
        );
    });
    let read = |sql: &str| {
        bridge
            .call("console", "run", &["", sql, "5", "read", "false"])
            .unwrap()
    };
    let error = read("SELECT * FROM LATE");
    assert!(error["error"].as_str().unwrap().contains("LATE"), "{error}");
    assert_eq!(read("SELECT 1")["rows"], json!([["1"]]));

    // What still waits for its turn in the tab is stopped too, but not what is asked for after that.
    thread::scope(|scope| {
        let long = "SELECT COUNT(*) FROM SYSTEM_RANGE(1, 100000) A, SYSTEM_RANGE(1, 100000) B";
        let ask = |sql| bridge.call("tab", "query", &["", sql, "5"]);
        let first = scope.spawn(move || ask(long));
        thread::sleep(Duration::from_millis(1500));
        let second = scope.spawn(move || ask("SELECT 2"));
        thread::sleep(Duration::from_millis(200));
        bridge.call("tab", "cancel", &[]).unwrap();
        assert_eq!(ask("SELECT 3").unwrap()["rows"], json!([["3"]]));
        assert!(first.join().unwrap().is_err());
        assert!(second.join().unwrap().unwrap_err().contains("Stopped"));
    });

    // What waits for Commit is told of when a statement that commits by itself fails after that.
    let run = |sql: &str, kind: &str, pending: &str| {
        bridge
            .call("console", "run", &["", sql, "5", kind, pending])
            .unwrap()
    };
    run(
        "CREATE TABLE KEPT (ID INT PRIMARY KEY, B BIGINT DEFAULT WAIT(300))",
        "commits",
        "false",
    );
    let insert = run("INSERT INTO KEPT (ID, B) VALUES (1, 1)", "write", "false");
    assert_eq!(insert["pending"], true, "{insert}");
    let failed = run("CREATE TABLE KEPT (ID INT)", "commits", "true");
    assert!(
        failed["error"].as_str().unwrap().contains("were committed"),
        "{failed}"
    );
    let failed = run("CREATE TABLE KEPT (ID INT)", "commits", "false");
    assert!(
        !failed["error"].as_str().unwrap().contains("were committed"),
        "{failed}"
    );

    // A submit that is stopped on the way writes nothing, and says so.
    let rows: Vec<_> = (10..16)
        .map(|id| json!({ "type": "insert", "label": format!("Row {id}"), "set": [["ID", id.to_string()]] }))
        .collect();
    let all = json!({ "schema": "PUBLIC", "table": "KEPT", "changes": rows });
    thread::scope(|scope| {
        let submitted = scope.spawn(|| submit(&bridge, Engine::Postgresql, all));
        thread::sleep(Duration::from_millis(700));
        bridge.call("tab", "cancel", &[]).unwrap();
        let error = submitted.join().unwrap().unwrap_err();
        assert!(!error.contains("before it ran"), "{error}");
    });
    assert_eq!(read("SELECT ID FROM KEPT")["rows"], json!([["1"]]));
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
/// Commands run on as many threads as there are processors. Stop is one of them.
#[test]
fn many_long_queries_do_not_hold_up_other_commands() {
    let folder = TestFolder::new("many");
    let Some(bridge) = start_h2(&folder) else {
        return;
    };
    let bridge = Arc::new(bridge);
    let sql = "SELECT COUNT(*) FROM SYSTEM_RANGE(1, 100000) A, SYSTEM_RANGE(1, 100000) B";
    let count = thread::available_parallelism().unwrap().get() + 1;
    for number in 0..count {
        let bridge = bridge.clone();
        tauri::async_runtime::spawn(async move {
            bridge.call(&number.to_string(), "query", &["", sql, "5"])
        });
    }
    thread::sleep(Duration::from_secs(1));
    let (sender, answer) = std::sync::mpsc::channel();
    tauri::async_runtime::spawn(async move { sender.send(()) });
    let answer = answer.recv_timeout(Duration::from_secs(5));
    bridge.stop();
    assert!(answer.is_ok(), "every thread waits for a query");
}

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

/// Runs a statement in a console where `schema` is chosen.
fn run_at(bridge: &Bridge, engine: Engine, schema: &str, sql: &str) -> Value {
    let statement = engine.statement(sql, false).unwrap();
    let arguments = [
        schema,
        &statement.sql,
        "5",
        statement.kind.as_str(),
        "false",
    ];
    let answer = bridge.call("place", "run", &arguments).unwrap();
    assert_eq!(answer["error"], Value::Null, "{sql}");
    answer
}

#[test]
fn a_console_tells_where_the_user_went() {
    let folder = TestFolder::new("place");
    let Some(bridge) = start_h2(&folder) else {
        return;
    };
    let run = |schema: &str, sql: &str| run_at(&bridge, Engine::Postgresql, schema, sql);
    run("PUBLIC", "CREATE SCHEMA B");
    assert_eq!(run("PUBLIC", "SET SCHEMA B")["schema"], "B");
    assert_eq!(run("B", "SELECT SCHEMA()")["rows"][0][0], "B");
    assert_eq!(run("PUBLIC", "SELECT 1")["schema"], Value::Null);
}

/// Started like `changes_rows_of_a_server`.
#[test]
#[ignore = "needs a server"]
fn a_console_of_a_server_goes_on_where_the_user_went() {
    let value = std::env::var("CARSON_TEST_SERVER").expect("engine:port:password");
    let engine = Engine::parse(value.split(':').next().unwrap()).unwrap();
    let is_postgresql = engine == Engine::Postgresql;
    let user = if is_postgresql { "postgres" } else { "root" };
    // The driver is in the folder, so that has to stay.
    let (bridge, _folder, _databases, ..) = connect_server("place", user, false);
    let run = |schema: &str, sql: &str| run_at(&bridge, engine, schema, sql);
    let with_tables = if is_postgresql { "CASCADE" } else { "" };
    for schema in ["place_a", "place_b"] {
        // Those of an earlier run.
        run("", &format!("DROP SCHEMA IF EXISTS {schema} {with_tables}"));
        run("", &format!("CREATE SCHEMA {schema}"));
        run(schema, "CREATE TABLE here (name VARCHAR(20))");
        run(schema, &format!("INSERT INTO here VALUES ('{schema}')"));
        if is_postgresql {
            run("", "COMMIT");
        }
    }
    let here = |schema: &str| run(schema, "SELECT name FROM here")["rows"][0][0].clone();
    assert_eq!(here("place_a"), "place_a");
    let go = if is_postgresql {
        "SET search_path TO place_b, place_a"
    } else {
        "USE place_b"
    };
    assert_eq!(run("place_a", go)["schema"], "place_b");
    assert_eq!(here("place_b"), "place_b");
    if is_postgresql {
        // The rest of the path is kept, until another schema is chosen.
        let path = |schema| run(schema, "SHOW search_path")["rows"][0][0].clone();
        assert_eq!(path("place_b"), "place_b, place_a");
        assert_eq!(path("place_a"), "place_a");
        assert_eq!(path("place_b"), "place_b");
    }
    assert_eq!(here("place_a"), "place_a");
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
        password: Some("wrong-password".to_owned()),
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

#[test]
fn commands_of_redis_are_split_and_only_reading_ones_run_when_read_only() {
    let split = |text: &str| redis::command(text, true).unwrap().arguments;
    assert_eq!(split("get a"), ["get", "a"]);
    assert_eq!(split("  # a comment\n GET\ta \n\n"), ["GET", "a"]);
    assert_eq!(
        split(r#"SET "a b\x00\xac\n\"" 'it\'s \n'"#),
        ["SET", r#"a b\x00\xac\n""#, r"it's \\n"]
    );
    assert_eq!(split("SET \"Đơn 🎉\" \"{\n}\""), ["SET", "Đơn 🎉", r"{\n}"]);
    // Spaces that come along when text is copied, and the ones that input methods type.
    for space in ["\u{a0}", "\u{3000}", "\x0b", "\x0c", " \u{2009}\t"] {
        assert_eq!(split(&format!("GET{space}a{space}")), ["GET", "a"]);
        assert_eq!(
            split(&format!("{space}GET \"a{space}b\"{space}\n")).len(),
            2
        );
    }
    // What the page shows as a key finds that key again.
    let key = [0xac, 0xed, 0, 5, b'\\', b'x', 0xc4];
    let shown = redis::escape(&key);
    assert_eq!(shown, r"\xac\xed\x00\x05\\x\xc4");
    assert_eq!(split(&format!("GET \"{shown}\""))[1], shown);
    for wrong in [
        "",
        "# a",
        "GET a\nGET b",
        "GET \"a",
        "GET 'a'b",
        // These end a line too, although an editor may show them as one.
        "DEL a\u{2028}GET b",
        "DEL a\u{2029}GET b",
        "DEL a\u{85}GET b",
        "DEL a\rGET b",
    ] {
        assert!(redis::command(wrong, true).is_err(), "{wrong}");
    }

    for reads in [
        "GET a",
        "hgetall a",
        "SCAN 0",
        "CONFIG GET a*",
        "memory usage a",
        "TTL a",
    ] {
        assert!(redis::command(reads, false).is_ok(), "{reads}");
    }
    for writes in [
        "SET a b",
        "DEL a",
        "EXPIRE a 1",
        "GETDEL a",
        "GETEX a EX 1",
        "SORT a STORE b",
        "CONFIG SET a b",
        "CONFIG",
        "EVAL x 0",
        "FCALL x 0",
        "XREADGROUP a",
        "MEMORY PURGE",
        "SCRIPT LOAD x",
        "SPOP a",
        "GEORADIUS a",
        "BITFIELD a",
        "PFMERGE a",
        "RESTORE a",
        "COPY a b",
        "NOBODY a",
        "SLOWLOG RESET",
        "CLIENT KILL a",
        "\"SE\\x54\" a b",
        "FLUSHALL",
    ] {
        let error = redis::command(writes, false).unwrap_err();
        assert!(error.contains("read-only"), "{writes}: {error}");
        assert!(redis::command(writes, true).is_ok(), "{writes}");
    }
    for never in [
        "SELECT 1",
        "MULTI",
        "SUBSCRIBE a",
        "MONITOR",
        "CLIENT REPLY OFF",
        "AUTH a",
        "UNSUBSCRIBE a b",
        "PUNSUBSCRIBE",
        "SUNSUBSCRIBE a",
    ] {
        assert!(redis::command(never, true).is_err(), "{never}");
    }
    let warned = |text| redis::command(text, true).unwrap().warning.is_some();
    for text in [
        "FLUSHALL",
        "flushdb async",
        "KEYS *",
        "CONFIG SET a b",
        "SHUTDOWN",
    ] {
        assert!(warned(text), "{text}");
    }
    for text in ["GET a", "DEL a", "CONFIG GET a", "CLUSTER INFO"] {
        assert!(!warned(text), "{text}");
    }
}

#[test]
fn a_page_of_mongodb_is_a_statement_that_can_be_run_again() {
    let page = |filter: &str, order: &str, page| {
        Engine::Mongodb.page_sql(&TablePage {
            schema: "shop".to_owned(),
            table: "a \"b".to_owned(),
            filter: filter.to_owned(),
            order: order.to_owned(),
            key: Vec::new(),
            page,
        })
    };
    assert_eq!(
        page(" ", "", 0),
        r#"db.getCollection("a \"b").find({}).sort({_id: 1}).skip(0).limit(501)"#
    );
    assert_eq!(
        page("{a: 1} // new", "{a: -1}", 2),
        "db.getCollection(\"a \\\"b\").find({a: 1} // new\n).sort({a: -1}\n).skip(1000).limit(501)"
    );
    assert!(Engine::Redis.url("a", 1, "x").is_err());
    assert_eq!(Engine::Redis.url("a", 1, "").unwrap(), "a:1/");
    assert!(Engine::Redis.properties("ssl=true").is_ok());
    assert!(Engine::Redis.properties("ssl=maybe").is_err());
}

/// A connection to a server that `CARSON_TEST_SERVER=engine:port:password` tells.
fn connect_server(
    name: &str,
    user: &str,
    read_only: bool,
) -> (
    Arc<Bridge>,
    TestFolder,
    Databases,
    Repository,
    ConnectionInput,
) {
    let value = std::env::var("CARSON_TEST_SERVER").expect("engine:port:password");
    let parts: Vec<_> = value.splitn(3, ':').collect();
    let engine = Engine::parse(parts[0]).unwrap();
    let folder = TestFolder::new(&format!("{name}-{}", parts[1]));
    let databases = Databases::new(folder.0.clone());
    drivers::install(&databases.driver_folder(), engine, drivers::download).unwrap();
    let repository = Repository::in_memory().unwrap();
    let group = GroupInput {
        engine,
        shared: true,
        ..group("shop")
    };
    let input = ConnectionInput {
        host: "127.0.0.1".to_owned(),
        port: parts[1].parse().unwrap(),
        username: user.to_owned(),
        password: Some(parts[2].to_owned()),
        database: String::new(),
        parameters: if user.is_empty() {
            ""
        } else {
            "authSource=admin"
        }
        .to_owned(),
        read_only,
        ..environment(
            repository.save_database_group(1, None, &group).unwrap(),
            "test",
        )
    };
    println!("{}", databases.test(&repository, input.clone()).unwrap());
    let wrong = ConnectionInput {
        password: Some("wrong-password".to_owned()),
        ..input.clone()
    };
    let refused = databases.test(&repository, wrong).unwrap_err();
    println!("refused: {refused}");
    assert!(!refused.contains("wrong-password"), "{refused}");
    let nowhere = ConnectionInput {
        port: 1,
        ..input.clone()
    };
    println!(
        "nowhere: {}",
        databases.test(&repository, nowhere).unwrap_err()
    );
    let id = repository.save_database_connection(&input).unwrap();
    let bridge = databases.connect(&repository, id).unwrap();
    (bridge, folder, databases, repository, input)
}

/// `CARSON_TEST_SERVER=redis:33608:password`. Only for a server that holds nothing.
#[test]
#[ignore = "needs a Redis server"]
fn browses_redis_by_scanning_and_runs_commands() {
    let (bridge, _folder, databases, repository, input) = connect_server("redis", "", false);
    let run_in = |database: &str, text: &str| {
        let command = redis::command(text, true).unwrap();
        let mut arguments = vec![database, "500"];
        arguments.extend(command.arguments.iter().map(String::as_str));
        bridge.call("console", "run", &arguments)
    };
    let run = |text: &str| run_in("3", text).unwrap_or_else(|error| panic!("{text}: {error}"));
    let rows = |key: &str, filter: &str, page: &str| {
        bridge.call("tab", "rows", &["3", key, filter, page, "500"])
    };

    assert_eq!(run("PING")["rows"], json!([["PONG"]]));
    assert_eq!(run("PING")["pending"], false);
    assert_eq!(run("GET nothing")["rows"], json!([[null]]));
    run("SET \"\\xac\\xed\\x00\\x05key\" \"a\\x00b\"");
    run("SET text \"Tiếng Việt 🎉\\nhai\" EX 5000");
    run("HSET hash a 1 b \"hai ba\"");
    run("RPUSH list một hai ba");
    run("SADD set x y");
    run("ZADD zset 1.5 x 2 y");
    run("XADD stream 1-1 a 1");
    run("XADD stream 2-1 a 2 b 3");
    assert_eq!(run("HGETALL hash")["columns"][0]["name"], "field");
    assert_eq!(
        run("ZRANGE zset 0 -1 WITHSCORES")["rows"],
        json!([["x", "1.5"], ["y", "2"]])
    );
    assert_eq!(
        run("XRANGE stream - + COUNT 1")["rows"],
        json!([[r#"["1-1", ["a", "1"]]"#]])
    );
    assert!(run("INFO server")["rows"].as_array().unwrap().len() > 5);
    let error = run_in("3", "LPUSH hash 1").unwrap_err();
    assert!(error.contains("WRONGTYPE"), "{error}");

    // The keys, with what is in them.
    let keys = rows("", "", "0").unwrap();
    println!("{keys}");
    let all = keys["rows"].as_array().unwrap();
    assert_eq!((all.len(), &keys["more"]), (7, &json!(false)));
    let key = |name: &str| {
        all.iter()
            .find(|row| row[0] == name)
            .unwrap_or_else(|| panic!("{name}"))
    };
    assert_eq!(key(r"\xac\xed\x00\x05key")[4], r"a\x00b");
    assert_eq!(key("text")[4], "Tiếng Việt 🎉\nhai");
    assert_eq!(key("text")[2], "1h 23m");
    assert_eq!(
        (&key("hash")[1], &key("hash")[3]),
        (&json!("hash"), &json!("2 items"))
    );
    assert_eq!(key("hash")[2], "never");
    assert_eq!(
        rows("", "z*", "0").unwrap()["rows"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    // Each kind of key.
    let read = |key: &str| rows(key, "", "0").unwrap();
    assert_eq!(read(r"\xac\xed\x00\x05key")["rows"], json!([[r"a\x00b"]]));
    assert!(
        read("text")["note"]
            .as_str()
            .unwrap()
            .contains("expires in 1h 23m")
    );
    assert_eq!(read("hash")["rows"], json!([["a", "1"], ["b", "hai ba"]]));
    assert_eq!(
        read("list")["rows"],
        json!([["0", "một"], ["1", "hai"], ["2", "ba"]])
    );
    assert_eq!(read("set")["rows"].as_array().unwrap().len(), 2);
    assert_eq!(read("zset")["rows"], json!([["x", "1.5"], ["y", "2"]]));
    assert_eq!(
        read("stream")["rows"][0],
        json!(["2-1", r#"["a", "2", "b", "3"]"#])
    );
    assert_eq!(
        rows("hash", "b*", "0").unwrap()["rows"],
        json!([["b", "hai ba"]])
    );
    assert!(
        rows("list", "b*", "0")
            .unwrap_err()
            .contains("cannot be searched")
    );
    assert!(rows("gone", "", "0").unwrap_err().contains("no such key"));

    // Pages, each key and item once, in the tab that goes on and in one that starts in the middle.
    run("EVAL \"for i = 1, 1200 do redis.call('SET', 'many:' .. i, i); redis.call('HSET', 'big', i, i);
         redis.call('RPUSH', 'long', i); redis.call('XADD', 'log', i .. '-1', 'n', i); redis.call('ZADD', 'score', i, i) end\" 0");
    for (key, filter) in [
        ("", "many:*"),
        ("big", ""),
        ("long", ""),
        ("log", ""),
        ("score", ""),
        ("score", "*"),
    ] {
        let mut found = Vec::new();
        for page in ["0", "1", "2"] {
            let answer = rows(key, filter, page).unwrap();
            assert_eq!(answer["more"], page != "2", "{key} {page}");
            found.extend(
                answer["rows"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|row| row[0].to_string()),
            );
        }
        found.sort();
        found.dedup();
        assert_eq!(found.len(), 1200, "{key}");
        let arguments = ["3", key, filter, "1", "500"];
        let middle = bridge
            .call(&format!("new {key}{filter}"), "rows", &arguments)
            .unwrap();
        assert_eq!(middle["rows"].as_array().unwrap().len(), 500);
    }
    // A long value is cut, but not in the middle of a letter.
    run("EVAL \"redis.call('SET', 'long text', string.rep('đ', 30000))\" 0");
    let long = read("long text");
    assert_eq!(long["rows"][0][0].as_str().unwrap().chars().count(), 10_000);
    assert_eq!(long["cut"], json!([[0, 0, ""]]));
    let listed = rows("", "long text", "0").unwrap();
    assert_eq!(listed["rows"][0][4], "đ".repeat(100));
    assert_eq!(listed["cut"], json!([[0, 4, ""]]));

    // Databases are apart, and the one of a tab stays with it.
    assert_eq!(run_in("0", "DBSIZE").unwrap()["rows"], json!([["0"]]));
    assert_eq!(run("DBSIZE")["rows"], json!([["1212"]]));
    let schemas = bridge.call("tree", "schemas", &[]).unwrap();
    assert_eq!(schemas, json!({ "names": ["0", "3"], "current": "0" }));

    // One that waits can be stopped, and the tab goes on after that.
    let waiting = bridge.clone();
    let blocked =
        thread::spawn(move || waiting.call("console", "run", &["3", "500", "BLPOP", "never", "0"]));
    thread::sleep(Duration::from_millis(500));
    bridge.call("console", "cancel", &[]).unwrap();
    assert!(blocked.join().unwrap().unwrap_err().contains("Stopped"));
    assert_eq!(run("GET many:1")["rows"], json!([["1"]]));
    // A stop that comes when nothing runs any more must not lead to another database.
    for _ in 0..3 {
        bridge.call("console", "cancel", &[]).unwrap();
        assert_eq!(run("GET many:1")["rows"], json!([["1"]]));
    }

    // Stopped while it still connects, a command does not run once that has worked.
    run("CLIENT PAUSE 1500");
    let waiting = bridge.clone();
    let late =
        thread::spawn(move || waiting.call("late", "run", &["3", "500", "SET", "late", "1"]));
    thread::sleep(Duration::from_millis(400));
    bridge.call("late", "cancel", &[]).unwrap();
    let error = late.join().unwrap().unwrap_err();
    assert!(error.contains("Stopped before it ran"), "{error}");
    assert_eq!(run("EXISTS late")["rows"], json!([["0"]]));
    // Nor is it said that the server may go on with what it never got.
    run("CLIENT PAUSE 1500");
    let waiting = bridge.clone();
    let moved =
        thread::spawn(move || waiting.call("console", "run", &["5", "500", "SET", "late", "1"]));
    thread::sleep(Duration::from_millis(400));
    bridge.call("console", "cancel", &[]).unwrap();
    let error = moved.join().unwrap().unwrap_err();
    assert!(error.contains("Stopped before it ran"), "{error}");
    thread::sleep(Duration::from_millis(1500));
    // The same while the program itself still starts.
    let other = ConnectionInput {
        environment: "other".to_owned(),
        ..input.clone()
    };
    let id = repository.save_database_connection(&other).unwrap();
    thread::scope(|scope| {
        for close in [false, true] {
            let start = || databases.connect_for(&repository, id, "early").map(drop);
            let first = scope.spawn(start);
            thread::sleep(Duration::from_millis(75));
            let second = scope.spawn(start);
            let other = scope.spawn(|| databases.connect_for(&repository, id, "other").map(drop));
            thread::sleep(Duration::from_millis(75));
            databases.stop_session(id, "early", close).unwrap();
            for start in [first, second] {
                assert!(start.join().unwrap().unwrap_err().contains("Stopped"));
            }
            assert!(other.join().unwrap().is_ok());
            databases.disconnect(&[id]);
        }
        // A stop is not meant for what is asked for after it, even if both wait for the same start.
        for _ in 0..3 {
            let ask = || {
                databases.connect_for(&repository, id, "early")?.call(
                    "early",
                    "run",
                    &["3", "500", "PING"],
                )
            };
            let first = scope.spawn(ask);
            thread::sleep(Duration::from_millis(100));
            let stop = scope.spawn(|| databases.stop_session(id, "early", false));
            thread::sleep(Duration::from_millis(50));
            let next = scope.spawn(ask);
            assert!(first.join().unwrap().unwrap_err().contains("before it ran"));
            stop.join().unwrap().unwrap();
            assert_eq!(next.join().unwrap().unwrap()["rows"], json!([["PONG"]]));
            databases.disconnect(&[id]);
        }
    });

    // Somebody who may only read, and not even ask whether the server is there.
    let has_users = databases
        .test(&repository, input.clone())
        .is_ok_and(|about| about != "Redis" && !about.as_str().unwrap().starts_with("Redis 5"));
    if has_users {
        run_in("0", "SET visible 1").unwrap();
        run("ACL SETUSER reader on >reader-password ~* +@read");
        let reader = ConnectionInput {
            username: "reader".to_owned(),
            password: Some("reader-password".to_owned()),
            environment: "reader".to_owned(),
            ..input.clone()
        };
        println!(
            "reader: {}",
            databases.test(&repository, reader.clone()).unwrap()
        );
        let wrong = ConnectionInput {
            password: Some("wrong-password".to_owned()),
            ..reader.clone()
        };
        assert!(databases.test(&repository, wrong).is_err());
        let id = repository.save_database_connection(&reader).unwrap();
        let reader = databases.connect(&repository, id).unwrap();
        assert_eq!(
            reader.call("tree", "schemas", &[]).unwrap()["names"],
            json!(["0"])
        );
        let keys = reader
            .call("tab", "rows", &["0", "", "", "0", "500"])
            .unwrap();
        assert_eq!(keys["rows"][0][0], "visible");
        assert!(
            reader
                .call("console", "run", &["0", "500", "SET", "a", "b"])
                .is_err()
        );
        run("ACL DELUSER reader");
    }
    run("FLUSHALL");
}

/// `CARSON_TEST_SERVER=mongodb:33708:password`. Only for a server that holds nothing.
#[test]
#[ignore = "needs a MongoDB server"]
fn reads_mongodb_and_changes_it_only_when_allowed() {
    let (bridge, _folder, databases, repository, input) = connect_server("mongodb", "root", false);
    let ask = |text: &str, confirmed: &str, read_only: &str| {
        bridge.call(
            "console",
            "run",
            &["shop", text, "500", confirmed, read_only],
        )
    };
    let run = |text: &str| {
        let answer = ask(text, "true", "false").unwrap_or_else(|error| panic!("{text}: {error}"));
        assert_eq!(answer["pending"], false, "{text}");
        answer
    };
    let refused = |text: &str| ask(text, "true", "true").expect_err(text);
    run("db.dropDatabase()");

    let first = r#"{_id: 1, name: 'Đơn "một" 🎉', big: NumberLong("9007199254740993"), price: NumberDecimal("0.10"),
        at: ISODate("2026-12-24T01:02:03Z"), tags: ["a", {b: 1}], none: null, "ref": ObjectId("507f1f77bcf86cd799439011")}"#;
    assert_eq!(run(&format!("db.orders.insertOne({first})"))["updated"], 1);
    assert_eq!(
        run("db.orders.insertMany([{_id: 2, name: 'b', extra: true}, {_id: 3, name: 'c'}]);")["updated"],
        2
    );
    let found = run("db.orders.find({}).sort({_id: 1})");
    println!("{found}");
    let names: Vec<_> = found["columns"]
        .as_array()
        .unwrap()
        .iter()
        .map(|column| &column["name"])
        .collect();
    assert_eq!(
        names,
        [
            "_id", "name", "big", "price", "at", "tags", "none", "ref", "extra"
        ]
    );
    assert_eq!(
        found["rows"][0],
        json!([
            "1",
            "Đơn \"một\" 🎉",
            "9007199254740993",
            "0.10",
            "2026-12-24T01:02:03Z",
            "[\"a\", {\"b\": 1}]",
            null,
            "ObjectId(\"507f1f77bcf86cd799439011\")",
            ""
        ])
    );
    // The ways to write a statement.
    for text in [
        "db.orders.find({name: 'b'})",
        "db.getCollection(\"orders\").find({name: /^B$/i}).toArray()",
        "db['orders'].find({_id: {$gt: 1, $lt: 3}}, {name: 1}) // the end",
        "db.getSiblingDB('shop').orders\n  .find({_id: 2}) /* ) */ .limit(5);",
        "db.orders.find({}).sort({_id: 1}).skip(1).limit(1)",
        "db.orders.aggregate([{$match: {extra: true}}])",
        "db.orders.findOne({extra: true})",
    ] {
        let answer = run(text);
        assert_eq!(answer["rows"].as_array().unwrap().len(), 1, "{text}");
        assert_eq!(answer["rows"][0][0], "2", "{text}");
    }
    assert_eq!(
        run("db.orders.countDocuments({_id: {$gte: 2}})")["rows"],
        json!([["2"]])
    );
    assert_eq!(
        run("db.orders.distinct('name', {_id: 2})")["rows"],
        json!([["b"]])
    );

    // Changes, and what they tell.
    let update = "db.orders.updateMany({_id: {$gt: 1}}, {$set: {name: 'x'}})";
    assert_eq!(run(update)["updated"], 2);
    let again = run(update);
    assert_eq!(
        (&again["updated"], &again["note"]),
        (&json!(0), &json!("2 found"))
    );
    assert_eq!(
        run("db.orders.updateOne({_id: 9}, {$set: {a: 1}}, {upsert: true})")["updated"],
        1
    );
    assert_eq!(run("db.orders.replaceOne({_id: 9}, {b: 2})")["updated"], 1);
    assert_eq!(run("db.orders.deleteOne({_id: 9})")["updated"], 1);
    let half = ask(
        "db.orders.insertMany([{_id: 20}, {_id: 1}, {_id: 21}])",
        "true",
        "false",
    )
    .unwrap_err();
    assert!(
        half.contains("duplicate key") && half.contains("1 written before that"),
        "{half}"
    );
    run("db.orders.deleteOne({_id: 20})");
    run("db.orders.createIndex({name: 1, big: -1}, {unique: false})");

    // What could cost a lot is asked about first, and not done.
    for text in [
        "db.orders.deleteMany({})",
        "db.orders.updateMany({}, {$set: {a: 1}})",
        "db.orders.drop()",
        "db.dropDatabase()",
        "db.runCommand({dropAllUsersFromDatabase: 1})",
        "db.orders.aggregate([{$out: 'orders'}])",
        "db.orders.dropIndex('name_1_big_-1')",
    ] {
        assert!(
            ask(text, "false", "false").unwrap()["confirm"].is_string(),
            "{text}"
        );
    }
    assert!(ask("db.orders.deleteMany({_id: 404})", "false", "false").unwrap()["updated"] == 0);
    for text in [
        "db.orders.deleteMany()",
        "db.orders.updateOne({_id: 1}, {name: 'all gone'})",
        "db.orders.replaceOne({_id: 1}, {$set: {a: 1}})",
        "db.orders.updateOne({_id: 1}, {$set: {a: 1}}, {upsrt: true})",
        "db.orders.find({a: 1}, {}, {}, 4)",
        "db.orders.remove({})",
        "db.orders.find({}).forEach(x)",
        "db.orders.find({a: db.orders.drop()})",
        "db.orders.find({}); db.orders.drop()",
        "db.orders.find({})\ndb.orders.drop()",
        "db.orders.find({}).drop()",
        "db.orders.dropIndex('*')",
        "orders.find({})",
        "db.orders",
        "db.orders.find({",
        "db.orders.find(\"a)",
        "while (true) {}",
    ] {
        ask(text, "true", "false").expect_err(text);
    }
    assert_eq!(run("db.orders.countDocuments({})")["rows"], json!([["3"]]));

    // On a connection that is read-only nothing gets through, however it is written.
    for text in [
        "db.orders.insertOne({a: 1})",
        "db.orders.updateOne({}, {$set: {a: 1}})",
        "db.orders.deleteMany({})",
        "db.orders.drop()",
        "db.dropDatabase()",
        "db.createCollection('x')",
        "db.orders.createIndex({a: 1})",
        "db.runCommand({delete: 'orders', deletes: []})",
        "db.adminCommand({shutdown: 1})",
        "db.orders.aggregate([{$match: {}}, {$out: 'x'}])",
        "db.orders.aggregate([{'\\u0024merge': {into: 'x'}}])",
        "db.runCommand({aggregate: 'orders', pipeline: [{$out: 'x'}], cursor: {}})",
        "db.getSiblingDB('other').orders.insertOne({})",
        "db['orders'].drop()",
        "db . orders /* a */ . drop ( )",
    ] {
        let error = refused(text);
        assert!(error.contains("read-only"), "{text}: {error}");
    }
    // A page never writes either, whatever is in its filter.
    let page = |filter: &str, number| {
        let text = Engine::Mongodb.page_sql(&TablePage {
            schema: "shop".to_owned(),
            table: "orders".to_owned(),
            filter: filter.to_owned(),
            order: String::new(),
            key: Vec::new(),
            page: number,
        });
        bridge.call("tab", "query", &["shop", &text, "500"])
    };
    assert_eq!(
        page("{_id: 1} // one", 0).unwrap()["rows"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    for filter in ["{}).drop(", "{}); db.orders.drop(", "{} ] , ["] {
        page(filter, 0).expect_err(filter);
    }
    assert_eq!(page("", 0).unwrap()["rows"].as_array().unwrap().len(), 3);

    // The tree and the details.
    run("db.createCollection('big', {capped: true, size: 100000})");
    run("db.runCommand({create: 'seen', viewOn: 'orders', pipeline: []})");
    assert_eq!(
        bridge.call("tree", "schemas", &[]).unwrap()["current"],
        "shop"
    );
    assert_eq!(
        bridge.call("tree", "tables", &["shop"]).unwrap(),
        json!([{ "name": "big", "view": false }, { "name": "orders", "view": false }, { "name": "seen", "view": true }])
    );
    let table = bridge.call("tree", "table", &["shop", "orders"]).unwrap();
    assert_eq!(table["indexes"][1]["columns"], json!(["name", "big desc"]));
    let parts = details::read(&bridge, Engine::Mongodb, "shop", "orders").unwrap();
    println!("{parts:?}");
    assert_eq!(detail(&parts, "table", "orders", "Documents"), "3");
    assert_eq!(detail(&parts, "indexes", "name_1_big_-1", "Unique"), "no");
    let capped = details::read(&bridge, Engine::Mongodb, "shop", "big").unwrap();
    assert_eq!(detail(&capped, "table", "big", "capped"), "true");
    details::read(&bridge, Engine::Mongodb, "shop", "seen").unwrap();
    assert!(details::read(&bridge, Engine::Mongodb, "shop", "gone").is_err());

    // Somebody who may only read one database.
    run(
        "db.adminCommand({createUser: 'reader', pwd: 'reader-password', roles: [{role: 'read', db: 'shop'}]})",
    );
    let reader = ConnectionInput {
        username: "reader".to_owned(),
        password: Some("reader-password".to_owned()),
        environment: "reader".to_owned(),
        ..input.clone()
    };
    println!(
        "reader: {}",
        databases.test(&repository, reader.clone()).unwrap()
    );
    let id = repository.save_database_connection(&reader).unwrap();
    let reader = databases.connect(&repository, id).unwrap();
    let schemas = reader.call("tree", "schemas", &[]).unwrap();
    assert_eq!(schemas, json!({ "names": ["shop"], "current": "shop" }));
    let tables = reader.call("tree", "tables", &["shop"]).unwrap();
    assert_eq!(tables.as_array().unwrap().len(), 3);
    details::read(&reader, Engine::Mongodb, "shop", "orders").unwrap();
    let ask = |text: &str| reader.call("console", "run", &["shop", text, "500", "true", "false"]);
    assert_eq!(
        ask("db.orders.countDocuments({})").unwrap()["rows"],
        json!([["3"]])
    );
    let error = ask("db.orders.insertOne({})").unwrap_err();
    assert!(error.contains("not authorized"), "{error}");
    let slow = "db.orders.find({$where: 'function() { sleep(4000); return false; }'})";
    let running = reader.clone();
    let stopped =
        thread::spawn(move || running.call("long", "run", &["shop", slow, "500", "true", "false"]));
    thread::sleep(Duration::from_millis(500));
    let started = Instant::now();
    reader.call("long", "cancel", &[]).unwrap();
    assert!(stopped.join().unwrap().unwrap_err().contains("Stopped"));
    assert!(started.elapsed() < Duration::from_secs(3));
    // A stop that comes when nothing runs does no harm.
    reader.call("console", "cancel", &[]).unwrap();
    ask("db.orders.findOne({})").unwrap();
    run("db.adminCommand({dropUser: 'reader'})");

    // Pages, and one that takes long can be stopped.
    let many: Vec<_> = (0..1200).map(|id| format!("{{_id: {id}}}")).collect();
    run(&format!("db.many.insertMany([{}])", many.join(",")));
    let answer = run("db.many.find({})");
    assert_eq!(
        (answer["rows"].as_array().unwrap().len(), &answer["more"]),
        (500, &json!(true))
    );
    let slow = "db.many.find({$where: 'function() { sleep(20); return false; }'})";
    let running = bridge.clone();
    let stopped = thread::spawn(move || {
        running.call("console", "run", &["shop", slow, "500", "true", "false"])
    });
    thread::sleep(Duration::from_millis(700));
    let started = Instant::now();
    bridge.call("console", "cancel", &[]).unwrap();
    let error = stopped.join().unwrap().unwrap_err();
    assert!(error.contains("Stopped"), "{error}");
    assert!(started.elapsed() < Duration::from_secs(3));
    assert_eq!(run("db.many.countDocuments({})")["rows"], json!([["1200"]]));
    run("db.dropDatabase()");
}
