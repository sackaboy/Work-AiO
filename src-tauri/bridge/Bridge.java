import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.Driver;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Statement;
import java.sql.Types;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.ServiceLoader;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Runs the JDBC driver on the class path for Carson, and only reads.
 *
 * <p>Each line of input is a request: an id, a session, a command and its arguments, separated by
 * tabs, all but the id in Base64. Each line of output is an answer in JSON. A session is a
 * connection of its own, so a long query in one tab does not hold up another.
 */
public class Bridge {
  /** Longer text is cut: a page of such cells would not fit on a screen anyway. */
  private static final int CELL_LENGTH = 10_000;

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
        for (int index = 2; index < arguments.length; index += 2) {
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
        discard();
      }
      if (connection == null) {
        Connection opened = connect();
        try {
          // Asks the server itself to refuse changes. What a statement does nevertheless is undone in `release`.
          opened.setReadOnly(true);
          opened.setAutoCommit(false);
        } catch (SQLException error) {
          opened.close();
          throw error;
        }
        connection = opened;
      }
      return connection;
    }

    private void release() {
      used = System.currentTimeMillis();
      if (connection == null) return;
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
        case "table" -> table(meta, arguments[0], arguments[1]);
        case "names" -> names(meta, arguments[0]);
        case "query" -> query(connection, arguments[0], arguments[1], Integer.parseInt(arguments[2]));
        default -> throw new IllegalArgumentException("unknown command " + command);
      };
    }

    private Object query(Connection connection, String schema, String sql, int limit) throws SQLException {
      if (!schema.isEmpty()) {
        if (catalogs) connection.setCatalog(schema);
        else connection.setSchema(schema);
      }
      long started = System.nanoTime();
      try (Statement statement = connection.createStatement()) {
        // Oracle's {escapes} and the like are not for what a user types.
        statement.setEscapeProcessing(false);
        statement.setMaxRows(limit + 1);
        running = statement;
        Map<String, Object> answer = new LinkedHashMap<>();
        List<Object> columns = new ArrayList<>();
        List<Object> rows = new ArrayList<>();
        boolean more = false;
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
                row.add(cell(result, index, about.getColumnType(index)));
              }
              rows.add(row);
            }
          }
        }
        answer.put("columns", columns);
        answer.put("rows", rows);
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

  /** Values are shown as the driver writes them, so that dates and long numbers stay as they are. */
  private static String cell(ResultSet result, int index, int type) {
    try {
      switch (type) {
        case Types.BINARY, Types.VARBINARY, Types.LONGVARBINARY, Types.BLOB -> {
          return binary(result.getBytes(index));
        }
        case Types.BIT, Types.BOOLEAN -> {
          Object value = result.getObject(index);
          return value instanceof byte[] bytes ? binary(bytes) : value == null ? null : value.toString();
        }
        default -> {
          String value = result.getString(index);
          if (value == null || value.length() <= CELL_LENGTH) return value;
          return value.substring(0, CELL_LENGTH) + "… (" + value.length() + " characters)";
        }
      }
    } catch (SQLException | RuntimeException error) {
      return "(cannot be shown: " + describe(error) + ")";
    }
  }

  private static String binary(byte[] bytes) {
    if (bytes == null) return null;
    if (bytes.length > 32) return "(binary, " + bytes.length + " bytes)";
    StringBuilder text = new StringBuilder("0x");
    for (byte value : bytes) text.append(String.format("%02x", value));
    return text.toString();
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

  private static Object table(DatabaseMetaData meta, String schema, String table) throws SQLException {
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
        boolean unique = !result.getBoolean("NON_UNIQUE");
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
