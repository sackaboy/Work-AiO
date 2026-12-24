import { invoke } from "@tauri-apps/api/core";

import type { Target } from "../api";

export type Engine = "mysql" | "mariadb" | "postgresql" | "oracle" | "sqlserver";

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
  environment: string;
  host: string;
  port: number;
  username: string;
  database: string;
  parameters: string;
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

export interface ConnectionInput extends Omit<DbConnection, "id" | "has_password"> {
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
}

export interface Rows {
  columns: Array<{ name: string; type: string }>;
  rows: Array<Array<string | null>>;
  /** The server has more rows than these. */
  more: boolean;
  ms: number;
}

export interface TablePage {
  schema: string;
  table: string;
  /** What follows WHERE; may be empty. */
  filter: string;
  /** What follows ORDER BY; may be empty. */
  order: string;
  /** Counts from 0. */
  page: number;
}

/** What the DB panel and its tabs ask of the backend. `id` is a connection. Everything only reads the database. */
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
  readDbRows(id: number, session: string, page: TablePage): Promise<Rows>;
  readDbDdl(id: number, schema: string, table: string): Promise<string>;
  /** Runs one statement. `schema` may be empty. */
  runDbQuery(id: number, session: string, schema: string, sql: string): Promise<Rows>;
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
  readDbRows: (id, session, page) => invoke("read_database_rows", { id, session, page }),
  readDbDdl: (id, schema, table) => invoke("read_database_ddl", { id, schema, table }),
  runDbQuery: (id, session, schema, sql) => invoke("run_database_query", { id, session, schema, sql }),
  stopDbQuery: (id, session, close) => invoke("stop_database_query", { id, session, close }),
  saveCsv: (name, text) => invoke("save_csv", { name, text }),
};

/** A connection as the tabs need it. */
export interface DbSource {
  connection: DbConnection;
  group: DbGroup;
  driver: Driver;
}

let lastSession = 0;

/** A name for the connection of a tab, never used twice. */
export const newSession = (): string => `tab-${Date.now()}-${(lastSession += 1)}`;
