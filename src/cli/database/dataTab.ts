import { errorMessage } from "../../api";
import { openConfirmDialog } from "../../bookmarkDialogs";
import { openDialog } from "../../dialog";
import { h } from "../../dom";
import type { TerminalPane } from "../terminal";
import { canWrite, type DatabaseApi, type DbSource, newSession, type Rows, type TableChanges } from "./api";
import { createDraft, type Draft, rowKey } from "./draft";
import { createGrid, toCsv } from "./grid";

/** Rows on a page; the same as in engine.rs. */
const PAGE = 500;

export interface DataPane extends TerminalPane {
  view(next: "rows" | "ddl"): void;
}

/**
 * The rows of a table, page by page, and the statement that creates it. When the connection allows it and the table
 * has a key, rows can be changed. Nothing is written before Submit.
 */
export function createDataPane(
  api: DatabaseApi,
  host: HTMLElement,
  source: DbSource,
  schema: string,
  table: string,
  first: "rows" | "ddl",
): DataPane {
  const { connection, group, driver } = source;
  const session = newSession();
  const { id } = connection;
  let current = first;
  let page = 0;
  let rows: Rows | null = null;
  let draft: Draft | null = null;
  /** The columns that find a row. Undefined until they are read. */
  let key: string[] | null | undefined = canWrite(source) ? undefined : null;
  /** Why nothing can be changed. */
  let viewOnly = canWrite(source) ? "" : "read-only";
  let ddl: string | null = null;
  /** Raised to drop an answer that is not wanted any more. */
  let turn = 0;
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

  const filter = input("db-filter", "WHERE", "id > 100 AND status = 'NEW'");
  const order = input("db-order", "ORDER BY", "id DESC");
  const grid = createGrid(host, { sort, changed: () => render(), refused: fail });
  const statement = h("pre", { class: "db-statement", testid: "db-statement", tabindex: "0" });
  const status = h("p", { class: "db-status", role: "status", testid: "db-status" });
  const previous = button("db-previous", "Previous page", "◀", () => go(page - 1));
  const next = button("db-next", "Next page", "▶", () => go(page + 1));
  const stop = button("db-stop", "Stop", "■ Stop", () => void api.stopDbQuery(id, session, false).catch(fail));
  const reload = button("db-reload", "Read again", "↻", () => (current === "ddl" ? void readDdl() : go(page)));
  const csv = button("db-export", "Save this page as CSV", "Export CSV", () => void save());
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
    h("label", {}, "WHERE", filter),
    h("label", {}, "ORDER BY", order),
  );
  const element = h(
    "div",
    { class: "db-pane", testid: "db-data" },
    h(
      "div",
      { class: "db-toolbar" },
      h("strong", {
        class: `db-place${canWrite(source) ? " writable" : ""}`,
        testid: "db-place",
        text: `${group.name} · ${connection.environment}`,
      }),
      h("span", { class: "db-path", text: `${schema}.${table}` }),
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
    status,
  );

  const changeCount = (): number => draft?.changes().length ?? 0;

  function fail(thrown: unknown): void {
    status.classList.add("error");
    status.textContent = errorMessage(thrown);
  }

  function say(text: string): void {
    status.classList.remove("error");
    status.textContent = text;
  }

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
    stop.hidden = !loading || isDdl;
    add.hidden = isDdl || !draft;
    revert.hidden = submit.hidden = isDdl || !count;
    submit.textContent = `Submit ${count}`;
    for (const item of [add, revert, submit]) item.disabled = loading || submitting;
  }

  /** Runs `work` unless something newer was asked for before it answered. */
  async function load<T>(work: () => Promise<T>, done: (value: T) => string): Promise<void> {
    const mine = (turn += 1);
    loading = true;
    say("Reading…");
    render();
    try {
      const value = await work();
      if (mine !== turn) return;
      say(done(value));
    } catch (thrown) {
      if (mine !== turn) return;
      fail(thrown);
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
    draft = rows && key?.every((name) => names.includes(name)) ? createDraft(rows, key) : null;
    grid.show(rows, draft);
    render();
  }

  /** Finds out how a row is told from others. Once is enough, and rows are shown even when it fails. */
  async function findKey(): Promise<void> {
    if (key !== undefined) return;
    try {
      key = rowKey(await api.readDbTable(id, schema, table));
      viewOnly = key ? "" : "view only: the table has neither a primary key nor a unique index without NULL";
    } catch (thrown) {
      viewOnly = `view only: ${errorMessage(thrown)}`;
    }
  }

  async function read(wanted: number, before = ""): Promise<void> {
    await load(
      async () => {
        const [found] = await Promise.all([
          api.readDbRows(id, session, { schema, table, filter: filter.value, order: order.value, page: wanted }),
          findKey(),
        ]);
        return found;
      },
      (found) => {
        rows = found;
        page = wanted;
        showPage();
        const start = page * PAGE;
        const { length } = found.rows;
        const range = length ? `Rows ${start + 1}–${start + length}${found.more ? " of more" : ""}` : "No rows";
        return [before, range, `${found.ms} ms`, viewOnly].filter(Boolean).join(" · ");
      },
    );
  }

  const go = (wanted: number): void => unlessChanged(() => void read(wanted));

  const readDdl = (): Promise<void> =>
    load(
      () => api.readDbDdl(id, schema, table),
      (text) => {
        ddl = text;
        return "";
      },
    );

  /** Shows the statements, and runs them when the user agrees. */
  async function review(): Promise<void> {
    const changes: TableChanges = { schema, table, changes: draft?.changes() ?? [] };
    const count = changes.changes.length;
    if (!count || submitting) return;
    let text: string;
    try {
      text = await api.previewDbChanges(id, changes);
    } catch (thrown) {
      return fail(thrown);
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
        try {
          await api.submitDbChanges(id, session, changes);
        } catch (thrown) {
          // Also here, for when the dialog was closed meanwhile.
          fail(thrown);
          throw thrown;
        } finally {
          submitting = false;
          render();
        }
        void read(page, `${what} written`);
        return null;
      },
    });
  }

  /** A click on a heading sorts by it, the next one the other way round, and the third not at all. */
  function sort(column: string): void {
    unlessChanged(() => {
      const [before, after] = driver.quotes;
      const name = before + column.replaceAll(after, after + after) + after;
      order.value = order.value === name ? `${name} DESC` : order.value === `${name} DESC` ? "" : name;
      void read(0);
    });
  }

  async function save(): Promise<void> {
    if (!rows) return;
    try {
      if (await api.saveCsv(`${table}-${connection.environment}.csv`, toCsv(rows))) say("Saved.");
    } catch (thrown) {
      fail(thrown);
    }
  }

  function view(wanted: "rows" | "ddl"): void {
    current = wanted;
    say("");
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
      turn += 1;
      void api.stopDbQuery(id, session, true).catch(() => {});
      element.remove();
    },
  };
}
