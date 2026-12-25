import { MariaSQL, MSSQL, MySQL, PLSQL, PostgreSQL, sql, type SQLDialect } from "@codemirror/lang-sql";
import { ensureSyntaxTree, LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { Compartment, EditorState, type Extension, Prec } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";

import { openConfirmDialog } from "../../bookmarkDialogs";
import { h } from "../../dom";
import { look } from "../editor";
import type { TerminalPane } from "../terminal";
import {
  canWrite,
  type DatabaseApi,
  type DbSource,
  type Engine,
  type Family,
  newSession,
  type Rows,
  schemaLabel,
} from "./api";
import { createGrid, exportCsv } from "./grid";
import { createLog, type LogEntry } from "./log";

const TEXT_KEY = "carson-cli.console:";
const PARSE_MS = 500;

const DIALECTS: Partial<Record<Engine, SQLDialect>> = {
  mysql: MySQL,
  mariadb: MariaSQL,
  postgresql: PostgreSQL,
  oracle: PLSQL,
  sqlserver: MSSQL,
};

/** What to run: the selection, or else the statement in which the cursor is or after which it stands. */
export function statementAt(state: EditorState, family: Family = "sql"): string {
  const { from, to, empty, head } = state.selection.main;
  if (!empty) return state.sliceDoc(from, to);
  if (family === "redis") {
    // Commands take a line each. There is no way back from them, so only at the very end the last one is meant too.
    const line = state.doc.lineAt(head);
    const isLast = !state.sliceDoc(line.from).trim();
    return isLast ? (state.sliceDoc(0, line.from).trimEnd().split("\n").at(-1) ?? "") : line.text;
  }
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
 * until Commit or Rollback. What was run is listed at the bottom.
 */
export function createConsolePane(api: DatabaseApi, host: HTMLElement, source: DbSource): ConsolePane {
  const { connection, group, driver } = source;
  const session = newSession();
  const { id } = connection;
  const { family } = driver;
  /** Elsewhere a change is made at once. */
  const hasTransactions = family === "sql";
  const textKey = TEXT_KEY + id;
  const language = new Compartment();
  const log = createLog();
  let answer: Rows | null = null;
  let running = false;
  /** What runs was stopped. */
  let stopped = false;
  /** The tab was closed. */
  let disposed = false;
  /** Changes wait for Commit. */
  let pending = false;

  const button = (testid: string, label: string, text: string, click: () => void): HTMLButtonElement =>
    h("button", { type: "button", class: "button small", testid, title: label, text, on: { click } });
  const run = button("db-run", "Run the selection or the statement at the cursor (⌘↵)", "▶ Run", () => void execute());
  const commit = button("db-commit", "Keep the changes", "Commit", () => void execute("COMMIT"));
  const rollback = button("db-rollback", "Undo the changes", "Rollback", () => void execute("ROLLBACK"));
  commit.classList.add("primary");
  const stop = button("db-stop", "Stop", "■ Stop", () => {
    stopped = true;
    void api.stopDbQuery(id, session, false).catch(log.fail);
  });
  const csv = button("db-export", "Save these rows as CSV", "Export CSV", () => {
    if (answer) exportCsv(api, host, `${group.name}-${connection.environment}`, answer, log.say, log.fail);
  });
  const schema = h("select", {
    testid: "db-console-schema",
    "aria-label": "Schema",
    title: "Where tables without a schema are looked for",
    on: { change: () => void complete() },
  });
  const grid = createGrid(host, { refused: log.fail });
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
    log.element,
  );

  const languageOf = (names: Record<string, string[]> = {}): Extension =>
    hasTransactions ? sql({ dialect: DIALECTS[driver.engine], schema: names, upperCaseKeywords: true }) : [];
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

  function render(): void {
    run.disabled = running;
    stop.hidden = !running;
    csv.hidden = !answer?.rows.length;
    for (const item of [commit, rollback]) {
      item.hidden = !hasTransactions || !canWrite(source);
      item.disabled = running || !pending;
    }
  }

  /** Runs a statement, or else what the user chose. One that the user had to agree to keeps its entry in the log. */
  async function execute(sql = statementAt(view.state, family), asked?: LogEntry): Promise<void> {
    if (running || disposed) return;
    const entry = asked ?? log.start("");
    running = true;
    stopped = false;
    answer = null;
    grid.show(null);
    entry.sql(sql);
    entry.done("Running…");
    render();
    const waited = pending;
    try {
      // They could not be read when the tab was opened. Without SQL there has to be one.
      if (!hasTransactions && !schema.options.length) await listSchemas();
      // The server knows nothing of this statement yet, so it cannot stop it.
      if (stopped) throw "Stopped before it ran.";
      const result = await api.runDbQuery(connection, session, { schema: schema.value, sql, pending, confirmed: asked !== undefined });
      if ("confirm" in result) {
        entry.done("Not run.");
        openConfirmDialog(host, {
          title: `Run this on ${place}?`,
          message: result.confirm,
          confirmLabel: "Run",
          confirm: async () => void execute(sql, entry),
        });
      } else {
        pending = result.pending;
        const waits = pending ? " · Not committed yet" : "";
        if ("error" in result) entry.fail(result.error + waits);
        else {
          if (result.schema !== undefined) follow(result.schema ?? "");
          if (result.columns) {
            answer = result;
            if (answer.columns.length) grid.show(answer);
          }
          const text = [
            waited && !pending && !result.columns ? (/^(rollback|abort)/i.test(sql.trim()) ? "Rolled back" : "Committed") : null,
            result.columns ? countOf(result) : null,
            result.columns ? `${result.ms} ms` : null,
            result.note,
          ].filter(Boolean);
          entry.done((text.join(" · ") || "Done") + waits);
        }
      }
    } catch (thrown) {
      entry.fail(thrown);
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

  async function listSchemas(): Promise<void> {
    const { names, current } = await api.listDbSchemas(id);
    schema.replaceChildren(
      hasTransactions ? h("option", { value: "", text: "No schema" }) : "",
      ...names.map((name) => h("option", { value: name, text: schemaLabel(family, name) })),
    );
    schema.value = current ?? "";
  }

  /** `USE` and the like choose a schema too. The next statement runs in the one that is shown. */
  function follow(name: string): void {
    if (name === schema.value) return;
    if (!Array.from(schema.options).some((option) => option.value === name)) {
      schema.append(h("option", { value: name, text: schemaLabel(family, name) }));
    }
    schema.value = name;
    void complete();
  }

  /** Offers the names of the chosen schema while typing. */
  async function complete(): Promise<void> {
    if (!hasTransactions) return;
    const wanted = schema.value;
    const names = wanted ? await api.listDbNames(id, wanted).catch(() => ({})) : {};
    if (wanted === schema.value) view.dispatch({ effects: language.reconfigure(languageOf(names)) });
  }

  /** Statements of MongoDB look like JavaScript. */
  async function colour(): Promise<void> {
    if (family !== "mongodb") return;
    const support = await LanguageDescription.matchLanguageName(languages, "javascript")?.load();
    if (support) view.dispatch({ effects: language.reconfigure(support) });
  }

  render();
  return {
    element,
    async start() {
      view.focus();
      void colour().catch(() => {});
      const entry = log.start("Connecting…");
      try {
        await listSchemas();
        entry.done(
          !canWrite(source)
            ? "Connected, read-only"
            : hasTransactions
              ? "Connected. Changes wait for Commit."
              : "Connected. Changes are made at once: there is no Commit, and no way back.",
        );
        await complete();
      } catch (thrown) {
        entry.fail(thrown);
      }
    },
    focus: () => view.focus(),
    isBusy: async () => running || pending,
    state: () => "idle",
    disconnected() {
      pending = false;
      log.say("Disconnected. The next statement connects again.");
      render();
    },
    dispose() {
      disposed = true;
      stopped = true;
      void api.stopDbQuery(id, session, true).catch(() => {});
      view.destroy();
      element.remove();
    },
  };
}
