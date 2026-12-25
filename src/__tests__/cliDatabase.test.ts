// @vitest-environment jsdom
import { EditorState } from "@codemirror/state";
import { MySQL, sql } from "@codemirror/lang-sql";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CliApi, Space } from "../cli/api";
import { createCliApp } from "../cli/app";
import type { ConnectionInput, DbConnection, DbGroup, DbRef, DetailPart, Driver, Rows, TableChanges, TableDetails, TablePage } from "../cli/database/api";
import { statementAt } from "../cli/database/consoleTab";
import { createDraft, rowKey } from "../cli/database/draft";
import { keepLineEnds, toCsv } from "../cli/database/grid";
import { h } from "../dom";
import { all, byId, click, flush, maybe, type } from "./helpers";

let root: HTMLElement;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("carson-cli.changes", "databases");
  // The editor measures its text, and the page has no layout here.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.body.innerHTML = '<div id="cli"></div>';
  root = document.querySelector<HTMLElement>("#cli")!;
});

const space: Space = {
  id: 1,
  kind: "project",
  missing: false,
  name: "one",
  path: "~/one",
  branch: "main",
  pinned: false,
  projects: [],
};
const driver = (engine: Driver["engine"], name: string, installed: boolean): Driver => ({
  engine,
  name,
  port: engine === "mysql" ? 3306 : 5432,
  quotes: engine === "mysql" ? ["`", "`"] : ['"', '"'],
  has_ddl: engine === "mysql",
  can_write: ["mysql", "redis", "mongodb"].includes(engine),
  family: engine === "redis" || engine === "mongodb" ? engine : "sql",
  version: "1.0",
  vendor: "Maker",
  url: `https://repo1.maven.org/maven2/${engine}.jar`,
  size: 2_600_000,
  installed,
});
const connection = (id: number, environment: string): DbConnection => ({
  id,
  revision: 1,
  environment,
  host: `${environment}.example.test`,
  port: 3306,
  username: "carson",
  database: "shop",
  parameters: "",
  read_only: true,
  has_password: true,
});
const group = (id: number, name: string, ...connections: DbConnection[]): DbGroup => ({
  id,
  name,
  engine: "mysql",
  description: `About ${name}`,
  shared: false,
  connections,
});
const page = (rows: Rows["rows"], more = false): Rows => ({
  columns: [
    { name: "id", type: "BIGINT" },
    { name: "note", type: "VARCHAR" },
  ],
  rows,
  cut: [],
  more,
  ms: 3,
});

async function start<Overrides extends Partial<CliApi> = object>(groups: DbGroup[], overrides?: Overrides) {
  const drivers = [
    driver("mysql", "MySQL", true),
    driver("postgresql", "PostgreSQL", false),
    driver("redis", "Redis", true),
    driver("mongodb", "MongoDB", true),
  ];
  const api = {
    listTools: async () => ["shell"],
    listSpaces: async () => [space],
    listChats: async () => ({ chats: [], problem: null }),
    listDrivers: async () => structuredClone(drivers),
    listDatabases: vi.fn(async () => structuredClone(groups)),
    listDbSchemas: vi.fn(async () => ({ names: ["shop", "stats"], current: "shop" })),
    listDbTables: vi.fn(async () => [
      { name: "orders", view: false },
      { name: "Đơn hàng", view: true },
    ]),
    readDbTable: vi.fn(async () => ({
      columns: [{ name: "id", type: "BIGINT", nullable: false, key: true, remarks: null }],
      indexes: [{ name: "by_note", unique: true, columns: ["note", "id"] }],
      transactional: true,
    })),
    listDbNames: async () => ({ orders: ["id", "note"] }),
    readDbRows: vi.fn(async (_id: DbRef, _session: string, _page: TablePage) => page([["1", null]], true)),
    readDbDdl: vi.fn(async () => "CREATE TABLE orders"),
    previewDbRead: vi.fn(async (_id: DbRef, { table, filter }: TablePage, ddl: boolean) =>
      ddl ? `SHOW CREATE TABLE ${table}` : `SELECT * FROM ${table}${filter && `\nWHERE (${filter}\n)`}`,
    ),
    readDbDetails: vi.fn(async (): Promise<DetailPart[]> => [
      { name: "table", labels: ["Name", "Comment"], rows: [["orders", "배너 관리"]], error: null },
      {
        name: "columns",
        labels: ["Name", "About", "Type", "Default", "Primary key"],
        rows: [
          ["id", "bigint", "bigint", null, "yes"],
          ["note", "text = 'x'", "text", "x", "no"],
        ],
        error: null,
      },
      { name: "triggers", labels: ["Name", "About"], rows: [], error: null },
      { name: "grants", labels: [], rows: [], error: "not allowed" },
    ]),
    runDbQuery: vi.fn(async () => ({ ...page([["7", "x"]]), pending: false })),
    stopDbQuery: vi.fn(async () => {}),
    ...overrides,
  };
  const pane = () => ({ element: h("div"), start: async () => {}, focus() {}, isBusy: async () => false, state: () => "idle" as const, dispose() {} });
  await createCliApp(root, api as unknown as CliApi, pane).ready;
  await flush();
  return { api, drivers };
}

/** The last line at the bottom of a tab. */
const said = (): string => all(root, "db-status").at(-1)!.textContent!;
/** The statements in the log without their time, each with its result. */
const logged = (): string[][] =>
  Array.from(byId(root, "db-log").children, (entry) => [
    entry.querySelector("pre")!.textContent!.replace(/^\d\d:\d\d:\d\d /, ""),
    entry.querySelector("p")!.textContent!,
  ]);
const names = (testid: string): string[] =>
  all(root, testid).map((row) => row.querySelector(".db-name")!.textContent!);
const row = (testid: string, name: string): HTMLElement =>
  all(root, testid).find((item) => item.querySelector(".db-name")!.textContent === name)!;
const rightClick = (element: HTMLElement): void =>
  void element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
const twice = (element: HTMLElement): void => {
  for (const name of ["pointerdown", "click"]) element.dispatchEvent(new MouseEvent(name, { bubbles: true, detail: 2 }));
};
const submit = async (): Promise<void> => {
  byId(root, "dialog").dispatchEvent(new Event("submit", { cancelable: true }));
  await flush();
};
const two = () => [group(1, "Orders", connection(11, "dev"), connection(12, "production")), group(2, "Users", connection(21, "dev"))];

describe("DB groups", () => {
  it("lists each group with its environments, and folds it for good", async () => {
    await start(two());
    expect(names("db-group-row")).toEqual(["Orders", "Users"]);
    expect(names("db-connection")).toEqual(["dev", "production", "dev"]);
    expect(byId(root, "databases").textContent).toContain("About Orders");

    click(row("db-group-row", "Orders"));
    expect(names("db-connection")).toEqual(["dev"]);

    document.body.innerHTML = '<div id="cli"></div>';
    root = document.querySelector<HTMLElement>("#cli")!;
    await start(two());
    expect(names("db-connection")).toEqual(["dev"]);
  });

  it("creates a group, and offers the driver that is missing", async () => {
    const saveDbGroup = vi.fn<CliApi["saveDbGroup"]>(async () => 5);
    const installDriver = vi.fn<CliApi["installDriver"]>(async () => {});
    await start([], { saveDbGroup, installDriver });
    expect(byId(root, "db-note").textContent).toContain("No databases yet");

    click(byId(root, "db-add-group"));
    expect(byId(root, "driver-status").textContent).toBe("Downloaded");
    const engine = byId<HTMLSelectElement>(root, "db-engine");
    engine.value = "postgresql";
    engine.dispatchEvent(new Event("change"));
    expect(byId(root, "driver-button").textContent).toBe("Download (2.6 MB)");
    click(byId(root, "driver-button"));
    await flush();
    expect(installDriver).toHaveBeenCalledWith("postgresql");
    expect(byId(root, "driver-status").textContent).toBe("Downloaded");
    type(byId<HTMLInputElement>(root, "db-name"), "Báo cáo");
    type(byId<HTMLInputElement>(root, "db-description"), "Số liệu");
    await submit();

    expect(saveDbGroup.mock.calls[0]).toEqual([
      { spaceId: 1, project: null },
      { id: null, name: "Báo cáo", engine: "postgresql", description: "Số liệu", shared: false },
    ]);
  });

  it("asks for an environment, and keeps the stored password unless another is typed", async () => {
    const saved: ConnectionInput[] = [];
    const saveDbConnection = vi.fn(async (input: ConnectionInput) => {
      if (!input.environment) throw "Environment is required";
      return saved.push(input);
    });
    const testDbConnection = vi
      .fn<CliApi["testDbConnection"]>()
      .mockRejectedValueOnce("Access denied")
      .mockResolvedValue("MySQL 8.4");
    await start(two(), { saveDbConnection, testDbConnection });

    click(all(root, "db-group-add")[0]);
    expect(byId<HTMLInputElement>(root, "db-port").value).toBe("3306");
    await submit();
    expect(byId(root, "dialog-error").textContent).toBe("Environment is required");
    click(byId(root, "db-test"));
    await flush();
    expect(byId(root, "db-test-status").textContent).toBe("Access denied");
    click(byId(root, "db-test"));
    await flush();
    expect(byId(root, "db-test-status").textContent).toBe("✓ Connected to MySQL 8.4");
    type(byId<HTMLInputElement>(root, "db-environment"), "staging");
    await submit();
    expect(saved[0]).toMatchObject({ id: null, group_id: 1, environment: "staging", password: "" });

    rightClick(row("db-connection", "production"));
    click(byId(root, "db-edit"));
    expect(byId<HTMLInputElement>(root, "db-password").placeholder).toBe("Unchanged");
    await submit();
    expect(saved[1]).toMatchObject({ id: 12, environment: "production", password: null, read_only: true });

    // Changes are only allowed on purpose.
    rightClick(row("db-connection", "production"));
    click(byId(root, "db-edit"));
    click(byId(root, "db-read-only"));
    await submit();
    expect(saved[2].read_only).toBe(false);
  });

  it("asks before it removes a group", async () => {
    const removeDbGroup = vi.fn<CliApi["removeDbGroup"]>(async () => {});
    await start(two(), { removeDbGroup });
    rightClick(row("db-group-row", "Orders"));
    click(byId(root, "db-remove"));
    expect(byId(root, "confirm-message").textContent).toContain("“Orders” and its 2 connections");
    expect(removeDbGroup).not.toHaveBeenCalled();
    click(byId(root, "confirm-ok"));
    await flush();
    expect(removeDbGroup).toHaveBeenCalledWith(1);
  });

  describe("order", () => {
    /** Drags the first item among its siblings below the second. */
    async function dragFirst(handle: HTMLElement): Promise<void> {
      const item = handle.closest<HTMLElement>(".db-row")!.parentElement!;
      Array.from(item.parentElement!.children).forEach((element, index) => {
        element.getBoundingClientRect = () => ({ top: index * 60, bottom: index * 60 + 60 }) as DOMRect;
      });
      const send = (target: EventTarget, name: string, clientY: number, buttons = 1) =>
        target.dispatchEvent(new MouseEvent(name, { clientY, buttons, bubbles: true }));
      send(handle, "pointerdown", 10);
      send(document, "pointermove", 60);
      send(document, "pointerup", 60, 0);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    it("of the groups and of the environments in one changes by dragging", async () => {
      const groups = two();
      const byOrder = (order: number[]) => (a: { id: number }, b: { id: number }) => order.indexOf(a.id) - order.indexOf(b.id);
      const reorderDbGroups = vi.fn(async (order: number[]) => void groups.sort(byOrder(order)));
      const reorderDbConnections = vi.fn(async (order: number[]) => void groups.find(({ id }) => id === 1)!.connections.sort(byOrder(order)));
      await start(groups, { reorderDbGroups, reorderDbConnections });

      await dragFirst(row("db-connection", "dev"));
      expect(reorderDbConnections.mock.calls).toEqual([[[12, 11]]]);
      expect(reorderDbGroups).not.toHaveBeenCalled();
      expect(names("db-connection")).toEqual(["production", "dev", "dev"]);

      await dragFirst(row("db-group-row", "Orders"));
      expect(reorderDbGroups.mock.calls).toEqual([[[2, 1]]]);
      expect(names("db-group-row")).toEqual(["Users", "Orders"]);
    });

    it("goes back and says why when it could not be saved", async () => {
      await start(two(), { reorderDbGroups: () => Promise.reject("disk full") });
      await dragFirst(row("db-group-row", "Orders"));
      expect(names("db-group-row")).toEqual(["Orders", "Users"]);
      expect(byId(root, "db-note").textContent).toBe("disk full");
    });
  });
});

describe("Drivers", () => {
  it("shows where each comes from, and downloads it when asked", async () => {
    const installDriver = vi.fn<CliApi["installDriver"]>().mockRejectedValueOnce("the download failed").mockResolvedValue();
    await start([], { installDriver });
    click(byId(root, "db-drivers"));

    const rows = all(root, "driver");
    expect(rows).toHaveLength(4);
    expect(rows[1].textContent).toContain("repo1.maven.org/maven2/postgresql.jar");
    const button = byId(rows[1], "driver-button");
    click(button);
    await flush();
    expect(byId(rows[1], "driver-status").textContent).toBe("the download failed");
    click(button);
    await flush();
    expect(button.textContent).toBe("Remove");
    expect(maybe(root, "dialog-cancel")).toBeNull();
  });
});

describe("Tree", () => {
  it("connects when an environment is opened, and reads each branch once", async () => {
    const { api } = await start(two());
    expect(api.listDbSchemas).not.toHaveBeenCalled();

    click(row("db-connection", "production"));
    await flush();
    expect(vi.mocked(api.listDbSchemas).mock.calls).toEqual([[12]]);
    // The schema of the connection opens by itself.
    expect(names("db-schema")).toEqual(["shop", "stats"]);
    expect(names("db-table")).toEqual(["orders", "Đơn hàng"]);
    click(row("db-table", "orders").querySelector<HTMLElement>(".file-arrow")!);
    await flush();
    expect(byId(root, "db-column").textContent).toBe("idBIGINT · not null");
    expect(byId(root, "db-index").textContent).toBe("by_note(note, id) unique");

    type(byId<HTMLInputElement>(root, "db-search"), "don");
    expect(names("db-table")).toEqual(["Đơn hàng"]);
    click(row("db-connection", "production"));
    click(row("db-connection", "production"));
    await flush();
    expect(api.listDbSchemas).toHaveBeenCalledOnce();
  });

  it("says why it could not connect, and tries again", async () => {
    const listDbSchemas = vi
      .fn<CliApi["listDbSchemas"]>()
      .mockRejectedValueOnce("Access denied")
      .mockResolvedValue({ names: ["shop"], current: null });
    await start(two(), { listDbSchemas });
    const first = () => all(root, "db-connection")[0];
    click(first());
    await flush();
    expect(byId(root, "db-branch-error").textContent).toBe("Access denied");
    click(first());
    click(first());
    await flush();
    expect(maybe(root, "db-branch-error")).toBeNull();
    expect(names("db-schema")).toEqual(["shop"]);
  });
});

describe("Rows of a table", () => {
  async function openOrders(overrides: Partial<CliApi> = {}) {
    const started = await start(two(), overrides);
    click(row("db-connection", "production"));
    await flush();
    twice(row("db-table", "orders"));
    await flush();
    return started;
  }
  const asked = ({ readDbRows }: Pick<CliApi, "readDbRows">) => vi.mocked(readDbRows).mock.calls.at(-1)![2];

  it("open in a tab that names the environment, once", async () => {
    const { api } = await openOrders();
    expect(byId(root, "tab").textContent).toContain("orders · production");
    expect(byId(root, "db-place").textContent).toBe("Orders · production");
    expect(byId(root, "db-grid").querySelector("td.null")!.textContent).toBe("NULL");
    expect(said()).toBe("Rows 1–1 of more · 3 ms · read-only");
    // It is no agent.
    expect(maybe(root, "agents-count")).toBeNull();

    twice(row("db-table", "orders"));
    await flush();
    expect(all(root, "tab")).toHaveLength(1);
    const session = vi.mocked(api.readDbRows).mock.calls[0][1];
    click(byId(root, "tab-close"));
    await flush();
    expect(api.stopDbQuery).toHaveBeenCalledWith(12, session, true);
  });

  it("are filtered, sorted and turned over by the server", async () => {
    const { api } = await openOrders();
    click(byId(root, "db-next"));
    await flush();
    expect(asked(api).page).toBe(1);

    click(all(root, "db-sort")[0]);
    await flush();
    expect(asked(api)).toEqual({ schema: "shop", table: "orders", filter: "", order: "`id`", key: ["id"], page: 0 });
    click(all(root, "db-sort")[0]);
    await flush();
    expect(asked(api).order).toBe("`id` DESC");

    const filter = byId<HTMLInputElement>(root, "db-filter");
    type(filter, "id > 5");
    filter.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
    expect(asked(api).filter).toBe("id > 5");
  });

  it("list what was run at the bottom, with what came of it", async () => {
    let answer: (rows: Rows) => void = () => {};
    const readDbRows = vi
      .fn<CliApi["readDbRows"]>()
      .mockResolvedValueOnce(page([["1", "a"]]))
      .mockRejectedValueOnce("You have an error in your SQL syntax")
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await openOrders({ readDbRows });
    const filter = byId<HTMLInputElement>(root, "db-filter");
    for (const wanted of ["oops", "id > 1 -- new"]) {
      type(filter, wanted);
      filter.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await flush();
    }
    const all3 = [
      ["SELECT * FROM orders", "Rows 1–1 · 3 ms · read-only"],
      ["SELECT * FROM orders WHERE (oops )", "You have an error in your SQL syntax"],
      ["SELECT * FROM orders\nWHERE (id > 1 -- new\n)", "Reading…"],
    ];
    expect(logged()).toEqual(all3);
    answer(page([]));
    await flush();
    all3[2][1] = "No rows · 3 ms · read-only";
    expect(logged()).toEqual(all3);

    click(byId(root, "db-view"));
    await flush();
    expect(logged().at(-1)).toEqual(["SHOW CREATE TABLE orders", "Done"]);
  });

  it("are not read any more after Stop, or after the tab was closed, although the key is still looked for", async () => {
    for (const end of ["db-stop", "tab-close"]) {
      document.body.innerHTML = '<div id="cli"></div>';
      root = document.querySelector<HTMLElement>("#cli")!;
      let answer: (details: TableDetails) => void = () => {};
      const readDbTable = vi.fn<CliApi["readDbTable"]>(() => new Promise((resolve) => (answer = resolve)));
      const { api } = await openOrders({ readDbTable });
      expect(said()).toBe("Reading…");
      click(byId(root, end));
      answer({ columns: [], indexes: [], transactional: true });
      await flush();
      expect(api.readDbRows, end).not.toHaveBeenCalled();
      if (end === "tab-close") continue;
      expect(said()).toBe("Stopped before it ran.");
      // The next one runs.
      click(byId(root, "db-reload"));
      answer({ columns: [], indexes: [], transactional: true });
      await flush();
      expect(api.readDbRows).toHaveBeenCalledOnce();
    }
  });

  it("keep the last page when a filter is wrong", async () => {
    await openOrders({
      readDbRows: vi.fn(async (_id: DbRef, _session: string, { filter }: TablePage) => {
        if (filter) throw "You have an error in your SQL syntax";
        return page([["1", "a"]]);
      }),
    });
    const filter = byId<HTMLInputElement>(root, "db-filter");
    type(filter, "oops");
    filter.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
    expect(said()).toContain("SQL syntax");
    expect(byId(root, "db-grid").querySelectorAll("tbody tr")).toHaveLength(1);
  });

  it("can be copied, exported and swapped for the DDL", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const saveCsv = vi.fn<CliApi["saveCsv"]>(async () => true);
    await openOrders({ saveCsv });
    rightClick(byId(root, "db-grid").querySelectorAll("td")[1]);
    click(byId(root, "copy-row"));
    expect(writeText).toHaveBeenCalledWith("1\tNULL");
    vi.unstubAllGlobals();
    click(byId(root, "db-export"));
    await flush();
    expect(saveCsv).toHaveBeenCalledWith("orders-production.csv", "\uFEFFid,note\r\n1,\r\n");

    rightClick(row("db-table", "orders"));
    click(byId(root, "db-ddl"));
    await flush();
    expect(all(root, "tab")).toHaveLength(1);
    expect(byId(root, "db-statement").textContent).toBe("CREATE TABLE orders");
    expect(byId(root, "db-grid").hidden).toBe(true);
  });

  it("become CSV in which nothing runs as a formula", () => {
    const csv = toCsv(page([["=1+1", "-5"], ["+84901234567", "@x"], ["-1.5e3", "-x"], ["+cmd", "a=b"]]));
    expect(csv.split("\r\n").slice(1, 5)).toEqual(["'=1+1,-5", "+84901234567,'@x", "-1.5e3,'-x", "'+cmd,a=b"]);
  });

  it("warn when a file or a copy gets only a part of a value", async () => {
    const saveCsv = vi.fn<CliApi["saveCsv"]>(async () => true);
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await openOrders({ saveCsv, readDbRows: async () => ({ ...page([["1", "long…"]]), cut: [[0, 1, "f"]] }) });
    click(byId(root, "db-export"));
    expect(byId(root, "confirm-message").textContent).toContain("1 value is only shown in part");
    expect(saveCsv).not.toHaveBeenCalled();
    click(byId(root, "confirm-ok"));
    await flush();
    expect(saveCsv).toHaveBeenCalledOnce();
    rightClick(byId(root, "db-grid").querySelectorAll("td")[1]);
    click(byId(root, "copy-value"));
    expect(said()).toContain("only the part");
    vi.unstubAllGlobals();
  });

  it("draw only the beginning of a long value, on one line", async () => {
    await openOrders({ readDbRows: async () => page([["1", `a\r\nb${"x".repeat(5000)}`]]) });
    const cell = byId(root, "db-grid").querySelectorAll("td")[1];
    expect(cell.textContent!.startsWith("a↵bxxx")).toBe(true);
    expect(cell.textContent!.length).toBeLessThan(310);
    expect(cell.title.length).toBeLessThanOrEqual(1000);
  });

  it("become CSV that keeps commas, quotes and lines", () => {
    expect(toCsv(page([['a,"b"', "x\ny"], [null, "đ"]]))).toBe('\uFEFFid,note\r\n"a,""b""","x\ny"\r\n,đ\r\n');
  });
});

/** The same as `two`, but the connections may change data. */
const writable = (): DbGroup[] =>
  two().map((item) => ({ ...item, connections: item.connections.map((each) => ({ ...each, read_only: false })) }));

describe("Changing rows", () => {
  const cells = (row: number) => Array.from(byId(root, "db-grid").querySelectorAll("tbody tr")[row].querySelectorAll("td"));
  const texts = () =>
    Array.from(byId(root, "db-grid").querySelectorAll("tbody tr"), (item) =>
      Array.from(item.querySelectorAll("td"), (cell) => cell.textContent),
    );
  const field = () => byId<HTMLTextAreaElement>(root, "cell-input");
  const key = (name: string) =>
    void field().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  const write = (row: number, column: number, text: string, end = "Enter"): void => {
    cells(row)[column].dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    field().value = text;
    key(end);
  };
  const menu = (row: number, column: number, item: string): void => {
    rightClick(cells(row)[column]);
    click(byId(root, item));
  };
  const visible = (id: string) => !byId(root, id).hidden;

  async function openRows(overrides: Partial<CliApi> = {}, groups = writable()) {
    const submitted: TableChanges[] = [];
    const started = await start(groups, {
      readDbRows: vi.fn(async () => ({ ...page([["1", null], ["2", "b"], ["3", "long…"]], true), cut: [[2, 1, "f1"]] as Rows["cut"] })),
      previewDbChanges: async (_id: DbRef, { changes }: TableChanges) => changes.map((change) => change.type).join("\n"),
      submitDbChanges: async (_id: DbRef, _session: string, changes: TableChanges) => void submitted.push(changes),
      ...overrides,
    });
    click(row("db-connection", "production"));
    await flush();
    twice(row("db-table", "orders"));
    await flush();
    return { ...started, submitted };
  }

  it("collects changes, shows the statements, and writes only what is different", async () => {
    const { api, submitted } = await openRows();
    expect(byId(root, "db-place").className).toContain("writable");
    expect(visible("db-submit")).toBe(false);

    write(0, 1, "sửa");
    expect(cells(0)[1].className).toContain("changed");
    menu(1, 1, "set-null");
    menu(2, 0, "delete-row");
    click(byId(root, "db-add-row"));
    field().value = "9";
    key("Tab");
    // Untouched, the note of the new row is left to the server.
    key("Enter");
    expect(texts()).toEqual([["1", "sửa"], ["2", "NULL"], ["3", "long…"], ["9", "default"]]);
    expect(byId(root, "db-submit").textContent).toBe("Submit 4");

    click(byId(root, "db-submit"));
    await flush();
    expect(byId(root, "db-preview").textContent).toBe("delete\nupdate\nupdate\ninsert");
    expect(byId(root, "dialog").textContent).toContain("Orders · production");
    expect(submitted).toEqual([]);
    await submit();

    expect(submitted).toEqual([
      {
        schema: "shop",
        table: "orders",
        changes: [
          { type: "delete", label: "Row 3", key: [["id", "3"]], old: [["id", "3"]], cut: [["note", "f1"]] },
          { type: "update", label: "Row 1", key: [["id", "1"]], old: [["note", null]], set: [["note", "sửa"]] },
          { type: "update", label: "Row 2", key: [["id", "2"]], old: [["note", "b"]], set: [["note", null]] },
          { type: "insert", label: "Row 4", set: [["id", "9"]] },
        ],
      },
    ]);
    // Read again, as the server may have changed more.
    expect(api.readDbRows).toHaveBeenCalledTimes(2);
    expect(logged().slice(-2)).toEqual([
      ["delete\nupdate\nupdate\ninsert", "4 changes written"],
      ["SELECT * FROM orders", "Rows 1–3 of more · 3 ms"],
    ]);
    expect(visible("db-submit")).toBe(false);
  });

  it("reads nothing any more when the tab was closed while it submitted", async () => {
    let written: () => void = () => {};
    const { api } = await openRows({ submitDbChanges: () => new Promise<void>((resolve) => (written = resolve)) });
    write(0, 1, "a");
    click(byId(root, "db-submit"));
    await flush();
    await submit();
    click(byId(root, "dialog-cancel"));
    click(byId(root, "tab-close"));
    await flush();
    click(byId(root, "confirm-ok"));
    await flush();
    expect(all(root, "tab")).toHaveLength(0);
    written();
    await flush();
    expect(api.readDbRows).toHaveBeenCalledOnce();
  });

  it("keeps the changes when the server refuses them", async () => {
    await openRows({ submitDbChanges: () => Promise.reject("Row 1: somebody changed “note” to x meanwhile") });
    write(0, 1, "a");
    click(byId(root, "db-submit"));
    await flush();
    await submit();
    expect(byId(root, "dialog-error").textContent).toContain("somebody changed");
    click(byId(root, "dialog-cancel"));
    expect(said()).toContain("somebody changed");
    expect(texts()[0]).toEqual(["1", "a"]);
    expect(byId<HTMLButtonElement>(root, "db-submit").disabled).toBe(false);
  });

  it("writes nothing twice when the rows cannot be read again", async () => {
    const readDbRows = vi.fn(async () => page([["1", null], ["2", "b"], ["3", "c"]]));
    const { submitted } = await openRows({ readDbRows });
    click(byId(root, "db-add-row"));
    field().value = "9";
    key("Enter");
    readDbRows.mockRejectedValueOnce("the connection was closed");
    click(byId(root, "db-submit"));
    await flush();
    await submit();
    expect(submitted).toHaveLength(1);
    expect(said()).toContain("the connection was closed");
    expect(visible("db-submit")).toBe(false);
    expect(texts()).toHaveLength(3);
  });

  it("forgets a change that is taken back", async () => {
    await openRows();
    write(1, 1, "x");
    write(1, 1, "b");
    write(0, 1, "x", "Escape");
    menu(1, 0, "delete-row");
    menu(1, 0, "delete-row");
    expect(visible("db-submit")).toBe(false);
    write(0, 1, "x");
    click(byId(root, "db-revert"));
    click(byId(root, "confirm-ok"));
    await flush();
    expect(texts()[0]).toEqual(["1", "NULL"]);
  });

  it("asks before changes are lost", async () => {
    const { api } = await openRows();
    write(0, 1, "x");
    for (const button of ["db-next", "db-reload"]) {
      click(byId(root, button));
      expect(byId(root, "confirm-message").textContent).toContain("1 change is not submitted");
      click(byId(root, "dialog-cancel"));
    }
    click(all(root, "db-sort")[0]);
    click(byId(root, "dialog-cancel"));
    expect(byId<HTMLInputElement>(root, "db-order").value).toBe("");
    expect(api.readDbRows).toHaveBeenCalledOnce();
    // Looking at the DDL loses nothing.
    click(byId(root, "db-view"));
    await flush();
    click(byId(root, "db-view"));
    expect(texts()[0]).toEqual(["1", "x"]);
    click(byId(root, "tab-close"));
    await flush();
    expect(byId(root, "confirm-message").textContent).toContain("Changes to orders · production are not submitted");
    expect(all(root, "tab")).toHaveLength(1);
  });

  it("does not touch a value of which only a part is shown", async () => {
    await openRows();
    cells(2)[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(maybe(root, "cell-input")).toBeNull();
    expect(said()).toContain("Only a part of this value");
    menu(2, 1, "set-null");
    expect(visible("db-submit")).toBe(false);
  });

  it("is not possible without a key or on a read-only connection", async () => {
    const noKey = { columns: [{ name: "id", type: "BIGINT", nullable: false, key: false, remarks: null }], indexes: [], transactional: true };
    await openRows({ readDbTable: async () => noKey });
    expect(said()).toContain("neither a primary key nor a unique index");
    expect(visible("db-add-row")).toBe(false);
    cells(0)[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(maybe(root, "cell-input")).toBeNull();

    document.body.innerHTML = '<div id="cli"></div>';
    root = document.querySelector<HTMLElement>("#cli")!;
    await openRows({}, two());
    expect(said()).toContain("read-only");
    expect(visible("db-add-row")).toBe(false);
    rightClick(cells(0)[1]);
    expect(maybe(root, "delete-row")).toBeNull();
  });

  it("leaves line ends alone that the user did not touch", async () => {
    await openRows({ readDbRows: async () => page([["1", "a\r\nb\r\nc"]]) });
    // Only looking at it changes nothing.
    write(0, 1, "a\nb\nc");
    expect(visible("db-submit")).toBe(false);
    write(0, 1, "a\nB\nnew\nc");
    click(byId(root, "db-submit"));
    await flush();
    expect(byId(root, "db-preview").textContent).toBe("update");
    expect(cells(0)[1].textContent).toBe("a↵B↵new↵c");

    expect(keepLineEnds("a\r\nb\nc\rd", "a\nb\nX\nc\nd")).toBe("a\r\nb\nX\r\nc\rd");
    expect(keepLineEnds("a\r\nb", "a\nb!")).toBe("a\r\nb!");
    expect(keepLineEnds("\r\n\r\n", "\n")).toBe("\r\n");
    expect(keepLineEnds("a\nb", "a\nc")).toBe("a\nc");
  });

  it("tells NULL, empty text and the word NULL apart", async () => {
    const { submitted } = await openRows({ readDbRows: async () => page([["1", null], ["2", null], ["3", ""], ["4", "x"]]) });
    menu(0, 1, "set-empty");
    // Typed and removed again, NULL is what it was.
    write(1, 1, "typed");
    write(1, 1, "");
    write(2, 1, "NULL");
    write(3, 1, "");
    click(byId(root, "db-submit"));
    await flush();
    await submit();
    expect(submitted[0].changes.map((change) => [change.label, change.type === "update" && change.set])).toEqual([
      ["Row 1", [["note", ""]]],
      ["Row 3", [["note", "NULL"]]],
      ["Row 4", [["note", ""]]],
    ]);
  });

  it("is locked while changes are written, which can be stopped", async () => {
    let done: () => void = () => {};
    const { api } = await openRows({ submitDbChanges: () => new Promise<void>((resolve) => (done = resolve)) });
    write(0, 1, "x");
    click(byId(root, "db-submit"));
    await flush();
    byId(root, "dialog").dispatchEvent(new Event("submit", { cancelable: true }));
    // The dialog goes, the work goes on.
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    cells(1)[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(maybe(root, "cell-input")).toBeNull();
    rightClick(cells(1)[1]);
    expect(maybe(root, "delete-row")).toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    click(byId(root, "db-stop"));
    expect(api.stopDbQuery).toHaveBeenCalledWith(12, expect.any(String), false);
    done();
    await flush();
    cells(1)[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(maybe(root, "cell-input")).not.toBeNull();
  });

  it("wants valid JSON before anything is sent", async () => {
    const previewDbChanges = vi.fn(async () => "");
    const rows = page([["1", "{}"]]);
    rows.columns[1].type = "JSON";
    await openRows({ readDbRows: async () => rows, previewDbChanges });
    write(0, 1, "{a: 1}");
    click(byId(root, "db-submit"));
    await flush();
    expect(said()).toContain("Row 1: “note” is not valid JSON");
    expect(previewDbChanges).not.toHaveBeenCalled();
    write(0, 1, '{"a": "\\" đ"}');
    click(byId(root, "db-submit"));
    await flush();
    expect(previewDbChanges).toHaveBeenCalledOnce();
  });

  it("is not possible in a table without transactions, and finds out again when asked", async () => {
    const readDbTable = vi.fn<CliApi["readDbTable"]>(async () => ({
      columns: [{ name: "id", type: "INT", nullable: false, key: true, remarks: null }],
      indexes: [],
      transactional: false,
    }));
    await openRows({ readDbTable });
    expect(said()).toContain("no transactions");
    expect(visible("db-add-row")).toBe(false);
    readDbTable.mockResolvedValue({ ...(await readDbTable(1, "", "")), transactional: true });
    click(byId(root, "db-reload"));
    await flush();
    expect(visible("db-add-row")).toBe(true);
  });

  it("does not delete a row whose key is only shown in part", () => {
    const draft = createDraft({ ...page([["long…", "a"]]), cut: [[0, 0, "f"]] }, ["id"]);
    expect(draft.refusal(0)).toContain("key");
    expect(draft.refusal(0, 1)).toContain("key");
  });

  it("finds rows by the primary key, or else by a unique index without NULL", () => {
    const column = (name: string, nullable: boolean, isKey = false) => ({ name, type: "INT", nullable, key: isKey, remarks: null });
    const table = (columns: TableDetails["columns"], ...indexes: Array<[boolean, string[]]>): TableDetails => ({
      columns,
      transactional: true,
      indexes: indexes.map(([unique, names], index) => ({ name: `i${index}`, unique, columns: names })),
    });
    expect(rowKey(table([column("a", false, true), column("b", false, true)], [true, ["c"]]))).toEqual(["a", "b"]);
    const plainColumns = [column("a", false), column("b", true), column("c", false)];
    expect(rowKey(table(plainColumns, [true, ["b"]], [false, ["a"]], [true, ["a", "c"]]))).toEqual(["a", "c"]);
    expect(rowKey(table(plainColumns, [true, ["a", "b"]], [false, ["a"]]))).toBeNull();
    // An index on an expression names no column.
    expect(rowKey(table(plainColumns, [true, ["lower(a)"]]))).toBeNull();
  });

  it("finds a row by the key it had, also when that is changed", () => {
    const draft = createDraft(page([["1", "a"]]), ["id"]);
    draft.set(0, 0, "2");
    expect(draft.changes()).toEqual([
      { type: "update", label: "Row 1", key: [["id", "1"]], old: [["id", "1"]], set: [["id", "2"]] },
    ]);
  });
});

describe("Tabs of a connection that changes", () => {
  async function openBoth(groups: DbGroup[], overrides: Partial<CliApi> = {}) {
    const started = await start(groups, {
      runDbQuery: vi.fn(async () => ({ ...page([]), updated: 1, pending: true })),
      disconnectDb: vi.fn(async () => {}),
      saveDbConnection: async () => {
        groups[0].connections[0] = { ...groups[0].connections[0], environment: "live", host: "live.example.test", revision: 2 };
        return 11;
      },
      ...overrides,
    });
    click(row("db-connection", "dev"));
    await flush();
    twice(row("db-table", "orders"));
    await flush();
    click(all(root, "db-open-console")[0]);
    await flush();
    return started;
  }
  const titles = () => all(root, "tab").map((tab) => tab.querySelector(".tab-title")!.textContent);
  const edit = async (): Promise<void> => {
    rightClick(row("db-connection", "dev"));
    click(byId(root, "db-edit"));
    await flush();
  };

  it("show and use the new one, and connect only when they are looked at", async () => {
    const { api } = await openBoth(writable());
    vi.mocked(api.readDbRows).mockClear();
    vi.mocked(api.runDbQuery).mockClear();
    rightClick(all(root, "tab")[1]);
    click(byId(root, "pin-tab"));
    await edit();
    await submit();

    expect(titles()).toEqual(["Orders · live", "orders · live"]);
    expect(byId(root, "db-source").textContent).toContain("live.example.test:3306");
    expect(byId(root, "db-place").textContent).toBe("Orders · live");
    expect(api.readDbRows).not.toHaveBeenCalled();
    click(all(root, "tab")[1]);
    await flush();
    // The backend refuses a tab that still names the old one.
    expect(vi.mocked(api.readDbRows).mock.calls[0][0]).toMatchObject({ id: 11, revision: 2 });
    click(all(root, "tab")[0]);
    click(byId(root, "db-run"));
    await flush();
    expect(vi.mocked(api.runDbQuery).mock.calls[0][0]).toMatchObject({ id: 11, revision: 2 });
  });

  it("are not started anew without a question when something would be lost", async () => {
    await openBoth(writable());
    click(byId(root, "db-run"));
    await flush();
    await edit();
    expect(byId(root, "confirm-message").textContent).toBe(
      "Editing the connection discards changes that are not saved in: Orders · dev.",
    );
    click(byId(root, "dialog-cancel"));
    expect(byId<HTMLButtonElement>(root, "db-commit").disabled).toBe(false);
    await edit();
    click(byId(root, "confirm-ok"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(byId(root, "dialog").textContent).toContain("Edit connection");
  });

  it("are asked about before a console is disconnected", async () => {
    const { api } = await openBoth(writable());
    const disconnect = async (): Promise<void> => {
      rightClick(row("db-connection", "dev"));
      click(byId(root, "db-disconnect"));
      await flush();
    };
    click(byId(root, "db-run"));
    await flush();
    await disconnect();
    expect(byId(root, "confirm-message").textContent).toContain("Disconnecting discards");
    expect(api.disconnectDb).not.toHaveBeenCalled();
    click(byId(root, "confirm-ok"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.disconnectDb).toHaveBeenCalledWith(11);
    expect(byId<HTMLButtonElement>(root, "db-commit").disabled).toBe(true);
    expect(titles()).toHaveLength(2);
  });

  it("are closed with a connection that is removed", async () => {
    await openBoth(writable(), { removeDbConnection: async () => {} });
    rightClick(row("db-connection", "dev"));
    click(byId(root, "db-remove"));
    expect(byId(root, "confirm-message").textContent).toContain("Its tabs are closed");
    click(byId(root, "confirm-ok"));
    await flush();
    expect(titles()).toEqual([]);
  });
});

describe("A pinned tab", () => {
  const other: Space = { ...space, id: 2, name: "two", path: "~/two" };
  const titles = () => all(root, "tab").map((tab) => tab.querySelector(".tab-title")!.textContent);
  const onScreen = () => all(root, "tab").find((tab) => tab.getAttribute("aria-selected") === "true")?.querySelector(".tab-title")!.textContent;
  const menuOn = (title: string, item: string): void => {
    rightClick(all(root, "tab").find((tab) => tab.querySelector(".tab-title")!.textContent === title)!);
    click(byId(root, item));
  };
  const project = (index: number) => click(all(root, "project")[index]);
  const terminal = () => {
    click(byId(root, "add-tab"));
    click(byId(root, "new-shell"));
  };

  /** A terminal and a console in the first project, a terminal in the second; the console is pinned. */
  async function pinConsole(overrides: Partial<CliApi> = {}) {
    const started = await start(two(), { listSpaces: async () => [space, other], ...overrides });
    project(1);
    terminal();
    project(0);
    terminal();
    await flush();
    click(all(root, "db-open-console")[0]);
    await flush();
    menuOn("Orders · dev", "pin-tab");
    return started;
  }

  it("comes first in every project, and stays the same tab", async () => {
    const { api } = await pinConsole();
    expect(titles()).toEqual(["Orders · dev", "Terminal"]);
    expect(onScreen()).toBe("Orders · dev");
    expect(all(root, "tab-pin")).toHaveLength(1);

    project(1);
    expect(titles()).toEqual(["Orders · dev", "Terminal"]);
    // The other project shows what it showed before.
    expect(onScreen()).toBe("Terminal");
    const pane = byId(root, "db-console-pane");
    expect(pane.hidden).toBe(true);
    click(all(root, "tab")[0]);
    expect(byId(root, "project-name").textContent).toBe("two");
    expect(pane.hidden).toBe(false);
    expect(api.stopDbQuery).not.toHaveBeenCalled();
    // Opened from the tree here, it is the same one too.
    await flush();
    click(all(root, "db-open-console")[0]);
    await flush();
    expect(titles()).toEqual(["Orders · dev", "Terminal"]);
  });

  it("goes back to its project when it is unpinned", async () => {
    await pinConsole();
    project(1);
    click(all(root, "tab")[0]);
    menuOn("Orders · dev", "unpin-tab");
    expect(titles()).toEqual(["Terminal"]);
    expect(onScreen()).toBe("Terminal");
    project(0);
    expect(titles()).toEqual(["Orders · dev", "Terminal"]);
    expect(onScreen()).toBe("Orders · dev");
    expect(maybe(root, "tab-pin")).toBeNull();
  });

  it("is gone everywhere when it is closed", async () => {
    const { api } = await pinConsole();
    project(1);
    click(all(root, "tab")[0]);
    click(all(root, "tab-close")[0]);
    await flush();
    expect(api.stopDbQuery).toHaveBeenCalledWith(11, expect.any(String), true);
    expect(onScreen()).toBe("Terminal");
    project(0);
    expect(titles()).toEqual(["Terminal"]);
    // It was on screen here as well.
    expect(onScreen()).toBe("Terminal");
  });

  it("outlives the project it came from", async () => {
    const spaces = [space, other];
    await pinConsole({
      listSpaces: async () => [...spaces],
      removeSpace: async (id) => void spaces.splice(spaces.findIndex((item) => item.id === id), 1),
    });
    click(all(root, "space-edit")[0]);
    click(byId(root, "space-remove"));
    click(byId(root, "confirm-ok"));
    await flush();
    // No project is chosen now.
    expect(titles()).toEqual(["Orders · dev"]);
    click(all(root, "tab")[0]);
    expect(onScreen()).toBe("Orders · dev");
    project(0);
    menuOn("Orders · dev", "unpin-tab");
    expect(titles()).toEqual(["Orders · dev", "Terminal"]);
  });

  it("stays in front when another tab is dragged before it", async () => {
    await pinConsole();
    terminal();
    const boxes = Array.from(root.querySelectorAll<HTMLElement>(".tab"));
    boxes.forEach((box, index) => {
      box.getBoundingClientRect = () => ({ left: index * 100, right: index * 100 + 100 }) as DOMRect;
    });
    const last = boxes[2].dataset.id;
    const send = (target: EventTarget, name: string, clientX: number, buttons = 1) =>
      target.dispatchEvent(new MouseEvent(name, { clientX, buttons, bubbles: true }));
    send(boxes[2], "pointerdown", 250);
    send(document, "pointermove", 0);
    send(document, "pointerup", 0, 0);
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(titles()).toEqual(["Orders · dev", "Terminal", "Terminal"]);
    expect(all(root, "tab")[1].dataset.id).toBe(last);
  });

  it("is only offered for tabs of a database", async () => {
    await pinConsole();
    rightClick(all(root, "tab")[1]);
    expect(maybe(root, "menu")).toBeNull();
    click(row("db-connection", "production"));
    await flush();
    twice(row("db-table", "orders"));
    await flush();
    menuOn("orders · production", "pin-tab");
    expect(titles()).toEqual(["Orders · dev", "orders · production", "Terminal"]);
  });
});

describe("Console", () => {
  it("runs what was written, says what went wrong, and keeps the text", async () => {
    localStorage.setItem("carson-cli.console:11", "SELECT 1; SELECT 2;");
    const runDbQuery = vi
      .fn<CliApi["runDbQuery"]>()
      .mockRejectedValueOnce("this connection is read-only")
      .mockResolvedValue({ ...page([["7", "x"]], true), pending: false });
    await start(two(), { runDbQuery });
    click(all(root, "db-open-console")[0]);
    await flush();
    expect(byId(root, "tab").textContent).toContain("Orders · dev");
    expect(byId<HTMLSelectElement>(root, "db-console-schema").value).toBe("shop");

    click(byId(root, "db-run"));
    await flush();
    expect(runDbQuery.mock.calls[0][2]).toEqual({ schema: "shop", sql: "SELECT 1;", pending: false, confirmed: false });
    expect(said()).toBe("this connection is read-only");
    click(byId(root, "db-run"));
    await flush();
    expect(said()).toBe("The first 1 row · 3 ms");

    click(all(root, "db-open-console")[0]);
    expect(all(root, "tab")).toHaveLength(1);
  });

  describe("that may change data", () => {
    const none = { columns: [], rows: [], cut: [], more: false, ms: 1 };
    async function openConsole(runDbQuery: CliApi["runDbQuery"]) {
      localStorage.setItem("carson-cli.console:11", "DELETE FROM orders");
      const started = await start(writable(), { runDbQuery });
      click(all(root, "db-open-console")[0]);
      await flush();
      return started;
    }

    it("keeps changes open until Commit or Rollback, and asks before it closes", async () => {
      const runDbQuery = vi.fn<CliApi["runDbQuery"]>(async (_id, _session, { sql }) =>
        sql === "DELETE FROM orders" ? { ...none, updated: 2, pending: true } : ({ pending: false } as never),
      );
      await openConsole(runDbQuery);
      expect(said()).toBe("Connected. Changes wait for Commit.");
      const usable = () =>
        ["db-commit", "db-rollback"].map((testid) => {
          const button = byId<HTMLButtonElement>(root, testid);
          return !button.hidden && !button.disabled;
        });
      expect(byId(root, "db-commit").hidden).toBe(false);
      expect(usable()).toEqual([false, false]);

      runDbQuery.mockResolvedValueOnce({ ...none, updated: 0, pending: false });
      click(byId(root, "db-run"));
      await flush();
      expect(said()).toBe("0 rows changed · 1 ms");
      expect(usable()).toEqual([false, false]);

      click(byId(root, "db-run"));
      await flush();
      expect(said()).toBe("2 rows changed · 1 ms · Not committed yet");
      expect(usable()).toEqual([true, true]);
      click(byId(root, "tab-close"));
      await flush();
      expect(byId(root, "confirm-message").textContent).toContain("rolls them back");
      click(byId(root, "dialog-cancel"));

      click(byId(root, "db-commit"));
      await flush();
      expect(runDbQuery.mock.lastCall![2]).toMatchObject({ sql: "COMMIT", pending: true });
      expect(said()).toBe("Committed");
      expect(usable()).toEqual([false, false]);
      click(byId(root, "db-run"));
      await flush();
      runDbQuery.mockResolvedValueOnce({ pending: false, note: "Some tables couldn't be rolled back" } as never);
      click(byId(root, "db-rollback"));
      await flush();
      expect(said()).toBe("Rolled back · Some tables couldn't be rolled back");
      click(byId(root, "tab-close"));
      await flush();
      expect(all(root, "tab")).toHaveLength(0);
    });

    it("goes on where USE led to, also when the list does not have it", async () => {
      const runDbQuery = vi.fn<CliApi["runDbQuery"]>(async () => ({ ...none, updated: 0, pending: false }));
      await openConsole(runDbQuery);
      const place = () => byId<HTMLSelectElement>(root, "db-console-schema").value;
      for (const schema of ["stats", "made_just_now"]) {
        runDbQuery.mockResolvedValueOnce({ ...none, updated: 0, pending: false, schema });
        click(byId(root, "db-run"));
        await flush();
        expect(place()).toBe(schema);
        click(byId(root, "db-run"));
        await flush();
        expect(runDbQuery.mock.lastCall![2]).toMatchObject({ schema });
      }
    });

    it("runs a dangerous statement only after a second yes", async () => {
      const runDbQuery = vi.fn<CliApi["runDbQuery"]>(async (_id, _session, { confirmed }) =>
        confirmed ? { ...none, updated: 9, pending: true } : { confirm: "There is no WHERE, so this changes every row." },
      );
      await openConsole(runDbQuery);
      click(byId(root, "db-run"));
      await flush();
      expect(byId(root, "dialog").textContent).toContain("Run this on Orders · dev?");
      click(byId(root, "dialog-cancel"));
      expect(said()).toBe("Not run.");
      expect(runDbQuery).toHaveBeenCalledOnce();

      click(byId(root, "db-run"));
      await flush();
      click(byId(root, "confirm-ok"));
      await flush();
      expect(runDbQuery.mock.lastCall![2]).toMatchObject({ sql: "DELETE FROM orders", confirmed: true });
      // Agreed to, it is the same entry and no other one.
      expect(logged()).toEqual([
        ["", "Connected. Changes wait for Commit."],
        ["DELETE FROM orders", "Not run."],
        ["DELETE FROM orders", "9 rows changed · 1 ms · Not committed yet"],
      ]);
    });

    it("runs nothing that is agreed to after the tab was closed", async () => {
      const runDbQuery = vi.fn<CliApi["runDbQuery"]>(async () => ({ confirm: "There is no WHERE." }));
      await openConsole(runDbQuery);
      click(byId(root, "db-run"));
      await flush();
      const agree = byId(root, "confirm-ok");
      click(byId(root, "tab-close"));
      await flush();
      expect(all(root, "tab")).toHaveLength(0);
      click(agree);
      await flush();
      expect(runDbQuery).toHaveBeenCalledOnce();
    });

    it("says when the changes that waited are gone", async () => {
      const runDbQuery = vi
        .fn<CliApi["runDbQuery"]>()
        .mockResolvedValueOnce({ ...none, updated: 1, pending: true })
        .mockResolvedValueOnce({ error: "duplicate key", pending: true })
        .mockResolvedValue({ error: "the changes that waited for Commit are gone", pending: false });
      await openConsole(runDbQuery);
      for (const expected of ["1 row changed · 1 ms · Not committed yet", "duplicate key · Not committed yet"]) {
        click(byId(root, "db-run"));
        await flush();
        expect(said()).toBe(expected);
      }
      click(byId(root, "db-commit"));
      await flush();
      expect(said()).toBe("the changes that waited for Commit are gone");
      expect(logged().map(([sql]) => sql)).toEqual(["", "DELETE FROM orders", "DELETE FROM orders", "COMMIT"]);
      expect(byId<HTMLButtonElement>(root, "db-commit").disabled).toBe(true);
    });
  });

  it("can stop a statement that takes long", async () => {
    let fail: (reason: string) => void = () => {};
    const { api } = await start(two(), { runDbQuery: () => new Promise<never>((_, reject) => (fail = reject)) });
    click(all(root, "db-open-console")[0]);
    await flush();
    expect(byId(root, "db-stop").hidden).toBe(true);
    click(byId(root, "db-run"));
    expect(said()).toBe("Running…");
    // Pressed once more, nothing else runs, and the log says nothing of it.
    // ⌘ on a Mac, Ctrl elsewhere.
    for (const modifier of ["metaKey", "ctrlKey"]) {
      const init = { key: "Enter", [modifier]: true, bubbles: true, cancelable: true };
      byId(root, "db-console-pane").querySelector(".cm-content")!.dispatchEvent(new KeyboardEvent("keydown", init));
    }
    expect(logged()).toHaveLength(2);
    click(byId(root, "db-stop"));
    expect(api.stopDbQuery).toHaveBeenCalledWith(11, expect.any(String), false);
    fail("Statement cancelled");
    await flush();
    expect(said()).toBe("Statement cancelled");
    expect(byId<HTMLButtonElement>(root, "db-run").disabled).toBe(false);
  });

  it("names the database, the environment and the server above, in whatever project it is shown", async () => {
    const other: Space = { ...space, id: 2, name: "two", path: "~/two" };
    const groups = [group(1, "Orders", connection(11, "dev"), { ...connection(12, "production"), read_only: false })];
    await start(groups, { listSpaces: async () => [space, other] });
    expect(maybe(root, "db-source")).toBeNull();
    click(all(root, "db-open-console")[0]);
    await flush();
    const source = () => Array.from(byId(root, "db-source").children, (part) => part.textContent);
    expect(source()).toEqual(["MySQL · dev.example.test:3306/shop", "Read-only", "Orders · dev"]);
    click(all(root, "db-open-console")[1]);
    await flush();
    expect(source()).toEqual(["MySQL · production.example.test:3306/shop", "Can change data", "Orders · production"]);
    expect(byId(root, "db-place").className).toContain("writable");

    rightClick(all(root, "tab")[1]);
    click(byId(root, "pin-tab"));
    click(all(root, "project")[1]);
    expect(maybe(root, "db-source")).toBeNull();
    click(all(root, "tab")[0]);
    expect(byId(root, "project-name").textContent).toBe("two");
    expect(source()[2]).toBe("Orders · production");
  });

  async function openDetails(overrides?: Partial<CliApi>) {
    const { api } = await start([group(1, "Orders", connection(11, "dev"))], overrides);
    click(row("db-connection", "dev"));
    await flush();
    rightClick(row("db-table", "orders"));
    click(byId(root, "db-details"));
    return api;
  }

  it("shows everything about a table, and the properties of what is chosen", async () => {
    const api = await openDetails();
    expect(byId(root, "dialog").textContent).toContain("Reading…");
    await flush();
    expect(api.readDbDetails).toHaveBeenCalledWith(expect.objectContaining({ id: 11, revision: 1 }), "shop", "orders");
    expect(byId(root, "dialog").getAttribute("aria-label")).toBe("orders · Orders · dev");
    expect(byId(root, "db-details-ddl").textContent).toBe("CREATE TABLE orders");
    const shown = () => Array.from(byId(root, "db-details-values").children, (item) => item.textContent);
    expect(shown()).toEqual(["Name", "orders", "Comment", "배너 관리"]);

    const items = all(root, "db-details-item");
    expect(items.map((item) => item.textContent)).toEqual(["ordersshop", "idbigint", "notetext = 'x'"]);
    click(items[1]);
    expect(shown()).toEqual(["Name", "id", "Type", "bigint", "Default", "—", "Primary key", "yes"]);
    expect(items.map((item) => item.getAttribute("aria-current"))).toEqual([null, "true", null]);
    expect(byId(root, "db-details-tree").textContent).toContain("grants: not allowed");
    await submit();
    expect(maybe(root, "dialog")).toBeNull();
  });

  it("tells why the details of a table cannot be read", async () => {
    await openDetails({ readDbDetails: () => Promise.reject("there is no table orders any more") });
    await flush();
    expect(byId(root, "dialog").textContent).toContain("there is no table orders any more");
  });

  it("finds the statement at the cursor", () => {
    const line = EditorState.create({ doc: "GET a\nHGETALL b\nTTL c", selection: { anchor: 9 } });
    expect(statementAt(line, "redis")).toBe("HGETALL b");
    const below = (doc: string, anchor = doc.length) => statementAt(EditorState.create({ doc, selection: { anchor } }), "redis");
    expect(below("GET a\nTTL a\n\n")).toBe("TTL a");
    // There is no way back in Redis, so nothing else runs than what the cursor is at.
    expect(below("LPUSH a 1\n# DEL a")).toBe("# DEL a");
    expect(below("LPUSH a 1\n# DEL a\n")).toBe("# DEL a");
    expect(below("LPUSH a 1\n\nGET a", 10)).toBe("");
    expect(below("")).toBe("");
    const text = "SELECT ';' FROM a;\n\n-- the second\nSELECT 2\nFROM b;\n";
    const at = (anchor: number, head = anchor) =>
      statementAt(EditorState.create({ doc: text, selection: { anchor, head }, extensions: sql({ dialect: MySQL }) }));
    expect(at(3)).toBe("SELECT ';' FROM a;");
    expect(at(text.indexOf("FROM b"))).toBe("SELECT 2\nFROM b;");
    expect(at(text.length)).toBe("SELECT 2\nFROM b;");
    expect(at(0, 6)).toBe("SELECT");
  });
});

describe("Databases without SQL", () => {
  const as = (engine: Driver["engine"]): DbGroup[] => writable().map((item) => ({ ...item, engine }));
  const table = (columns: string[], rows: Rows["rows"], more: Partial<Rows> = {}): Rows => ({
    columns: columns.map((name) => ({ name, type: "text" })),
    rows,
    cut: [],
    more: false,
    ms: 2,
    ...more,
  });
  const press = (testid: string, text: string): void => {
    const field = byId<HTMLInputElement>(root, testid);
    type(field, text);
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  };
  const visible = (testid: string) => maybe(root, testid)?.hidden === false;

  it("list the keys of Redis in a tab, and open one in a tab of its own", async () => {
    const readDbRows = vi.fn<CliApi["readDbRows"]>(async (_id, _session, { table: key, page }) =>
      key
        ? table(["field", "value"], [["a", "1"]], { note: "hash · never expires" })
        : table(["key", "type"], page ? [] : [["user:\\x00", "hash"], ["b", "string"]], { more: true }),
    );
    const { api } = await start(as("redis"), {
      listDbSchemas: vi.fn(async () => ({ names: ["0", "3"], current: "0" })),
      listDbTables: vi.fn(async () => [{ name: "", view: false }]),
      previewDbRead: async (_id: DbRef, { table: key }: TablePage) => (key ? `TYPE "${key}"` : "SCAN 0 COUNT 1000"),
      readDbRows,
    });
    click(row("db-connection", "dev"));
    await flush();
    expect(names("db-schema")).toEqual(["db0", "db3"]);
    expect(names("db-table")).toEqual(["All keys"]);
    rightClick(row("db-table", "All keys"));
    expect(maybe(root, "db-details")).toBeNull();
    click(byId(root, "db-rows"));
    await flush();
    expect(logged()).toEqual([["SCAN 0 COUNT 1000", "2 rows of more · 2 ms"]]);
    expect(maybe(root, "db-order")).toBeNull();
    expect(maybe(root, "db-sort")).toBeNull();
    // Keys are not edited in the list, although the connection may change data.
    expect(visible("db-add-row")).toBe(false);
    expect(api.readDbTable).not.toHaveBeenCalled();
    press("db-filter", "user:*");
    await flush();
    expect(readDbRows.mock.lastCall![2]).toMatchObject({ schema: "0", table: "", filter: "user:*", page: 0 });
    click(byId(root, "db-next"));
    await flush();
    expect(said()).toBe("Nothing found so far: ▶ goes on · 2 ms");
    click(byId(root, "db-previous"));
    await flush();

    byId(root, "db-grid").querySelector("td")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await flush();
    expect(readDbRows.mock.lastCall![2]).toMatchObject({ schema: "0", table: "user:\\x00", page: 0 });
    expect(all(root, "tab").map((tab) => tab.querySelector(".tab-title")!.textContent)).toEqual([
      "All keys · dev",
      "user:\\x00 · dev",
    ]);
    const log = all(root, "db-status").at(-1)!;
    expect(log.textContent).toBe("1 row · 2 ms · hash · never expires");
  });

  it("filter and sort MongoDB with documents", async () => {
    const readDbRows = vi.fn<CliApi["readDbRows"]>(async () => table(["_id", "a.b"], [["1", ""]]));
    await start(as("mongodb"), { readDbRows });
    click(row("db-connection", "dev"));
    await flush();
    twice(row("db-table", "orders"));
    await flush();
    expect(byId(root, "db-data").textContent).toContain("FIND");
    press("db-filter", "{a: 1}");
    await flush();
    const orders: string[] = [];
    for (let times = 0; times < 3; times += 1) {
      click(all(root, "db-sort")[1]);
      await flush();
      orders.push(readDbRows.mock.lastCall![2].order);
    }
    expect(orders).toEqual(['{"a.b":1}', '{"a.b":-1}', ""]);
    expect(readDbRows.mock.lastCall![2].filter).toBe("{a: 1}");
    expect(said()).toBe("Rows 1–1 · 2 ms");
    expect(visible("db-add-row")).toBe(false);
  });

  it("list the databases once more in a console that could not connect at first", async () => {
    const runDbQuery = vi.fn<CliApi["runDbQuery"]>(async () => ({ ...table(["result"], [["1"]]), pending: false }));
    const listDbSchemas = vi
      .fn<CliApi["listDbSchemas"]>()
      .mockRejectedValueOnce("no route to the server")
      .mockRejectedValueOnce("still none")
      .mockResolvedValue({ names: ["0", "3"], current: "3" });
    localStorage.setItem("carson-cli.console:11", "GET a");
    await start(as("redis"), { runDbQuery, listDbSchemas });
    click(all(root, "db-open-console")[0]);
    await flush();
    expect(said()).toBe("no route to the server");
    click(byId(root, "db-run"));
    await flush();
    expect(logged().at(-1)).toEqual(["GET a", "still none"]);
    expect(runDbQuery).not.toHaveBeenCalled();
    click(byId(root, "db-run"));
    await flush();
    expect(runDbQuery.mock.lastCall![2]).toMatchObject({ schema: "3", sql: "GET a" });
    expect(logged().at(-1)).toEqual(["GET a", "1 row · 2 ms"]);
    // Known now, they are not asked for again.
    click(byId(root, "db-run"));
    await flush();
    expect(listDbSchemas).toHaveBeenCalledTimes(3);
  });

  it("run nothing after Stop or after the tab was closed, although the databases are still being listed", async () => {
    for (const end of ["db-stop", "tab-close"]) {
      document.body.innerHTML = '<div id="cli"></div>';
      root = document.querySelector<HTMLElement>("#cli")!;
      let answer: (schemas: { names: string[]; current: string }) => void = () => {};
      const runDbQuery = vi.fn<CliApi["runDbQuery"]>();
      const listDbSchemas = vi
        .fn<CliApi["listDbSchemas"]>()
        .mockRejectedValueOnce("no route to the server")
        .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
      localStorage.setItem("carson-cli.console:11", "DEL users");
      await start(as("redis"), { runDbQuery, listDbSchemas });
      click(all(root, "db-open-console")[0]);
      await flush();
      click(byId(root, "db-run"));
      await flush();
      click(byId(root, end));
      await flush();
      // Closing asks first, as something runs.
      const sure = maybe(root, "confirm-ok");
      if (sure) click(sure);
      await flush();
      answer({ names: ["0"], current: "0" });
      await flush();
      expect(runDbQuery, end).not.toHaveBeenCalled();
      if (end === "db-stop") expect(logged().at(-1)).toEqual(["DEL users", "Stopped before it ran."]);
    }
  });

  it("tell in a console that there is no Commit, and still ask before something dangerous", async () => {
    const runDbQuery = vi.fn<CliApi["runDbQuery"]>(async (_id, _session, { confirmed }) =>
      confirmed ? { ...table([], []), updated: 4, pending: false } : { confirm: "There is no filter." },
    );
    localStorage.setItem("carson-cli.console:11", "db.orders.deleteMany({})");
    await start(as("mongodb"), { runDbQuery });
    click(all(root, "db-open-console")[0]);
    await flush();
    expect(said()).toContain("there is no Commit");
    expect(visible("db-commit") || visible("db-rollback")).toBe(false);
    expect(byId<HTMLSelectElement>(root, "db-console-schema").options[0].textContent).toBe("shop");
    click(byId(root, "db-run"));
    await flush();
    expect(byId(root, "dialog").textContent).toContain("There is no filter.");
    click(byId(root, "confirm-ok"));
    await flush();
    expect(logged().at(-1)).toEqual(["db.orders.deleteMany({})", "4 rows changed · 2 ms"]);
  });
});
