import { h } from "../dom";
import type { CliApi, Hit, Names, SymbolResult, Target, TextQuery } from "./api";
import { type FinderItem, type FinderResult, openFinder } from "./finder";
import { bestEndpoints, bestMatches, endpointQuery } from "./match";

/** Opens a file, at a place when one is given. */
export type OpenAt = (path: string, line?: number, column?: number) => void;

const LIMIT = 60;
const fileName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const folderName = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const hitItem = (hit: Hit, mark: RegExp | null, openAt: OpenAt): FinderItem => ({
  text: hit.text,
  mark,
  detail: `${fileName(hit.path)}:${hit.line}  ${folderName(hit.path)}`,
  open: () => openAt(hit.path, hit.line, hit.column),
});

// ---------- find in files ----------

/** Kept for the next time, like the field in IntelliJ. */
let lastQuery: TextQuery = { text: "", case_sensitive: false, words: false, regex: false, files: "" };

function markOf(query: TextQuery): RegExp | null {
  try {
    const source = query.regex ? query.text : escaped(query.text);
    return new RegExp(query.words ? `\\b(?:${source})\\b` : source, query.case_sensitive ? "u" : "iu");
  } catch {
    return null;
  }
}

export function openTextSearch(host: HTMLElement, api: CliApi, target: Target, selection: string, openAt: OpenAt): void {
  const option = (name: "case_sensitive" | "words" | "regex", text: string, title: string): HTMLElement =>
    h("button", {
      type: "button",
      class: "finder-option",
      testid: `find-${name}`,
      title,
      "aria-pressed": String(lastQuery[name]),
      text,
      on: {
        click: (event) => {
          lastQuery = { ...lastQuery, [name]: !lastQuery[name] };
          (event.currentTarget as HTMLElement).setAttribute("aria-pressed", String(lastQuery[name]));
          finder.search();
        },
      },
    });
  const files = h("input", {
    type: "text",
    class: "finder-files",
    testid: "find-files",
    placeholder: "Files: *.java, !*Test.java",
    "aria-label": "Files to search",
    autocomplete: "off",
    spellcheck: "false",
    value: lastQuery.files,
    on: {
      change: () => {
        lastQuery = { ...lastQuery, files: files.value };
        finder.search();
      },
    },
  });
  const finder = openFinder(host, {
    title: "Find in Files",
    placeholder: "Text to find",
    query: selection || lastQuery.text,
    tools: [
      option("case_sensitive", "Cc", "Match case"),
      option("words", "W", "Whole words"),
      option("regex", ".*", "Regular expression"),
      files,
    ],
    delay: 250,
    async search(text): Promise<FinderResult> {
      lastQuery = { ...lastQuery, text, files: files.value };
      if (!text) return { sections: [], note: "Type to search in all files of the project." };
      const query = lastQuery;
      const { hits, more } = await api.searchText(target, query);
      const inFiles = new Set(hits.map((hit) => hit.path)).size;
      const mark = markOf(query);
      return {
        sections: [{ title: null, items: hits.map((hit) => hitItem(hit, mark, openAt)) }],
        note: hits.length ? `${hits.length}${more ? "+" : ""} matches in ${inFiles}${more ? "+" : ""} files` : "Nothing found.",
      };
    },
  });
}

// ---------- search everywhere ----------

const SCOPES = ["All", "Classes", "Files", "Symbols", "Endpoints"] as const;
type Scope = (typeof SCOPES)[number];

export function openEverywhere(host: HTMLElement, api: CliApi, target: Target, recent: string[], openAt: OpenAt): void {
  let scope: Scope = "All";
  let names: Promise<Names> | null = null;
  const tabs = SCOPES.map((name) =>
    h("button", {
      type: "button",
      class: "finder-option",
      testid: `scope-${name.toLowerCase()}`,
      "aria-pressed": String(name === scope),
      text: name,
      on: {
        click: () => {
          scope = name;
          for (const [index, tab] of tabs.entries()) tab.setAttribute("aria-pressed", String(SCOPES[index] === scope));
          finder.search();
        },
      },
    }),
  );
  const fileItem = (path: string, line?: number): FinderItem => ({
    badge: "F",
    text: fileName(path),
    detail: folderName(path),
    open: () => openAt(path, line),
  });
  const finder = openFinder(host, {
    title: "Search Everywhere",
    placeholder: "OrSeIm, App.ts:20 or POST /orders/{}/cancel",
    query: "",
    tools: tabs,
    delay: 120,
    async search(text): Promise<FinderResult> {
      const [, wanted, line] = /^(.*?)(?::(\d+))?$/.exec(text.trim()) ?? ["", "", undefined];
      const at = line ? Number(line) : undefined;
      if (!wanted) {
        return { sections: [{ title: "Open files", items: recent.map((path) => fileItem(path)) }], note: "Type a name." };
      }
      names ??= api.listNames(target);
      const shows = (name: Scope): boolean => scope === "All" || scope === name;
      const limit = scope === "All" ? 12 : LIMIT;
      // With a slash the folder counts too, or it is the path of an endpoint.
      const byPath = wanted.includes("/");
      const endpoint = endpointQuery(text);
      const byEndpoint = scope === "Endpoints" || (scope === "All" && (byPath || endpoint.method !== ""));
      const [all, symbols] = await Promise.all([
        names.catch((error) => {
          names = null;
          throw error;
        }),
        // Shorter names would match nearly every line.
        shows("Symbols") && !byPath && wanted.length > 2 ? api.searchSymbols(target, wanted) : [],
      ]);
      const matchingFiles = byPath
        ? all.files.filter((path) => path.toLowerCase().includes(wanted.toLowerCase())).slice(0, limit)
        : bestMatches(all.files, wanted, fileName, limit);
      const place = (item: { path: string; line: number }): string => `${fileName(item.path)}:${item.line}  ${folderName(item.path)}`;
      const sections = [
        {
          title: "Endpoints",
          items: !byEndpoint
            ? []
            : bestEndpoints(all.endpoints, endpoint, limit).map((item) => ({
                badge: "E",
                text: `${item.method} ${item.url}`,
                // Short, as the end of a long path tells the most.
                detail: `${item.client ? "Feign client  " : ""}${fileName(item.path)}:${item.line}`,
                open: () => openAt(item.path, item.line),
              })),
        },
        {
          title: "Classes",
          items: !shows("Classes") || byPath
            ? []
            : bestMatches(all.types, wanted, (item) => item.name, limit).map((item) => ({
                badge: "C",
                text: item.name,
                detail: place(item),
                open: () => openAt(item.path, at ?? item.line),
              })),
        },
        { title: "Files", items: shows("Files") ? matchingFiles.map((path) => fileItem(path, at)) : [] },
        {
          title: "Symbols",
          items: symbols.slice(0, limit).map((item) => ({
            badge: "m",
            text: item.name,
            detail: place(item),
            open: () => openAt(item.path, item.line),
          })),
        },
      ];
      return { sections, note: sections.some((section) => section.items.length) ? undefined : "Nothing found." };
    },
  });
}

// ---------- declarations and usages ----------

export function openSymbolList(
  host: HTMLElement,
  name: string,
  result: SymbolResult,
  parts: Array<"definitions" | "implementations" | "usages">,
  openAt: OpenAt,
): void {
  const titles = {
    definitions: "Declarations",
    implementations: "Implementations",
    usages: result.total > result.usages.length ? `Usages (first ${result.usages.length} of ${result.total})` : "Usages",
  };
  const mark = new RegExp(`(?<![\\p{L}\\p{N}_$])${escaped(name)}(?![\\p{L}\\p{N}_$])`, "u");
  openFinder(host, {
    title: name,
    placeholder: "Filter",
    query: "",
    delay: 50,
    async search(text) {
      const wanted = text.trim().toLowerCase();
      const sections = parts.map((part) => ({
        title: `${titles[part]} · ${result[part].length}`,
        items: result[part]
          .filter((hit) => `${hit.path} ${hit.text}`.toLowerCase().includes(wanted))
          .map((hit) => hitItem(hit, mark, openAt)),
      }));
      return { sections, note: sections.some((section) => section.items.length) ? undefined : "Nothing found." };
    },
  });
}

/** Test support: forgets the query of the last search. */
export function resetTextSearch(): void {
  lastQuery = { text: "", case_sensitive: false, words: false, regex: false, files: "" };
}
