import { invoke } from "@tauri-apps/api/core";

import type { Target } from "../api";

export type Engine = "mysql" | "mariadb" | "postgresql" | "oracle" | "sqlserver" | "redis" | "mongodb";

/** What kind of statements an engine understands. Only the ones of SQL have transactions, and rows to edit. */
export type Family = "sql" | "redis" | "mongodb";

/** A kind of database and its driver. */
export interface Driver {
  engine: Engine;
  name: string;
  /** The usual one. */
  port: number;
  /** What goes around a name, before and after it. */
  quotes: [string, string];
  /** Can show the statement that creates a table. */
  has_ddl: boolean;
  /** Data can be changed, not only read. */
  can_write: boolean;
  family: Family;
  version: string;
  vendor: string;
  /** Where it is downloaded from. */
  url: string;
  size: number;
  installed: boolean;
}

/** One environment of a database. */
export interface DbConnection {
  id: number;
  /** Goes up with every change of the connection or its group. */
  revision: number;
  environment: string;
  host: string;
  port: number;
  username: string;
  database: string;
  parameters: string;
  read_only: boolean;
  has_password: boolean;
}

/** A database, with a connection for each environment. */
export interface DbGroup {
  id: number;
  name: string;
  engine: Engine;
  description: string;
  /** Shown in all projects. */
  shared: boolean;
  connections: DbConnection[];
}

export interface GroupInput extends Omit<DbGroup, "id" | "connections"> {
  /** Null for a new one. */
  id: number | null;
}

export interface ConnectionInput extends Omit<DbConnection, "id" | "revision" | "has_password"> {
  /** Null for a new one. */
  id: number | null;
  group_id: number;
  /** Null keeps the one that is stored. */
  password: string | null;
}

export interface Schemas {
  names: string[];
  current: string | null;
}

export interface DbTable {
  name: string;
  view: boolean;
}

export interface TableDetails {
  columns: Array<{ name: string; type: string; nullable: boolean; key: boolean; remarks: string | null }>;
  indexes: Array<{ name: string; unique: boolean; columns: string[] }>;
  /** Changes can be undone. Some tables of MySQL cannot do that. */
  transactional: boolean;
}

/**
 * What the server tells about one side of a table, such as its columns. The first value of a row is the name of the
 * item, the second one stands next to it, and the others are its properties. `table` has one row of properties.
 */
export interface DetailPart {
  name: string;
  labels: string[];
  rows: Array<Array<string | null>>;
  /** Why it could not be read. */
  error: string | null;
}

export interface Rows {
  columns: Array<{ name: string; type: string }>;
  rows: Array<Array<string | null>>;
  /** Cells that show only a part of the value, with a fingerprint of the whole. */
  cut: Array<[row: number, column: number, fingerprint: string]>;
  /** The server has more rows than these. */
  more: boolean;
  ms: number;
  /** Something to know about them, or what a rollback could not undo. */
  note?: string;
}

/** The answer to a statement of a console. */
export interface Answer extends Rows {
  /** Rows that the statement changed. */
  updated?: number;
  /** Where tables are looked for now, after a statement such as `USE`. */
  schema?: string | null;
  /** Changes wait for Commit. */
  pending: boolean;
}

export type QueryResult =
  | Answer
  /** Nothing ran yet: the user should agree first. */
  | { confirm: string }
  | { error: string; pending: boolean };

/** A column and its value, where null is NULL. */
export type NamedValue = [column: string, value: string | null];

/** `key` finds the row. `old` is what the page showed; when it is different by now, nothing is written. */
export type Change =
  | { type: "update"; label: string; key: NamedValue[]; old: NamedValue[]; set: NamedValue[] }
  | { type: "insert"; label: string; set: NamedValue[] }
  /** `cut` holds the fingerprints of values that were only shown in part. */
  | { type: "delete"; label: string; key: NamedValue[]; old: NamedValue[]; cut: NamedValue[] };

export interface TableChanges {
  schema: string;
  table: string;
  changes: Change[];
}

export interface TablePage {
  schema: string;
  table: string;
  /** What follows WHERE; may be empty. */
  filter: string;
  /** What follows ORDER BY; may be empty. */
  order: string;
  /** Columns that give the order when `order` is empty. */
  key: string[];
  /** Counts from 0. */
  page: number;
}

/** The connection as a tab was opened with it. When it was changed since, the backend refuses. */
export type DbRef = Pick<DbConnection, "id" | "revision">;

/** What the DB panel and its tabs ask of the backend. `id` is a connection. Only a console and `submitDbChanges` can change a database, and only when the connection is not read-only. */
export interface DatabaseApi {
  listDrivers(): Promise<Driver[]>;
  /** Downloads the driver from its maker. */
  installDriver(engine: Engine): Promise<void>;
  removeDriver(engine: Engine): Promise<void>;

  /** The groups of the project and the ones shown in all projects. */
  listDatabases(target: Target): Promise<DbGroup[]>;
  /** Resolves to the id. */
  saveDbGroup(target: Target, input: GroupInput): Promise<number>;
  removeDbGroup(id: number): Promise<void>;
  reorderDbGroups(order: number[]): Promise<void>;
  /** Resolves to the id. */
  saveDbConnection(input: ConnectionInput): Promise<number>;
  removeDbConnection(id: number): Promise<void>;
  /** Gets the connections of one group. */
  reorderDbConnections(order: number[]): Promise<void>;
  /** Resolves to the name and version of the server. */
  testDbConnection(input: ConnectionInput): Promise<string>;
  disconnectDb(id: number): Promise<void>;

  listDbSchemas(id: number): Promise<Schemas>;
  listDbTables(id: number, schema: string): Promise<DbTable[]>;
  readDbTable(id: number, schema: string, table: string): Promise<TableDetails>;
  /** All tables of a schema with the names of their columns. */
  listDbNames(id: number, schema: string): Promise<Record<string, string[]>>;
  /** `session` belongs to a tab, so that tabs do not wait for each other. */
  readDbRows(connection: DbRef, session: string, page: TablePage): Promise<Rows>;
  /** The statement that reads the page, or else the DDL of its table. */
  previewDbRead(connection: DbRef, page: TablePage, ddl: boolean): Promise<string>;
  readDbDdl(connection: DbRef, schema: string, table: string): Promise<string>;
  readDbDetails(connection: DbRef, schema: string, table: string): Promise<DetailPart[]>;
  /**
   * Runs one statement in a console. `schema` may be empty. `pending` tells that changes wait for Commit,
   * and `confirmed` that the user agreed to a warning.
   */
  runDbQuery(
    connection: DbRef,
    session: string,
    query: { schema: string; sql: string; pending: boolean; confirmed: boolean },
  ): Promise<QueryResult>;
  /** The statements that would make the changes. */
  previewDbChanges(connection: DbRef, changes: TableChanges): Promise<string>;
  /** Makes all changes, or none. */
  submitDbChanges(connection: DbRef, session: string, changes: TableChanges): Promise<void>;
  /** Stops what runs in the session. `close` also ends the session. */
  stopDbQuery(id: number, session: string, close: boolean): Promise<void>;
  /** Asks the user where to save it; resolves to false when they cancel. */
  saveCsv(name: string, text: string): Promise<boolean>;
}

export const tauriDatabaseApi: DatabaseApi = {
  listDrivers: () => invoke("list_drivers"),
  installDriver: (engine) => invoke("install_driver", { engine }),
  removeDriver: (engine) => invoke("remove_driver", { engine }),

  listDatabases: ({ spaceId, project }) => invoke("list_databases", { spaceId, project }),
  saveDbGroup: ({ spaceId, project }, input) => invoke("save_database_group", { spaceId, project, input }),
  removeDbGroup: (id) => invoke("remove_database_group", { id }),
  reorderDbGroups: (order) => invoke("reorder_database_groups", { order }),
  saveDbConnection: (input) => invoke("save_database_connection", { input }),
  removeDbConnection: (id) => invoke("remove_database_connection", { id }),
  reorderDbConnections: (order) => invoke("reorder_database_connections", { order }),
  testDbConnection: (input) => invoke("test_database_connection", { input }),
  disconnectDb: (id) => invoke("disconnect_database", { id }),

  listDbSchemas: (id) => invoke("list_database_schemas", { id }),
  listDbTables: (id, schema) => invoke("list_database_tables", { id, schema }),
  readDbTable: (id, schema, table) => invoke("read_database_table", { id, schema, table }),
  listDbNames: (id, schema) => invoke("list_database_names", { id, schema }),
  readDbRows: ({ id, revision }, session, page) => invoke("read_database_rows", { id, revision, session, page }),
  previewDbRead: ({ id, revision }, page, ddl) => invoke("preview_database_read", { id, revision, page, ddl }),
  readDbDdl: ({ id, revision }, schema, table) => invoke("read_database_ddl", { id, revision, schema, table }),
  readDbDetails: ({ id, revision }, schema, table) => invoke("read_database_details", { id, revision, schema, table }),
  runDbQuery: ({ id, revision }, session, query) => invoke("run_database_query", { id, revision, session, ...query }),
  previewDbChanges: ({ id, revision }, changes) => invoke("preview_database_changes", { id, revision, changes }),
  submitDbChanges: ({ id, revision }, session, changes) =>
    invoke("submit_database_changes", { id, revision, session, changes }),
  stopDbQuery: (id, session, close) => invoke("stop_database_query", { id, session, close }),
  saveCsv: (name, text) => invoke("save_csv", { name, text }),
};

/** A connection as the tabs need it. */
export interface DbSource {
  connection: DbConnection;
  group: DbGroup;
  driver: Driver;
}

export const canWrite = ({ connection, driver }: Pick<DbSource, "connection" | "driver">): boolean =>
  driver.can_write && !connection.read_only;

/** Rows are edited one by one and submitted. Elsewhere data is changed in consoles only. */
export const canEditRows = (source: Pick<DbSource, "connection" | "driver">): boolean =>
  canWrite(source) && source.driver.family === "sql";

/** Redis only has numbers for its databases. */
export const schemaLabel = (family: Family, name: string): string => (family === "redis" ? `db${name}` : name);

/** In Redis the keys are the tables, and the one without a name lists them. */
export const tableLabel = (name: string): string => name || "All keys";

let lastSession = 0;

/** A name for the connection of a tab, never used twice. */
export const newSession = (): string => `tab-${Date.now()}-${(lastSession += 1)}`;
