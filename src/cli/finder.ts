import { errorMessage } from "../api";
import { h } from "../dom";

export interface FinderItem {
  /** Shown before the text, such as the icon of a class. */
  badge?: string;
  text: string;
  /** Part of the text to point out. */
  mark?: RegExp | null;
  detail: string;
  open(): void;
}

export interface FinderSection {
  title: string | null;
  items: FinderItem[];
}

export interface FinderResult {
  sections: FinderSection[];
  note?: string;
}

export interface FinderOptions {
  title: string;
  placeholder: string;
  query: string;
  /** Options next to the query. They call `search` of the returned finder. */
  tools?: HTMLElement[];
  /** Waits this long for more typing. */
  delay: number;
  search(query: string): Promise<FinderResult>;
}

export interface Finder {
  search(): void;
}

function marked(text: string, mark: RegExp | null | undefined): Array<HTMLElement | string> {
  const found = mark ? mark.exec(text) : null;
  if (!found?.[0]) return [text];
  const end = found.index + found[0].length;
  return [text.slice(0, found.index), h("mark", { text: found[0] }), text.slice(end)];
}

/** A dialog with a field and a list of places to go to. Arrow keys choose, Enter opens. */
export function openFinder(host: HTMLElement, options: FinderOptions): Finder {
  const before = document.activeElement;
  let items: FinderItem[] = [];
  let rows: HTMLElement[] = [];
  let chosen = 0;
  let turn = 0;
  let timer = 0;

  const input = h("input", {
    type: "text",
    class: "finder-input",
    testid: "finder-input",
    placeholder: options.placeholder,
    "aria-label": options.title,
    autocomplete: "off",
    spellcheck: "false",
    value: options.query,
    on: { input: () => later() },
  });
  const list = h("div", { class: "finder-list", role: "listbox", testid: "finder-list" });
  const note = h("p", { class: "finder-note", role: "status", testid: "finder-note" });
  const box = h(
    "div",
    { class: "finder", role: "dialog", "aria-modal": "true", "aria-label": options.title, testid: "finder" },
    h("div", { class: "finder-head" }, h("strong", { text: options.title }), ...(options.tools ?? [])),
    input,
    list,
    note,
  );
  const overlay = h("div", {
    class: "overlay finder-overlay",
    on: {
      mousedown: (event) => {
        if (event.target === overlay) close(true);
      },
    },
  });
  overlay.append(box);

  function close(back: boolean): void {
    turn += 1;
    window.clearTimeout(timer);
    document.removeEventListener("keydown", onKey, true);
    overlay.remove();
    if (back && before instanceof HTMLElement) before.focus({ preventScroll: true });
  }

  function open(item: FinderItem | undefined): void {
    if (!item) return;
    close(false);
    item.open();
  }

  function choose(index: number): void {
    rows[chosen]?.setAttribute("aria-selected", "false");
    chosen = Math.max(0, Math.min(rows.length - 1, index));
    rows[chosen]?.setAttribute("aria-selected", "true");
    rows[chosen]?.scrollIntoView?.({ block: "nearest" });
  }

  function onKey(event: KeyboardEvent): void {
    // The input method uses these keys itself while it composes a word.
    if (event.isComposing) return;
    if (event.key === "Escape") close(true);
    else if (event.key === "ArrowDown") choose(chosen + 1);
    else if (event.key === "ArrowUp") choose(chosen - 1);
    else if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) {
      if (timer) search();
      else open(items[chosen]);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  function draw(result: FinderResult): void {
    items = result.sections.flatMap((section) => section.items);
    rows = items.map((item) =>
      h(
        "div",
        { class: "finder-row", role: "option", "aria-selected": "false", testid: "finder-row", on: { click: () => open(item) } },
        item.badge ? h("span", { class: `finder-badge ${item.badge.toLowerCase()}`, "aria-hidden": "true", text: item.badge }) : null,
        h("span", { class: "finder-text" }, ...marked(item.text, item.mark)),
        h("span", { class: "finder-detail", title: item.detail, text: item.detail }),
      ),
    );
    let index = 0;
    list.replaceChildren(
      ...result.sections.flatMap((section) => {
        const own = rows.slice(index, index + section.items.length);
        index += section.items.length;
        return own.length && section.title ? [h("h2", { text: section.title }), ...own] : own;
      }),
    );
    list.scrollTop = 0;
    note.textContent = result.note ?? "";
    choose(0);
  }

  async function run(): Promise<void> {
    const mine = (turn += 1);
    try {
      const result = await options.search(input.value);
      if (mine === turn) draw(result);
    } catch (thrown) {
      if (mine === turn) draw({ sections: [], note: errorMessage(thrown) });
    }
  }

  function search(): void {
    window.clearTimeout(timer);
    timer = 0;
    void run();
  }

  function later(): void {
    window.clearTimeout(timer);
    timer = window.setTimeout(search, options.delay);
  }

  document.addEventListener("keydown", onKey, true);
  host.append(overlay);
  input.focus();
  input.select();
  search();
  return { search };
}
