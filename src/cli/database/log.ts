import { errorMessage } from "../../api";
import { h } from "../../dom";

const MOST_ENTRIES = 200;
/** A submit can hold megabytes of values. */
const MOST_TEXT = 10_000;

/** One statement, or several that belong together, and what came of it. */
export interface LogEntry {
  /** Shows the statement and the time, as it is about to run. */
  sql(text: string): void;
  done(text: string): void;
  fail(thrown: unknown): void;
}

export interface Log {
  element: HTMLElement;
  start(text: string): LogEntry;
  say(text: string): void;
  fail(thrown: unknown): void;
}

/** What a tab has run, the newest at the bottom, like the output of a console. */
export function createLog(): Log {
  const element = h("div", {
    class: "db-log",
    role: "log",
    "aria-label": "Statements that ran",
    testid: "db-log",
    tabindex: "0",
  });

  function start(text: string): LogEntry {
    const statement = h("pre", { testid: "db-log-sql", hidden: true });
    const result = h("p", { testid: "db-status", text });
    const entry = h("div", {}, statement, result);
    const end = (): void => void (element.scrollTop = element.scrollHeight);
    element.append(entry);
    while (element.childElementCount > MOST_ENTRIES) element.firstElementChild!.remove();
    end();
    return {
      sql(full) {
        const now = new Date();
        entry.title = now.toLocaleString();
        const shown = full.length > MOST_TEXT ? `${full.slice(0, MOST_TEXT)}…` : full.trim();
        statement.replaceChildren(h("time", { text: now.toLocaleTimeString("en-GB") }), ` ${shown}`);
        statement.hidden = false;
        end();
      },
      done(said) {
        result.textContent = said;
        end();
      },
      fail(thrown) {
        result.classList.add("error");
        result.textContent = errorMessage(thrown);
        end();
      },
    };
  }

  return { element, start, say: (text) => void start(text), fail: (thrown) => start("").fail(thrown) };
}
