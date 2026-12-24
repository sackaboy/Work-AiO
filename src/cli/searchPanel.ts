import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  search,
  SearchQuery,
  setSearchQuery,
} from "@codemirror/search";
import { EditorSelection, type Extension, type SelectionRange, type StateEffect } from "@codemirror/state";
import { EditorView, keymap, type Panel, runScopeHandlers, type ViewUpdate } from "@codemirror/view";

import { h } from "../dom";

/** Counting stops here, as a letter may be in a large file very often. */
const MOST = 5000;

type Match = { from: number; to: number };

/** A match that is on screen stays where it is; another one is shown in the middle. */
function scrollToMatch(range: SelectionRange, view: EditorView): StateEffect<unknown> {
  // While replacing, the range is already one of the longer text to come.
  const { top, bottom } = view.lineBlockAt(Math.min(range.from, view.state.doc.length));
  const { scrollTop, clientHeight } = view.scrollDOM;
  const visible = top >= scrollTop && bottom <= scrollTop + clientHeight;
  return EditorView.scrollIntoView(range, { y: visible ? "nearest" : "center" });
}

function matchesOf(view: EditorView, query: SearchQuery): Match[] {
  const matches: Match[] = [];
  if (!query.valid) return matches;
  const cursor = query.getCursor(view.state);
  for (let next = cursor.next(); !next.done && matches.length <= MOST; next = cursor.next()) {
    matches.push({ from: next.value.from, to: next.value.to });
  }
  return matches;
}

function createPanel(view: EditorView): Panel {
  let query = getSearchQuery(view.state);
  let matches = matchesOf(view, query);

  const field = (testid: string, label: string): HTMLInputElement =>
    h("input", {
      type: "text",
      class: "find-field",
      testid,
      placeholder: label,
      "aria-label": label,
      autocomplete: "off",
      autocapitalize: "off",
      spellcheck: "false",
      on: { input: () => commit() },
    });
  const button = (testid: string, text: string, title: string, run: () => void, name = "finder-option"): HTMLButtonElement =>
    h("button", { type: "button", class: name, testid, title, "aria-label": title, text, on: { click: run } });
  const option = (testid: string, text: string, title: string): HTMLButtonElement => {
    const element = button(testid, text, title, () => {
      element.setAttribute("aria-pressed", String(!isOn(element)));
      commit();
    });
    return element;
  };
  const isOn = (element: HTMLElement): boolean => element.getAttribute("aria-pressed") === "true";

  const find = field("find-field", "Find");
  // CodeMirror gives this one the focus when the panel is asked for again.
  find.setAttribute("main-field", "true");
  const replacement = field("find-replace-field", "Replace with");
  const count = h("span", { class: "find-count", testid: "find-count", role: "status" });
  const matchCase = option("find-case", "Cc", "Match case");
  const word = option("find-word", "W", "Whole words");
  const regexp = option("find-regexp", ".*", "Regular expression");
  const previous = button("find-previous", "↑", "Previous match (⇧↩)", () => findPrevious(view));
  const next = button("find-next", "↓", "Next match (↩)", () => findNext(view));
  const replaceOne = button("find-replace", "Replace", "Replace this match (↩)", () => replaceNext(view), "button small");
  const replaceEach = button("find-replace-all", "Replace all", "Replace all matches", () => replaceAll(view), "button small");
  const replaceRow = h(
    "div",
    { class: "find-row", testid: "find-replace-row", hidden: true },
    h("div", { class: "find-box" }, replacement),
    replaceOne,
    replaceEach,
  );
  const toggle = button("find-toggle-replace", "›", "Show or hide replace", () => {
    replaceRow.hidden = !replaceRow.hidden;
    toggle.setAttribute("aria-expanded", String(!replaceRow.hidden));
    (replaceRow.hidden ? find : replacement).focus();
  }, "finder-option find-toggle");
  toggle.setAttribute("aria-expanded", "false");

  const dom = h(
    "div",
    {
      class: "find-panel",
      testid: "find-panel",
      on: {
        keydown: onKey,
        // The field keeps the focus, so Enter goes on working after a click.
        mousedown: (event) => {
          if ((event.target as Element).closest("button")) event.preventDefault();
        },
      },
    },
    toggle,
    h(
      "div",
      { class: "find-rows" },
      h(
        "div",
        { class: "find-row" },
        h("div", { class: "find-box" }, find, count),
        matchCase,
        word,
        regexp,
        previous,
        next,
        button("find-close", "×", "Close (Esc)", () => closeSearchPanel(view)),
      ),
      replaceRow,
    ),
  );

  function onKey(event: KeyboardEvent): void {
    // The input method uses these keys itself while it composes a word.
    if (event.isComposing) return;
    if (runScopeHandlers(view, event, "search-panel")) event.preventDefault();
    else if (event.key === "Enter" && event.target === find) {
      event.preventDefault();
      (event.shiftKey ? findPrevious : findNext)(view);
    } else if (event.key === "Enter" && event.target === replacement) {
      event.preventDefault();
      replaceNext(view);
    }
  }

  /** Looks for what is in the fields now, and goes to the match at the cursor or the first one after it. */
  function commit(): void {
    const asked = new SearchQuery({
      search: find.value,
      replace: replacement.value,
      caseSensitive: isOn(matchCase),
      wholeWord: isOn(word),
      regexp: isOn(regexp),
      // Otherwise `\n` in the code could not be found.
      literal: !isOn(regexp),
    });
    const sameSearch = asked.eq(new SearchQuery({ ...specOf(query), replace: asked.replace }));
    view.dispatch({ effects: setSearchQuery.of(asked) });
    if (sameSearch || !matches.length) return;
    const { from } = view.state.selection.main;
    const match = matches.find((each) => each.from >= from) ?? matches[0];
    const selection = EditorSelection.range(match.from, match.to);
    view.dispatch({ selection, effects: scrollToMatch(selection, view), userEvent: "select.search" });
  }

  function showQuery(): void {
    if (find.value !== query.search) find.value = query.search;
    if (replacement.value !== query.replace) replacement.value = query.replace;
    matchCase.setAttribute("aria-pressed", String(query.caseSensitive));
    word.setAttribute("aria-pressed", String(query.wholeWord));
    regexp.setAttribute("aria-pressed", String(query.regexp));
  }

  function showCount(): void {
    const { from, to } = view.state.selection.main;
    const at = matches.findIndex((match) => match.from === from && match.to === to) + 1;
    const total = matches.length > MOST ? `${MOST}+` : String(matches.length);
    const none = query.search !== "" && !matches.length;
    count.textContent = none ? (query.valid ? "No results" : "Invalid regex") : query.search ? (at ? `${at}/${total}` : total) : "";
    count.classList.toggle("none", none);
    for (const element of [previous, next, replaceOne, replaceEach]) element.disabled = !matches.length;
  }

  showQuery();
  showCount();
  return {
    dom,
    top: true,
    mount: () => find.select(),
    update(update: ViewUpdate) {
      const now = getSearchQuery(update.state);
      const changed = !now.eq(query);
      if (changed) {
        query = now;
        showQuery();
      }
      if (changed || update.docChanged) matches = matchesOf(view, query);
      if (changed || update.docChanged || update.selectionSet) showCount();
    },
  };
}

const specOf = ({ search, caseSensitive, wholeWord, regexp, literal }: SearchQuery) => ({
  search,
  caseSensitive,
  wholeWord,
  regexp,
  literal,
});

/** Opens with the selected text, unless that is more than one line: then it is not what to look for. */
function open(view: EditorView): boolean {
  const { from, to } = view.state.selection.main;
  const before = getSearchQuery(view.state);
  openSearchPanel(view);
  if (to > view.state.doc.lineAt(from).to) {
    const search = before.search.includes("\n") ? "" : before.search;
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ ...specOf(before), replace: before.replace, search })) });
  }
  return true;
}

/** Find and replace in the open file, above the code. */
export function findInFile(): Extension {
  return [
    search({ top: true, literal: true, createPanel, scrollToMatch }),
    keymap.of([{ key: "Mod-f", scope: "editor search-panel", run: open }]),
    EditorView.theme({
      ".cm-panels.cm-panels-top": { backgroundColor: "transparent", color: "inherit", borderBottom: "1px solid var(--border)" },
      ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "#6b4a10" },
    }),
  ];
}
