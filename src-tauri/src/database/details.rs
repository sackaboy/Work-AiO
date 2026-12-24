//! Everything the server tells about one table, to look at.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{TREE, bridge::Bridge, engine::Engine};

const MOST_ROWS: &str = "5000";

/// Such as the columns or the triggers. The first value of a row is the name of the
/// item, the second one is shown next to it, and the others are its properties. The
/// part `table` has a single row, of properties only.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Part {
    pub name: String,
    pub labels: Vec<String>,
    pub rows: Vec<Vec<Option<String>>>,
    /// Why it could not be read, which does not hold up the others.
    pub error: Option<String>,
}

pub fn read(
    bridge: &Bridge,
    engine: Engine,
    schema: &str,
    table: &str,
) -> Result<Vec<Part>, String> {
    let literal = |value| engine.literal(Some(value));
    let queries = match engine {
        Engine::Mysql | Engine::Mariadb => {
            mysql(&literal(schema), &literal(table), engine == Engine::Mariadb)
        }
        Engine::Postgresql => postgresql(&literal(schema), &literal(table)),
        Engine::Oracle | Engine::Sqlserver => return from_driver(bridge, schema, table),
        Engine::Mongodb => {
            let parts = bridge.call(TREE, "details", &[schema, table])?;
            return serde_json::from_value(parts).map_err(|error| error.to_string());
        }
        Engine::Redis => return Err("a key has no details".to_owned()),
    };
    let mut parts = Vec::new();
    for (name, sql) in queries {
        let mut part = Part {
            name: name.to_owned(),
            ..Part::default()
        };
        match bridge.call(TREE, "query", &["", &sql, MOST_ROWS]) {
            Ok(answer) => {
                part.labels = list(&answer["columns"], |column| text(&column["name"]));
                part.rows = list(&answer["rows"], |row| list(row, optional));
            }
            // Without the table itself there is nothing to show.
            Err(error) if name == "table" => return Err(error),
            // MySQL has checks since 8.0.16.
            Err(error) if name == "checks" && error.contains("CHECK_CONSTRAINTS") => {}
            Err(error) => part.error = Some(error),
        }
        if name == "table" && part.rows.is_empty() {
            return Err(format!("there is no table {table} any more"));
        }
        parts.push(part);
    }
    Ok(parts)
}

/// What every driver tells, for servers whose own tables were never tried.
fn from_driver(bridge: &Bridge, schema: &str, table: &str) -> Result<Vec<Part>, String> {
    let details = bridge.call(TREE, "table", &[schema, table])?;
    let yes = |value: &Value| Some(if value == true { "yes" } else { "no" }.to_owned());
    let part = |name: &str, labels: &[&str], rows| Part {
        name: name.to_owned(),
        labels: labels.iter().map(ToString::to_string).collect(),
        rows,
        error: None,
    };
    Ok(vec![
        part(
            "table",
            &["Name", "Schema"],
            vec![vec![Some(table.to_owned()), Some(schema.to_owned())]],
        ),
        part(
            "columns",
            &[
                "Name",
                "About",
                "Type",
                "Nullable",
                "Primary key",
                "Comment",
            ],
            list(&details["columns"], |column| {
                vec![
                    optional(&column["name"]),
                    optional(&column["type"]),
                    optional(&column["type"]),
                    yes(&column["nullable"]),
                    yes(&column["key"]),
                    optional(&column["remarks"]),
                ]
            }),
        ),
        part(
            "indexes",
            &["Name", "About", "Columns", "Unique"],
            list(&details["indexes"], |index| {
                let columns = list(&index["columns"], text).join(", ");
                vec![
                    optional(&index["name"]),
                    Some(format!("({columns})")),
                    Some(columns),
                    yes(&index["unique"]),
                ]
            }),
        ),
    ])
}

fn list<T>(value: &Value, read: impl Fn(&Value) -> T) -> Vec<T> {
    value.as_array().into_iter().flatten().map(read).collect()
}

fn optional(value: &Value) -> Option<String> {
    value.as_str().map(str::to_owned)
}

fn text(value: &Value) -> String {
    optional(value).unwrap_or_default()
}

/// `schema` and `table` are literals already.
fn mysql(schema: &str, table: &str, is_mariadb: bool) -> Vec<(&'static str, String)> {
    // Names of checks are only unique within a table in MariaDB, which tells the table.
    let checks = if is_mariadb {
        format!(
            "SELECT CONSTRAINT_NAME AS `Name`, CHECK_CLAUSE AS `About`, CHECK_CLAUSE AS `Expression`
             FROM information_schema.CHECK_CONSTRAINTS
             WHERE CONSTRAINT_SCHEMA = {schema} AND TABLE_NAME = {table} ORDER BY CONSTRAINT_NAME"
        )
    } else {
        format!(
            "SELECT c.CONSTRAINT_NAME AS `Name`, c.CHECK_CLAUSE AS `About`, c.CHECK_CLAUSE AS `Expression`,
               LOWER(t.ENFORCED) AS `Enforced`
             FROM information_schema.TABLE_CONSTRAINTS t
             JOIN information_schema.CHECK_CONSTRAINTS c
               ON c.CONSTRAINT_SCHEMA = t.CONSTRAINT_SCHEMA AND c.CONSTRAINT_NAME = t.CONSTRAINT_NAME
             WHERE t.TABLE_SCHEMA = {schema} AND t.TABLE_NAME = {table} AND t.CONSTRAINT_TYPE = 'CHECK'
             ORDER BY c.CONSTRAINT_NAME"
        )
    };
    let partition = |column: &str| {
        format!(
            "(SELECT MAX(p.{column}) FROM information_schema.PARTITIONS p
              WHERE p.TABLE_SCHEMA = {schema} AND p.TABLE_NAME = {table})"
        )
    };
    // Empty text is a default too, and must not look like none.
    let default = "IF(CHAR_LENGTH(COLUMN_DEFAULT) = 0, '''''', COLUMN_DEFAULT)";
    vec![
        (
            "table",
            format!(
                "SELECT TABLE_NAME AS `Name`, TABLE_SCHEMA AS `Schema`, LOWER(TABLE_TYPE) AS `Kind`,
                   TABLE_COMMENT AS `Comment`, ENGINE AS `Engine`, TABLE_COLLATION AS `Collation`,
                   ROW_FORMAT AS `Row format`, CREATE_OPTIONS AS `Options`,
                   AUTO_INCREMENT AS `Next auto increment`, TABLE_ROWS AS `Rows (estimate)`,
                   CONCAT(ROUND(DATA_LENGTH / 1048576, 2), ' MB') AS `Size of data`,
                   CONCAT(ROUND(INDEX_LENGTH / 1048576, 2), ' MB') AS `Size of indexes`,
                   CREATE_TIME AS `Created`, UPDATE_TIME AS `Updated`,
                   {} AS `Partition method`, {} AS `Partition expression`,
                   {} AS `Subpartition method`, {} AS `Subpartition expression`
                 FROM information_schema.TABLES
                 WHERE TABLE_SCHEMA = {schema} AND TABLE_NAME = {table}",
                partition("PARTITION_METHOD"),
                partition("PARTITION_EXPRESSION"),
                partition("SUBPARTITION_METHOD"),
                partition("SUBPARTITION_EXPRESSION"),
            ),
        ),
        (
            "columns",
            format!(
                "SELECT COLUMN_NAME AS `Name`,
                   CONCAT(COLUMN_TYPE, IFNULL(CONCAT(' = ', {default}), '')) AS `About`,
                   COLUMN_TYPE AS `Type`, LOWER(IS_NULLABLE) AS `Nullable`, {default} AS `Default`,
                   IF(COLUMN_KEY = 'PRI', 'yes', 'no') AS `Primary key`, EXTRA AS `Extra`,
                   GENERATION_EXPRESSION AS `Generated as`,
                   CHARACTER_SET_NAME AS `Character set`, COLLATION_NAME AS `Collation`,
                   COLUMN_COMMENT AS `Comment`
                 FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = {schema} AND TABLE_NAME = {table} ORDER BY ORDINAL_POSITION"
            ),
        ),
        (
            "keys",
            format!(
                "SELECT t.CONSTRAINT_NAME AS `Name`,
                   CONCAT('(', GROUP_CONCAT(k.COLUMN_NAME ORDER BY k.ORDINAL_POSITION SEPARATOR ', '), ')')
                     AS `About`,
                   LOWER(t.CONSTRAINT_TYPE) AS `Kind`,
                   GROUP_CONCAT(k.COLUMN_NAME ORDER BY k.ORDINAL_POSITION SEPARATOR ', ') AS `Columns`
                 FROM information_schema.TABLE_CONSTRAINTS t
                 JOIN information_schema.KEY_COLUMN_USAGE k
                   ON k.TABLE_SCHEMA = t.TABLE_SCHEMA AND k.TABLE_NAME = t.TABLE_NAME
                   AND k.CONSTRAINT_NAME = t.CONSTRAINT_NAME AND k.REFERENCED_TABLE_NAME IS NULL
                 WHERE t.TABLE_SCHEMA = {schema} AND t.TABLE_NAME = {table}
                   AND t.CONSTRAINT_TYPE IN ('PRIMARY KEY', 'UNIQUE')
                 GROUP BY t.CONSTRAINT_NAME, t.CONSTRAINT_TYPE
                 ORDER BY t.CONSTRAINT_TYPE = 'UNIQUE', t.CONSTRAINT_NAME"
            ),
        ),
        (
            "foreign keys",
            format!(
                "SELECT k.CONSTRAINT_NAME AS `Name`,
                   CONCAT('(', GROUP_CONCAT(k.COLUMN_NAME ORDER BY k.ORDINAL_POSITION SEPARATOR ', '), ') → ',
                     MAX(k.REFERENCED_TABLE_NAME)) AS `About`,
                   GROUP_CONCAT(k.COLUMN_NAME ORDER BY k.ORDINAL_POSITION SEPARATOR ', ') AS `Columns`,
                   CONCAT(MAX(k.REFERENCED_TABLE_SCHEMA), '.', MAX(k.REFERENCED_TABLE_NAME)) AS `To table`,
                   GROUP_CONCAT(k.REFERENCED_COLUMN_NAME ORDER BY k.ORDINAL_POSITION SEPARATOR ', ')
                     AS `To columns`,
                   LOWER(MAX(r.UPDATE_RULE)) AS `On update`, LOWER(MAX(r.DELETE_RULE)) AS `On delete`
                 FROM information_schema.KEY_COLUMN_USAGE k
                 JOIN information_schema.REFERENTIAL_CONSTRAINTS r
                   ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
                   AND r.TABLE_NAME = k.TABLE_NAME
                 WHERE k.TABLE_SCHEMA = {schema} AND k.TABLE_NAME = {table}
                   AND k.REFERENCED_TABLE_NAME IS NOT NULL
                 GROUP BY k.CONSTRAINT_NAME ORDER BY k.CONSTRAINT_NAME"
            ),
        ),
        (
            "indexes",
            // An index on an expression has no column to name.
            format!(
                "SELECT i.label AS `Name`, CONCAT('(', i.parts, ')', IF(i.is_unique, ' unique', '')) AS `About`,
                   i.parts AS `Columns`, IF(i.is_unique, 'yes', 'no') AS `Unique`, i.kind AS `Type`,
                   i.remark AS `Comment`
                 FROM (
                   SELECT INDEX_NAME AS label, MAX(NON_UNIQUE) = 0 AS is_unique, MAX(INDEX_TYPE) AS kind,
                     MAX(INDEX_COMMENT) AS remark,
                     GROUP_CONCAT(CONCAT(IFNULL(COLUMN_NAME, '(expression)'),
                       IF(SUB_PART IS NULL, '', CONCAT('(', SUB_PART, ')')),
                       IF(COLLATION = 'D', ' desc', '')) ORDER BY SEQ_IN_INDEX SEPARATOR ', ') AS parts
                   FROM information_schema.STATISTICS
                   WHERE TABLE_SCHEMA = {schema} AND TABLE_NAME = {table} GROUP BY INDEX_NAME
                 ) i ORDER BY i.label <> 'PRIMARY', i.label"
            ),
        ),
        ("checks", checks),
        (
            "triggers",
            format!(
                "SELECT TRIGGER_NAME AS `Name`, LOWER(CONCAT(ACTION_TIMING, ' ', EVENT_MANIPULATION)) AS `About`,
                   LOWER(ACTION_TIMING) AS `Timing`, LOWER(EVENT_MANIPULATION) AS `Event`,
                   ACTION_STATEMENT AS `Statement`, DEFINER AS `Definer`, CREATED AS `Created`
                 FROM information_schema.TRIGGERS
                 WHERE EVENT_OBJECT_SCHEMA = {schema} AND EVENT_OBJECT_TABLE = {table}
                 ORDER BY TRIGGER_NAME"
            ),
        ),
        (
            "grants",
            format!(
                "SELECT GRANTEE AS `Name`,
                   LOWER(GROUP_CONCAT(PRIVILEGE_TYPE ORDER BY PRIVILEGE_TYPE SEPARATOR ', ')) AS `About`,
                   LOWER(GROUP_CONCAT(PRIVILEGE_TYPE ORDER BY PRIVILEGE_TYPE SEPARATOR ', ')) AS `Privileges`,
                   LOWER(MAX(IS_GRANTABLE)) AS `May grant them`
                 FROM information_schema.TABLE_PRIVILEGES
                 WHERE TABLE_SCHEMA = {schema} AND TABLE_NAME = {table} GROUP BY GRANTEE ORDER BY GRANTEE"
            ),
        ),
    ]
}

/// `schema` and `table` are literals already.
fn postgresql(schema: &str, table: &str) -> Vec<(&'static str, String)> {
    let relation = format!(
        "pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n
           ON n.oid = c.relnamespace AND n.nspname = {schema} AND c.relname = {table}"
    );
    let constraints = |kinds: &str| {
        format!(
            r#"SELECT k.conname AS "Name", pg_catalog.pg_get_constraintdef(k.oid) AS "About",
               pg_catalog.pg_get_constraintdef(k.oid, true) AS "Definition",
               CASE WHEN k.condeferrable THEN 'yes' ELSE 'no' END AS "Deferrable",
               CASE WHEN k.convalidated THEN 'yes' ELSE 'no' END AS "Validated",
               pg_catalog.obj_description(k.oid, 'pg_constraint') AS "Comment"
             FROM {relation} JOIN pg_catalog.pg_constraint k ON k.conrelid = c.oid
             WHERE k.contype IN ({kinds}) ORDER BY k.contype, k.conname"#
        )
    };
    vec![
        (
            "table",
            format!(
                r#"SELECT c.relname AS "Name", n.nspname AS "Schema",
                   CASE c.relkind WHEN 'r' THEN 'table' WHEN 'p' THEN 'partitioned table' WHEN 'v' THEN 'view'
                     WHEN 'm' THEN 'materialized view' WHEN 'f' THEN 'foreign table' END AS "Kind",
                   pg_catalog.obj_description(c.oid, 'pg_class') AS "Comment",
                   pg_catalog.pg_get_userbyid(c.relowner) AS "Owner",
                   (SELECT t.spcname FROM pg_catalog.pg_tablespace t WHERE t.oid = c.reltablespace)
                     AS "Tablespace",
                   array_to_string(c.reloptions, ', ') AS "Options",
                   CASE WHEN c.reltuples >= 0 THEN c.reltuples::bigint END AS "Rows (estimate)",
                   pg_catalog.pg_size_pretty(pg_catalog.pg_table_size(c.oid)) AS "Size of data",
                   pg_catalog.pg_size_pretty(pg_catalog.pg_indexes_size(c.oid)) AS "Size of indexes",
                   CASE WHEN c.relrowsecurity THEN 'yes' ELSE 'no' END AS "Row security",
                   CASE WHEN c.relkind = 'p' THEN pg_catalog.pg_get_partkeydef(c.oid) END AS "Partition key",
                   CASE WHEN c.relkind IN ('v', 'm') THEN pg_catalog.pg_get_viewdef(c.oid, true) END
                     AS "Definition"
                 FROM {relation}"#
            ),
        ),
        (
            "columns",
            // What an old server does not have yet is NULL in JSON, and no error.
            format!(
                r#"SELECT a.attname AS "Name",
                   pg_catalog.format_type(a.atttypid, a.atttypmod)
                     || COALESCE(' = ' || pg_catalog.pg_get_expr(d.adbin, d.adrelid), '') AS "About",
                   pg_catalog.format_type(a.atttypid, a.atttypmod) AS "Type",
                   CASE WHEN a.attnotnull THEN 'no' ELSE 'yes' END AS "Nullable",
                   pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS "Default",
                   CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k WHERE k.conrelid = c.oid
                     AND k.contype = 'p' AND a.attnum = ANY (k.conkey)) THEN 'yes' ELSE 'no' END AS "Primary key",
                   CASE to_jsonb(a) ->> 'attidentity' WHEN 'a' THEN 'always' WHEN 'd' THEN 'by default' END
                     AS "Identity",
                   CASE to_jsonb(a) ->> 'attgenerated' WHEN 's' THEN 'stored' WHEN 'v' THEN 'virtual' END
                     AS "Generated",
                   (SELECT o.collname FROM pg_catalog.pg_collation o WHERE o.oid = a.attcollation)
                     AS "Collation",
                   pg_catalog.col_description(c.oid, a.attnum) AS "Comment"
                 FROM {relation}
                 JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                 LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
                 ORDER BY a.attnum"#
            ),
        ),
        ("keys", constraints("'p', 'u', 'x'")),
        ("foreign keys", constraints("'f'")),
        (
            "indexes",
            format!(
                r#"SELECT x.relname AS "Name",
                   '(' || k.names || ')' || CASE WHEN i.indisunique THEN ' unique' ELSE '' END AS "About",
                   k.names AS "Columns", CASE WHEN i.indisunique THEN 'yes' ELSE 'no' END AS "Unique",
                   m.amname AS "Type", CASE WHEN i.indisvalid THEN 'yes' ELSE 'no' END AS "Valid",
                   pg_catalog.pg_get_expr(i.indpred, i.indrelid) AS "Condition",
                   pg_catalog.pg_size_pretty(pg_catalog.pg_relation_size(x.oid)) AS "Size",
                   pg_catalog.pg_get_indexdef(x.oid) AS "Definition",
                   pg_catalog.obj_description(x.oid, 'pg_class') AS "Comment"
                 FROM {relation} JOIN pg_catalog.pg_index i ON i.indrelid = c.oid
                 JOIN pg_catalog.pg_class x ON x.oid = i.indexrelid
                 JOIN pg_catalog.pg_am m ON m.oid = x.relam
                 CROSS JOIN LATERAL (
                   SELECT string_agg(pg_catalog.pg_get_indexdef(x.oid, s.at, true), ', ' ORDER BY s.at) AS names
                   FROM generate_series(1, x.relnatts::int) AS s(at)
                 ) k ORDER BY i.indisprimary DESC, x.relname"#
            ),
        ),
        ("checks", constraints("'c'")),
        (
            "triggers",
            format!(
                r#"SELECT t.tgname AS "Name", p.proname || '()' AS "About", p.proname || '()' AS "Function",
                   CASE t.tgenabled WHEN 'D' THEN 'no' WHEN 'R' THEN 'on replicas' WHEN 'A' THEN 'always'
                     ELSE 'yes' END AS "Enabled",
                   pg_catalog.pg_get_triggerdef(t.oid, true) AS "Definition",
                   pg_catalog.obj_description(t.oid, 'pg_trigger') AS "Comment"
                 FROM {relation} JOIN pg_catalog.pg_trigger t ON t.tgrelid = c.oid AND NOT t.tgisinternal
                 JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid ORDER BY t.tgname"#
            ),
        ),
        (
            "grants",
            format!(
                r#"SELECT g.name AS "Name", g.list AS "About", g.list AS "Privileges", g.pass AS "May grant them"
                 FROM (
                   SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC'
                       ELSE pg_catalog.pg_get_userbyid(a.grantee)::text END AS name,
                     lower(string_agg(a.privilege_type, ', ' ORDER BY a.privilege_type)) AS list,
                     CASE WHEN bool_or(a.is_grantable) THEN 'yes' ELSE 'no' END AS pass
                   FROM {relation} CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) a GROUP BY a.grantee
                 ) g ORDER BY g.name"#
            ),
        ),
    ]
}
