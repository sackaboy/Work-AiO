import { h } from "../dom";
import type { Backlink, Overview } from "./api";
import { headingsOf, parentOf, titleOf } from "./links";

export type SideTab = "backlinks" | "outline" | "tags";
const LABELS: Record<SideTab, string> = { backlinks: "Backlinks", outline: "Outline", tags: "Tags" };

export interface SideOptions {
  onOpen(path: string, line: number): void;
  /** Goes to a line of the note that is open. */
  onLine(line: number): void;
  onTag(tag: string): void;
  onTab(tab: SideTab): void;
}

export interface SidePanel {
  element: HTMLElement;
  tab(): SideTab;
  showBacklinks(backlinks: Backlink[] | null): void;
  /** Nothing when no note is open. */
  showOutline(text: string | null): void;
  showTags(notes: Overview["notes"]): void;
}

/** What belongs to the open note, and the tags of the vault. */
export function createSidePanel(start: SideTab, options: SideOptions): SidePanel {
  let tab = start;
  const list = (name: SideTab): HTMLElement => h("div", { class: "side-list", testid: `side-${name}` });
  const lists: Record<SideTab, HTMLElement> = { backlinks: list("backlinks"), outline: list("outline"), tags: list("tags") };
  const buttons = (Object.keys(LABELS) as SideTab[]).map((name) =>
    h("button", { type: "button", class: "side-tab", role: "tab", testid: `tab-${name}`, data: { tab: name }, text: LABELS[name], on: { click: () => choose(name) } }),
  );
  const element = h("aside", { class: "changes note-side", testid: "note-side" }, h("div", { class: "side-tabs", role: "tablist" }, ...buttons), ...Object.values(lists));
  const empty = (text: string): HTMLElement => h("p", { class: "changes-note", text });

  function update(): void {
    for (const button of buttons) {
      button.classList.toggle("active", button.dataset.tab === tab);
      button.setAttribute("aria-selected", String(button.dataset.tab === tab));
    }
    for (const [name, list] of Object.entries(lists)) list.hidden = name !== tab;
  }

  function choose(next: SideTab): void {
    tab = next;
    update();
    options.onTab(tab);
  }

  update();
  return {
    element,
    tab: () => tab,
    showBacklinks(backlinks) {
      const list = lists.backlinks;
      if (!backlinks?.length) {
        list.replaceChildren(empty(backlinks ? "No other note links here." : "Open a note to see what links to it."));
        return;
      }
      list.replaceChildren(
        ...backlinks.map(({ path, lines }) =>
          h(
            "div",
            { class: "search-hit" },
            h(
              "button",
              { type: "button", class: "change search-title", testid: "backlink", title: path, on: { click: () => options.onOpen(path, lines[0].line) } },
              h("span", { class: "change-name", text: titleOf(path) }),
              h("span", { class: "change-folder", text: parentOf(path) }),
            ),
            ...lines.map(({ line, text }) =>
              h("button", { type: "button", class: "search-line", on: { click: () => options.onOpen(path, line) }, text }),
            ),
          ),
        ),
      );
    },
    showOutline(text) {
      const headings = text === null ? [] : headingsOf(text);
      const top = Math.min(...headings.map((heading) => heading.level));
      lists.outline.replaceChildren(
        ...(headings.length
          ? headings.map((heading) =>
              h("button", {
                type: "button",
                class: "change outline-row",
                testid: "outline-row",
                style: `padding-left: ${8 + (heading.level - top) * 14}px`,
                text: heading.text,
                on: { click: () => options.onLine(heading.line) },
              }),
            )
          : [empty(text === null ? "Open a note to see its headings." : "This note has no headings.")]),
      );
    },
    showTags(notes) {
      const counts = new Map<string, { name: string; count: number }>();
      for (const tag of notes.flatMap((note) => note.tags)) {
        const known = counts.get(tag.toLowerCase());
        if (known) known.count += 1;
        else counts.set(tag.toLowerCase(), { name: tag, count: 1 });
      }
      const rows = [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
      lists.tags.replaceChildren(
        ...(rows.length
          ? rows.map(({ name, count }) =>
              h(
                "button",
                { type: "button", class: "change", testid: "tag-row", on: { click: () => options.onTag(name) } },
                h("span", { class: "change-name", text: `#${name}` }),
                h("span", { class: "changes-count", text: String(count) }),
              ),
            )
          : [empty("No tags yet.")]),
      );
    },
  };
}
