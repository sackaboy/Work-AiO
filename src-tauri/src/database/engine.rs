//! What is different from one kind of database to the next.

use serde::{Deserialize, Serialize};

/// Rows on a page of a table, and at most in the answer to a query.
pub const PAGE: usize = 500;

/// How a statement that only reads begins.
const READS: [&str; 8] = [
    "SELECT", "WITH", "SHOW", "DESCRIBE", "DESC", "EXPLAIN", "VALUES", "TABLE",
];

/// What a statement for SQL Server that only reads never has outside of quotes.
const WRITES_IN_SQL_SERVER: [&str; 34] = [
    "INSERT",
    "UPDATE",
    "DELETE",
    "MERGE",
    "INTO",
    "CREATE",
    "ALTER",
    "DROP",
    "TRUNCATE",
    "EXEC",
    "EXECUTE",
    "COMMIT",
    "ROLLBACK",
    "BEGIN",
    "SAVE",
    "GRANT",
    "REVOKE",
    "DENY",
    "SET",
    "USE",
    "DECLARE",
    "KILL",
    "BACKUP",
    "RESTORE",
    "DBCC",
    "SHUTDOWN",
    "RECONFIGURE",
    "WAITFOR",
    "BULK",
    "WRITETEXT",
    "UPDATETEXT",
    "REVERT",
    "IF",
    "WHILE",
];

/// Statements that MySQL commits by itself.
const COMMITS_AT_ONCE: [&str; 15] = [
    "CREATE", "ALTER", "DROP", "TRUNCATE", "RENAME", "GRANT", "REVOKE", "ANALYZE", "OPTIMIZE",
    "REPAIR", "CHECK", "LOCK", "UNLOCK", "FLUSH", "INSTALL",
];

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    Mysql,
    Mariadb,
    Postgresql,
    Oracle,
    Sqlserver,
    Redis,
    Mongodb,
}

/// What kind of statements an engine understands.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Family {
    Sql,
    Redis,
    Mongodb,
}

impl Engine {
    pub const ALL: [Self; 7] = [
        Self::Mysql,
        Self::Mariadb,
        Self::Postgresql,
        Self::Oracle,
        Self::Sqlserver,
        Self::Redis,
        Self::Mongodb,
    ];

    pub fn family(self) -> Family {
        match self {
            Self::Redis => Family::Redis,
            Self::Mongodb => Family::Mongodb,
            _ => Family::Sql,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Mysql => "mysql",
            Self::Mariadb => "mariadb",
            Self::Postgresql => "postgresql",
            Self::Oracle => "oracle",
            Self::Sqlserver => "sqlserver",
            Self::Redis => "redis",
            Self::Mongodb => "mongodb",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|engine| engine.as_str() == text)
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Mysql => "MySQL",
            Self::Mariadb => "MariaDB",
            Self::Postgresql => "PostgreSQL",
            Self::Oracle => "Oracle",
            Self::Sqlserver => "SQL Server",
            Self::Redis => "Redis",
            Self::Mongodb => "MongoDB",
        }
    }

    pub fn port(self) -> u16 {
        match self {
            Self::Mysql | Self::Mariadb => 3306,
            Self::Postgresql => 5432,
            Self::Oracle => 1521,
            Self::Sqlserver => 1433,
            Self::Redis => 6379,
            Self::Mongodb => 27017,
        }
    }

    /// What goes around a name, before and after it.
    pub fn quotes(self) -> [char; 2] {
        match self {
            Self::Mysql | Self::Mariadb => ['`', '`'],
            Self::Postgresql | Self::Oracle | Self::Redis | Self::Mongodb => ['"', '"'],
            Self::Sqlserver => ['[', ']'],
        }
    }

    pub fn quote(self, name: &str) -> String {
        let [open, close] = self.quotes();
        let name = name.replace(close, &format!("{close}{close}"));
        format!("{open}{name}{close}")
    }

    /// Databases are catalogs in the words of JDBC, rather than schemas.
    pub fn uses_catalogs(self) -> bool {
        matches!(self, Self::Mysql | Self::Mariadb)
    }

    /// The address for the driver. Nothing in it can add a parameter.
    pub fn url(self, host: &str, port: u16, database: &str) -> Result<String, String> {
        let host = host.trim();
        let database = database.trim();
        if host.is_empty() {
            return Err("Host is required".to_owned());
        }
        if !host
            .chars()
            .all(|letter| letter.is_ascii_alphanumeric() || "-._:[]".contains(letter))
        {
            return Err("this is not a valid host".to_owned());
        }
        if database
            .chars()
            .any(|letter| letter.is_whitespace() || "/?&;#%\\{}".contains(letter))
        {
            return Err("this is not a valid database name".to_owned());
        }
        Ok(match self {
            Self::Mysql => format!("jdbc:mysql://{host}:{port}/{database}"),
            Self::Mariadb => format!("jdbc:mariadb://{host}:{port}/{database}"),
            Self::Postgresql => format!("jdbc:postgresql://{host}:{port}/{database}"),
            Self::Oracle => format!("jdbc:oracle:thin:@//{host}:{port}/{database}"),
            Self::Sqlserver if database.is_empty() => format!("jdbc:sqlserver://{host}:{port}"),
            Self::Sqlserver => format!("jdbc:sqlserver://{host}:{port};databaseName={database}"),
            Self::Redis if !database.bytes().all(|digit| digit.is_ascii_digit()) => {
                return Err("a database of Redis is a number".to_owned());
            }
            // `Redis.java` and `Mongo.java` add the rest.
            Self::Redis | Self::Mongodb => format!("{host}:{port}/{database}"),
        })
    }

    /// Settings of the driver: ours, then those of the user such as
    /// `sslMode=REQUIRED&a=b`, then the ones that nobody may change.
    pub fn properties(self, parameters: &str) -> Result<Vec<(String, String)>, String> {
        let (ours, fixed): (&[(&str, &str)], &[(&str, &str)]) = match self {
            Self::Mysql => (
                // Otherwise a TINYINT(1) that holds 5 is shown as true, and a year as a date.
                &[
                    ("connectTimeout", "10000"),
                    ("tinyInt1isBit", "false"),
                    ("yearIsDateType", "false"),
                ],
                &[
                    ("allowMultiQueries", "false"),
                    ("readOnlyPropagatesToServer", "true"),
                    // Otherwise a row that already is as wanted counts as not found.
                    ("useAffectedRows", "false"),
                ],
            ),
            Self::Mariadb => (
                &[
                    ("connectTimeout", "10000"),
                    ("tinyInt1isBit", "false"),
                    ("yearIsDateType", "false"),
                ],
                &[("allowMultiQueries", "false"), ("useAffectedRows", "false")],
            ),
            Self::Postgresql => (
                &[("connectTimeout", "10"), ("ApplicationName", "Work-AiO")],
                // The server finds out what a value is from its column.
                &[
                    ("readOnlyMode", "transaction"),
                    ("stringtype", "unspecified"),
                    // A query that runs often would get its numbers in another form, such as
                    // `1.0` for `1`, and a row would look changed.
                    ("prepareThreshold", "0"),
                ],
            ),
            Self::Oracle => (&[("oracle.net.CONNECT_TIMEOUT", "10000")], &[]),
            Self::Sqlserver => (
                &[("loginTimeout", "10"), ("applicationName", "Work-AiO")],
                &[],
            ),
            Self::Redis | Self::Mongodb => (&[], &[]),
        };
        let owned = |(name, value): &(&str, &str)| ((*name).to_owned(), (*value).to_owned());
        let mut properties: Vec<_> = ours.iter().map(owned).collect();
        for part in parameters.split(['&', ';', '\n']).map(str::trim) {
            if part.is_empty() {
                continue;
            }
            let (name, value) = part
                .split_once('=')
                .ok_or_else(|| format!("write “{part}” as name=value"))?;
            let (name, value) = (name.trim(), value.trim());
            if self == Self::Redis && (name != "ssl" || !["true", "false"].contains(&value)) {
                return Err("Redis only knows the parameter ssl=true".to_owned());
            }
            properties.push((name.to_owned(), value.to_owned()));
        }
        properties.extend(fixed.iter().map(owned));
        Ok(properties)
    }

    /// One page of a table, and one row more that tells whether another page follows.
    pub fn page_sql(self, table: &TablePage) -> String {
        if self == Self::Mongodb {
            return mongo_page(table);
        }
        let mut sql = format!("SELECT * FROM {}", self.table(&table.schema, &table.table));
        // On lines of their own, so that a comment at the end hides nothing.
        let filter = table.filter.trim();
        if !filter.is_empty() {
            sql += &format!("\nWHERE ({filter}\n)");
        }
        // Without an order the server may show a row on two pages, and another on none.
        let keys: Vec<_> = table.key.iter().map(|name| self.quote(name)).collect();
        let by_key = keys.join(", ");
        let order = match table.order.trim() {
            "" => by_key.as_str(),
            order => order,
        };
        if !order.is_empty() {
            sql += &format!("\nORDER BY {order}\n");
        }
        let (skip, count) = (table.page * PAGE, PAGE + 1);
        match self {
            Self::Oracle | Self::Sqlserver => {
                // SQL Server has no pages without an order.
                if order.is_empty() && self == Self::Sqlserver {
                    sql += "\nORDER BY (SELECT NULL)";
                }
                sql + &format!("\nOFFSET {skip} ROWS FETCH NEXT {count} ROWS ONLY")
            }
            _ => sql + &format!("\nLIMIT {count} OFFSET {skip}"),
        }
    }

    pub fn ddl_sql(self, schema: &str, table: &str) -> Result<String, String> {
        if !self.has_ddl() {
            return Err(format!("{} has no statement for this", self.label()));
        }
        Ok(format!("SHOW CREATE TABLE {}", self.table(schema, table)))
    }

    pub fn has_ddl(self) -> bool {
        matches!(self, Self::Mysql | Self::Mariadb)
    }

    /// The user may be allowed to change data. The others were never tried with a
    /// real server.
    pub fn can_write(self) -> bool {
        !matches!(self, Self::Oracle | Self::Sqlserver)
    }

    pub fn table(self, schema: &str, table: &str) -> String {
        format!("{}.{}", self.quote(schema), self.quote(table))
    }

    /// What follows `INSERT INTO` a table for a row of default values.
    pub fn empty_row(self) -> &'static str {
        if self.uses_catalogs() {
            "() VALUES ()"
        } else {
            "DEFAULT VALUES"
        }
    }

    /// A value as the user reads it in a statement.
    pub fn literal(self, value: Option<&str>) -> String {
        let Some(value) = value else {
            return "NULL".to_owned();
        };
        let value = value.replace('\'', "''");
        if self.uses_catalogs() {
            format!("'{}'", value.replace('\\', "\\\\"))
        } else {
            format!("'{value}'")
        }
    }

    /// The one statement in `sql`, when it only reads. The server is asked to
    /// refuse changes too, but not every kind does.
    pub fn read_statement(self, sql: &str) -> Result<String, String> {
        let (sql, code) = self.single(sql)?;
        if !READS.contains(&first_word(&code).as_str()) {
            return Err(format!(
                "this connection is read-only: a statement starts with {}",
                READS.join(", ")
            ));
        }
        // There one statement can follow another without anything in between.
        if self == Self::Sqlserver
            && let Some((_, word)) = words_of(&code)
                .into_iter()
                .find(|(_, word)| WRITES_IN_SQL_SERVER.contains(&word.as_str()))
        {
            return Err(format!(
                "this connection is read-only: {word} is not allowed"
            ));
        }
        Ok(sql)
    }

    /// The one statement in `sql` for a connection that may change data.
    /// `pending` tells whether changes wait to be committed.
    pub fn statement(self, sql: &str, pending: bool) -> Result<Statement, String> {
        let (sql, code) = self.single(sql)?;
        let words = words_of(&code);
        let has = |word: &str| words.iter().any(|(_, item)| item == word);
        let first = first_word(&code);
        let second = words.get(1).map_or("", |(_, word)| word.as_str());
        let kind = match first.as_str() {
            "COMMIT" => Kind::Commit,
            // Back to a savepoint the transaction goes on.
            "ROLLBACK" if !has("TO") => Kind::Rollback,
            // PostgreSQL has another word for both.
            "END" if self == Self::Postgresql => Kind::Commit,
            "ABORT" if self == Self::Postgresql => Kind::Rollback,
            "BEGIN" | "START" => {
                return Err("a transaction starts by itself with the first change".to_owned());
            }
            "SET" if has("AUTOCOMMIT") => {
                return Err("changes are committed with Commit, or COMMIT".to_owned());
            }
            "SET" | "USE" | "RESET" => Kind::Session,
            // It only tells what would happen.
            "EXPLAIN" if !has("ANALYZE") => Kind::Read,
            // Such as `FOR SHARE`: nothing changes, but the rows are to stay locked.
            word if READS.contains(&word) && locks_rows(&words) => Kind::Write,
            // Such as `WITH … DELETE`, `EXPLAIN ANALYZE UPDATE` or `SELECT … INTO`.
            word if READS.contains(&word)
                && !["INSERT", "UPDATE", "DELETE", "MERGE", "INTO"]
                    .into_iter()
                    .any(has) =>
            {
                Kind::Read
            }
            word if self.uses_catalogs()
                && COMMITS_AT_ONCE.contains(&word)
                && second != "TEMPORARY" =>
            {
                Kind::Commits
            }
            "INSERT" | "UPDATE" | "DELETE" | "REPLACE" | "MERGE" => Kind::Change,
            "CALL" if self.uses_catalogs() => Kind::Change,
            // `FOR UPDATE` changes nothing, but its locks are to stay.
            word if READS.contains(&word) && !has("FOR") => Kind::Change,
            _ => Kind::Write,
        };
        let label = self.label();
        let danger = match first.as_str() {
            "DROP" | "TRUNCATE" if kind == Kind::Commits => {
                Some(format!("{first} deletes at once: {label} cannot undo it."))
            }
            "DROP" | "TRUNCATE" => Some(format!("{first} deletes everything in it.")),
            // Elsewhere the words mean something else, as in `ON DELETE CASCADE`.
            "UPDATE" | "DELETE" | "WITH" | "EXPLAIN"
                if kind != Kind::Read && changes_every_row(&words) =>
            {
                Some("There is no WHERE, so this changes every row.".to_owned())
            }
            _ => None,
        };
        let commits = (pending && kind == Kind::Commits).then(|| {
            format!(
                "{label} commits {first} at once, together with the changes that wait for Commit."
            )
        });
        let warnings: Vec<_> = danger.into_iter().chain(commits).collect();
        Ok(Statement {
            sql,
            kind,
            warning: (!warnings.is_empty()).then(|| warnings.join(" ")),
        })
    }

    /// The statement without what follows it, and the same with only code in it.
    fn single(self, sql: &str) -> Result<(String, String), String> {
        let code = self.mask(sql);
        let end = code.find(';').unwrap_or(code.len());
        if !code[end..]
            .trim_matches([';', ' ', '\n', '\r', '\t'])
            .is_empty()
        {
            return Err("run one statement at a time".to_owned());
        }
        if code[..end].trim().is_empty() {
            return Err("there is no statement to run".to_owned());
        }
        Ok((sql[..end].trim().to_owned(), code[..end].to_owned()))
    }

    /// `sql` with spaces in place of comments and of everything in quotes. Each
    /// byte stays where it is.
    fn mask(self, sql: &str) -> String {
        let is_mysql = self.uses_catalogs();
        let bytes = sql.as_bytes();
        let mut masked = bytes.to_vec();
        let mut at = 0;
        while at < bytes.len() {
            let rest = &bytes[at..];
            let end = match rest[0] {
                quote @ (b'\'' | b'"' | b'`') => {
                    // PostgreSQL has them only in `E'…'`.
                    let is_e = self == Self::Postgresql
                        && quote == b'\''
                        && at > 0
                        && bytes[at - 1].eq_ignore_ascii_case(&b'e')
                        && !(at > 1 && is_name(bytes[at - 2]));
                    let has_escapes = is_e || (is_mysql && quote != b'`');
                    let mut end = at + 1;
                    // Twice the quote stands for itself, and the text goes on.
                    while end < bytes.len()
                        && (bytes[end] != quote || bytes.get(end + 1) == Some(&quote))
                    {
                        let is_pair = bytes[end] == quote || (has_escapes && bytes[end] == b'\\');
                        end += if is_pair { 2 } else { 1 };
                    }
                    end + 1
                }
                b'[' if self == Self::Sqlserver => {
                    let mut end = at + 1;
                    while end < bytes.len()
                        && (bytes[end] != b']' || bytes.get(end + 1) == Some(&b']'))
                    {
                        end += if bytes[end] == b']' { 2 } else { 1 };
                    }
                    end + 1
                }
                // In a name, `$` is a letter.
                b'$' if self == Self::Postgresql && !(at > 0 && is_name(bytes[at - 1])) => {
                    // `$$ … $$` or `$tag$ … $tag$`.
                    let tag = rest[1..].iter().position(|byte| *byte == b'$');
                    let tag = tag.map(|length| &rest[..length + 2]).filter(|tag| {
                        let name = &tag[1..tag.len() - 1];
                        !name.first().is_some_and(u8::is_ascii_digit)
                            && name
                                .iter()
                                .all(|byte| byte.is_ascii_alphanumeric() || *byte == b'_')
                    });
                    let Some(tag) = tag else {
                        at += 1;
                        continue;
                    };
                    find(bytes, at + tag.len(), tag).map_or(bytes.len(), |end| end + tag.len())
                }
                b'/' if rest.starts_with(b"/*") && !(is_mysql && is_run_by_mysql(rest)) => {
                    let nests = matches!(self, Self::Postgresql | Self::Sqlserver);
                    comment_end(bytes, at, nests)
                }
                // For MySQL, `1--1` is a calculation.
                b'-' if rest.starts_with(b"--")
                    && !(is_mysql
                        && rest.get(2).is_some_and(|byte| !byte.is_ascii_whitespace())) =>
                {
                    find(bytes, at, b"\n").unwrap_or(bytes.len())
                }
                b'#' if is_mysql => find(bytes, at, b"\n").unwrap_or(bytes.len()),
                _ => {
                    at += 1;
                    continue;
                }
            }
            .min(bytes.len());
            masked[at..end].fill(b' ');
            at = end;
        }
        // Only whole characters are replaced: what ends a comment or a quote is ASCII.
        String::from_utf8(masked).unwrap_or_default()
    }
}

fn find(bytes: &[u8], from: usize, wanted: &[u8]) -> Option<usize> {
    let rest = bytes.get(from..)?;
    rest.windows(wanted.len())
        .position(|window| window == wanted)
        .map(|position| from + position)
}

/// Part of a name that is not in quotes.
fn is_name(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'$') || !byte.is_ascii()
}

/// `/*! … */`, or `/*M! … */` for MariaDB.
fn is_run_by_mysql(comment: &[u8]) -> bool {
    comment.starts_with(b"/*!") || comment.starts_with(b"/*M!")
}

/// Where a comment that begins at `at` is over. In some engines comments hold others.
fn comment_end(bytes: &[u8], at: usize, nests: bool) -> usize {
    let mut depth = 1;
    let mut end = at + 2;
    while depth > 0 && end < bytes.len() {
        if bytes[end..].starts_with(b"*/") {
            depth -= 1;
            end += 2;
        } else if nests && bytes[end..].starts_with(b"/*") {
            depth += 1;
            end += 2;
        } else {
            end += 1;
        }
    }
    end
}

/// The words of a statement in capitals, each with the number of brackets around it.
fn words_of(code: &str) -> Vec<(usize, String)> {
    let mut words = Vec::new();
    let mut word = String::new();
    let mut depth = 0_usize;
    for letter in code.chars().chain([' ']) {
        if letter.is_alphanumeric() || letter == '_' {
            word.extend(letter.to_uppercase());
            continue;
        }
        if !word.is_empty() {
            words.push((depth, std::mem::take(&mut word)));
        }
        match letter {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    words
}

/// Whether rows that are read are to stay as they are, as with `FOR SHARE`.
fn locks_rows(words: &[(usize, String)]) -> bool {
    words.windows(2).any(|pair| {
        matches!(
            (pair[0].1.as_str(), pair[1].1.as_str()),
            ("FOR", "SHARE" | "KEY") | ("LOCK", "IN")
        )
    })
}

/// Whether an `UPDATE` or a `DELETE` has no `WHERE` of its own. One in a subquery does
/// not limit it.
fn changes_every_row(words: &[(usize, String)]) -> bool {
    words.iter().enumerate().any(|(index, (depth, word))| {
        // Such as `FOR UPDATE`, `ON DUPLICATE KEY UPDATE` or `ON CONFLICT DO UPDATE`.
        let continues =
            index > 0 && matches!(words[index - 1].1.as_str(), "FOR" | "KEY" | "ON" | "DO");
        matches!(word.as_str(), "UPDATE" | "DELETE")
            && !continues
            && !words[index + 1..]
                .iter()
                .take_while(|(other, _)| other >= depth)
                .any(|(other, word)| other == depth && word == "WHERE")
    })
}

/// The first word of a statement, in capitals.
fn first_word(code: &str) -> String {
    code.trim_start_matches(|letter: char| letter.is_whitespace() || letter == '(')
        .chars()
        .take_while(char::is_ascii_alphabetic)
        .collect::<String>()
        .to_ascii_uppercase()
}

/// What a statement does to the transaction of a console.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Kind {
    Read,
    /// Changes settings of the session, not data.
    Session,
    /// Waits to be committed if it changed anything, which the server is asked.
    Change,
    /// Waits to be committed, as it may also lock or announce something.
    Write,
    /// The server commits it by itself, and everything before it.
    Commits,
    Commit,
    Rollback,
}

/// The same for a collection. The line breaks keep a comment from hiding what follows.
fn mongo_page(table: &TablePage) -> String {
    let or = |text: &str, other: &str| match text.trim() {
        "" => other.to_owned(),
        text => format!("{text}\n"),
    };
    format!(
        "db.getCollection({}).find({}).sort({}).skip({}).limit({})",
        serde_json::Value::from(table.table.as_str()),
        or(&table.filter, "{}"),
        or(&table.order, "{_id: 1}"),
        table.page * PAGE,
        PAGE + 1
    )
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Session => "session",
            Self::Change => "change",
            Self::Write => "write",
            Self::Commits => "commits",
            Self::Commit => "commit",
            Self::Rollback => "rollback",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Statement {
    pub sql: String,
    pub kind: Kind,
    /// Why the user should think twice.
    pub warning: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct TablePage {
    pub schema: String,
    pub table: String,
    /// What follows `WHERE`; may be empty.
    pub filter: String,
    /// What follows `ORDER BY`; may be empty.
    pub order: String,
    /// Columns of the key, which give the order when `order` is empty.
    #[serde(default)]
    pub key: Vec<String>,
    /// Counts from 0.
    pub page: usize,
}
