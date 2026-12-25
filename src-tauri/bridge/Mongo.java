import com.mongodb.ClientSessionOptions;
import com.mongodb.ConnectionString;
import com.mongodb.MongoClientSettings;
import com.mongodb.MongoCommandException;
import com.mongodb.MongoException;
import com.mongodb.MongoSecurityException;
import com.mongodb.MongoTimeoutException;
import com.mongodb.client.AggregateIterable;
import com.mongodb.client.ClientSession;
import com.mongodb.client.DistinctIterable;
import com.mongodb.client.FindIterable;
import com.mongodb.client.MongoClient;
import com.mongodb.client.MongoClients;
import com.mongodb.client.MongoCollection;
import com.mongodb.client.MongoCursor;
import com.mongodb.client.MongoDatabase;
import java.io.IOException;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.bson.BsonArray;
import org.bson.BsonDocument;
import org.bson.BsonInt32;
import org.bson.BsonNull;
import org.bson.BsonString;
import org.bson.BsonValue;
import org.bson.json.JsonMode;
import org.bson.json.JsonWriterSettings;

/**
 * Talks to a MongoDB server for Work-AiO, with the driver on the class path.
 *
 * <p>Statements look like those of mongosh, such as `db.orders.find({status: "NEW"}).limit(5)`, but
 * nothing runs JavaScript: only the methods below are known, and their arguments are values. That is
 * what makes sure that a connection that is read-only only reads.
 */
public class Mongo {
  private static final int CONNECT_SECONDS = 10;

  /** Consoles have none: the user looks on and can stop them. */
  private static final int PAGE_SECONDS = 300;

  /** Documents can each have other fields. */
  private static final int MOST_FIELDS = 200;

  private static final int BATCH = 100;

  private static final Set<String> READS =
      Set.of("find", "findOne", "aggregate", "countDocuments", "estimatedDocumentCount", "distinct", "getIndexes",
          "stats", "getCollectionNames", "version");

  private static final Set<String> WRITES =
      Set.of("insertOne", "insertMany", "updateOne", "updateMany", "replaceOne", "deleteOne", "deleteMany",
          "createIndex", "dropIndex", "drop", "createCollection", "dropDatabase");

  /** Commands that change nothing, in small letters. */
  private static final Set<String> READING_COMMANDS =
      Set.of("buildinfo", "collstats", "connectionstatus", "count", "currentop", "datasize", "dbstats", "distinct",
          "explain", "find", "getparameter", "hello", "hostinfo", "listcollections", "listdatabases", "listindexes",
          "ping", "replsetgetstatus", "serverstatus", "top");

  private static final JsonWriterSettings SHELL = shell();
  private static final Map<String, String> SETTINGS = new LinkedHashMap<>();
  private static String address;
  private static String database;
  private static MongoClient client;

  public static void main(String[] arguments) throws IOException {
    Wire.serve(Mongo::setUp, Session::new);
  }

  private static void setUp(String[] arguments) {
    String[] parts = arguments[0].split("/", 2);
    address = parts[0];
    database = parts[1];
    for (int index = 3; index < arguments.length; index += 2) SETTINGS.put(arguments[index], arguments[index + 1]);
  }

  /** The form that can be pasted into a statement again. */
  @SuppressWarnings("deprecation")
  private static JsonWriterSettings shell() {
    return JsonWriterSettings.builder().outputMode(JsonMode.SHELL).build();
  }

  /** All tabs share it: it keeps a connection for each that is at work. */
  private static synchronized MongoClient client() {
    if (client != null) return client;
    Map<String, String> settings = new LinkedHashMap<>(SETTINGS);
    String user = settings.remove("user");
    String password = settings.remove("password");
    String login = "";
    if (user != null && !user.isEmpty()) {
      login = encode(user) + (password == null || password.isEmpty() ? "" : ":" + encode(password)) + "@";
    }
    String options =
        settings.entrySet().stream()
            .map(setting -> encode(setting.getKey()) + "=" + encode(setting.getValue()))
            .collect(Collectors.joining("&"));
    ConnectionString where = new ConnectionString("mongodb://" + login + address + "/" + database + "?" + options);
    client =
        MongoClients.create(
            MongoClientSettings.builder()
                .applicationName("Work-AiO")
                .applyToClusterSettings(each -> each.serverSelectionTimeout(CONNECT_SECONDS, TimeUnit.SECONDS))
                .applyToSocketSettings(each -> each.connectTimeout(CONNECT_SECONDS, TimeUnit.SECONDS))
                .applyConnectionString(where)
                .build());
    return client;
  }

  private static String encode(String text) {
    return URLEncoder.encode(text, StandardCharsets.UTF_8).replace("+", "%20");
  }

  private static class Session extends Wire.Session {
    private Thread running;
    /** What runs belongs to it on the server, which can then be told to end that. */
    private ClientSession session;

    private ClientSession begin() {
      ClientSession begun =
          client().startSession(ClientSessionOptions.builder().causallyConsistent(false).build());
      synchronized (this) {
        session = begun;
        // While it was still connecting. From here on the server can be told.
        if (isStopped()) throw new IllegalStateException(Wire.NOT_RUN);
        return session;
      }
    }

    @Override
    Object perform(String command, String[] arguments) {
      synchronized (this) {
        running = Thread.currentThread();
      }
      try {
        return switch (command) {
          case "product" -> "MongoDB " + version(client().getDatabase(database.isEmpty() ? "admin" : database));
          case "schemas" -> schemas();
          case "tables" -> tables(client().getDatabase(arguments[0]));
          case "table" -> table(client().getDatabase(arguments[0]), arguments[1]);
          case "names" -> names(client().getDatabase(arguments[0]));
          case "details" -> details(client().getDatabase(arguments[0]), arguments[1]);
          // A page of a tab, which never changes anything.
          case "query" -> run(begin(), arguments[0], arguments[1], Integer.parseInt(arguments[2]), false, true, PAGE_SECONDS);
          case "run" ->
              run(
                  begin(),
                  arguments[0],
                  arguments[1],
                  Integer.parseInt(arguments[2]),
                  arguments[3].equals("true"),
                  arguments[4].equals("true"),
                  0);
          default -> throw new IllegalArgumentException("unknown command " + command);
        };
      } catch (MongoException error) {
        throw new IllegalStateException(reasonOf(error));
      } finally {
        synchronized (this) {
          running = null;
          if (session != null) session.close();
          session = null;
          // A stop that came too late must not end what comes next.
          Thread.interrupted();
        }
      }
    }

    private synchronized String reasonOf(MongoException error) {
      if (isStopped()) return "Stopped. What was changed before that stays.";
      if (error instanceof MongoSecurityException) {
        return "The server refused the user or the password. The parameter authSource names the database of the user,"
            + " such as authSource=admin.";
      }
      // Not the whole answer, which the driver adds.
      if (error instanceof MongoCommandException refusal) return refusal.getErrorMessage();
      if (error instanceof MongoTimeoutException) {
        // The driver tells all it knows of every server.
        Matcher reason = Pattern.compile("caused by \\{([^{}]+)}").matcher(String.valueOf(error.getMessage()));
        return "No server answered at " + address + (reason.find() ? ": " + reason.group(1) : ". " + error.getMessage());
      }
      return Wire.describe(error);
    }

    @Override
    void cancel() {
      BsonDocument id;
      synchronized (this) {
        if (running == null) return;
        // While it still looks for a server; the server itself does not notice this.
        running.interrupt();
        if (session == null) return;
        id = session.getServerSession().getIdentifier();
      }
      BsonDocument command = new BsonDocument("killSessions", new BsonArray(List.of(id)));
      client().getDatabase("admin").runCommand(command);
    }

    @Override
    void end() {}
  }

  private static String version(MongoDatabase place) {
    return place.runCommand(new BsonDocument("buildInfo", new BsonInt32(1))).getString("version");
  }

  private static Object schemas() {
    List<String> names = new ArrayList<>();
    try {
      client().listDatabaseNames().into(names);
    } catch (MongoException error) {
      // Without the right to list them, the one of the connection still works.
      if (database.isEmpty()) throw error;
    }
    if (!database.isEmpty() && !names.contains(database)) names.add(database);
    names.sort(null);
    Set<String> own = Set.of("admin", "config", "local");
    String first = names.stream().filter(name -> !own.contains(name)).findFirst().orElse(null);
    Map<String, Object> answer = new HashMap<>();
    answer.put("names", names);
    answer.put("current", database.isEmpty() ? first : database);
    return answer;
  }

  /** Collections and views by name, and whether each is a view. */
  private static Map<String, Boolean> collections(MongoDatabase place) {
    Map<String, Boolean> found = new TreeMap<>();
    try {
      for (BsonDocument item : place.listCollections(BsonDocument.class)) {
        found.put(item.getString("name").getValue(), item.getString("type", new BsonString("")).getValue().equals("view"));
      }
    } catch (MongoException error) {
      // The user may only list what they can read.
      for (String name : place.listCollectionNames().authorizedCollections(true)) found.put(name, false);
    }
    found.keySet().removeIf(name -> name.startsWith("system."));
    return found;
  }

  private static Object tables(MongoDatabase place) {
    List<Object> tables = new ArrayList<>();
    collections(place).forEach((name, isView) -> tables.add(Map.of("name", name, "view", isView)));
    return tables;
  }

  private static Object names(MongoDatabase place) {
    Map<String, Object> names = new LinkedHashMap<>();
    for (String name : collections(place).keySet()) names.put(name, List.of());
    return names;
  }

  private static List<BsonDocument> indexes(MongoDatabase place, String collection) {
    try {
      return place.getCollection(collection).listIndexes(BsonDocument.class).into(new ArrayList<>());
    } catch (MongoException error) {
      // Views have none.
      if (error.getCode() == 166) return List.of();
      throw error;
    }
  }

  private static List<Object> keysOf(BsonDocument index) {
    List<Object> keys = new ArrayList<>();
    index.getDocument("key").forEach((name, order) -> {
      boolean up = order.isNumber() && order.asNumber().doubleValue() > 0;
      boolean down = order.isNumber() && order.asNumber().doubleValue() < 0;
      keys.add(up ? name : name + (down ? " desc" : " " + show(order)));
    });
    return keys;
  }

  private static Object table(MongoDatabase place, String collection) {
    List<Object> found = new ArrayList<>();
    for (BsonDocument index : indexes(place, collection)) {
      String name = index.getString("name").getValue();
      boolean unique = name.equals("_id_") || index.getBoolean("unique", org.bson.BsonBoolean.FALSE).getValue();
      found.add(Map.of("name", name, "unique", unique, "columns", keysOf(index)));
    }
    return Map.of("columns", List.of(), "indexes", found, "transactional", false);
  }

  /** The same as `Part` in details.rs. */
  private static Map<String, Object> part(String name, List<String> labels, List<Object> rows) {
    Map<String, Object> part = new HashMap<>();
    part.put("name", name);
    part.put("labels", labels);
    part.put("rows", rows);
    part.put("error", null);
    return part;
  }

  private static Object details(MongoDatabase place, String collection) {
    BsonDocument about = null;
    for (BsonDocument item :
        place.listCollections(BsonDocument.class).filter(new BsonDocument("name", new BsonString(collection)))) {
      about = item;
    }
    if (about == null) throw new IllegalStateException("there is no collection " + collection + " any more");
    Map<String, String> properties = new LinkedHashMap<>();
    properties.put("Name", collection);
    properties.put("Database", place.getName());
    properties.put("Kind", about.getString("type", new BsonString("collection")).getValue());
    BsonDocument sizes = new BsonDocument();
    if (!"view".equals(properties.get("Kind"))) {
      sizes = place.runCommand(new BsonDocument("collStats", new BsonString(collection)), BsonDocument.class);
      properties.put("Documents", show(sizes.get("count")));
      properties.put("Size of documents", size(sizes.get("size")));
      properties.put("Average document", size(sizes.get("avgObjSize")));
      properties.put("Size on disk", size(sizes.get("storageSize")));
      properties.put("Size of indexes", size(sizes.get("totalIndexSize")));
    }
    for (Map.Entry<String, BsonValue> option : about.getDocument("options", new BsonDocument()).entrySet()) {
      properties.put(option.getKey(), show(option.getValue()));
    }
    List<Object> rows = new ArrayList<>();
    BsonDocument indexSizes = sizes.getDocument("indexSizes", new BsonDocument());
    for (BsonDocument index : indexes(place, collection)) {
      String name = index.getString("name").getValue();
      String keys = String.join(", ", keysOf(index).stream().map(String::valueOf).toList());
      boolean unique = name.equals("_id_") || index.getBoolean("unique", org.bson.BsonBoolean.FALSE).getValue();
      List<Object> row = new ArrayList<>();
      row.add(name);
      row.add("(" + keys + ")" + (unique ? " unique" : ""));
      row.add(keys);
      row.add(unique ? "yes" : "no");
      row.add(index.getBoolean("sparse", org.bson.BsonBoolean.FALSE).getValue() ? "yes" : "no");
      row.add(index.containsKey("expireAfterSeconds") ? show(index.get("expireAfterSeconds")) + " s" : null);
      row.add(show(index.get("partialFilterExpression")));
      row.add(size(indexSizes.get(name)));
      row.add(show(index));
      rows.add(row);
    }
    return List.of(
        part("table", new ArrayList<>(properties.keySet()), List.of(new ArrayList<>(properties.values()))),
        part(
            "indexes",
            List.of("Name", "About", "Fields", "Unique", "Sparse", "Expires after", "Only for", "Size", "Definition"),
            rows));
  }

  private static String size(BsonValue bytes) {
    if (bytes == null || !bytes.isNumber()) return null;
    double value = bytes.asNumber().doubleValue();
    return value < 10_000 ? Math.round(value) + " B" : String.format(java.util.Locale.ROOT, "%.2f MB", value / 1_048_576);
  }

  /** A method with its arguments. */
  private record Call(String name, BsonArray arguments) {
    BsonDocument document(int index) {
      if (index >= arguments.size()) return new BsonDocument();
      if (!arguments.get(index).isDocument()) throw wrong("wants {…} as argument " + (index + 1));
      return arguments.get(index).asDocument();
    }

    BsonValue required(int index) {
      if (index >= arguments.size()) throw wrong("needs " + (index + 1) + (index == 0 ? " argument" : " arguments"));
      return arguments.get(index);
    }

    String text(int index) {
      if (!required(index).isString()) throw wrong("wants a text as argument " + (index + 1));
      return arguments.get(index).asString().getValue();
    }

    int number() {
      if (!required(0).isNumber()) throw wrong("wants a number");
      return required(0).asNumber().intValue();
    }

    /** So that nothing is left out in silence. */
    void most(int count) {
      if (arguments.size() > count) throw wrong("takes at most " + count + (count == 1 ? " argument" : " arguments"));
    }

    IllegalArgumentException wrong(String reason) {
      return new IllegalArgumentException(name + " " + reason);
    }
  }

  /** `db.collection.method(…).method(…)`; the collection is null when the method is one of the database. */
  private record Statement(String database, String collection, List<Call> calls) {}

  private static Object run(
      ClientSession session, String place, String text, int limit, boolean confirmed, boolean isReadOnly, int seconds) {
    Statement statement = new Parser(text).read();
    Call first = statement.calls().get(0);
    String name = first.name();
    boolean isCommand = name.equals("runCommand") || name.equals("adminCommand");
    boolean ofDatabase =
        isCommand
            || Set.of("getCollectionNames", "version", "createCollection", "dropDatabase").contains(name)
            || (name.equals("stats") && statement.collection() == null);
    if ((!isCommand && !READS.contains(name) && !WRITES.contains(name)) || ofDatabase != (statement.collection() == null)) {
      throw new IllegalArgumentException(
          "Work-AiO does not know db." + (statement.collection() == null ? "" : "collection.") + name + "(). It knows "
              + "db.collection.find, findOne, aggregate, countDocuments, estimatedDocumentCount, distinct, getIndexes, "
              + "stats, insertOne, insertMany, updateOne, updateMany, replaceOne, deleteOne, deleteMany, createIndex, "
              + "dropIndex and drop, and db.runCommand, adminCommand, getCollectionNames, stats, version, "
              + "createCollection and dropDatabase.");
    }
    boolean writes = WRITES.contains(name);
    if (isCommand) {
      BsonDocument command = first.document(0);
      if (command.isEmpty()) throw first.wrong("needs a command");
      writes = !READING_COMMANDS.contains(command.getFirstKey().toLowerCase());
    } else if (name.equals("aggregate")) {
      writes = stages(first).stream().anyMatch(stage -> stage.containsKey("$out") || stage.containsKey("$merge"));
    }
    if (writes && isReadOnly) {
      String what = isCommand ? first.document(0).getFirstKey() : name.equals("aggregate") ? "$out or $merge" : name;
      throw new IllegalStateException("this connection is read-only: " + what + " is not allowed");
    }
    if (statement.database() != null) place = statement.database();
    if (place.isEmpty()) throw new IllegalStateException("choose a database above");
    String warning = writes ? warning(place, statement, first) : null;
    if (warning != null && !confirmed) return Map.of("confirm", warning);

    MongoDatabase chosen = client().getDatabase(name.equals("adminCommand") ? "admin" : place);
    List<Call> rest = statement.calls().subList(1, statement.calls().size());
    boolean isCursor = Set.of("find", "aggregate").contains(name);
    for (Call call : rest) {
      if (!isCursor || !(CURSOR.contains(call.name()) && (name.equals("find") || END.contains(call.name())))) {
        throw new IllegalArgumentException("Work-AiO does not know ." + call.name() + "() after " + name + "()");
      }
    }
    Map<String, Object> answer =
        writes && !name.equals("aggregate") && !isCommand
            ? write(session, chosen, statement.collection(), first)
            : read(session, chosen, statement.collection(), first, rest, limit, seconds).answer();
    answer.put("pending", false);
    return answer;
  }

  /** What may follow `find`, and of these what changes nothing. */
  private static final Set<String> CURSOR =
      Set.of("sort", "limit", "skip", "projection", "hint", "collation", "maxTimeMS", "toArray", "pretty");

  private static final Set<String> END = Set.of("toArray", "pretty");

  private static List<BsonDocument> stages(Call call) {
    if (call.arguments().isEmpty()) return List.of();
    if (!call.arguments().get(0).isArray()) throw call.wrong("wants its stages as [{…}, …]");
    List<BsonDocument> stages = new ArrayList<>();
    for (BsonValue stage : call.arguments().get(0).asArray()) {
      if (!stage.isDocument()) throw call.wrong("wants its stages as [{…}, …]");
      stages.add(stage.asDocument());
    }
    return stages;
  }

  /** Why the user should think twice. */
  private static String warning(String place, Statement statement, Call call) {
    String collection = statement.collection();
    return switch (call.name()) {
      case "deleteMany" ->
          call.document(0).isEmpty() ? "There is no filter, so this deletes every document of " + collection + "." : null;
      case "updateMany" ->
          call.document(0).isEmpty() ? "There is no filter, so this changes every document of " + collection + "." : null;
      case "drop" -> "This deletes the collection " + collection + " with everything in it.";
      case "dropDatabase" -> "This deletes the database " + place + " with everything in it.";
      case "dropIndex" -> "Queries on " + collection + " that use this index become slow.";
      case "aggregate" -> "This writes its result to a collection. $out replaces all that is in there.";
      case "runCommand", "adminCommand" -> "Work-AiO does not know what this command changes.";
      default -> null;
    };
  }

  private static Wire.Table read(
      ClientSession session, MongoDatabase place, String collection, Call call, List<Call> rest, int limit, int seconds) {
    MongoCollection<BsonDocument> from =
        collection == null ? null : place.getCollection(collection, BsonDocument.class);
    switch (call.name()) {
      case "find", "findOne" -> {
        call.most(2);
        int most = call.name().equals("findOne") ? 1 : 0;
        FindIterable<BsonDocument> found = from.find(session, call.document(0)).projection(call.document(1)).batchSize(BATCH);
        for (Call each : rest) {
          each.most(END.contains(each.name()) ? 0 : 1);
          switch (each.name()) {
            case "sort" -> found.sort(each.document(0));
            // A negative one means the same, but for a single batch.
            case "limit" -> most = Math.abs(each.number());
            case "skip" -> found.skip(each.number());
            case "projection" -> found.projection(each.document(0));
            case "hint" -> {
              if (each.required(0).isString()) found.hintString(each.text(0));
              else found.hint(each.document(0));
            }
            case "collation" -> found.collation(collation(each.document(0)));
            case "maxTimeMS" -> found.maxTime(each.number(), TimeUnit.MILLISECONDS);
            default -> {}
          }
        }
        if (seconds > 0) found.maxTime(seconds, TimeUnit.SECONDS);
        // One more tells whether there are others.
        found.limit(most == 0 ? limit + 1 : Math.min(most, limit + 1));
        return documents(found.iterator(), limit);
      }
      case "aggregate" -> {
        call.most(2);
        AggregateIterable<BsonDocument> found = from.aggregate(session, stages(call)).batchSize(BATCH);
        for (Map.Entry<String, BsonValue> option : call.document(1).entrySet()) {
          switch (option.getKey()) {
            case "allowDiskUse" -> found.allowDiskUse(option.getValue().asBoolean().getValue());
            case "maxTimeMS" -> found.maxTime(option.getValue().asNumber().longValue(), TimeUnit.MILLISECONDS);
            case "collation" -> found.collation(collation(option.getValue().asDocument()));
            default -> throw call.wrong("does not know the option " + option.getKey());
          }
        }
        List<BsonDocument> stages = stages(call);
        BsonDocument last = stages.isEmpty() ? new BsonDocument() : stages.get(stages.size() - 1);
        if (last.containsKey("$out") || last.containsKey("$merge")) {
          // Not the iterator, which would read the whole collection back.
          found.toCollection();
          Wire.Table none = new Wire.Table();
          none.note = "Written";
          return none;
        }
        return documents(found.iterator(), limit);
      }
      case "countDocuments" -> {
        call.most(1);
        return single("count", from.countDocuments(session, call.document(0)));
      }
      case "estimatedDocumentCount" -> {
        call.most(0);
        return single("count", from.estimatedDocumentCount());
      }
      case "distinct" -> {
        call.most(2);
        DistinctIterable<BsonValue> found = from.distinct(session, call.text(0), call.document(1), BsonValue.class);
        Wire.Table table = new Wire.Table(call.text(0));
        try (MongoCursor<BsonValue> values = found.iterator()) {
          while (values.hasNext()) {
            BsonValue value = values.next();
            if (table.size() == limit) {
              table.more = true;
              break;
            }
            table.addRow();
            put(table, call.text(0), value);
          }
        }
        return table;
      }
      case "getIndexes" -> {
        call.most(0);
        return documents(from.listIndexes(session, BsonDocument.class).iterator(), limit);
      }
      case "getCollectionNames" -> {
        Wire.Table table = new Wire.Table("name");
        for (String name : collections(place).keySet()) {
          table.addRow();
          table.put("name", "string", name, false);
        }
        return table;
      }
      case "version" -> {
        return single("version", version(place));
      }
      case "stats" -> {
        BsonDocument command =
            collection == null
                ? new BsonDocument("dbStats", new BsonInt32(1))
                : new BsonDocument("collStats", new BsonString(collection));
        return properties(place.runCommand(session, command, BsonDocument.class));
      }
      default -> {
        call.most(1);
        BsonDocument answer = place.runCommand(session, call.document(0), BsonDocument.class);
        fail(answer);
        return properties(answer);
      }
    }
  }

  private static com.mongodb.client.model.Collation collation(BsonDocument wanted) {
    if (!wanted.keySet().stream().allMatch(Set.of("locale", "strength", "numericOrdering")::contains)) {
      throw new IllegalArgumentException("collation only knows locale, strength and numericOrdering");
    }
    var made = com.mongodb.client.model.Collation.builder().locale(wanted.getString("locale").getValue());
    if (wanted.containsKey("strength")) {
      made.collationStrength(
          com.mongodb.client.model.CollationStrength.fromInt(wanted.getNumber("strength").intValue()));
    }
    if (wanted.containsKey("numericOrdering")) made.numericOrdering(wanted.getBoolean("numericOrdering").getValue());
    return made.build();
  }

  private static Wire.Table single(String name, Object value) {
    Wire.Table table = new Wire.Table(name);
    table.addRow();
    table.put(name, value instanceof Number ? "number" : "string", String.valueOf(value), false);
    return table;
  }

  /** A document as a list of its fields. */
  private static Wire.Table properties(BsonDocument document) {
    Wire.Table table = new Wire.Table("name", "value");
    document.forEach((name, value) -> {
      table.addRow();
      table.put("name", "string", name, false);
      put(table, "value", value);
    });
    return table;
  }

  private static Wire.Table documents(MongoCursor<BsonDocument> found, int limit) {
    Wire.Table table = new Wire.Table();
    boolean tooWide = false;
    try (found) {
      while (found.hasNext()) {
        BsonDocument document = found.next();
        if (table.size() == limit) {
          table.more = true;
          break;
        }
        table.addRow();
        for (Map.Entry<String, BsonValue> field : document.entrySet()) {
          if (table.has(field.getKey()) || table.width() < MOST_FIELDS) put(table, field.getKey(), field.getValue());
          else tooWide = true;
        }
      }
    }
    if (tooWide) table.note = "only the first " + MOST_FIELDS + " fields: choose others with a projection";
    return table;
  }

  private static void put(Wire.Table table, String column, BsonValue value) {
    String type = value.isNull() ? "" : value.getBsonType().name().toLowerCase().replace('_', ' ');
    table.put(column, type, show(value), false);
  }

  /** Text and numbers as they are, and anything else as it is written in a statement. */
  private static String show(BsonValue value) {
    if (value == null || value.isNull()) return null;
    return switch (value.getBsonType()) {
      case STRING -> value.asString().getValue();
      case INT32 -> String.valueOf(value.asInt32().getValue());
      case INT64 -> String.valueOf(value.asInt64().getValue());
      case DOUBLE -> String.valueOf(value.asDouble().getValue());
      case DECIMAL128 -> value.asDecimal128().getValue().toString();
      case BOOLEAN -> String.valueOf(value.asBoolean().getValue());
      case DATE_TIME -> Instant.ofEpochMilli(value.asDateTime().getValue()).toString();
      case DOCUMENT -> value.asDocument().toJson(SHELL);
      default -> {
        String all = new BsonDocument("v", value).toJson(SHELL);
        yield all.substring(all.indexOf(':') + 1, all.length() - 1).strip();
      }
    };
  }

  private static Map<String, Object> write(ClientSession session, MongoDatabase place, String collection, Call call) {
    BsonString name = new BsonString(collection == null ? "" : collection);
    switch (call.name()) {
      case "insertOne", "insertMany" -> {
        call.most(1);
        BsonValue what = call.required(0);
        boolean isMany = call.name().equals("insertMany");
        if (isMany != what.isArray()) throw call.wrong(isMany ? "wants [{…}, …]" : "wants {…}");
        if (!isMany) call.document(0);
        BsonArray documents = isMany ? what.asArray() : new BsonArray(List.of(what));
        if (documents.isEmpty()) throw call.wrong("has nothing to insert");
        return written(session, place, new BsonDocument("insert", name).append("documents", documents), "n");
      }
      case "updateOne", "updateMany", "replaceOne" -> {
        call.most(3);
        call.required(1);
        BsonValue change = call.required(1);
        boolean replaces = change.isDocument() && (change.asDocument().isEmpty() || !change.asDocument().getFirstKey().startsWith("$"));
        if (replaces != call.name().equals("replaceOne")) {
          // The server would take a document without `$set` as the whole new one.
          throw call.wrong(replaces ? "wants changes such as {$set: {…}}" : "wants a whole document, without $set");
        }
        BsonDocument update =
            new BsonDocument("q", call.document(0))
                .append("u", change)
                .append("multi", org.bson.BsonBoolean.valueOf(call.name().equals("updateMany")));
        options(call, 2, update, Set.of("upsert", "arrayFilters", "collation", "hint"));
        return written(
            session, place, new BsonDocument("update", name).append("updates", new BsonArray(List.of(update))), "nModified");
      }
      case "deleteOne", "deleteMany" -> {
        call.most(2);
        // Not `{}` by itself: a filter that was forgotten would cost everything.
        call.required(0);
        BsonDocument removal =
            new BsonDocument("q", call.document(0))
                .append("limit", new BsonInt32(call.name().equals("deleteOne") ? 1 : 0));
        options(call, 1, removal, Set.of("collation", "hint"));
        return written(
            session, place, new BsonDocument("delete", name).append("deletes", new BsonArray(List.of(removal))), "n");
      }
      case "createIndex" -> {
        call.most(2);
        call.required(0);
        BsonDocument keys = call.document(0);
        String usual = keys.entrySet().stream().map(key -> key.getKey() + "_" + show(key.getValue())).collect(Collectors.joining("_"));
        BsonDocument index = new BsonDocument("key", keys).append("name", new BsonString(usual));
        index.putAll(call.document(1));
        fail(place.runCommand(session, 
            new BsonDocument("createIndexes", name).append("indexes", new BsonArray(List.of(index))), BsonDocument.class));
      }
      case "dropIndex" -> {
        call.most(1);
        BsonValue which = call.required(0);
        // The server takes `*` for all of them.
        if (which.isString() && which.asString().getValue().equals("*")) throw call.wrong("wants the name of one index");
        fail(place.runCommand(session, new BsonDocument("dropIndexes", name).append("index", which), BsonDocument.class));
      }
      case "drop" -> {
        call.most(0);
        place.getCollection(collection).drop(session);
      }
      case "dropDatabase" -> {
        call.most(0);
        place.drop(session);
      }
      default -> {
        call.most(2);
        BsonDocument command = new BsonDocument("create", new BsonString(call.text(0)));
        command.putAll(call.document(1));
        fail(place.runCommand(session, command, BsonDocument.class));
      }
    }
    return new HashMap<>();
  }

  private static void options(Call call, int index, BsonDocument into, Set<String> known) {
    for (Map.Entry<String, BsonValue> option : call.document(index).entrySet()) {
      if (!known.contains(option.getKey())) throw call.wrong("does not know the option " + option.getKey());
      into.append(option.getKey(), option.getValue());
    }
  }

  /** Runs a command that changes documents. `count` is where it tells how many. */
  private static Map<String, Object> written(
      ClientSession session, MongoDatabase place, BsonDocument command, String count) {
    long started = System.nanoTime();
    BsonDocument answer = place.runCommand(session, command, BsonDocument.class);
    int changed = answer.getNumber(count, new BsonInt32(0)).intValue();
    int added = answer.getArray("upserted", new BsonArray()).size();
    if (answer.containsKey("writeErrors")) {
      BsonDocument first = answer.getArray("writeErrors").get(0).asDocument();
      String before = changed == 0 ? "Nothing was written." : changed + " written before that, which stay.";
      throw new IllegalStateException(first.getString("errmsg").getValue() + "\n" + before);
    }
    fail(answer);
    Map<String, Object> result = new Wire.Table().answer();
    result.put("updated", changed + added);
    result.put("ms", (System.nanoTime() - started) / 1_000_000);
    int found = answer.getNumber("n", new BsonInt32(0)).intValue();
    if (added > 0) result.put("note", "added, as none was found");
    else if (count.equals("nModified") && found != changed) result.put("note", found + " found");
    return result;
  }

  private static void fail(BsonDocument answer) {
    if (answer.containsKey("writeErrors")) {
      BsonDocument first = answer.getArray("writeErrors").get(0).asDocument();
      throw new IllegalStateException(first.getString("errmsg").getValue());
    }
    if (answer.containsKey("writeConcernError")) {
      BsonDocument error = answer.getDocument("writeConcernError");
      throw new IllegalStateException(
          "It was written, but not yet to as many servers as wanted: "
              + error.getString("errmsg", new BsonString("")).getValue());
    }
  }

  /** Takes a statement apart. The arguments are left to the driver, which reads values and nothing else. */
  private static class Parser {
    private static final String END_MARK = "carson: end of arguments";
    private final String text;
    private int at;

    Parser(String text) {
      this.text = text;
    }

    Statement read() {
      skip();
      if (!word().equals("db")) throw wrong("a statement starts with db, such as db.orders.find({})");
      List<String> path = new ArrayList<>();
      List<Call> calls = new ArrayList<>();
      String database = null;
      String collection = null;
      skip();
      while (at < text.length() && text.charAt(at) != ';') {
        if (text.charAt(at) == '[' && calls.isEmpty() && collection == null && path.isEmpty()) {
          BsonArray name = values('[', ']');
          if (name.size() != 1 || !name.get(0).isString()) throw wrong("write the collection as db[\"name\"]");
          collection = name.get(0).asString().getValue();
        } else if (text.charAt(at) == '.') {
          at++;
          skip();
          path.add(word());
        } else if (text.charAt(at) == '(' && !path.isEmpty()) {
          Call call = new Call(path.remove(path.size() - 1), values('(', ')'));
          boolean isFirst = calls.isEmpty() && collection == null && path.isEmpty();
          if (isFirst && call.name().equals("getSiblingDB")) {
            database = call.text(0);
          } else if (isFirst && call.name().equals("getCollection")) {
            collection = call.text(0);
          } else {
            if (!path.isEmpty()) {
              if (!calls.isEmpty()) throw wrong("a method needs ( after its name");
              // A name may have dots in it.
              collection = (collection == null ? "" : collection + ".") + String.join(".", path);
              path.clear();
            }
            calls.add(call);
          }
        } else {
          throw wrong("this was not expected: " + text.substring(at, Math.min(text.length(), at + 20)));
        }
        skip();
      }
      while (at < text.length() && text.charAt(at) == ';') {
        at++;
        skip();
      }
      if (at < text.length()) throw wrong("run one statement at a time");
      if (calls.isEmpty() || !path.isEmpty()) throw wrong("a statement ends with a method, such as db.orders.find({})");
      return new Statement(database, collection, calls);
    }

    private IllegalArgumentException wrong(String reason) {
      return new IllegalArgumentException(reason);
    }

    private String word() {
      int start = at;
      while (at < text.length() && (Character.isLetterOrDigit(text.charAt(at)) || "_$-".indexOf(text.charAt(at)) >= 0)) at++;
      if (start == at) throw wrong("a name is missing");
      return text.substring(start, at);
    }

    /** Goes over spaces and comments. */
    private void skip() {
      while (at < text.length()) {
        int end = commentAt(at);
        if (end > at) at = end;
        else if (Character.isWhitespace(text.charAt(at))) at++;
        else return;
      }
    }

    /** Where the comment ends that starts at `index`, or `index` when none does. */
    private int commentAt(int index) {
      if (text.startsWith("//", index)) {
        int end = text.indexOf('\n', index);
        return end < 0 ? text.length() : end;
      }
      if (text.startsWith("/*", index)) {
        int end = text.indexOf("*/", index + 2);
        if (end < 0) throw wrong("a comment is not closed");
        return end + 2;
      }
      return index;
    }

    /** The values between two brackets, without the comments in them. */
    private BsonArray values(char open, char close) {
      StringBuilder inner = new StringBuilder();
      int depth = 0;
      while (at < text.length()) {
        char letter = text.charAt(at);
        int end = commentAt(at);
        if (end > at) {
          inner.append(' ');
          at = end;
          continue;
        }
        if (letter == '"' || letter == '\'' || letter == '/') {
          int start = at++;
          while (at < text.length() && text.charAt(at) != letter) at += text.charAt(at) == '\\' ? 2 : 1;
          if (at >= text.length()) throw wrong("a text or a pattern is not closed");
          at++;
          inner.append(text, start, at);
          continue;
        }
        at++;
        if ("([{".indexOf(letter) >= 0) depth++;
        else if (")]}".indexOf(letter) >= 0) depth--;
        inner.append(letter);
        if (depth == 0) {
          if (inner.charAt(0) != open || letter != close) throw wrong("the brackets do not match");
          return parse(inner.substring(1, inner.length() - 1));
        }
      }
      throw wrong("a bracket is not closed");
    }

    private BsonArray parse(String values) {
      if (values.isBlank()) return new BsonArray();
      // The driver stops reading where it takes the array to end. The mark tells that this was the real end.
      BsonArray parsed = BsonArray.parse("[" + values + "\n, '" + END_MARK + "']");
      BsonValue last = parsed.remove(parsed.size() - 1);
      if (!last.equals(new BsonString(END_MARK))) throw wrong("the arguments cannot be read");
      for (BsonValue value : parsed) {
        if (value instanceof BsonNull) throw wrong("null is no argument");
      }
      return parsed;
    }
  }
}
