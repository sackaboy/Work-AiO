import type { Target } from "./api";
import { isWithin } from "./files";
import { openFinder } from "./finder";
import { keyOf } from "./spaces";

/** A line of code that the user wants to find again. */
export interface CodeBookmark {
  path: string;
  line: number;
  /** What was in the line, for the list. */
  text: string;
}

const KEY = "carson-cli.bookmarks";

const read = (): Record<string, CodeBookmark[]> => JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, CodeBookmark[]>;

export const bookmarksOf = (target: Target): CodeBookmark[] => read()[keyOf(target)] ?? [];

function change(target: Target, next: (bookmarks: CodeBookmark[]) => CodeBookmark[]): void {
  const all = read();
  const bookmarks = next(all[keyOf(target)] ?? []).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  if (bookmarks.length) all[keyOf(target)] = bookmarks;
  else delete all[keyOf(target)];
  localStorage.setItem(KEY, JSON.stringify(all));
}

/** Puts these in place of the ones that a file had. */
export const keepBookmarks = (target: Target, path: string, bookmarks: Array<Omit<CodeBookmark, "path">>): void =>
  change(target, (all) => [...all.filter((item) => item.path !== path), ...bookmarks.map((item) => ({ path, ...item }))]);

/** `from`, a file or a folder, becomes `to`, or is gone. */
export const moveBookmarks = (target: Target, from: string, to: string | null): void =>
  change(target, (all) =>
    all.flatMap((item) => (!isWithin(item.path, from) ? item : to === null ? [] : { ...item, path: to + item.path.slice(from.length) })),
  );

export function openBookmarks(host: HTMLElement, target: Target, openAt: (path: string, line: number) => void): void {
  openFinder(host, {
    title: "Bookmarks",
    placeholder: "Filter",
    query: "",
    delay: 50,
    async search(text) {
      const wanted = text.trim().toLowerCase();
      const items = bookmarksOf(target)
        .filter((item) => `${item.path} ${item.text}`.toLowerCase().includes(wanted))
        .map(({ path, line, text }) => ({ badge: "⚑", text: text || " ", detail: `${path}:${line}`, open: () => openAt(path, line) }));
      return {
        sections: [{ title: null, items }],
        note: items.length ? undefined : wanted ? "Nothing found." : "There are no bookmarks in this project. Press F3 in a line of code to set one.",
      };
    },
  });
}
