// @vitest-environment jsdom
import { acceptCompletion, currentCompletions, startCompletion } from "@codemirror/autocomplete";
import { diagnosticCount } from "@codemirror/lint";
import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CliApi, Space, SymbolResult, Target } from "../cli/api";
import { createCliApp } from "../cli/app";
import type { Manifest, Plugin } from "../cli/plugins/api";
import { all, byId, click, draftKept, flush } from "./helpers";

let root: HTMLElement;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("carson-cli.authors", "off");
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.body.innerHTML = '<div id="cli"></div>';
  root = document.querySelector<HTMLElement>("#cli")!;
});

const ID = "github.com/a/java";
const TEXT = "package a;\n\nclass Shop {\n  void open() {\n    \n  }\n}\n";
const NOTHING: SymbolResult = { definitions: [], certain: false, implementations: [], usages: [], total: 0 };
type Question = { do: string; text: string; path: string; offset?: number };

async function openApp(answer: (question: Question) => unknown, checks: Manifest["checks"] = []) {
  const manifest = {
    name: "Java", description: "", themes: [], icons: {}, commands: [], menus: [], checks, sources: [], panels: [],
    service: { title: "Java", run: ["serve"], files: ["*.java"], gives: ["problems", "completions", "source"] },
  } as Manifest;
  const plugins: Plugin[] = [{ id: ID, name: "Java", description: "", enabled: true, version: "v1.0.0", problem: null, manifest }];
  const api = {
    listSpaces: async () => [{ id: 1, kind: "project", missing: false, name: "one", path: "~/one", branch: "main", pinned: false, projects: [] } as Space],
    listTools: async () => ["shell"],
    listChats: async () => ({ chats: [], problem: null }),
    listChanges: async () => ({ repository: true, branch: "main", files: [], total: 0 }),
    listDirectory: async () => ({ entries: ["Shop.java", "a.txt"].map((name) => ({ name, path: name, folder: false })), total: 2 }),
    readFile: async () => ({ text: TEXT, version: "1" }),
    writeFile: vi.fn(async () => "2"),
    listPlugins: async () => structuredClone(plugins),
    setPluginEnabled: vi.fn(async (_id: string, on: boolean) => void (plugins[0].enabled = on)),
    findSymbol: vi.fn(async (): Promise<SymbolResult> => NOTHING),
    askPluginService: vi.fn(async (_plugin: string, _target: Target, question: Question) => answer(question)),
  };
  localStorage.setItem("carson-cli.changes", "files");
  await createCliApp(root, api as unknown as CliApi).ready;
  await flush();
  return api;
}

async function openFile(name = "Shop.java"): Promise<EditorView> {
  all(root, "tree-file").find((item) => item.dataset.id === name)!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
  await flush();
  return EditorView.findFromDOM(root.querySelector<HTMLElement>(".editor-pane:not([hidden])")!)!;
}

const status = (): string => root.querySelector('.editor-pane:not([hidden]) [data-testid="editor-status"]')!.textContent!;
const asked = (api: { askPluginService: ReturnType<typeof vi.fn> }, what: string): Question[] =>
  api.askPluginService.mock.calls.map((call) => call[2] as Question).filter((question) => question.do === what);
const problem = (line: number) => ({ line, column: 1, severity: "error", message: "wrong" });

describe("A service that finds problems", () => {
  it("is asked about what is on screen, without saving", async () => {
    const api = await openApp(({ do: what, text }) => (what === "problems" ? { problems: text.includes("bad") ? [problem(5)] : [] } : null));
    const view = await openFile();
    await vi.waitFor(() => expect(status()).toBe("No problems"));

    view.dispatch({ changes: { from: view.state.doc.line(5).to, insert: "bad" } });
    view.dispatch({ changes: { from: view.state.doc.line(5).to, insert: ";" } });
    await vi.waitFor(() => expect(diagnosticCount(view.state)).toBe(1));
    expect(status()).toBe("Unsaved");
    // Once at the start, and once after both edits.
    expect(asked(api, "problems")).toHaveLength(2);
    expect(asked(api, "problems")[1]).toMatchObject({ path: "Shop.java", text: view.state.doc.toString() });
    expect(api.writeFile).not.toHaveBeenCalled();
  });

  it("does not mark what was edited since", async () => {
    let answer = (_found: unknown): void => {};
    const api = await openApp(({ do: what }) => (what === "problems" ? new Promise((resolve) => (answer = resolve)) : null));
    const view = await openFile();
    await vi.waitFor(() => expect(asked(api, "problems")).toHaveLength(1));
    view.dispatch({ changes: { from: 0, insert: "\n" } });
    answer({ problems: [problem(1)] });
    await flush();
    expect(diagnosticCount(view.state)).toBe(0);
    await vi.waitFor(() => expect(asked(api, "problems")).toHaveLength(2));
  });

  it("is asked again when it does not know everything yet", async () => {
    let count = 0;
    const api = await openApp(({ do: what }) => (what === "problems" ? ((count += 1) < 2 ? { problems: [], again: 10 } : { problems: [problem(1)] }) : null));
    const view = await openFile();
    await vi.waitFor(() => expect(diagnosticCount(view.state)).toBe(1));
    expect(asked(api, "problems")).toHaveLength(2);
  });

  it("says once what is wrong with it, and is only asked for its files", async () => {
    const api = await openApp(() => {
      throw "Java: This needs a JDK";
    });
    const view = await openFile();
    await vi.waitFor(() => expect(byId(root, "notice").textContent).toContain("This needs a JDK"));
    // Choosing the project takes the message away.
    click(all(root, "project")[0]);
    view.dispatch({ changes: { from: 0, insert: "\n" } });
    await vi.waitFor(() => expect(asked(api, "problems")).toHaveLength(2));
    expect(byId(root, "notice").textContent).toBe("");

    api.askPluginService.mockClear();
    await openFile("a.txt");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(asked(api, "problems").filter(({ path }) => path === "a.txt")).toEqual([]);
  });

  it("takes its marks along when its plugin is turned off", async () => {
    await openApp(({ do: what }) => (what === "problems" ? { problems: [problem(1)] } : null));
    const view = await openFile();
    await vi.waitFor(() => expect(diagnosticCount(view.state)).toBe(1));
    click(byId(root, "open-settings"));
    await flush();
    byId<HTMLInputElement>(root, "plugin-toggle").click();
    await flush();
    expect(diagnosticCount(view.state)).toBe(0);
  });
});

describe("A check of the saved file next to a service", () => {
  it("keeps what it found when the service finds something else, or nothing", async () => {
    const api = await openApp(({ do: what }) => (what === "problems" ? { problems: [] } : null), [{ id: "vet", title: "Vet", run: ["vet"], files: ["*.java"] }]);
    const runPluginCheck = vi.fn(async () => [problem(1), problem(3)]);
    Object.assign(api, { runPluginCheck });
    const view = await openFile();
    await vi.waitFor(() => expect(status()).toBe("No problems"));
    all(root, "tab")[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    click(byId(root, "check-file"));
    await vi.waitFor(() => expect(status()).toBe("2 problems"));

    const before = asked(api, "problems").length;
    // The editor only notices a little later that it lost the focus.
    view.contentDOM.blur();
    await vi.waitFor(() => expect(view.hasFocus).toBe(false));
    await new Promise((resolve) => setTimeout(resolve, 50));
    view.focus();
    await vi.waitFor(() => expect(asked(api, "problems").length).toBeGreaterThan(before));
    await flush();
    expect(diagnosticCount(view.state)).toBe(2);
    expect(status()).toBe("2 problems");

    runPluginCheck.mockResolvedValue([]);
    all(root, "tab")[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    click(byId(root, "check-file"));
    await vi.waitFor(() => expect(diagnosticCount(view.state)).toBe(0));
  });
});

describe("Suggestions of a service", () => {
  const list = { label: "ArrayList", kind: "class", detail: "java.util", edits: [{ from: 12, insert: "import java.util.ArrayList;\n" }] };
  const add = { label: "add", kind: "method", detail: "(E): boolean", template: "add(${})" };

  async function suggest(typed: string, items: unknown[]) {
    const api = await openApp(({ do: what, offset }) => (what === "completions" ? { from: offset! - /\w*$/.exec(typed)![0].length, items, more: false } : null));
    const view = await openFile();
    const at = view.state.doc.line(5).to;
    view.dispatch({ changes: { from: at, insert: typed }, selection: { anchor: at + typed.length }, userEvent: "input.type" });
    return { api, view };
  }

  it("put in the name with its import", async () => {
    const { view } = await suggest("Arr", [list]);
    await vi.waitFor(() => expect(currentCompletions(view.state)).toHaveLength(1));
    // It does not take a key that comes right after the list was opened.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(acceptCompletion(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(TEXT.replace("package a;\n\n", "package a;\n\nimport java.util.ArrayList;\n").replace("    \n", "    ArrayList\n"));
    expect(view.state.sliceDoc(0, view.state.selection.main.head)).toMatch(/ArrayList$/);
    await draftKept();
  });

  it("come right after a dot, with the cursor between the brackets", async () => {
    const { view } = await suggest("list.", [add]);
    await vi.waitFor(() => expect(currentCompletions(view.state)).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 100));
    acceptCompletion(view);
    expect(view.state.doc.line(5).text).toBe("    list.add()");
    expect(view.state.selection.main.head).toBe(view.state.doc.line(5).to - 1);
    await draftKept();
  });

  it("do not come in a comment, or behind a number", async () => {
    for (const typed of ["// Arr", "1."]) {
      const { api, view } = await suggest(typed, [list]);
      if (typed.startsWith("//")) startCompletion(view);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(asked(api, "completions"), typed).toEqual([]);
      await draftKept();
      localStorage.clear();
    }
  });
});

describe("Going to the code of a library", () => {
  const source = { title: "a.jar/java/util/List.java", key: "k", line: 1, text: "interface List {}\n" };

  async function goTo(search: Promise<SymbolResult>, found: unknown) {
    const api = await openApp(({ do: what }) => (what === "source" ? found : null));
    api.findSymbol.mockReturnValue(search);
    const view = await openFile();
    view.dispatch({ selection: { anchor: TEXT.indexOf("open") } });
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true, cancelable: true }));
    await flush();
    return api;
  }
  const titles = (): string[] => all(root, "tab").map((tab) => tab.querySelector(".tab-title")!.textContent!);

  it("does not wait for the search in the project", async () => {
    await goTo(new Promise(() => {}), source);
    expect(titles()).toEqual(["Shop.java", "List.java"]);
  });

  it("still offers what the project has when the service fails", async () => {
    const hit = { path: "a.txt", line: 2, column: 1, text: "void open()" };
    const failing = Promise.reject("Java: This needs Java 21");
    failing.catch(() => {});
    await goTo(Promise.resolve({ ...NOTHING, definitions: [hit] }), failing);
    await vi.waitFor(() => expect(root.textContent).toContain("void open()"));
    expect(byId(root, "notice").textContent).toContain("This needs Java 21");
    expect(byId(root, "finder-input")).not.toBeNull();
  });

  it("goes to a variable of the file at once, and lists its uses there", async () => {
    const api = await openApp(() => null);
    const view = await openFile();
    view.dispatch({ changes: { from: view.state.doc.line(5).from, insert: "int size = 1; use(size);" }, selection: { anchor: view.state.doc.line(5).from + 19 } });
    const press = () => view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true, cancelable: true }));
    press();
    await flush();
    expect(view.state.selection.main.head).toBe(view.state.doc.line(5).from + 4);
    press();
    await flush();
    expect(all(root, "finder-row")).toHaveLength(1);
    expect(asked(api, "source")).toEqual([]);
    expect(api.findSymbol).not.toHaveBeenCalled();
    await draftKept();
  });

  it("goes where the compiler says, and not where the search guesses", async () => {
    const hit = { path: "wrong.txt", line: 2, column: 1, text: "open" };
    const api = await goTo(Promise.resolve({ ...NOTHING, definitions: [hit], certain: true }), { place: "/one/a.txt", path: "a.txt", line: 3, column: 7 });
    await vi.waitFor(() => expect(titles()).toEqual(["Shop.java", "a.txt"]));
    expect(asked(api, "source")).toMatchObject([{ places: true, name: "open", line: 4, column: 8, qualifier: null }]);
    const view = EditorView.findFromDOM(root.querySelector<HTMLElement>(".editor-pane:not([hidden])")!)!;
    expect(view.state.selection.main.head).toBe(view.state.doc.line(3).from + 6);
  });

  it("shows where a method is used when the compiler says that this is its declaration", async () => {
    const other = { path: "wrong.txt", line: 2, column: 1, text: "void open()" };
    const usage = { path: "a.txt", line: 2, column: 1, text: "shop.open()" };
    await goTo(Promise.resolve({ ...NOTHING, definitions: [other], certain: true, usages: [usage], total: 1 }), { path: "Shop.java", line: 4, column: 8 });
    await vi.waitFor(() => expect(root.textContent).toContain("shop.open()"));
    expect(titles()).toEqual(["Shop.java"]);
  });

  it("does not wait long for the compiler when the search has a good guess", async () => {
    const hit = { path: "a.txt", line: 2, column: 1, text: "open" };
    await goTo(Promise.resolve({ ...NOTHING, definitions: [hit], certain: true }), new Promise(() => {}));
    expect(titles()).toEqual(["Shop.java"]);
    await vi.waitFor(() => expect(titles()).toEqual(["Shop.java", "a.txt"]), 4000);
  });

  it("goes to the project when the service knows nothing", async () => {
    const hit = { path: "a.txt", line: 2, column: 1, text: "open" };
    await goTo(Promise.resolve({ ...NOTHING, definitions: [hit], certain: true }), null);
    expect(titles()).toEqual(["Shop.java", "a.txt"]);
  });
});
