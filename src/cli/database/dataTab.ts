import { errorMessage } from "../../api";
import { h } from "../../dom";
import type { TerminalPane } from "../terminal";
import { type DatabaseApi, type DbSource, newSession, type Rows } from "./api";
import { createGrid, toCsv } from "./grid";

/** Rows on a page; the same as in engine.rs. */
const PAGE = 500;

export interface DataPane extends TerminalPane {
  view(next: "rows" | "ddl"): void;
}

/** The rows of a table, page by page, and the statement that creates it. */
export function createDataPane(
  api: DatabaseApi,
  host: HTMLElement,
  { connection, group, driver }: DbSource,
  schema: string,
  table: string,
  first: "rows" | "ddl",
): DataPane {
  const session = newSession();
  const { id } = connection;
  let current = first;
  let page = 0;
  let rows: Rows | null = null;
  let ddl: string | null = null;
  /** Raised to drop an answer that is not wanted any more. */
  let turn = 0;
  let loading = false;

  const input = (testid: string, label: string, placeholder: string): HTMLInputElement =>
    h("input", {
      type: "text",
      testid,
      "aria-label": label,
      placeholder,
      autocomplete: "off",
      spellcheck: "false",
      on: {
        keydown: (event) => {
          if (event.key === "Enter" && !event.isComposing) void go(0);
        },
      },
    });
  const button = (testid: string, label: string, text: string, click: () => void): HTMLButtonElement =>
    h("button", { type: "button", class: "button small", testid, title: label, "aria-label": label, text, on: { click } });

  const filter = input("db-filter", "WHERE", "id > 100 AND status = 'NEW'");
  const order = input("db-order", "ORDER BY", "id DESC");
  const grid = createGrid(host, sort);
  const statement = h("pre", { class: "db-statement", testid: "db-statement", tabindex: "0" });
  const status = h("p", { class: "db-status", role: "status", testid: "db-status" });
  const previous = button("db-previous", "Previous page", "◀", () => void go(page - 1));
  const next = button("db-next", "Next page", "▶", () => void go(page + 1));
  const stop = button("db-stop", "Stop", "■ Stop", () => void api.stopDbQuery(id, session, false).catch(fail));
  const reload = button("db-reload", "Read again", "↻", () => void (current === "ddl" ? readDdl() : go(page)));
  const csv = button("db-export", "Save this page as CSV", "Export CSV", () => void save());
  const toggle = button("db-view", "Show the statement that creates the table", "DDL", () =>
    view(current === "ddl" ? "rows" : "ddl"),
  );
  const clauses = h(
    "div",
    { class: "db-clauses" },
    h("label", {}, "WHERE", filter),
    h("label", {}, "ORDER BY", order),
  );
  const element = h(
    "div",
    { class: "db-pane", testid: "db-data" },
    h(
      "div",
      { class: "db-toolbar" },
      h("strong", { class: "db-place", testid: "db-place", text: `${group.name} · ${connection.environment}` }),
      h("span", { class: "db-path", text: `${schema}.${table}` }),
      stop,
      previous,
      next,
      reload,
      csv,
      driver.has_ddl ? toggle : null,
    ),
    clauses,
    grid.element,
    statement,
    status,
  );

  function fail(thrown: unknown): void {
    status.classList.add("error");
    status.textContent = errorMessage(thrown);
  }

  function render(): void {
    const isDdl = current === "ddl";
    toggle.textContent = isDdl ? "Rows" : "DDL";
    clauses.hidden = isDdl;
    grid.element.hidden = isDdl;
    statement.hidden = !isDdl;
    statement.textContent = ddl;
    for (const item of [previous, next, csv]) item.hidden = isDdl;
    previous.disabled = loading || page === 0;
    next.disabled = loading || !rows?.more;
    csv.disabled = !rows?.rows.length;
    stop.hidden = !loading || isDdl;
  }

  /** Runs `work` unless something newer was asked for before it answered. */
  async function load<T>(work: () => Promise<T>, done: (value: T) => string): Promise<void> {
    const mine = (turn += 1);
    loading = true;
    status.classList.remove("error");
    status.textContent = "Reading…";
    render();
    try {
      const value = await work();
      if (mine !== turn) return;
      status.textContent = done(value);
    } catch (thrown) {
      if (mine !== turn) return;
      fail(thrown);
    }
    loading = false;
    render();
  }

  async function go(wanted: number): Promise<void> {
    await load(
      () => api.readDbRows(id, session, { schema, table, filter: filter.value, order: order.value, page: wanted }),
      (found) => {
        rows = found;
        page = wanted;
        grid.show(found);
        const start = page * PAGE;
        const { length } = found.rows;
        const range = length ? `Rows ${start + 1}–${start + length}${found.more ? " of more" : ""}` : "No rows";
        return `${range} · ${found.ms} ms`;
      },
    );
  }

  const readDdl = (): Promise<void> =>
    load(
      () => api.readDbDdl(id, schema, table),
      (text) => {
        ddl = text;
        return "";
      },
    );

  /** A click on a heading sorts by it, the next one the other way round, and the third not at all. */
  function sort(column: string): void {
    const [before, after] = driver.quotes;
    const name = before + column.replaceAll(after, after + after) + after;
    order.value = order.value === name ? `${name} DESC` : order.value === `${name} DESC` ? "" : name;
    void go(0);
  }

  async function save(): Promise<void> {
    if (!rows) return;
    try {
      if (await api.saveCsv(`${table}-${connection.environment}.csv`, toCsv(rows))) status.textContent = "Saved.";
    } catch (thrown) {
      fail(thrown);
    }
  }

  function view(wanted: "rows" | "ddl"): void {
    current = wanted;
    status.textContent = "";
    if (wanted === "ddl" && ddl === null) void readDdl();
    else if (wanted === "rows" && rows === null) void go(0);
    else render();
  }

  return {
    element,
    start: async () => view(first),
    focus: () => (current === "ddl" ? statement : grid.element).focus(),
    isBusy: async () => false,
    state: () => "idle",
    view,
    dispose() {
      turn += 1;
      void api.stopDbQuery(id, session, true).catch(() => {});
      element.remove();
    },
  };
}
