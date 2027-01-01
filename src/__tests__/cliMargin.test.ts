// @vitest-environment jsdom
import { foldable } from "@codemirror/language";
import { EditorState, Text } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CliApi, Space, Target } from "../cli/api";
import { createCliApp } from "../cli/app";
import type { Blame } from "../cli/blame";
import { bookmarksOf } from "../cli/bookmarks";
import { lineChanges } from "../cli/lineChanges";
import type { Manifest } from "../cli/plugins/api";
import { all, byId, click, flush, maybe } from "./helpers";

let root: HTMLElement;

beforeEach(() => {
  localStorage.clear();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.body.innerHTML = '<div id="cli"></div>';
  root = document.querySelector<HTMLElement>("#cli")!;
});

const JAVA = "package a;\n\n@Service\nclass Shop {\n  int size;\n\n  void open() {\n    size = 1;\n  }\n}\n";
const GO = "package a\n\ntype Shop struct {\n\tsize int\n}\n\ntype Opener interface {\n\tOpen()\n}\n\nfunc Open() {\n\tprintln()\n}\n";
const TARGET: Target = { spaceId: 1, project: null };
const commit = (id: string, author: string) => ({ id: id.repeat(40), author, time: 1_700_000_000, subject: `${author} did it` });
const plugin = {
  id: "github.com/a/java", name: "Java", description: "", enabled: true, version: "v1.0.0", problem: null,
  manifest: { name: "Java", description: "", themes: [], icons: {}, commands: [], menus: [], checks: [], sources: [], panels: [], breakpoints: ["*.java"] } as Manifest,
};

async function openApp(blame: Blame | null = { commits: [commit("a", "An"), commit("b", "Bình")], runs: [[6, 0], [4, 1]] }) {
  const texts: Record<string, string> = { "Shop.java": JAVA, "shop.go": GO, "a.txt": Array.from({ length: 60 }, (_, line) => `line ${line + 1}`).join("\n") };
  let stops: number[] = [7];
  const api = {
    listSpaces: async () => [{ id: 1, kind: "project", missing: false, name: "one", path: "~/one", branch: "main", pinned: false, projects: [] } as Space],
    listTools: async () => ["shell"],
    listChats: async () => ({ chats: [], problem: null }),
    listChanges: async () => ({ repository: true, branch: "main", files: [], total: 0 }),
    listDirectory: async () => ({ entries: Object.keys(texts).map((name) => ({ name, path: name, folder: false })), total: 3 }),
    readFile: async (_target: Target, path: string) => {
      if (!(path in texts)) throw "this file no longer exists";
      return { text: texts[path], version: texts[path] };
    },
    writeFile: vi.fn(async (_target: Target, path: string, text: string) => (texts[path] = text)),
    listPlugins: async () => [plugin],
    formatCode: vi.fn(async (_target: Target, _path: string, text: string) => text),
    readBlame: vi.fn(async (..._args: unknown[]) => blame),
    readBreakpoints: vi.fn(async () => stops),
    setBreakpoints: vi.fn(async (_target: Target, _path: string, lines: number[]) => void (stops = lines)),
  };
  localStorage.setItem("carson-cli.changes", "files");
  await createCliApp(root, api as unknown as CliApi).ready;
  await flush();
  return Object.assign(api, { texts });
}

async function openFile(name: string): Promise<EditorView> {
  all(root, "tree-file").find((item) => item.dataset.id === name)!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
  await flush();
  return shown();
}
const shown = (): EditorView => EditorView.findFromDOM(root.querySelector<HTMLElement>(".editor-pane:not([hidden])")!)!;
const press = (view: EditorView, key: string, more: KeyboardEventInit = {}): boolean =>
  runScopeHandlers(view, new KeyboardEvent("keydown", { key, ...more }), "editor");
const lineOf = (view: EditorView): number => view.state.doc.lineAt(view.state.selection.main.head).number;
const goTo = (view: EditorView, line: number): void => view.dispatch({ selection: { anchor: view.state.doc.line(line).from } });
const authors = (view: EditorView): Array<[number, string]> =>
  Array.from(view.contentDOM.querySelectorAll('[data-testid="code-author"]'), (element) => [view.state.doc.lineAt(view.posAtDOM(element)).number, element.textContent!]);
const tabMenu = (): void => void all(root, "tab").at(-1)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
const save = async (): Promise<void> => {
  click(root.querySelector<HTMLElement>('.editor-pane:not([hidden]) [data-testid="editor-save"]')!);
  await flush();
};

describe("Authors", () => {
  it("are behind each class and function: who wrote most of it, and how many others", async () => {
    await openApp();
    const view = await openFile("Shop.java");
    // The empty line does not count, and the annotation is not where the name is.
    expect(authors(view)).toEqual([[4, "Bình +1"], [7, "Bình"]]);

    // Edits move them along, and only a save asks git again.
    view.dispatch({ changes: { from: 0, insert: "// new\n" } });
    expect(authors(view)).toEqual([[5, "Bình +1"], [8, "Bình"]]);
  });

  it("tell what is not committed, and are not there when they are turned off", async () => {
    const api = await openApp({ commits: [commit("a", "An")], runs: [[7, 0], [1, null], [2, 0]] });
    expect(authors(await openFile("Shop.java"))).toEqual([[4, "An *"], [7, "An *"]]);

    click(byId(root, "open-settings"));
    await flush();
    byId<HTMLInputElement>(root, "show-authors").click();
    await flush();
    expect(authors(shown())).toEqual([]);
    expect(api.readBlame).toHaveBeenCalledTimes(1);
  });

  it("of each line are shown and hidden from the menu", async () => {
    await openApp();
    const view = await openFile("Shop.java");
    expect(view.dom.classList.contains("annotated")).toBe(false);
    tabMenu();
    click(byId(root, "annotate"));
    await flush();
    expect(view.dom.classList.contains("annotated")).toBe(true);
    const lines = all(view.dom, "blame").filter((item) => item.title);
    expect(lines.some((item) => item.title.startsWith("Bình did it"))).toBe(true);
    tabMenu();
    expect(byId(root, "annotate").textContent).toBe("Close annotations");
    click(byId(root, "annotate"));
    expect(view.dom.classList.contains("annotated")).toBe(false);
  });

  it("say so when git does not know the file", async () => {
    await openApp(null);
    const view = await openFile("Shop.java");
    expect(authors(view)).toEqual([]);
    expect(byId(root, "editor-status").textContent).toBe("");
    tabMenu();
    click(byId(root, "annotate"));
    await flush();
    expect(byId(root, "editor-status").textContent).toContain("Git does not know this file");
  });
});

describe("Breakpoints", () => {
  it("are set and removed at the cursor, and follow the code", async () => {
    const api = await openApp();
    const view = await openFile("Shop.java");
    expect(all(view.dom, "line-breakpoint").length).toBeGreaterThan(0);
    goTo(view, 8);
    // "Mod" is Ctrl where the tests run.
    expect(press(view, "F8", { ctrlKey: true })).toBe(true);
    expect(api.setBreakpoints).toHaveBeenLastCalledWith(TARGET, "Shop.java", [7, 8]);

    view.dispatch({ changes: { from: 0, insert: "// one\n// two\n" } });
    expect(api.setBreakpoints).toHaveBeenCalledTimes(1);
    await save();
    expect(api.setBreakpoints).toHaveBeenLastCalledWith(TARGET, "Shop.java", [9, 10]);
    press(view, "F8", { ctrlKey: true });
    expect(api.setBreakpoints).toHaveBeenLastCalledWith(TARGET, "Shop.java", [9]);
  });

  it("are only for files that a debugger can stop in", async () => {
    const api = await openApp();
    const view = await openFile("a.txt");
    expect(api.readBreakpoints).not.toHaveBeenCalled();
    press(view, "F8", { ctrlKey: true });
    expect(api.setBreakpoints).not.toHaveBeenCalled();
  });
});

describe("Marks in a file that is changed as a whole", () => {
  const reload = async (): Promise<void> => {
    window.dispatchEvent(new Event("focus"));
    click(all(root, "tab").at(-1)!);
    await flush();
  };
  const bookmarks = (): number[] => bookmarksOf(TARGET).map(({ line }) => line);

  async function withBookmarks(lines: number[]) {
    const api = await openApp();
    const view = await openFile("a.txt");
    for (const line of lines) {
      goTo(view, line);
      press(view, "F3");
    }
    expect(bookmarks()).toEqual(lines);
    return { api, view };
  }

  it("stay with their lines when another program changes some around them", async () => {
    const { api } = await withBookmarks([10, 50]);
    const lines = api.texts["a.txt"].split("\n");
    api.texts["a.txt"] = ["new", lines[0], "changed", ...lines.slice(2, 57), "changed too", ...lines.slice(58)].join("\n");
    await reload();
    expect(bookmarksOf(TARGET)).toEqual([{ path: "a.txt", line: 11, text: "line 10" }, { path: "a.txt", line: 51, text: "line 50" }]);
  });

  it("stay when the line ends become others", async () => {
    const { api } = await withBookmarks([10, 50]);
    api.texts["a.txt"] = api.texts["a.txt"].replaceAll("\n", "\r\n");
    await reload();
    expect(bookmarks()).toEqual([10, 50]);
  });

  it("stay when the code is laid out anew", async () => {
    const api = await openApp();
    const view = await openFile("Shop.java");
    api.formatCode.mockImplementation(async (_target, _path, text) => text.replace(/^( +)/gm, "$1$1").replace("package a;", "package a;\n"));
    goTo(view, 8);
    press(view, "F8", { ctrlKey: true });
    tabMenu();
    click(byId(root, "reformat-file"));
    await flush();
    await save();
    expect(api.setBreakpoints).toHaveBeenLastCalledWith(TARGET, "Shop.java", [8, 9]);
  });

  it("stay where edits moved them when another theme or plugin is chosen", async () => {
    const { view } = await withBookmarks([10]);
    view.dispatch({ changes: { from: 0, insert: "a\nb\n" } });
    click(byId(root, "open-settings"));
    await flush();
    byId<HTMLInputElement>(root, "plugin-toggle").click();
    await flush();
    byId(root, "dialog").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
    await save();
    expect(bookmarks()).toEqual([12]);
  });
});

describe("Changes line by line", () => {
  it("make one text into the other, whatever they are", () => {
    // Always the same numbers, so that a failure can be seen again.
    let seed = 7;
    const random = (below: number): number => (seed = (seed * 48271) % 2147483647) % below;
    const text = (): string[] => Array.from({ length: random(9) + 1 }, () => ["", "a", "b", " a", "ab", "}", "😀"][random(7)]);
    for (let round = 0; round < 3000; round += 1) {
      const [before, after] = [Text.of(text()), Text.of(text())];
      const state = EditorState.create({ doc: before });
      const made = state.changes(lineChanges(before, after)).apply(before);
      expect(made.toJSON(), JSON.stringify([before.toJSON(), after.toJSON()])).toEqual(after.toJSON());
    }
    expect(lineChanges(Text.of(["a", "b"]), Text.of(["a", "b"]))).toEqual([]);
  });
});

describe("Bookmarks", () => {
  it("are kept, listed and gone to", async () => {
    await openApp();
    const view = await openFile("a.txt");
    goTo(view, 40);
    press(view, "F3");
    goTo(view, 3);
    press(view, "F3");
    expect(bookmarksOf(TARGET)).toEqual([{ path: "a.txt", line: 3, text: "line 3" }, { path: "a.txt", line: 40, text: "line 40" }]);
    press(view, "F3");
    expect(bookmarksOf(TARGET).map(({ line }) => line)).toEqual([40]);

    await openFile("Shop.java");
    press(shown(), "F3", { ctrlKey: true });
    await vi.waitFor(() => expect(root.textContent).toContain("a.txt:40"));
    byId(root, "finder-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await flush();
    expect(lineOf(shown())).toBe(40);
  });
});

describe("Cmd+[ and Cmd+]", () => {
  const go = async (key: string): Promise<void> => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key, metaKey: true, bubbles: true, cancelable: true }));
    await flush();
  };
  const place = (): string => `${byId(root, "project-name").textContent} ${root.querySelector('[role="tab"][aria-selected="true"] .tab-title')?.textContent} ${lineOf(shown())}`;

  it("go back to where the user was and forward again, also to a closed file", async () => {
    await openApp();
    const text = await openFile("a.txt");
    goTo(text, 30);
    await openFile("Shop.java");
    goTo(shown(), 7);
    await openFile("shop.go");
    expect(place()).toBe("one shop.go 1");

    await go("[");
    expect(place()).toBe("one Shop.java 7");
    await go("[");
    expect(place()).toBe("one a.txt 30");
    await go("[");
    expect(place()).toBe("one a.txt 30");
    await go("]");
    expect(place()).toBe("one Shop.java 7");
    await go("]");
    expect(place()).toBe("one shop.go 1");
    await go("]");
    expect(place()).toBe("one shop.go 1");

    click(all(root, "tab-close")[2]);
    await flush();
    expect(all(root, "tab")).toHaveLength(2);
    await go("[");
    expect(place()).toBe("one shop.go 1");
  });

  it("do nothing behind a dialog", async () => {
    await openApp();
    await openFile("a.txt");
    await openFile("shop.go");
    click(byId(root, "open-settings"));
    await go("[");
    expect(place()).toBe("one shop.go 1");
    expect(maybe(root, "dialog")).not.toBeNull();
  });
});

describe("Folding", () => {
  const folds = (view: EditorView): number[] => {
    const lines: number[] = [];
    for (let number = 1; number <= view.state.doc.lines; number += 1) {
      const line = view.state.doc.line(number);
      if (foldable(view.state, line.from, line.to)) lines.push(number);
    }
    return lines;
  };

  it("is there for the classes and functions of Java and Go", async () => {
    await openApp();
    expect(folds(await openFile("Shop.java"))).toEqual([4, 7]);
    expect(folds(await openFile("shop.go"))).toEqual([3, 7, 11]);
  });
});
