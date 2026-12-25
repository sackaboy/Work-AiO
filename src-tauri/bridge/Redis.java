import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import redis.clients.jedis.Connection;
import redis.clients.jedis.DefaultJedisClientConfig;
import redis.clients.jedis.HostAndPort;
import redis.clients.jedis.JedisClientConfig;
import redis.clients.jedis.SslOptions;
import redis.clients.jedis.commands.ProtocolCommand;
import redis.clients.jedis.exceptions.JedisConnectionException;
import redis.clients.jedis.exceptions.JedisDataException;

/**
 * Talks to a Redis server for Work-AiO, with the driver on the class path.
 *
 * <p>Keys and arguments may be any bytes, so they come and go as escaped text; see `escape`.
 */
public class Redis {
  /** How many keys the server looks at in one go. It can do something else after that. */
  private static final String SCAN_KEYS = "1000";

  /** The same within a key, where each may be large. */
  private static final String SCAN_ITEMS = "100";

  /** After this a page is shown as far as it got, when few keys match. */
  private static final int SCAN_MS = 5_000;

  private static final int IDLE_MS = 30_000;
  private static final int CONNECT_MS = 10_000;
  private static final int ANSWER_MS = 300_000;

  /** How much of a string is shown in the list of keys, in bytes. */
  private static final int PREVIEW = 200;

  /** Four bytes are the most that a letter takes. */
  private static final int VALUE_BYTES = Wire.CELL_LENGTH * 4;

  /** Commands that answer with lines about the server rather than with a value. */
  private static final Set<String> REPORTS = Set.of("INFO", "CLIENT", "CLUSTER", "LATENCY", "MEMORY");

  private static final Map<String, String> SETTINGS = new HashMap<>();
  private static HostAndPort server;
  private static String database = "0";

  public static void main(String[] arguments) throws IOException {
    Wire.serve(Redis::setUp, Session::new);
  }

  private static void setUp(String[] arguments) {
    String[] parts = arguments[0].split("/", 2);
    server = HostAndPort.from(parts[0]);
    if (!parts[1].isEmpty()) database = parts[1];
    for (int index = 3; index < arguments.length; index += 2) SETTINGS.put(arguments[index], arguments[index + 1]);
  }

  /** Where a page starts: what to ask the server for, and how many of its answer were shown before. */
  private record Position(String cursor, int skip) {}

  /**
   * Connects once. The driver would connect again by itself when something is sent after the connection was closed,
   * but without the password and the chosen database, so that a command would run on another one.
   */
  private static class SingleConnection extends Connection {
    /** Without a value here: it is set while the constructor above this one still runs. */
    private boolean wasOpened;

    SingleConnection(JedisClientConfig settings) {
      super(Redis.server, settings);
    }

    @Override
    public void connect() {
      if (wasOpened && !isConnected()) throw new JedisConnectionException("The connection was closed.");
      super.connect();
      wasOpened = true;
    }
  }

  private static class Session extends Wire.Session {
    private volatile Connection connection;
    /** A part of the request itself was sent, and not only what it takes to connect. */
    private boolean sent;
    private String chosen;
    private long used;
    /** What is listed page by page, and where the pages of it start that are known so far. */
    private String listed = "";

    private final List<Position> starts = new ArrayList<>();

    @Override
    Object perform(String command, String[] arguments) {
      sent = false;
      try {
        return switch (command) {
          case "product" -> product();
          case "schemas" -> Map.of("names", databases(), "current", database);
          case "tables" -> List.of(Map.of("name", "", "view", false));
          case "names" -> Map.of();
          case "rows" -> {
            use(arguments[0]);
            int limit = Integer.parseInt(arguments[4]);
            yield rows(arguments[1], arguments[2], Integer.parseInt(arguments[3]), limit).answer();
          }
          case "run" -> {
            use(arguments[0]);
            yield run(Integer.parseInt(arguments[1]), Arrays.copyOfRange(arguments, 2, arguments.length));
          }
          default -> throw new IllegalArgumentException("unknown command " + command);
        };
      } catch (JedisDataException | IllegalStateException error) {
        // The server or this program refused something, after all answers were read.
        throw error;
      } catch (RuntimeException | Error error) {
        // Anything else, such as too little memory, can leave a part of an answer for the next command to read.
        discard();
        if (isStopped() && error instanceof JedisConnectionException) {
          throw new IllegalStateException(
              sent ? "Stopped. What the server had begun, it may still finish." : Wire.NOT_RUN);
        }
        throw error;
      } finally {
        used = System.currentTimeMillis();
      }
    }

    /** Connects when needed, and changes to a database. Whatever happens, the request itself is not sent by that. */
    private void use(String wanted) {
      try {
        connect(wanted);
      } finally {
        sent = false;
      }
    }

    private void connect(String wanted) {
      if (connection != null && !connection.isConnected()) discard();
      boolean idle = System.currentTimeMillis() - used > IDLE_MS;
      if (connection != null && idle) {
        try {
          ping();
        } catch (JedisConnectionException error) {
          discard();
          if (isStopped()) throw error;
        }
      }
      if (connection == null) {
        String user = SETTINGS.getOrDefault("user", "");
        String password = SETTINGS.getOrDefault("password", "");
        connection =
            new SingleConnection(
                DefaultJedisClientConfig.builder()
                    // Without HELLO, which servers before 6 do not know.
                    .serverDefaultProtocol()
                    .connectionTimeoutMillis(CONNECT_MS)
                    .socketTimeoutMillis(ANSWER_MS)
                    .clientName("Work-AiO")
                    .sslOptions(SETTINGS.getOrDefault("ssl", "false").equals("true") ? SslOptions.defaults() : null)
                    .user(user.isEmpty() ? null : user)
                    .password(password.isEmpty() ? null : password)
                    .build());
        chosen = "0";
      }
      if (!wanted.equals(chosen)) {
        call("SELECT", wanted);
        chosen = wanted;
      }
    }

    /** Fails when the server is gone or wants a password. A user may not be allowed to ask, which is an answer too. */
    private void ping() {
      try {
        call("PING");
      } catch (JedisDataException error) {
        if (!String.valueOf(error.getMessage()).startsWith("NOPERM")) throw error;
      }
    }

    private void discard() {
      Connection old = connection;
      connection = null;
      if (old == null) return;
      try {
        old.forceDisconnect();
      } catch (IOException | RuntimeException error) {
        // It is not used any more either way.
      }
    }

    @Override
    void cancel() throws IOException {
      Connection running = connection;
      if (running != null) running.forceDisconnect();
    }

    @Override
    void end() {
      discard();
    }

    private void send(byte[]... words) {
      // Such as while it was still connecting.
      if (isStopped()) throw new JedisConnectionException("Stopped.");
      sent = true;
      ProtocolCommand name = () -> words[0];
      connection.sendCommand(name, Arrays.copyOfRange(words, 1, words.length));
    }

    private void send(String... words) {
      send(Arrays.stream(words).map(Redis::bytes).toArray(byte[][]::new));
    }

    /** Bytes, a number, a list of these, or nothing. */
    private Object receive() {
      try {
        return connection.getOne();
      } catch (JedisDataException error) {
        String[] words = String.valueOf(error.getMessage()).split(" ");
        if (!words[0].equals("MOVED") || words.length < 3) throw error;
        throw new JedisDataException(
            "this key is on another node of the cluster: add a connection to " + words[2] + " to see it");
      }
    }

    private Object call(byte[]... words) {
      send(words);
      return receive();
    }

    private Object call(String... words) {
      send(words);
      return receive();
    }

    /** For what is nice to know, but may not be allowed or may be gone by now. */
    private Object receiveOrNull() {
      try {
        return connection.getOne();
      } catch (JedisDataException error) {
        return null;
      }
    }

    private String product() {
      use(database);
      ping();
      send("INFO", "server");
      String about = receiveOrNull() instanceof byte[] bytes ? show(bytes) : "";
      for (String[] name : new String[][] {{"valkey_version:", "Valkey "}, {"redis_version:", "Redis "}}) {
        for (String line : about.split("\r?\n")) {
          if (line.startsWith(name[0])) return name[1] + line.substring(name[0].length());
        }
      }
      return "Redis";
    }

    /** Those that hold something, and the one of the connection. */
    private List<Object> databases() {
      use(database);
      ping();
      Set<Integer> numbers = new TreeSet<>(List.of(0, Integer.parseInt(database)));
      send("INFO", "keyspace");
      if (receiveOrNull() instanceof byte[] bytes) {
        for (String line : show(bytes).split("\r?\n")) {
          if (line.matches("db\\d+:.*")) numbers.add(Integer.parseInt(line.substring(2, line.indexOf(':'))));
        }
      }
      return new ArrayList<>(numbers.stream().map(String::valueOf).toList());
    }

    /** A page of all keys, or of what is in one of them. */
    private Wire.Table rows(String key, String filter, int page, int limit) {
      String wanted = String.join("\n", chosen, key, filter);
      if (page == 0 || !wanted.equals(listed)) {
        listed = wanted;
        starts.clear();
        starts.add(null);
      }
      // The first pages again, when the server or the tab has forgotten where this one starts.
      while (starts.size() <= page) {
        int before = starts.size();
        rowsAt(before - 1, key, filter, limit);
        if (starts.size() == before) return new Wire.Table("key");
      }
      while (starts.size() > page + 1) starts.remove(starts.size() - 1);
      return rowsAt(page, key, filter, limit);
    }

    private Wire.Table rowsAt(int page, String key, String filter, int limit) {
      Position start = starts.get(page);
      return key.isEmpty() ? keys(start, filter, limit) : items(unescape(key), start, page, filter, limit);
    }

    /** Notes where the next page starts. */
    private void goOn(Wire.Table table, String cursor, int skip) {
      table.more = true;
      starts.add(new Position(cursor, skip));
    }

    private Wire.Table keys(Position start, String filter, int limit) {
      Wire.Table table = new Wire.Table("key", "type", "expires in", "size", "value");
      List<byte[]> keys = scan(table, start, limit, 1, filter, SCAN_KEYS, bytes("SCAN"));
      for (byte[] key : keys) {
        send(bytes("TYPE"), key);
        send(bytes("PTTL"), key);
      }
      List<String> types = new ArrayList<>();
      List<Object> times = new ArrayList<>();
      for (int index = 0; index < keys.size(); index++) {
        types.add(receiveOrNull() instanceof byte[] type ? show(type) : "");
        times.add(receiveOrNull());
      }
      for (int index = 0; index < keys.size(); index++) {
        String count = countOf(types.get(index));
        if (count != null) send(bytes(count), keys.get(index));
        if (types.get(index).equals("string")) {
          send(bytes("GETRANGE"), keys.get(index), bytes("0"), bytes(String.valueOf(PREVIEW - 1)));
        }
      }
      for (int index = 0; index < keys.size(); index++) {
        String type = types.get(index);
        Object size = countOf(type) == null ? null : receiveOrNull();
        Object value = type.equals("string") ? receiveOrNull() : null;
        // Gone since the server listed it.
        if (type.equals("none")) continue;
        table.addRow();
        table.put("key", "key", escape(keys.get(index)), false);
        table.put("type", "type", type, false);
        table.put("expires in", "time", times.get(index) instanceof Long time ? lasts(time) : "", false);
        String unit = type.equals("string") ? " B" : size instanceof Long number && number == 1 ? " item" : " items";
        table.put("size", "size", size == null ? "" : size + unit, false);
        if (value instanceof byte[] bytes) {
          boolean isPart = size instanceof Long all && all > bytes.length;
          table.put("value", "text", show(isPart ? wholeLetters(bytes) : bytes), isPart);
        }
      }
      return table;
    }

    private static String countOf(String type) {
      return switch (type) {
        case "string" -> "STRLEN";
        case "hash" -> "HLEN";
        case "list" -> "LLEN";
        case "set" -> "SCARD";
        case "zset" -> "ZCARD";
        case "stream" -> "XLEN";
        default -> null;
      };
    }

    /** What is in a key, by its type. */
    private Wire.Table items(byte[] key, Position start, int page, String filter, int limit) {
      send(bytes("TYPE"), key);
      send(bytes("PTTL"), key);
      Object[] answers = {receiveOrNull(), receiveOrNull()};
      String type = answers[0] instanceof byte[] bytes ? show(bytes) : "";
      if (type.equals("none")) throw new IllegalStateException("there is no such key any more");
      if (!filter.isBlank() && !Set.of("hash", "set", "zset").contains(type)) {
        throw new IllegalStateException("a " + type + " cannot be searched");
      }
      int first = page * limit;
      Wire.Table table =
          switch (type) {
            case "string" -> {
              Object size = call(bytes("STRLEN"), key);
              byte[] value = (byte[]) call(bytes("GETRANGE"), key, bytes("0"), bytes(String.valueOf(VALUE_BYTES - 1)));
              boolean isPart = size instanceof Long all && all > value.length;
              Wire.Table one = new Wire.Table("value");
              one.addRow();
              one.put("value", "string", show(isPart ? wholeLetters(value) : value), isPart);
              yield one;
            }
            case "list" -> {
              Wire.Table all = new Wire.Table("index", "value");
              List<?> values = (List<?>) call(bytes("LRANGE"), key, number(first), number(first + limit));
              for (int index = 0; index < Math.min(limit, values.size()); index++) {
                all.addRow();
                all.put("index", "number", String.valueOf(first + index), false);
                putValue(all, "value", values.get(index));
              }
              if (values.size() > limit) goOn(all, "", 0);
              yield all;
            }
            case "hash" -> pairs(new Wire.Table("field", "value"), start, limit, filter, "HSCAN", key);
            case "set" -> {
              Wire.Table all = new Wire.Table("member");
              for (byte[] member : scan(all, start, limit, 1, filter, SCAN_ITEMS, bytes("SSCAN"), key)) {
                all.addRow();
                putValue(all, "member", member);
              }
              yield all;
            }
            case "zset" -> {
              Wire.Table all = new Wire.Table("member", "score");
              if (!filter.isBlank()) yield pairs(all, start, limit, filter, "ZSCAN", key);
              List<?> values =
                  (List<?>) call(bytes("ZRANGE"), key, number(first), number(first + limit), bytes("WITHSCORES"));
              for (int index = 0; index < Math.min(limit * 2, values.size()); index += 2) {
                all.addRow();
                putValue(all, "member", values.get(index));
                putValue(all, "score", values.get(index + 1));
              }
              if (values.size() > limit * 2) goOn(all, "", 0);
              yield all;
            }
            case "stream" -> {
              // The newest first.
              Wire.Table all = new Wire.Table("id", "fields");
              String from = start == null ? "+" : start.cursor();
              int skip = start == null ? 0 : 1;
              List<?> entries =
                  (List<?>)
                      call(bytes("XREVRANGE"), key, bytes(from), bytes("-"), bytes("COUNT"), number(limit + skip + 1));
              String last = "";
              for (Object entry : entries.subList(Math.min(skip, entries.size()), Math.min(limit + skip, entries.size()))) {
                List<?> parts = (List<?>) entry;
                last = show((byte[]) parts.get(0));
                all.addRow();
                all.put("id", "id", last, false);
                all.put("fields", "list", nested(parts.get(1)), false);
              }
              if (entries.size() > limit + skip) goOn(all, last, 0);
              yield all;
            }
            case "ReJSON-RL" -> {
              Wire.Table one = new Wire.Table("value");
              one.addRow();
              putValue(one, "value", call(bytes("JSON.GET"), key));
              yield one;
            }
            default -> throw new IllegalStateException("a key of the type " + type + " cannot be shown");
          };
      String time = answers[1] instanceof Long left ? lasts(left) : "";
      table.note = type + (time.isEmpty() ? "" : time.equals("never") ? " · never expires" : " · expires in " + time);
      return table;
    }

    private Wire.Table pairs(Wire.Table table, Position start, int limit, String filter, String command, byte[] key) {
      List<byte[]> found = scan(table, start, limit, 2, filter, SCAN_ITEMS, bytes(command), key);
      List<String> names = command.equals("HSCAN") ? List.of("field", "value") : List.of("member", "score");
      for (int index = 0; index < found.size(); index += 2) {
        table.addRow();
        putValue(table, names.get(0), found.get(index));
        putValue(table, names.get(1), found.get(index + 1));
      }
      return table;
    }

    /**
     * Goes on with a scan until a page is full. The server may tell something twice, and may answer with nothing
     * although there is more. Items have `width` parts, of which the first tells them apart.
     */
    private List<byte[]> scan(
        Wire.Table table, Position start, int limit, int width, String filter, String count, byte[]... command) {
      List<byte[]> found = new ArrayList<>();
      Set<ByteBuffer> known = new LinkedHashSet<>();
      String cursor = start == null ? "0" : start.cursor();
      int skip = start == null ? 0 : start.skip();
      long end = System.currentTimeMillis() + SCAN_MS;
      while (true) {
        List<byte[]> words = new ArrayList<>(List.of(command));
        words.add(bytes(cursor));
        if (!filter.isBlank()) words.addAll(List.of(bytes("MATCH"), unescape(filter.strip())));
        words.addAll(List.of(bytes("COUNT"), bytes(count)));
        List<?> answer = (List<?>) call(words.toArray(byte[][]::new));
        List<?> items = (List<?>) answer.get(1);
        for (int index = skip; index < items.size(); index += width) {
          if (known.size() == limit) {
            goOn(table, cursor, index);
            return found;
          }
          if (!known.add(ByteBuffer.wrap((byte[]) items.get(index)))) continue;
          for (int part = 0; part < width; part++) found.add((byte[]) items.get(index + part));
        }
        cursor = show((byte[]) answer.get(0));
        skip = 0;
        if (cursor.equals("0")) return found;
        if (known.size() == limit || System.currentTimeMillis() > end) {
          goOn(table, cursor, 0);
          return found;
        }
      }
    }

    private Map<String, Object> run(int limit, String[] words) {
      String name = words[0].toUpperCase();
      Set<String> options = new LinkedHashSet<>();
      for (String word : words) options.add(word.toUpperCase());
      String[] pair =
          name.equals("HGETALL") || (name.equals("CONFIG") && options.contains("GET"))
              ? new String[] {"field", "value"}
              : name.startsWith("Z") && options.contains("WITHSCORES") ? new String[] {"member", "score"} : null;
      Wire.Table table = pair == null ? new Wire.Table("result") : new Wire.Table(pair);
      // Such as BLPOP, which waits for as long as it is told to.
      connection.setTimeoutInfinite();
      Object answer;
      try {
        answer = call(Arrays.stream(words).map(Redis::unescape).toArray(byte[][]::new));
      } catch (JedisConnectionException error) {
        if (isStopped()) throw error;
        discard();
        throw new IllegalStateException(
            Wire.describe(error) + "\nIt is not known whether the server has run the command.");
      } finally {
        if (connection != null && connection.isConnected()) connection.rollbackTimeout();
      }
      List<?> values = answer instanceof List<?> list ? list : Arrays.asList(answer);
      if (answer instanceof byte[] text && REPORTS.contains(name)) values = show(text).strip().lines().toList();
      int width = pair == null || values.size() % 2 != 0 ? 1 : 2;
      for (int index = 0; index < values.size(); index += width) {
        if (table.size() == limit) {
          table.more = true;
          break;
        }
        table.addRow();
        for (int part = 0; part < width; part++) {
          putValue(table, pair == null ? "result" : pair[part], values.get(index + part));
        }
      }
      Map<String, Object> result = table.answer();
      result.put("pending", false);
      return result;
    }
  }

  private static void putValue(Wire.Table table, String column, Object value) {
    String type = value instanceof Long ? "number" : value instanceof List<?> ? "list" : "text";
    table.put(column, type, value instanceof byte[] bytes ? show(bytes) : value == null ? null : nested(value), false);
  }

  /** A list within a list on one line, such as `["a", 1]`. */
  private static String nested(Object value) {
    if (value instanceof List<?> list) return "[" + String.join(", ", list.stream().map(Redis::nested).toList()) + "]";
    if (value instanceof byte[] bytes) return '"' + escape(bytes).replace("\"", "\\\"") + '"';
    return value instanceof String text ? text : String.valueOf(value);
  }

  /** How long a key lasts, from its milliseconds. */
  private static String lasts(long left) {
    if (left == -1) return "never";
    if (left < 0) return "";
    long seconds = left / 1000;
    long[] parts = {seconds / 86_400, seconds / 3600 % 24, seconds / 60 % 60, seconds % 60};
    String[] units = {"d", "h", "m", "s"};
    for (int index = 0; index < 3; index++) {
      if (parts[index] > 0) return parts[index] + units[index] + " " + parts[index + 1] + units[index + 1];
    }
    return seconds + "s";
  }

  private static byte[] bytes(String text) {
    return text.getBytes(StandardCharsets.UTF_8);
  }

  private static byte[] number(int value) {
    return bytes(String.valueOf(value));
  }

  /** Text as it is, and anything else escaped. */
  private static String show(byte[] bytes) {
    try {
      String text = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString();
      if (text.chars().noneMatch(letter -> (letter < ' ' && "\t\n\r".indexOf(letter) < 0) || letter == 0x7f)) return text;
    } catch (CharacterCodingException error) {
      // Not text.
    }
    return escape(bytes);
  }

  /** Without the letter at the end of which a part is missing. */
  private static byte[] wholeLetters(byte[] bytes) {
    int start = bytes.length - 1;
    while (start > 0 && bytes.length - start < 4 && (bytes[start] & 0xc0) == 0x80) start--;
    if (start < 0) return bytes;
    int lead = bytes[start] & 0xff;
    int wanted = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
    return bytes.length - start < wanted ? Arrays.copyOf(bytes, start) : bytes;
  }

  /** Bytes as text that tells them all apart: `\` is doubled, and what is no letter is `\x00`. */
  private static String escape(byte[] bytes) {
    StringBuilder text = new StringBuilder();
    for (int index = 0; index < bytes.length; ) {
      int length = Math.max(1, letterAt(bytes, index));
      String letter = new String(bytes, index, length, StandardCharsets.UTF_8);
      if (letterAt(bytes, index) == 0 || letter.charAt(0) < ' ' || letter.charAt(0) == 0x7f) {
        text.append(
            switch (bytes[index]) {
              case '\n' -> "\\n";
              case '\r' -> "\\r";
              case '\t' -> "\\t";
              default -> String.format("\\x%02x", bytes[index]);
            });
      } else {
        text.append(letter.equals("\\") ? "\\\\" : letter);
      }
      index += length;
    }
    return text.toString();
  }

  /** How many bytes the letter takes that starts here, or 0 when none does. */
  private static int letterAt(byte[] bytes, int index) {
    int lead = bytes[index] & 0xff;
    int length = lead < 0x80 ? 1 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 0;
    if (length == 0 || index + length > bytes.length) return 0;
    try {
      StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes, index, length));
      return length;
    } catch (CharacterCodingException error) {
      return 0;
    }
  }

  private static byte[] unescape(String text) {
    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    for (int index = 0; index < text.length(); ) {
      int letter = text.codePointAt(index);
      index += Character.charCount(letter);
      if (letter != '\\' || index == text.length()) {
        bytes.writeBytes(bytes(Character.toString(letter)));
        continue;
      }
      char next = text.charAt(index++);
      String hex = text.substring(index, Math.min(index + 2, text.length()));
      switch (next) {
        case 'n' -> bytes.write('\n');
        case 'r' -> bytes.write('\r');
        case 't' -> bytes.write('\t');
        case '\\' -> bytes.write('\\');
        case 'x' -> {
          if (hex.matches("[0-9a-fA-F]{2}")) {
            bytes.write(Integer.parseInt(hex, 16));
            index += 2;
          } else {
            bytes.writeBytes(bytes("\\x"));
          }
        }
        // Such as `\*` in a pattern, which has a meaning for the server.
        default -> bytes.writeBytes(bytes("\\" + next));
      }
    }
    return bytes.toByteArray();
  }
}
