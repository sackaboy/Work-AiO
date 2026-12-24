//! Commands of Redis as the user types them, one at a time.

use super::engine::TablePage;

/// Only these run on a connection that is read-only. Those that can store their
/// result, such as SORT and GEORADIUS, are not among them.
const READS: &[&str] = &[
    // Any key.
    "DUMP",
    "EXISTS",
    "EXPIRETIME",
    "KEYS",
    "OBJECT",
    "PEXPIRETIME",
    "PTTL",
    "RANDOMKEY",
    "SCAN",
    "SORT_RO",
    "TTL",
    "TYPE",
    // Strings.
    "BITCOUNT",
    "BITFIELD_RO",
    "BITPOS",
    "GET",
    "GETBIT",
    "GETRANGE",
    "LCS",
    "MGET",
    "PFCOUNT",
    "STRLEN",
    "SUBSTR",
    // Hashes.
    "HEXISTS",
    "HEXPIRETIME",
    "HGET",
    "HGETALL",
    "HKEYS",
    "HLEN",
    "HMGET",
    "HPEXPIRETIME",
    "HPTTL",
    "HRANDFIELD",
    "HSCAN",
    "HSTRLEN",
    "HTTL",
    "HVALS",
    // Lists and sets.
    "LINDEX",
    "LLEN",
    "LPOS",
    "LRANGE",
    "SCARD",
    "SDIFF",
    "SINTER",
    "SINTERCARD",
    "SISMEMBER",
    "SMEMBERS",
    "SMISMEMBER",
    "SRANDMEMBER",
    "SSCAN",
    "SUNION",
    // Sorted sets.
    "GEODIST",
    "GEOHASH",
    "GEOPOS",
    "GEORADIUSBYMEMBER_RO",
    "GEORADIUS_RO",
    "GEOSEARCH",
    "ZCARD",
    "ZCOUNT",
    "ZDIFF",
    "ZINTER",
    "ZINTERCARD",
    "ZLEXCOUNT",
    "ZMSCORE",
    "ZRANDMEMBER",
    "ZRANGE",
    "ZRANGEBYLEX",
    "ZRANGEBYSCORE",
    "ZRANK",
    "ZREVRANGE",
    "ZREVRANGEBYLEX",
    "ZREVRANGEBYSCORE",
    "ZREVRANK",
    "ZSCAN",
    "ZSCORE",
    "ZUNION",
    // Streams.
    "XINFO",
    "XLEN",
    "XPENDING",
    "XRANGE",
    "XREAD",
    "XREVRANGE",
    // JSON.
    "JSON.ARRLEN",
    "JSON.GET",
    "JSON.MGET",
    "JSON.OBJKEYS",
    "JSON.OBJLEN",
    "JSON.STRLEN",
    "JSON.TYPE",
    // The server.
    "COMMAND",
    "DBSIZE",
    "ECHO",
    "INFO",
    "LASTSAVE",
    "PING",
    "PUBSUB",
    "ROLE",
    "TIME",
];

/// The same for commands of which only some forms read.
const READING_FORMS: &[(&str, &[&str])] = &[
    ("ACL", &["CAT", "LIST", "WHOAMI"]),
    ("CLIENT", &["GETNAME", "ID", "INFO", "LIST"]),
    (
        "CLUSTER",
        &[
            "COUNTKEYSINSLOT",
            "INFO",
            "KEYSLOT",
            "MYID",
            "NODES",
            "SHARDS",
            "SLOTS",
        ],
    ),
    ("CONFIG", &["GET"]),
    ("FUNCTION", &["LIST", "STATS"]),
    ("LATENCY", &["DOCTOR", "HISTORY", "LATEST"]),
    ("MEMORY", &["DOCTOR", "STATS", "USAGE"]),
    ("MODULE", &["LIST"]),
    ("SCRIPT", &["EXISTS"]),
    ("SLOWLOG", &["GET", "LEN"]),
];

/// They change what later answers mean, or answer more than once.
const NEVER: &[&str] = &[
    "ASKING",
    "AUTH",
    "DISCARD",
    "EXEC",
    "HELLO",
    "MONITOR",
    "MULTI",
    "PSUBSCRIBE",
    "PSYNC",
    "PUNSUBSCRIBE",
    "QUIT",
    "REPLCONF",
    "RESET",
    "SSUBSCRIBE",
    "SUBSCRIBE",
    "SUNSUBSCRIBE",
    "SYNC",
    "UNSUBSCRIBE",
    "UNWATCH",
    "WATCH",
];

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RedisCommand {
    /// The name and its arguments, as `escape` writes them.
    pub arguments: Vec<String>,
    /// Why the user should think twice.
    pub warning: Option<String>,
}

pub fn command(text: &str, writable: bool) -> Result<RedisCommand, String> {
    let arguments = split(text)?;
    let word = |index: usize| {
        arguments.get(index).map_or_else(String::new, |word| {
            String::from_utf8_lossy(word).to_uppercase()
        })
    };
    let (name, form) = (word(0), word(1));
    if name.is_empty() {
        return Err("there is no command to run".to_owned());
    }
    if name == "SELECT" {
        return Err("choose the database above".to_owned());
    }
    if NEVER.contains(&name.as_str())
        || (name == "CLIENT" && ["REPLY", "TRACKING"].contains(&form.as_str()))
    {
        return Err(format!("{name} does not work here"));
    }
    let reads = READS.contains(&name.as_str())
        || READING_FORMS
            .iter()
            .any(|(command, forms)| *command == name && forms.contains(&form.as_str()));
    if !reads && !writable {
        return Err(format!(
            "this connection is read-only: {} is not allowed",
            format!("{name} {}", if is_group(&name) { &form } else { "" }).trim()
        ));
    }
    let warning = match (name.as_str(), form.as_str()) {
        ("KEYS", _) => Some(
            "KEYS looks at every key, and the server does nothing else meanwhile. SCAN does not hold it up.",
        ),
        ("FLUSHALL", _) => Some("FLUSHALL deletes every key of every database."),
        ("FLUSHDB", _) => Some("FLUSHDB deletes every key of this database."),
        ("SHUTDOWN", _) => Some("SHUTDOWN stops the server."),
        ("SWAPDB", _) => Some("SWAPDB exchanges two databases for everybody."),
        ("DEBUG", _) => Some("DEBUG can hold up or crash the server."),
        ("CONFIG", "SET" | "REWRITE" | "RESETSTAT") => {
            Some("This changes the settings of the server.")
        }
        ("REPLICAOF" | "SLAVEOF" | "FAILOVER", _) => {
            Some("This changes which server follows which, and can delete all data.")
        }
        ("ACL", _) | ("CLUSTER", _) | ("MODULE", _) if !reads => {
            Some("This changes the server for everybody.")
        }
        ("FUNCTION" | "SCRIPT", "FLUSH") => Some("This deletes all of them, also those of others."),
        _ => None,
    };
    Ok(RedisCommand {
        arguments: arguments.iter().map(|word| escape(word)).collect(),
        warning: warning.map(str::to_owned),
    })
}

/// What reading a page begins with, for the log. What follows depends on the answer.
pub fn first_command(page: &TablePage) -> String {
    let quoted = |text: &str| format!("\"{}\"", text.replace('"', "\\\""));
    if !page.table.is_empty() {
        return format!("TYPE {}", quoted(&page.table));
    }
    let filter = match page.filter.trim() {
        "" => String::new(),
        filter => format!(" MATCH {}", quoted(filter)),
    };
    let start = if page.page == 0 { "0" } else { "…" };
    format!("SCAN {start}{filter} COUNT 1000")
}

fn is_group(name: &str) -> bool {
    READING_FORMS.iter().any(|(command, _)| *command == name)
}

/// Bytes as text that tells them all apart. `Redis.java` does the same, and back.
pub fn escape(bytes: &[u8]) -> String {
    let mut text = String::new();
    for chunk in bytes.utf8_chunks() {
        for letter in chunk.valid().chars() {
            match letter {
                '\\' => text.push_str("\\\\"),
                '\n' => text.push_str("\\n"),
                '\r' => text.push_str("\\r"),
                '\t' => text.push_str("\\t"),
                '\0'..='\x1f' | '\x7f' => text.push_str(&format!("\\x{:02x}", u32::from(letter))),
                _ => text.push(letter),
            }
        }
        for byte in chunk.invalid() {
            text.push_str(&format!("\\x{byte:02x}"));
        }
    }
    text
}

/// The editor shows the last three as one line, but whoever wrote them meant two.
const LINE_ENDS: [char; 5] = ['\n', '\r', '\u{85}', '\u{2028}', '\u{2029}'];

/// Splits a line like redis-cli does: `"a\x00 b"` with escapes, `'a b'` without.
/// Lines that start with `#` are comments.
fn split(text: &str) -> Result<Vec<Vec<u8>>, String> {
    let mut words: Vec<Vec<u8>> = Vec::new();
    let mut lines = 0;
    let mut rest = text.trim_start();
    while !rest.is_empty() {
        // At the start of a line here.
        if rest.starts_with('#') {
            rest = rest
                .split_once('\n')
                .map_or("", |(_, next)| next)
                .trim_start();
            continue;
        }
        lines += 1;
        if lines > 1 {
            return Err("run one command at a time".to_owned());
        }
        while !rest.is_empty() && !rest.starts_with(LINE_ENDS) {
            let (word, next) = first(rest)?;
            words.push(word);
            // The same as what ends a word, or the next one would be empty for ever.
            rest = next.trim_start_matches(|letter: char| {
                letter.is_whitespace() && !LINE_ENDS.contains(&letter)
            });
        }
        rest = rest.trim_start();
    }
    Ok(words)
}

/// The first word, and what follows it.
fn first(text: &str) -> Result<(Vec<u8>, &str), String> {
    let quote = text
        .chars()
        .next()
        .filter(|letter| ['"', '\''].contains(letter));
    let Some(quote) = quote else {
        let end = text.find(char::is_whitespace).unwrap_or(text.len());
        return Ok((text.as_bytes()[..end].to_vec(), &text[end..]));
    };
    let mut word = Vec::new();
    let mut letters = text.char_indices().skip(1);
    while let Some((at, letter)) = letters.next() {
        if letter == quote {
            let next = &text[at + 1..];
            if next.starts_with(|letter: char| !letter.is_whitespace()) {
                return Err("a quote ends in the middle of a word".to_owned());
            }
            return Ok((word, next));
        }
        let mut byte = None;
        let mut letter = letter;
        if letter == '\\' && (quote == '"' || text[at + 1..].starts_with(quote)) {
            let hex = text.get(at + 2..at + 4);
            letter = letters.next().map_or('\\', |(_, letter)| letter);
            if quote == '"' {
                match letter {
                    'n' => byte = Some(b'\n'),
                    'r' => byte = Some(b'\r'),
                    't' => byte = Some(b'\t'),
                    'b' => byte = Some(8),
                    'a' => byte = Some(7),
                    'x' => {
                        byte = hex
                            .filter(|hex| hex.bytes().all(|digit| digit.is_ascii_hexdigit()))
                            .and_then(|hex| u8::from_str_radix(hex, 16).ok());
                        if byte.is_some() {
                            letters.nth(1);
                        }
                    }
                    _ => {}
                }
            }
        }
        match byte {
            Some(byte) => word.push(byte),
            None => word.extend(letter.encode_utf8(&mut [0; 4]).bytes()),
        }
    }
    Err("a quote is not closed".to_owned())
}
