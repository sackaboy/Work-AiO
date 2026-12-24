//! What is different from one kind of database to the next.

use serde::{Deserialize, Serialize};

/// Rows on a page of a table, and at most in the answer to a query.
pub const PAGE: usize = 500;

/// How a statement that only reads begins.
const READS: [&str; 8] = [
    "SELECT", "WITH", "SHOW", "DESCRIBE", "DESC", "EXPLAIN", "VALUES", "TABLE",
];

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    Mysql,
    Mariadb,
    Postgresql,
    Oracle,
    Sqlserver,
}

impl Engine {
    pub const ALL: [Self; 5] = [
        Self::Mysql,
        Self::Mariadb,
        Self::Postgresql,
        Self::Oracle,
        Self::Sqlserver,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Mysql => "mysql",
            Self::Mariadb => "mariadb",
            Self::Postgresql => "postgresql",
            Self::Oracle => "oracle",
            Self::Sqlserver => "sqlserver",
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
        }
    }

    pub fn port(self) -> u16 {
        match self {
            Self::Mysql | Self::Mariadb => 3306,
            Self::Postgresql => 5432,
            Self::Oracle => 1521,
            Self::Sqlserver => 1433,
        }
    }

    /// What goes around a name, before and after it.
    pub fn quotes(self) -> [char; 2] {
        match self {
            Self::Mysql | Self::Mariadb => ['`', '`'],
            Self::Postgresql | Self::Oracle => ['"', '"'],
            Self::Sqlserver => ['[', ']'],
        }
    }

    fn quote(self, name: &str) -> String {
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
                ],
            ),
            Self::Mariadb => (
                &[
                    ("connectTimeout", "10000"),
                    ("tinyInt1isBit", "false"),
                    ("yearIsDateType", "false"),
                ],
                &[("allowMultiQueries", "false")],
            ),
            Self::Postgresql => (
                &[("connectTimeout", "10"), ("ApplicationName", "Carson")],
                &[("readOnlyMode", "transaction")],
            ),
            Self::Oracle => (&[("oracle.net.CONNECT_TIMEOUT", "10000")], &[]),
            Self::Sqlserver => (
                &[("loginTimeout", "10"), ("applicationName", "Carson")],
                &[],
            ),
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
            properties.push((name.trim().to_owned(), value.trim().to_owned()));
        }
        properties.extend(fixed.iter().map(owned));
        Ok(properties)
    }

    /// One page of a table, and one row more that tells whether another page follows.
    pub fn page_sql(self, table: &TablePage) -> String {
        let mut sql = format!(
            "SELECT * FROM {}.{}",
            self.quote(&table.schema),
            self.quote(&table.table)
        );
        // On lines of their own, so that a comment at the end hides nothing.
        let filter = table.filter.trim();
        if !filter.is_empty() {
            sql += &format!("\nWHERE ({filter}\n)");
        }
        let order = table.order.trim();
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
        Ok(format!(
            "SHOW CREATE TABLE {}.{}",
            self.quote(schema),
            self.quote(table)
        ))
    }

    pub fn has_ddl(self) -> bool {
        matches!(self, Self::Mysql | Self::Mariadb)
    }

    /// The one statement in `sql`, when it only reads. The server is asked to
    /// refuse changes too, but not every kind does.
    pub fn read_statement(self, sql: &str) -> Result<String, String> {
        let code = self.mask(sql);
        let end = code.find(';').unwrap_or(code.len());
        if !code[end..]
            .trim_matches([';', ' ', '\n', '\r', '\t'])
            .is_empty()
        {
            return Err("run one statement at a time".to_owned());
        }
        let first: String = code[..end]
            .trim_start_matches(|letter: char| letter.is_whitespace() || letter == '(')
            .chars()
            .take_while(char::is_ascii_alphabetic)
            .collect();
        if first.is_empty() && code[..end].trim().is_empty() {
            return Err("there is no statement to run".to_owned());
        }
        if !READS.contains(&first.to_ascii_uppercase().as_str()) {
            return Err(format!(
                "connections only read for now: a statement starts with {}",
                READS.join(", ")
            ));
        }
        Ok(sql[..end].trim().to_owned())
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
                    let mut end = at + 1;
                    while end < bytes.len() && bytes[end] != quote {
                        let escaped = is_mysql && quote != b'`' && bytes[end] == b'\\';
                        end += if escaped { 2 } else { 1 };
                    }
                    end + 1
                }
                // MySQL runs what is in `/*! … */`.
                b'/' if rest.starts_with(b"/*") && !rest.starts_with(b"/*!") => {
                    find(bytes, at + 2, b"*/").map_or(bytes.len(), |end| end + 2)
                }
                b'-' if rest.starts_with(b"--") => find(bytes, at, b"\n").unwrap_or(bytes.len()),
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

#[derive(Clone, Debug, Default, Deserialize)]
pub struct TablePage {
    pub schema: String,
    pub table: String,
    /// What follows `WHERE`; may be empty.
    pub filter: String,
    /// What follows `ORDER BY`; may be empty.
    pub order: String,
    /// Counts from 0.
    pub page: usize,
}
