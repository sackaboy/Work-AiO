import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.Driver;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.SQLWarning;
import java.sql.Statement;
import java.sql.Types;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Properties;
import java.util.ServiceLoader;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Runs the JDBC driver on the class path for Carson.
 *
 * <p>Each line of input is a request: an id, a session, a command and its arguments, separated by
 * tabs, all but the id in Base64. Each line of output is an answer in JSON. A session is a
 * connection of its own, so a long query in one tab does not hold up another.
 */
public class Bridge {
  /** Longer text is cut: a page of such cells would not fit on a screen anyway. */
  private static final int CELL_LENGTH = 10_000;

  /** Together the cells of an answer hold about this much text; after that each is cut short. */
  private static final int ANSWER_LENGTH = 16_000_000;

  private static final int SHORT_LENGTH = 100;
  /** Rows fetched at a time, so that the driver does not hold all of a page with large values. */
  private static final int FETCH_ROWS = 20;

  /** In seconds. Consoles have none: the user looks on and can stop them. */
  private static final int PAGE_TIMEOUT = 300;

  private static final int CHANGE_TIMEOUT = 60;
  /** Statements in functions, procedures and triggers count too. */
  private static final String WRITES =
      "SHOW SESSION STATUS WHERE Variable_name IN ('Handler_write', 'Handler_update', 'Handler_delete',"
          + " 'Com_insert', 'Com_insert_select', 'Com_replace', 'Com_replace_select', 'Com_update',"
          + " 'Com_update_multi', 'Com_delete', 'Com_delete_multi')";

  private static final int IDLE_MS = 30_000;
  private static final int MAX_COLUMNS = 50_000;
  private static final String[] TABLE_TYPES = {
    "TABLE", "BASE TABLE", "PARTITIONED TABLE", "FOREIGN TABLE", "SYSTEM TABLE",
    "VIEW", "MATERIALIZED VIEW", "SYSTEM VIEW",
  };

  /** Drivers may print to the standard output, which would mix with the answers. */
  private static final PrintStream OUT = new PrintStream(System.out, false, StandardCharsets.UTF_8);

  private static final Map<String, Session> SESSIONS = new ConcurrentHashMap<>();
  private static final Properties PROPERTIES = new Properties();
  private static String url;
  /** Databases are catalogs, as in MySQL, rather than schemas. */
  private static boolean catalogs;
  /** The server is asked to refuse changes. */
  private static boolean readOnly;

  private static final String LOST =
      "The connection was closed, and the changes that waited for Commit are gone.";

  public static void main(String[] arguments) throws IOException {
    System.setOut(System.err);
    BufferedReader input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
    for (String line = input.readLine(); line != null; line = input.readLine()) {
      String[] parts = line.split("\t", -1);
      String[] fields = Arrays.stream(parts).skip(1).map(Bridge::decode).toArray(String[]::new);
      receive(parts[0], fields[0], fields[1], Arrays.copyOfRange(fields, 2, fields.length));
    }
    // Carson has quit. Nothing here needs saving, and a query must not hold this up.
    Runtime.getRuntime().halt(0);
  }

  private static String decode(String field) {
    return new String(Base64.getDecoder().decode(field), StandardCharsets.UTF_8);
  }

  private static void receive(String id, String name, String command, String[] arguments) {
    switch (command) {
      case "setup" -> {
        url = arguments[0];
        catalogs = arguments[1].equals("catalogs");
        readOnly = arguments[2].equals("read-only");
        for (int index = 3; index < arguments.length; index += 2) {
          PROPERTIES.setProperty(arguments[index], arguments[index + 1]);
        }
        answer(id, null);
      }
      // Some drivers open another connection to cancel, which takes a while.
      case "cancel" -> {
        Session session = SESSIONS.get(name);
        new Thread(() -> respond(id, () -> session == null ? null : session.cancel())).start();
      }
      case "close" -> {
        Session session = SESSIONS.remove(name);
        if (session != null) session.close();
        answer(id, null);
      }
      default -> SESSIONS.computeIfAbsent(name, key -> new Session()).run(id, command, arguments);
    }
  }

  private interface Work {
    Object get() throws Exception;
  }

  private static void respond(String id, Work work) {
    try {
      answer(id, work.get());
    } catch (Throwable error) {
      send("{\"id\":" + id + ",\"error\":" + json(describe(error)) + "}");
    }
  }

  private static void answer(String id, Object value) {
    send("{\"id\":" + id + ",\"value\":" + json(value) + "}");
  }

  private static synchronized void send(String line) {
    OUT.print(line + "\n");
    OUT.flush();
  }

  /** What went wrong and, when a driver hides it below, why. */
  private static String describe(Throwable error) {
    Throwable cause = error;
    while (cause.getCause() != null && cause.getCause() != cause) cause = cause.getCause();
    String message = error.getMessage() == null ? error.toString() : error.getMessage().strip();
    String reason = cause.getMessage() == null ? cause.toString() : cause.getMessage().strip();
    if (cause == error || message.contains(reason)) return message;
    return message.lines().findFirst().orElse("") + ": " + reason;
  }

  private static class Session {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private Connection connection;
    private long used;
    private volatile Statement running;
    /** Changes of a console wait to be committed. */
    private boolean pending;

    void run(String id, String command, String[] arguments) {
      worker.execute(
          () ->
              respond(
                  id,
                  () -> {
                    try {
                      return perform(connection(), command, arguments);
                    } finally {
                      release();
                    }
                  }));
    }

    /** Servers and firewalls close connections that are idle for long. */
    private Connection connection() throws SQLException {
      boolean idle = System.currentTimeMillis() - used > IDLE_MS;
      if (connection != null && (connection.isClosed() || (idle && !connection.isValid(3)))) {
        boolean lost = pending;
        discard();
        // Going on with another connection would hide that a part is missing.
        if (lost) throw new SQLException(LOST);
      }
      if (connection == null) {
        Connection opened = connect();
        try {
          opened.setReadOnly(readOnly);
          if (readOnly && url.startsWith("jdbc:postgresql:")) {
            // The driver only does this for its own transactions, not for what follows a COMMIT.
            try (Statement statement = opened.createStatement()) {
              statement.execute("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY");
            }
          }
          opened.setAutoCommit(false);
        } catch (SQLException error) {
          opened.close();
          throw error;
        }
        connection = opened;
      }
      return connection;
    }

    /** Whatever was not meant to stay is undone, and nothing is kept locked. */
    private void release() {
      used = System.currentTimeMillis();
      if (connection == null || pending) return;
      try {
        connection.rollback();
      } catch (SQLException error) {
        discard();
      }
    }

    private void discard() {
      try {
        connection.close();
      } catch (SQLException error) {
        // It is not used any more either way.
      }
      connection = null;
      pending = false;
    }

    Object cancel() throws SQLException {
      Statement statement = running;
      if (statement != null) statement.cancel();
      return null;
    }

    void close() {
      new Thread(
              () -> {
                try {
                  cancel();
                } catch (SQLException error) {
                  // It ends by itself then.
                }
              })
          .start();
      worker.execute(
          () -> {
            if (connection != null) discard();
          });
      worker.shutdown();
    }

    private Object perform(Connection connection, String command, String[] arguments) throws SQLException {
      DatabaseMetaData meta = connection.getMetaData();
      return switch (command) {
        case "product" -> meta.getDatabaseProductName() + " " + meta.getDatabaseProductVersion();
        case "schemas" -> schemas(connection, meta);
        case "tables" -> tables(meta, arguments[0]);
        case "table" -> table(connection, meta, arguments[0], arguments[1]);
        case "names" -> names(meta, arguments[0]);
        case "query" ->
            query(connection, arguments[0], arguments[1], Integer.parseInt(arguments[2]), PAGE_TIMEOUT);
        case "run" -> runInConsole(connection, arguments);
        case "change" -> change(connection, Arrays.asList(arguments).iterator());
        default -> throw new IllegalArgumentException("unknown command " + command);
      };
    }

    /** Answers with the error too, as it matters whether changes still wait. */
    private Object runInConsole(Connection connection, String[] arguments) {
      Map<String, Object> answer = new LinkedHashMap<>();
      try {
        // The page knows of changes that this session has not: it is a new one.
        if (arguments[4].equals("true") && !pending) throw new SQLException(LOST);
        switch (arguments[3]) {
          case "commit" -> {
            try {
              connection.commit();
            } catch (SQLException error) {
              connection.rollback();
              throw new SQLException(describe(error) + "\n" + undo());
            }
            pending = false;
          }
          case "rollback" -> {
            String note = rollback(connection);
            pending = false;
            if (note != null) answer.put("note", note);
          }
          default -> {
            if (arguments[3].equals("commits")) {
              // The server does this before it even looks whether the statement can succeed.
              connection.commit();
              pending = false;
            }
            boolean change = arguments[3].equals("change");
            boolean ask = !pending && !readOnly && (change || arguments[3].equals("read"));
            Map<String, Long> before = ask ? writes(connection) : Map.of();
            answer.putAll(query(connection, arguments[0], arguments[1], Integer.parseInt(arguments[2]), 0));
            if (ask) pending = hasWritten(connection, before, answer.get("updated"), change);
            // MySQL also counts the rows that already had the new values.
            if (change && !pending) answer.computeIfPresent("updated", (key, count) -> 0);
            switch (arguments[3]) {
              case "write" -> pending = true;
              case "session" -> {
                if (!pending) connection.commit();
              }
              default -> {}
            }
          }
        }
      } catch (SQLException error) {
        answer.put("error", describe(error) + (pending && isOver(connection, error) ? "\n" + undo() : ""));
      }
      answer.put("pending", pending);
      return answer;
    }

    /** Returns what the server could not undo, such as changes to a MyISAM table. */
    private String rollback(Connection connection) throws SQLException {
      if (!catalogs) {
        connection.rollback();
        return null;
      }
      try (Statement statement = connection.createStatement()) {
        statement.execute("ROLLBACK");
        SQLWarning warning = statement.getWarnings();
        return warning == null ? null : warning.getMessage();
      }
    }

    /**
     * Whether a statement changed anything, also through a function that it calls. When the server does not tell,
     * the answer is `otherwise`.
     */
    private boolean hasWritten(Connection connection, Map<String, Long> before, Object updated, boolean otherwise)
        throws SQLException {
      if (!catalogs) {
        // A question that an old server does not know would end the transaction.
        if (connection.getMetaData().getDatabaseMajorVersion() < 10) return otherwise;
        // PostgreSQL gives a transaction its number when it first writes.
        try (Statement statement = connection.createStatement();
            ResultSet result = statement.executeQuery("SELECT pg_catalog.txid_current_if_assigned()")) {
          return result.next() && result.getString(1) != null;
        }
      }
      Map<String, Long> after = writes(connection);
      if (before.isEmpty() || after.isEmpty()) return otherwise;
      long statements = 0;
      long deletes = 0;
      long rows = 0;
      for (Map.Entry<String, Long> count : after.entrySet()) {
        long more = count.getValue() - before.getOrDefault(count.getKey(), 0L);
        if (count.getKey().startsWith("Handler_")) rows += more;
        else statements += more;
        if (count.getKey().startsWith("Com_delete")) deletes += more;
      }
      // Rows alone may be those of a temporary table for sorting. A MyISAM table is emptied without counting rows.
      return rows > 0 ? statements > 0 : deletes > 0 && !Integer.valueOf(0).equals(updated);
    }

    /** What MySQL and MariaDB have counted in this session: statements that write, and rows written. */
    private Map<String, Long> writes(Connection connection) {
      Map<String, Long> counts = new LinkedHashMap<>();
      if (!catalogs) return counts;
      try (Statement statement = connection.createStatement();
          ResultSet result = statement.executeQuery(WRITES)) {
        while (result.next()) counts.put(result.getString(1), result.getLong(2));
      } catch (SQLException error) {
        counts.clear();
      }
      return counts;
    }

    /** After a deadlock, for one, the server has already undone everything. */
    private boolean isOver(Connection connection, SQLException error) {
      String state = error.getSQLState();
      try {
        return (state != null && state.startsWith("40")) || connection.isClosed() || !connection.isValid(3);
      } catch (SQLException other) {
        return true;
      }
    }

    private String undo() {
      pending = false;
      return "All changes that waited for Commit were rolled back.";
    }

    /** Makes all changes to the rows of a table, or none: `release` undoes what is not committed. */
    private Object change(Connection connection, Iterator<String> input) throws SQLException {
      if (!isTransactional(connection, input.next(), input.next())) {
        throw new SQLException("this table has no transactions, so a part of the changes could stay when one fails");
      }
      Map<String, Integer> types = new LinkedHashMap<>();
      try (Statement statement = connection.createStatement();
          ResultSet result = statement.executeQuery(input.next())) {
        ResultSetMetaData about = result.getMetaData();
        for (int index = 1; index <= about.getColumnCount(); index++) {
          types.put(about.getColumnName(index), about.getColumnType(index));
        }
      }
      int count = Integer.parseInt(input.next());
      for (int index = 0; index < count; index++) {
        String label = input.next();
        try {
          changeRow(connection, types, input);
        } catch (SQLException | RuntimeException error) {
          throw new SQLException(label + ": " + describe(error));
        } finally {
          running = null;
        }
      }
      connection.commit();
      return null;
    }

    private void changeRow(Connection connection, Map<String, Integer> types, Iterator<String> input)
        throws SQLException {
      String check = input.next();
      if (!check.isEmpty()) {
        List<Value> key = values(input);
        List<Value> old = values(input);
        List<Value> cut = values(input);
        // Locks the row until the end, so that nobody changes it in between.
        try (PreparedStatement statement = prepare(connection, check, types, key);
            ResultSet result = statement.executeQuery()) {
          if (!result.next()) throw new SQLException("somebody deleted this row, or changed its key, meanwhile");
          for (int index = 0; index < old.size(); index++) {
            Value shown = old.get(index);
            Cell now = cell(result, index + 1, result.getMetaData().getColumnType(index + 1), CELL_LENGTH);
            // What is cut now was short when the page showed it.
            if (now.fingerprint() != null || !Objects.equals(now.text(), shown.text())) {
              throw new SQLException("somebody changed “" + shown.column() + "” to " + now.text() + " meanwhile");
            }
          }
          for (int index = 0; index < cut.size(); index++) {
            Value shown = cut.get(index);
            int column = old.size() + index + 1;
            if (!fingerprint(result, column, result.getMetaData().getColumnType(column)).equals(shown.text())) {
              throw new SQLException("somebody changed “" + shown.column() + "” meanwhile");
            }
          }
          if (result.next()) throw new SQLException("its key belongs to more than one row");
        }
      }
      try (PreparedStatement statement = prepare(connection, input.next(), types, values(input))) {
        int changed = statement.executeUpdate();
        if (changed != 1) throw new SQLException("this would change " + changed + " rows instead of one");
      }
    }

    private PreparedStatement prepare(
        Connection connection, String sql, Map<String, Integer> types, List<Value> values) throws SQLException {
      PreparedStatement statement = connection.prepareStatement(sql);
      try {
        // Somebody else may keep the row locked for long.
        statement.setQueryTimeout(CHANGE_TIMEOUT);
        for (int index = 0; index < values.size(); index++) {
          Value value = values.get(index);
          Integer type = types.get(value.column());
          if (type == null) throw new SQLException("there is no column “" + value.column() + "”");
          bind(statement, index + 1, type, value.text());
        }
      } catch (SQLException | RuntimeException error) {
        statement.close();
        throw error;
      }
      running = statement;
      return statement;
    }

    private Map<String, Object> query(Connection connection, String schema, String sql, int limit, int timeout)
        throws SQLException {
      if (!schema.isEmpty()) {
        if (catalogs) connection.setCatalog(schema);
        else connection.setSchema(schema);
      }
      long started = System.nanoTime();
      try (Statement statement = connection.createStatement()) {
        // Oracle's {escapes} and the like are not for what a user types.
        statement.setEscapeProcessing(false);
        statement.setMaxRows(limit + 1);
        statement.setQueryTimeout(timeout);
        // This number is how Connector/J is told to read one row at a time.
        statement.setFetchSize(url.startsWith("jdbc:mysql:") ? Integer.MIN_VALUE : Math.min(FETCH_ROWS, limit + 1));
        running = statement;
        Map<String, Object> answer = new LinkedHashMap<>();
        List<Object> columns = new ArrayList<>();
        List<Object> rows = new ArrayList<>();
        List<Object> cut = new ArrayList<>();
        boolean more = false;
        int length = 0;
        if (statement.execute(sql)) {
          try (ResultSet result = statement.getResultSet()) {
            ResultSetMetaData about = result.getMetaData();
            for (int index = 1; index <= about.getColumnCount(); index++) {
              columns.add(Map.of("name", about.getColumnLabel(index), "type", about.getColumnTypeName(index)));
            }
            while (result.next()) {
              if (rows.size() == limit) {
                more = true;
                break;
              }
              List<Object> row = new ArrayList<>();
              for (int index = 1; index <= columns.size(); index++) {
                Cell cell =
                    cell(result, index, about.getColumnType(index), length < ANSWER_LENGTH ? CELL_LENGTH : SHORT_LENGTH);
                if (cell.fingerprint() != null) cut.add(List.of(rows.size(), index - 1, cell.fingerprint()));
                if (cell.text() != null) length += cell.text().length();
                row.add(cell.text());
              }
              rows.add(row);
            }
          }
        } else {
          answer.put("updated", statement.getUpdateCount());
        }
        answer.put("columns", columns);
        answer.put("rows", rows);
        answer.put("cut", cut);
        answer.put("more", more);
        answer.put("ms", (System.nanoTime() - started) / 1_000_000);
        return answer;
      } finally {
        running = null;
      }
    }
  }

  private static Connection connect() throws SQLException {
    for (Driver driver : ServiceLoader.load(Driver.class)) {
      if (driver.acceptsURL(url)) {
        Connection connection = driver.connect(url, PROPERTIES);
        if (connection != null) return connection;
      }
    }
    throw new SQLException("the driver does not know this kind of address");
  }

  /** Text to show. The fingerprint of the whole value is there when that is not all of it. */
  private record Cell(String text, String fingerprint) {}

  /** A value for a column, as the page writes it. */
  private record Value(String column, String text) {}

  private static List<Value> values(Iterator<String> input) {
    List<Value> values = new ArrayList<>();
    for (int count = Integer.parseInt(input.next()); count > 0; count--) {
      String column = input.next();
      String text = input.next();
      values.add(new Value(column, text.startsWith("=") ? text.substring(1) : null));
    }
    return values;
  }

  /** Values are shown as the driver writes them, so that dates and long numbers stay as they are. */
  private static Cell cell(ResultSet result, int index, int type, int length) {
    try {
      Object value = read(result, index, type);
      if (value == null) return new Cell(null, null);
      if (value instanceof byte[] bytes) {
        if (bytes.length <= 32) return new Cell("0x" + HexFormat.of().formatHex(bytes), null);
        return new Cell("(binary, " + bytes.length + " bytes)", hash(bytes));
      }
      String text = value.toString();
      if (text.length() <= length) return new Cell(text, null);
      // Not between the two halves of an emoji.
      int end = Character.isHighSurrogate(text.charAt(length - 1)) ? length - 1 : length;
      return new Cell(
          text.substring(0, end) + "… (" + text.length() + " characters)", hash(text.getBytes(StandardCharsets.UTF_8)));
    } catch (SQLException | RuntimeException error) {
      return new Cell("(cannot be shown: " + describe(error) + ")", "");
    }
  }

  /** Text, or bytes for what is binary. */
  private static Object read(ResultSet result, int index, int type) throws SQLException {
    return switch (type) {
      case Types.BINARY, Types.VARBINARY, Types.LONGVARBINARY, Types.BLOB -> result.getBytes(index);
      case Types.BIT, Types.BOOLEAN -> result.getObject(index);
      default -> result.getString(index);
    };
  }

  /** Tells whether a value that is too long to show is still the same. */
  private static String fingerprint(ResultSet result, int index, int type) throws SQLException {
    Object value = read(result, index, type);
    if (value == null) return "NULL";
    return hash(value instanceof byte[] bytes ? bytes : value.toString().getBytes(StandardCharsets.UTF_8));
  }

  private static String hash(byte[] bytes) {
    try {
      return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
    } catch (NoSuchAlgorithmException error) {
      throw new IllegalStateException(error);
    }
  }

  /** Whether changes to a table can be undone. MySQL has tables, such as those of MyISAM, that cannot. */
  private static boolean isTransactional(Connection connection, String schema, String table) throws SQLException {
    if (!catalogs) return true;
    try (PreparedStatement statement =
        connection.prepareStatement(
            "SELECT e.TRANSACTIONS FROM information_schema.TABLES t"
                + " JOIN information_schema.ENGINES e ON e.ENGINE = t.ENGINE"
                + " WHERE t.TABLE_SCHEMA = ? AND t.TABLE_NAME = ?")) {
      statement.setString(1, schema);
      statement.setString(2, table);
      try (ResultSet result = statement.executeQuery()) {
        return result.next() && "YES".equalsIgnoreCase(result.getString(1));
      }
    }
  }

  /** The opposite of `cell`. */
  private static void bind(PreparedStatement statement, int index, int type, String text) throws SQLException {
    if (text == null) {
      statement.setNull(index, type);
      return;
    }
    switch (type) {
      case Types.BINARY, Types.VARBINARY, Types.LONGVARBINARY, Types.BLOB -> statement.setBytes(index, bytes(text));
      case Types.BIT, Types.BOOLEAN -> {
        if (text.startsWith("0x")) statement.setBytes(index, bytes(text));
        else if (text.equalsIgnoreCase("true") || text.equals("1")) statement.setBoolean(index, true);
        else if (text.equalsIgnoreCase("false") || text.equals("0")) statement.setBoolean(index, false);
        else throw new SQLException("write true or false instead of “" + text + "”");
      }
      case Types.TINYINT, Types.SMALLINT, Types.INTEGER, Types.BIGINT, Types.DECIMAL, Types.NUMERIC -> {
        // MySQL compares a number with text as floating point, where long ids that are close are equal.
        if (catalogs) statement.setBigDecimal(index, number(text));
        else statement.setString(index, text);
      }
      default -> statement.setString(index, text);
    }
  }

  private static BigDecimal number(String text) throws SQLException {
    try {
      return new BigDecimal(text.strip());
    } catch (NumberFormatException error) {
      throw new SQLException("“" + text + "” is not a number");
    }
  }

  private static byte[] bytes(String text) throws SQLException {
    try {
      if (text.startsWith("0x")) return HexFormat.of().parseHex(text.substring(2));
    } catch (IllegalArgumentException error) {
      // Said below.
    }
    throw new SQLException("write binary values as 0x and pairs of 0–9 and a–f");
  }

  private static Object schemas(Connection connection, DatabaseMetaData meta) throws SQLException {
    List<Object> names = new ArrayList<>();
    try (ResultSet result = catalogs ? meta.getCatalogs() : meta.getSchemas()) {
      while (result.next()) names.add(result.getString(1));
    }
    Map<String, Object> answer = new LinkedHashMap<>();
    answer.put("names", names);
    answer.put("current", catalogs ? connection.getCatalog() : connection.getSchema());
    return answer;
  }

  private static String catalogOf(String schema) {
    return catalogs ? schema : null;
  }

  private static String schemaOf(String schema) {
    return catalogs ? null : schema;
  }

  /** Metadata is asked for with patterns, in which `_` stands for any character. */
  private static String literal(DatabaseMetaData meta, String name) throws SQLException {
    if (name == null) return null;
    String escape = meta.getSearchStringEscape();
    if (escape == null || escape.isEmpty()) return name;
    return name.replace(escape, escape + escape).replace("_", escape + "_").replace("%", escape + "%");
  }

  private static Object tables(DatabaseMetaData meta, String schema) throws SQLException {
    List<Object> tables = new ArrayList<>();
    String pattern = literal(meta, schemaOf(schema));
    try (ResultSet result = meta.getTables(catalogOf(schema), pattern, "%", TABLE_TYPES)) {
      while (result.next()) {
        String type = result.getString("TABLE_TYPE");
        boolean view = type != null && type.contains("VIEW");
        tables.add(Map.of("name", result.getString("TABLE_NAME"), "view", view));
      }
    }
    return tables;
  }

  private static Object table(Connection connection, DatabaseMetaData meta, String schema, String table)
      throws SQLException {
    Set<String> keys = new HashSet<>();
    try (ResultSet result = meta.getPrimaryKeys(catalogOf(schema), schemaOf(schema), table)) {
      while (result.next()) keys.add(result.getString("COLUMN_NAME"));
    }
    List<Object> columns = new ArrayList<>();
    String pattern = literal(meta, schemaOf(schema));
    try (ResultSet result = meta.getColumns(catalogOf(schema), pattern, literal(meta, table), "%")) {
      while (result.next()) {
        String name = result.getString("COLUMN_NAME");
        Map<String, Object> column = new LinkedHashMap<>();
        column.put("name", name);
        column.put("type", typeOf(result));
        column.put("nullable", result.getInt("NULLABLE") != DatabaseMetaData.columnNoNulls);
        column.put("key", keys.contains(name));
        column.put("remarks", result.getString("REMARKS"));
        columns.add(column);
      }
    }
    Map<String, Object> answer = new LinkedHashMap<>();
    answer.put("columns", columns);
    answer.put("indexes", indexes(meta, schema, table));
    answer.put("transactional", isTransactional(connection, schema, table));
    return answer;
  }

  private static String typeOf(ResultSet column) throws SQLException {
    String type = column.getString("TYPE_NAME");
    int size = column.getInt("COLUMN_SIZE");
    int digits = column.getInt("DECIMAL_DIGITS");
    return switch (column.getInt("DATA_TYPE")) {
      case Types.CHAR, Types.VARCHAR, Types.NCHAR, Types.NVARCHAR, Types.BINARY, Types.VARBINARY ->
          type.contains("(") || size <= 0 || size == Integer.MAX_VALUE ? type : type + "(" + size + ")";
      case Types.DECIMAL, Types.NUMERIC ->
          type.contains("(") || size <= 0 || digits < 0 ? type : type + "(" + size + "," + digits + ")";
      default -> type;
    };
  }

  private static Object indexes(DatabaseMetaData meta, String schema, String table) {
    Map<String, Map<String, Object>> indexes = new LinkedHashMap<>();
    try (ResultSet result = meta.getIndexInfo(catalogOf(schema), schemaOf(schema), table, false, true)) {
      while (result.next()) {
        String name = result.getString("INDEX_NAME");
        // Oracle also lists the size of the table here.
        if (name == null || result.getShort("TYPE") == DatabaseMetaData.tableIndexStatistic) continue;
        // One with a condition says nothing about the rows it leaves out.
        boolean unique = !result.getBoolean("NON_UNIQUE") && result.getString("FILTER_CONDITION") == null;
        Map<String, Object> index =
            indexes.computeIfAbsent(
                name, key -> new LinkedHashMap<>(Map.of("name", key, "unique", unique, "columns", new ArrayList<>())));
        @SuppressWarnings("unchecked")
        List<Object> columns = (List<Object>) index.get("columns");
        columns.add(result.getString("COLUMN_NAME"));
      }
    } catch (SQLException error) {
      // Views have none, and some drivers say so with an error.
      return List.of();
    }
    return new ArrayList<>(indexes.values());
  }

  /** Every table with its columns, to complete what the user types. */
  private static Object names(DatabaseMetaData meta, String schema) throws SQLException {
    Map<String, List<Object>> tables = new LinkedHashMap<>();
    int count = 0;
    String pattern = literal(meta, schemaOf(schema));
    try (ResultSet result = meta.getColumns(catalogOf(schema), pattern, "%", "%")) {
      while (result.next() && count++ < MAX_COLUMNS) {
        tables
            .computeIfAbsent(result.getString("TABLE_NAME"), key -> new ArrayList<>())
            .add(result.getString("COLUMN_NAME"));
      }
    }
    return tables;
  }

  private static String json(Object value) {
    if (value == null || value instanceof Number || value instanceof Boolean) return String.valueOf(value);
    StringBuilder text = new StringBuilder();
    if (value instanceof Map<?, ?> map) {
      for (Map.Entry<?, ?> entry : map.entrySet()) {
        text.append(text.isEmpty() ? "" : ",").append(json(entry.getKey())).append(':').append(json(entry.getValue()));
      }
      return "{" + text + "}";
    }
    if (value instanceof List<?> list) {
      for (Object item : list) text.append(text.isEmpty() ? "" : ",").append(json(item));
      return "[" + text + "]";
    }
    text.append('"');
    for (char letter : value.toString().toCharArray()) {
      if (letter == '"' || letter == '\\') text.append('\\').append(letter);
      else if (letter < ' ') text.append(String.format("\\u%04x", (int) letter));
      else text.append(letter);
    }
    return text.append('"').toString();
  }
}
