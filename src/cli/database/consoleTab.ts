import { MariaSQL, MSSQL, MySQL, PLSQL, PostgreSQL, sql, type SQLDialect } from "@codemirror/lang-sql";
import { ensureSyntaxTree } from "@codemirror/language";
import { Compartment, EditorState, type Extension, Prec } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";

import { errorMessage } from "../../api";
import { openConfirmDialog } from "../../bookmarkDialogs";
import { h } from "../../dom";
import { look } from "../editor";
import type { TerminalPane } from "../terminal";
import { canWrite, type DatabaseApi, type DbSource, type Engine, newSession, type Rows } from "./api";
import { createGrid, exportCsv } from "./grid";

const TEXT_KEY = "carson-cli.console:";
const PARSE_MS = 500;

const DIALECTS: Record<Engine, SQLDialect> = {
  mysql: MySQL,
  mariadb: MariaSQL,
  postgresql: PostgreSQL,
  oracle: PLSQL,
  sqlserver: MSSQL,
};

/** What to run: the selection, or else the statement in which the cursor is or after which it stands. */
export function statementAt(state: EditorState): string {
  const { from, to, empty, head } = state.selection.main;
  if (!empty) return state.sliceDoc(from, to);
  const tree = ensureSyntaxTree(state, state.doc.length, PARSE_MS);
  const statements = tree?.topNode.getChildren("Statement") ?? [];
  const chosen = statements.filter((statement) => statement.from <= head).at(-1) ?? statements[0];
  return chosen ? state.sliceDoc(chosen.from, chosen.to) : state.sliceDoc();
}

export interface ConsolePane extends TerminalPane {
  /** The connection was closed, and the server has undone what waited for Commit. */
  disconnected(): void;
}

/**
 * SQL to write and run on one environment, with the answer below. The text is kept. Changes stay in a transaction
 * until Commit or Rollback.
 */
export function createConsolePane(api: DatabaseApi, host: HTMLElement, source: DbSource): ConsolePane {
  const { connection, group, driver } = source;
  const session = newSession();
  const { id } = connection;
  const textKey = TEXT_KEY + id;
  const language = new Compartment();
  let answer: Rows | null = null;
  let running = false;
  /** Changes wait for Commit. */
  let pending = false;

  const button = (testid: string, label: string, text: string, click: () => void): HTMLButtonElement =>
    h("button", { type: "button", class: "button small", testid, title: label, text, on: { click } });
  const run = button("db-run", "Run the selection or the statement at the cursor (⌘↵)", "▶ Run", () => void execute());
  const commit = button("db-commit", "Keep the changes", "Commit", () => void execute("COMMIT"));
  const rollback = button("db-rollback", "Undo the changes", "Rollback", () => void execute("ROLLBACK"));
  commit.classList.add("primary");
  const stop = button("db-stop", "Stop", "■ Stop", () => void api.stopDbQuery(id, session, false).catch(fail));
  const csv = button("db-export", "Save these rows as CSV", "Export CSV", () => {
    const say = (text: string): string => (status.textContent = text);
    if (answer) exportCsv(api, host, `${group.name}-${connection.environment}`, answer, say, fail);
  });
  const schema = h("select", {
    testid: "db-console-schema",
    "aria-label": "Schema",
    title: "Where tables without a schema are looked for",
    on: { change: () => void complete() },
  });
  const status = h("p", { class: "db-status", role: "status", testid: "db-status" });
  const grid = createGrid(host, { refused: fail });
  const place = `${group.name} · ${connection.environment}`;
  const body = h("div", { class: "editor-body db-editor" });
  const element = h(
    "div",
    { class: "db-pane", testid: "db-console-pane" },
    h(
      "div",
      { class: "db-toolbar" },
      schema,
      h("span", { class: "db-path" }),
      rollback,
      commit,
      stop,
      run,
      csv,
    ),
    body,
    grid.element,
    status,
  );

  const languageOf = (names: Record<string, string[]> = {}): Extension =>
    sql({ dialect: DIALECTS[driver.engine], schema: names, upperCaseKeywords: true });
  const view = new EditorView({
    parent: body,
    state: EditorState.create({
      doc: localStorage.getItem(textKey) ?? "",
      extensions: [
        // Before the keys of the editor, which add a line with these.
        Prec.highest(keymap.of([{ key: "Mod-Enter", preventDefault: true, run: () => (void execute(), true) }])),
        basicSetup,
        look,
        oneDark,
        language.of(languageOf()),
        EditorView.updateListener.of((change) => {
          if (change.docChanged) localStorage.setItem(textKey, change.state.sliceDoc());
        }),
      ],
    }),
  });

  function fail(thrown: unknown): void {
    status.classList.add("error");
    status.textContent = errorMessage(thrown);
  }

  function render(): void {
    run.disabled = running;
    stop.hidden = !running;
    csv.hidden = !answer?.rows.length;
    for (const item of [commit, rollback]) {
      item.hidden = !canWrite(source);
      item.disabled = running || !pending;
    }
  }

  /** Runs a statement, or else what the user chose. */
  async function execute(sql = statementAt(view.state), confirmed = false): Promise<void> {
    if (running) return;
    running = true;
    answer = null;
    grid.show(null);
    status.classList.remove("error");
    status.textContent = "Running…";
    render();
    const waited = pending;
    try {
      const result = await api.runDbQuery(connection, session, { schema: schema.value, sql, pending, confirmed });
      if ("confirm" in result) {
        status.textContent = "Not run.";
        openConfirmDialog(host, {
          title: `Run this on ${place}?`,
          message: result.confirm,
          confirmLabel: "Run",
          confirm: async () => void execute(sql, true),
        });
      } else {
        pending = result.pending;
        if ("error" in result) fail(result.error);
        else {
          if (result.columns) {
            answer = result;
            if (answer.columns.length) grid.show(answer);
          }
          status.textContent = [
            waited && !pending && !result.columns ? (/^rollback/i.test(sql.trim()) ? "Rolled back" : "Committed") : null,
            result.columns ? countOf(result) : null,
            result.columns ? `${result.ms} ms` : null,
            result.note,
          ]
            .filter(Boolean)
            .join(" · ") || "Done";
        }
        if (pending) status.textContent += `${status.textContent ? " · " : ""}Not committed yet`;
      }
    } catch (thrown) {
      fail(thrown);
    }
    running = false;
    render();
  }

  function countOf({ rows, more, updated }: Rows & { updated?: number }): string {
    const count = updated ?? rows.length;
    const text = `${count} ${count === 1 ? "row" : "rows"}`;
    if (updated !== undefined) return `${text} changed`;
    return more ? `The first ${text}` : text;
  }

  /** Offers the names of the chosen schema while typing. */
  async function complete(): Promise<void> {
    const wanted = schema.value;
    const names = wanted ? await api.listDbNames(id, wanted).catch(() => ({})) : {};
    if (wanted === schema.value) view.dispatch({ effects: language.reconfigure(languageOf(names)) });
  }

  render();
  return {
    element,
    async start() {
      view.focus();
      status.textContent = "Connecting…";
      try {
        const { names, current } = await api.listDbSchemas(id);
        schema.replaceChildren(
          h("option", { value: "", text: "No schema" }),
          ...names.map((name) => h("option", { value: name, text: name })),
        );
        schema.value = current ?? "";
        if (!running) status.textContent = canWrite(source) ? "Connected. Changes wait for Commit." : "Connected, read-only";
        await complete();
      } catch (thrown) {
        fail(thrown);
      }
    },
    focus: () => view.focus(),
    isBusy: async () => running || pending,
    state: () => "idle",
    disconnected() {
      pending = false;
      status.classList.remove("error");
      status.textContent = "Disconnected. The next statement connects again.";
      render();
    },
    dispose() {
      void api.stopDbQuery(id, session, true).catch(() => {});
      view.destroy();
      element.remove();
    },
  };
}
