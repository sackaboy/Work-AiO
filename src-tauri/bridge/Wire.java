
/**
 * What the programs have in common. It is added at the end of each, so it imports nothing.
 *
 * <p>Each line of input is a request: an id, a session, a command and its arguments, separated by
 * tabs, all but the id in Base64. Each line of output is an answer in JSON.
 */
final class Wire {
  /** Longer text is cut: a page of such cells would not fit on a screen anyway. */
  static final int CELL_LENGTH = 10_000;

  /** Together the cells of an answer hold about this much text; after that each is cut short. */
  static final int ANSWER_LENGTH = 16_000_000;

  static final int SHORT_LENGTH = 100;

  static final String NOT_RUN = "Stopped before it ran.";

  /** Drivers may print to the standard output, which would mix with the answers. */
  private static final java.io.PrintStream OUT =
      new java.io.PrintStream(System.out, false, java.nio.charset.StandardCharsets.UTF_8);

  private static final java.util.Map<String, Session> SESSIONS = new java.util.concurrent.ConcurrentHashMap<>();

  /** Never to be shown. Some servers repeat what they were sent when they refuse it. */
  private static String password = "";

  private Wire() {}

  /** The requests of a tab, one after the other. They do not hold up those of another tab. */
  abstract static class Session {
    private final java.util.concurrent.ExecutorService worker =
        java.util.concurrent.Executors.newSingleThreadExecutor();

    /** Requests are numbered as they come in. Only the thread that reads them counts. */
    private long received;

    /** The one that the worker is at. */
    private volatile long current;

    /** A stop is meant for all that came in before it, also for those that still wait, and for none after it. */
    private volatile long stopped;

    /** What runs now was stopped. */
    final boolean isStopped() {
      return current <= stopped;
    }

    abstract Object perform(String command, String[] arguments) throws Exception;

    /** Stops what is running. Unlike the others, this is not called by the worker. */
    abstract void cancel() throws Exception;

    /** The last thing the worker does. */
    abstract void end();

    private void run(String id, String command, String[] arguments) {
      long number = ++received;
      worker.execute(
          () ->
              respond(
                  id,
                  () -> {
                    current = number;
                    if (isStopped()) throw new IllegalStateException(NOT_RUN);
                    return perform(command, arguments);
                  }));
    }

    private void stop() {
      stopped = received;
    }

    private void close() {
      stop();
      new Thread(
              () -> {
                try {
                  cancel();
                } catch (Exception error) {
                  // It ends by itself then.
                }
              })
          .start();
      worker.execute(this::end);
      worker.shutdown();
    }
  }

  static void serve(java.util.function.Consumer<String[]> setUp, java.util.function.Supplier<Session> open)
      throws java.io.IOException {
    System.setOut(System.err);
    java.io.BufferedReader input =
        new java.io.BufferedReader(
            new java.io.InputStreamReader(System.in, java.nio.charset.StandardCharsets.UTF_8));
    for (String line = input.readLine(); line != null; line = input.readLine()) {
      String[] parts = line.split("\t", -1);
      String id = parts[0];
      String[] fields = java.util.Arrays.stream(parts).skip(1).map(Wire::decode).toArray(String[]::new);
      receive(id, fields[0], fields[1], java.util.Arrays.copyOfRange(fields, 2, fields.length), setUp, open);
    }
    // Work-AiO has quit. Nothing here needs saving, and a query must not hold this up.
    Runtime.getRuntime().halt(0);
  }

  private static void receive(
      String id,
      String name,
      String command,
      String[] arguments,
      java.util.function.Consumer<String[]> setUp,
      java.util.function.Supplier<Session> open) {
    switch (command) {
      case "setup" ->
          respond(
              id,
              () -> {
                for (int index = 3; index + 1 < arguments.length; index += 2) {
                  if (arguments[index].equals("password")) password = arguments[index + 1];
                }
                setUp.accept(arguments);
                return null;
              });
      // Some drivers open another connection to cancel, which takes a while.
      case "cancel" -> {
        Session session = SESSIONS.get(name);
        if (session != null) session.stop();
        new Thread(
                () ->
                    respond(
                        id,
                        () -> {
                          // By now it may be at one that came in after this.
                          if (session != null && session.isStopped()) session.cancel();
                          return null;
                        }))
            .start();
      }
      case "close" -> {
        Session session = SESSIONS.remove(name);
        if (session != null) session.close();
        respond(id, () -> null);
      }
      default -> SESSIONS.computeIfAbsent(name, key -> open.get()).run(id, command, arguments);
    }
  }

  private static String decode(String field) {
    return new String(java.util.Base64.getDecoder().decode(field), java.nio.charset.StandardCharsets.UTF_8);
  }

  private static void respond(String id, java.util.concurrent.Callable<Object> work) {
    try {
      send("{\"id\":" + id + ",\"value\":" + json(work.call()) + "}");
    } catch (Throwable error) {
      String reason = describe(error);
      if (!password.isEmpty()) reason = reason.replace(password, "***");
      send("{\"id\":" + id + ",\"error\":" + json(reason) + "}");
    }
  }

  private static synchronized void send(String line) {
    OUT.print(line + "\n");
    OUT.flush();
  }

  /** What went wrong and, when a driver hides it below, why. */
  static String describe(Throwable error) {
    Throwable cause = error;
    while (cause.getCause() != null && cause.getCause() != cause) cause = cause.getCause();
    String message = error.getMessage() == null ? error.toString() : error.getMessage().strip();
    String reason = cause.getMessage() == null ? cause.toString() : cause.getMessage().strip();
    if (cause == error || message.contains(reason)) return message;
    return message.lines().findFirst().orElse("") + ": " + reason;
  }

  private static String json(Object value) {
    if (value == null || value instanceof Number || value instanceof Boolean) return String.valueOf(value);
    StringBuilder text = new StringBuilder();
    if (value instanceof java.util.Map<?, ?> map) {
      for (java.util.Map.Entry<?, ?> entry : map.entrySet()) {
        text.append(text.isEmpty() ? "" : ",").append(json(entry.getKey())).append(':').append(json(entry.getValue()));
      }
      return "{" + text + "}";
    }
    if (value instanceof java.util.List<?> list) {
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

  /** The rows of an answer from a server that knows no tables. Its columns may turn up on the way. */
  static final class Table {
    private final long started = System.nanoTime();
    private final java.util.Map<String, String> columns = new java.util.LinkedHashMap<>();
    private final java.util.List<java.util.Map<String, String>> rows = new java.util.ArrayList<>();
    private final java.util.List<Object> cut = new java.util.ArrayList<>();
    private int length;
    boolean more;

    /** Something to know about all of them. */
    String note;

    Table(String... names) {
      for (String name : names) columns.put(name, "");
    }

    int size() {
      return rows.size();
    }

    int width() {
      return columns.size();
    }

    boolean has(String column) {
      return columns.containsKey(column);
    }

    void addRow() {
      rows.add(new java.util.HashMap<>());
    }

    /** Puts a value into the last row; null is NULL. `isPart` tells that the value goes on. */
    void put(String column, String type, String value, boolean isPart) {
      if (columns.getOrDefault(column, "").isEmpty()) columns.put(column, type);
      int most = length < ANSWER_LENGTH ? CELL_LENGTH : SHORT_LENGTH;
      boolean isLong = value != null && value.length() > most;
      String shown = isLong ? value.substring(0, most) : value;
      if (shown != null) length += shown.length();
      if (isPart || isLong) {
        cut.add(java.util.List.of(rows.size() - 1, new java.util.ArrayList<>(columns.keySet()).indexOf(column), ""));
      }
      rows.get(rows.size() - 1).put(column, shown);
    }

    java.util.Map<String, Object> answer() {
      java.util.List<Object> heading = new java.util.ArrayList<>();
      columns.forEach((name, type) -> heading.add(java.util.Map.of("name", name, "type", type)));
      java.util.List<Object> lines = new java.util.ArrayList<>();
      for (java.util.Map<String, String> row : rows) {
        java.util.List<Object> line = new java.util.ArrayList<>();
        // What a row does not have at all stays empty, unlike NULL.
        for (String column : columns.keySet()) line.add(row.getOrDefault(column, ""));
        lines.add(line);
      }
      java.util.Map<String, Object> answer = new java.util.LinkedHashMap<>();
      answer.put("columns", heading);
      answer.put("rows", lines);
      answer.put("cut", cut);
      answer.put("more", more);
      answer.put("ms", (System.nanoTime() - started) / 1_000_000);
      if (note != null) answer.put("note", note);
      return answer;
    }
  }
}
