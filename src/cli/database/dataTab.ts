import { errorMessage } from "../../api";
import { openConfirmDialog } from "../../bookmarkDialogs";
import { openDialog } from "../../dialog";
import { h } from "../../dom";
import type { TerminalPane } from "../terminal";
import {
  canEditRows,
  type DatabaseApi,
  type DbSource,
  type Family,
  newSession,
  type Rows,
  schemaLabel,
  tableLabel,
  type TableChanges,
  type TablePage,
} from "./api";
import { createDraft, type Draft, rowKey } from "./draft";
import { createGrid, exportCsv } from "./grid";
import { createLog, type LogEntry } from "./log";

/** Rows on a page; the same as in engine.rs. */
const PAGE = 500;

/** Only a comment needs the line breaks: without them it would hide what follows. */
const oneLine = (sql: string): string => (/--|#|\/\//.test(sql) ? sql : sql.replace(/\s*\n/g, " "));

/** What the two fields above the rows are called, with an example. The keys of Redis have no order. */
const CLAUSES: Record<Family, Array<[label: string, example: string]>> = {
  sql: [
    ["WHERE", "id > 100 AND status = 'NEW'"],
    ["ORDER BY", "id DESC"],
  ],
  mongodb: [
    ["FIND", '{status: "NEW", total: {$gt: 100}}'],
    ["SORT", "{_id: -1}"],
  ],
  redis: [["MATCH", "user:*"]],
};

export interface DataPane extends TerminalPane {
  view(next: "rows" | "ddl"): void;
}

/**
 * The rows of a table, page by page, and the statement that creates it. When the connection allows it and the table
 * has a key, rows can be changed. Nothing is written before Submit. What was run is listed at the bottom.
 */
export function createDataPane(
  api: DatabaseApi,
  host: HTMLElement,
  source: DbSource,
  schema: string,
  table: string,
  first: "rows" | "ddl",
  openTable: (table: string) => void,
): DataPane {
  const { connection, group, driver } = source;
  const { family } = driver;
  const place = `${schemaLabel(family, schema)}.${tableLabel(table)}`;
  const session = newSession();
  const { id } = connection;
  let current = first;
  let page = 0;
  let rows: Rows | null = null;
  let draft: Draft | null = null;
  /** The columns that find a row and give the pages an order. Undefined until they are read. */
  let key: string[] | null | undefined;
  /** Why nothing can be changed. */
  let viewOnly = "";
  let ddl: string | null = null;
  /** Raised to drop an answer that is not wanted any more. */
  let turn = 0;
  /** What was asked for up to this turn was stopped. */
  let stopped = 0;
  /** The tab was closed. */
  let disposed = false;
  let loading = false;
  let submitting = false;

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
          if (event.key === "Enter" && !event.isComposing) go(0);
        },
      },
    });
  const button = (testid: string, label: string, text: string, click: () => void): HTMLButtonElement =>
    h("button", { type: "button", class: "button small", testid, title: label, "aria-label": label, text, on: { click } });

  const log = createLog();
  const [where, by = ["", ""]] = CLAUSES[family];
  const filter = input("db-filter", ...where);
  const order = input("db-order", ...by);
  const grid = createGrid(host, {
    sort: family === "redis" ? undefined : sort,
    changed: () => render(),
    refused: log.fail,
    open: family === "redis" && !table ? openTable : undefined,
  });
  const statement = h("pre", { class: "db-statement", testid: "db-statement", tabindex: "0" });
  const previous = button("db-previous", "Previous page", "◀", () => go(page - 1));
  const next = button("db-next", "Next page", "▶", () => go(page + 1));
  const stop = button("db-stop", "Stop", "■ Stop", () => {
    stopped = turn;
    void api.stopDbQuery(id, session, false).catch(log.fail);
  });
  const reload = button("db-reload", "Read again", "↻", () => (current === "ddl" ? void readDdl() : go(page, true)));
  const csv = button("db-export", "Save this page as CSV", "Export CSV", () => {
    if (rows) exportCsv(api, host, `${tableLabel(table).replace(/[/:\\]/g, "_")}-${connection.environment}`, rows, log.say, log.fail);
  });
  const toggle = button("db-view", "Show the statement that creates the table", "DDL", () =>
    view(current === "ddl" ? "rows" : "ddl"),
  );
  const add = button("db-add-row", "Add a row", "＋ Row", () => {
    if (!draft) return;
    const row = draft.add();
    grid.redraw();
    render();
    grid.edit(row, 0);
  });
  const revert = button("db-revert", "Drop all changes that are not submitted", "Revert", () => unlessChanged(showPage));
  const submit = button("db-submit", "Write the changes to the database", "Submit", () => void review());
  submit.classList.add("primary");
  const clauses = h(
    "div",
    { class: "db-clauses" },
    h("label", {}, where[0], filter),
    by[0] ? h("label", {}, by[0], order) : null,
  );
  const element = h(
    "div",
    { class: "db-pane", testid: "db-data" },
    h(
      "div",
      { class: "db-toolbar" },
      h("span", { class: "db-path", text: place, title: place }),
      add,
      revert,
      submit,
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
    log.element,
  );

  const changeCount = (): number => draft?.changes().length ?? 0;

  function render(): void {
    const isDdl = current === "ddl";
    const count = changeCount();
    toggle.textContent = isDdl ? "Rows" : "DDL";
    clauses.hidden = isDdl;
    grid.element.hidden = isDdl;
    statement.hidden = !isDdl;
    statement.textContent = ddl;
    for (const item of [previous, next, csv]) item.hidden = isDdl;
    previous.disabled = loading || page === 0;
    next.disabled = loading || !rows?.more;
    csv.disabled = !rows?.rows.length;
    stop.hidden = !(loading || submitting) || isDdl;
    grid.lock(loading || submitting);
    add.hidden = isDdl || !draft;
    revert.hidden = submit.hidden = isDdl || !count;
    submit.textContent = `Submit ${count}`;
    for (const item of [add, revert, submit]) item.disabled = loading || submitting;
  }

  const pageOf = (wanted: number): TablePage =>
    ({ schema, table, filter: filter.value, order: order.value, key: key ?? [], page: wanted });

  /**
   * Runs `work` and shows it in the log. Its answer is dropped when something newer was asked for meanwhile. It calls
   * `goOn` before it asks the server, which knows nothing of it until then and so cannot stop it.
   */
  async function load<T>(
    work: (entry: LogEntry, goOn: () => void) => Promise<T>,
    done: (value: T) => string,
  ): Promise<void> {
    if (disposed) return;
    const mine = (turn += 1);
    const entry = log.start("Reading…");
    const goOn = (): void => {
      if (mine <= stopped) throw "Stopped before it ran.";
      if (mine !== turn) throw "Not run, as something newer was asked for";
    };
    loading = true;
    render();
    try {
      const value = await work(entry, goOn);
      if (mine !== turn) return entry.done("Not shown, as something newer was asked for");
      entry.done(done(value));
    } catch (thrown) {
      entry.fail(thrown);
      if (mine !== turn) return;
    }
    loading = false;
    render();
  }

  /** Does something that drops the changes, but asks first when there are any. */
  function unlessChanged(work: () => void): void {
    const count = changeCount();
    if (!count) return work();
    openConfirmDialog(host, {
      title: "Discard changes?",
      message: `${count} ${count === 1 ? "change is" : "changes are"} not submitted. Going on discards ${count === 1 ? "it" : "them"}.`,
      confirmLabel: "Discard changes",
      confirm: async () => work(),
    });
  }

  /** Shows the page as it was read. */
  function showPage(): void {
    const names = rows?.columns.map((column) => column.name) ?? [];
    draft = rows && key && !viewOnly && key.every((name) => names.includes(name)) ? createDraft(rows, key) : null;
    grid.show(rows, draft);
    render();
  }

  /** Finds out how a row is told from others. Rows are shown even when that fails. */
  async function findKey(): Promise<void> {
    if (key !== undefined) return;
    if (family !== "sql") {
      key = null;
      return;
    }
    try {
      const details = await api.readDbTable(id, schema, table);
      key = rowKey(details);
      viewOnly = !canEditRows(source)
        ? "read-only"
        : !key
          ? "view only: the table has neither a primary key nor a unique index without NULL"
          : details.transactional
            ? ""
            : "view only: the table has no transactions, so a part of the changes could stay when one fails";
    } catch (thrown) {
      viewOnly = canEditRows(source) ? `view only: ${errorMessage(thrown)}` : "read-only";
    }
  }

  async function read(wanted: number): Promise<void> {
    await load(
      async (entry, goOn) => {
        await findKey();
        const asked = pageOf(wanted);
        entry.sql(oneLine(await api.previewDbRead(connection, asked, false)));
        goOn();
        return api.readDbRows(connection, session, asked);
      },
      (found) => {
        rows = found;
        page = wanted;
        showPage();
        const start = page * PAGE;
        const { length } = found.rows;
        const ofMore = found.more ? " of more" : "";
        const range = !length
          ? found.more
            ? "Nothing found so far: ▶ goes on"
            : "No rows"
          : // Redis tells as many as it finds in a while, so a page can be short.
            family === "redis"
            ? `${length} ${length === 1 ? "row" : "rows"}${ofMore}${page ? ` on page ${page + 1}` : ""}`
            : `Rows ${start + 1}–${start + length}${ofMore}`;
        return [range, `${found.ms} ms`, found.note, viewOnly].filter(Boolean).join(" · ");
      },
    );
  }

  /** `afresh` also looks at the table itself again, which may have another key by now. */
  const go = (wanted: number, afresh = false): void =>
    unlessChanged(() => {
      if (afresh) key = undefined;
      void read(wanted);
    });

  const readDdl = (): Promise<void> =>
    load(
      async (entry, goOn) => {
        entry.sql(await api.previewDbRead(connection, pageOf(0), true));
        goOn();
        return api.readDbDdl(connection, schema, table);
      },
      (text) => {
        ddl = text;
        return "Done";
      },
    );

  /** Names the first new value that is no JSON although its column wants it. */
  function wrongJson({ changes }: TableChanges): string | null {
    const wanted = new Set(rows?.columns.filter(({ type }) => /^jsonb?$/i.test(type)).map(({ name }) => name));
    for (const change of changes) {
      for (const [name, value] of change.type === "delete" ? [] : change.set) {
        if (value === null || !wanted.has(name)) continue;
        try {
          JSON.parse(value);
        } catch (thrown) {
          return `${change.label}: “${name}” is not valid JSON. ${errorMessage(thrown)}`;
        }
      }
    }
    return null;
  }

  /** Shows the statements, and runs them when the user agrees. */
  async function review(): Promise<void> {
    const changes: TableChanges = { schema, table, changes: draft?.changes() ?? [] };
    const count = changes.changes.length;
    if (!count || submitting) return;
    const wrong = wrongJson(changes);
    if (wrong) return log.fail(wrong);
    let text: string;
    try {
      text = await api.previewDbChanges(connection, changes);
    } catch (thrown) {
      return log.fail(thrown);
    }
    const what = `${count} ${count === 1 ? "change" : "changes"}`;
    openDialog(host, {
      title: `Submit ${what} to ${group.name} · ${connection.environment}?`,
      body: h(
        "div",
        { class: "dialog-body db-review" },
        h("pre", { testid: "db-preview", text }),
        h("p", { class: "space-note", text: "All of them are written, or none when one fails." }),
      ),
      submitLabel: "Submit",
      submitTestId: "db-submit-ok",
      async onSubmit() {
        submitting = true;
        render();
        const entry = log.start("Writing…");
        entry.sql(text);
        try {
          await api.submitDbChanges(connection, session, changes);
          entry.done(`${what} written`);
          // Also when the rows cannot be read again: nothing may be written twice.
          draft = null;
          grid.show(rows);
        } catch (thrown) {
          // Also here, for when the dialog was closed meanwhile.
          entry.fail(thrown);
          throw thrown;
        } finally {
          submitting = false;
          render();
        }
        void read(page);
        return null;
      },
    });
  }

  /** A click on a heading sorts by it, the next one the other way round, and the third not at all. */
  function sort(column: string): void {
    unlessChanged(() => {
      if (family === "mongodb") {
        const [up, down] = [1, -1].map((way) => JSON.stringify({ [column]: way }));
        order.value = order.value === up ? down : order.value === down ? "" : up;
        return void read(0);
      }
      const [before, after] = driver.quotes;
      const name = before + column.replaceAll(after, after + after) + after;
      order.value = order.value === name ? `${name} DESC` : order.value === `${name} DESC` ? "" : name;
      void read(0);
    });
  }

  function view(wanted: "rows" | "ddl"): void {
    current = wanted;
    if (wanted === "ddl" && ddl === null) void readDdl();
    else if (wanted === "rows" && rows === null) void read(0);
    else render();
  }

  return {
    element,
    start: async () => view(first),
    focus() {
      // Not while the user types in a cell.
      if (!element.contains(document.activeElement)) (current === "ddl" ? statement : grid.element).focus();
    },
    isBusy: async () => changeCount() > 0 || submitting,
    state: () => "idle",
    view,
    dispose() {
      disposed = true;
      turn += 1;
      void api.stopDbQuery(id, session, true).catch(() => {});
      element.remove();
    },
  };
}
