import { errorMessage } from "../api";
import { h } from "../dom";
import type { SearchMatch, SearchResult } from "./api";
import { parentOf, titleOf } from "./links";

const DELAY_MS = 200;
const HINT = "All words must occur, with or without accents. Also: \"exact words\", -without, tag:name, path:folder, file:name";

export interface SearchView {
  element: HTMLElement;
  /** Puts the cursor in the field; with `query`, searches for that. */
  open(query?: string): void;
  /** Searches again, as notes may have changed. */
  refresh(): void;
  clear(): void;
}

const marked = ({ text, from, to }: SearchMatch): Array<Node | string> => [text.slice(0, from), h("mark", { text: text.slice(from, to) }), text.slice(to)];

/** Finds words in all notes of the vault. */
export function createSearch(search: (query: string) => Promise<SearchResult>, onOpen: (path: string, line: number | null) => void): SearchView {
  const input = h("input", {
    type: "search",
    class: "space-search",
    testid: "search-input",
    placeholder: "Search in all notes",
    "aria-label": "Search in all notes",
    title: HINT,
    autocomplete: "off",
    spellcheck: "false",
    on: {
      input: () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => void run(), DELAY_MS);
      },
    },
  });
  const note = h("p", { class: "changes-note", role: "status", testid: "search-note", text: HINT });
  const list = h("div", { class: "side-list search-hits", testid: "search-hits" });
  const element = h("div", { class: "side-view", testid: "search-view" }, h("div", { class: "search-row" }, input), note, list);
  let timer = 0;
  let turn = 0;

  async function run(): Promise<void> {
    window.clearTimeout(timer);
    const mine = (turn += 1);
    const query = input.value.trim();
    if (!query) {
      note.textContent = HINT;
      list.replaceChildren();
      return;
    }
    let found: SearchResult;
    try {
      found = await search(query);
    } catch (thrown) {
      if (mine !== turn) return;
      note.textContent = errorMessage(thrown);
      list.replaceChildren();
      return;
    }
    if (mine !== turn) return;
    const { total, hits } = found;
    note.textContent = total === 0 ? "Nothing found." : `${total} ${total === 1 ? "note" : "notes"}${total > hits.length ? `, the first ${hits.length} are shown` : ""}`;
    const top = list.scrollTop;
    list.replaceChildren(
      ...hits.map((hit) =>
        h(
          "div",
          { class: "search-hit" },
          h(
            "button",
            {
              type: "button",
              class: "change search-title",
              testid: "search-title",
              title: hit.path,
              on: { click: () => onOpen(hit.path, hit.matches[0]?.line ?? null) },
            },
            h("span", { class: "change-name", text: titleOf(hit.path) }),
            h("span", { class: "change-folder", text: parentOf(hit.path) }),
            hit.count ? h("span", { class: "changes-count", text: String(hit.count) }) : null,
          ),
          ...hit.matches.map((match) =>
            h("button", { type: "button", class: "search-line", testid: "search-line", on: { click: () => onOpen(hit.path, match.line) } }, ...marked(match)),
          ),
        ),
      ),
    );
    list.scrollTop = top;
  }

  return {
    element,
    open(query) {
      if (query !== undefined) {
        input.value = query;
        void run();
      }
      input.focus();
      input.select();
    },
    refresh() {
      if (input.value.trim()) void run();
    },
    clear() {
      input.value = "";
      void run();
    },
  };
}
