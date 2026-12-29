// @vitest-environment jsdom
import { java } from "@codemirror/lang-java";
import { javascript } from "@codemirror/lang-javascript";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CliApi, Hit, Space, SymbolQuery, SymbolResult, Target } from "../cli/api";
import { createCliApp } from "../cli/app";
import { interfacesIn } from "../cli/implementations";
import { all, byId, click, flush, maybe } from "./helpers";

const JAVA = "package a;\n\npublic interface Shop {\n  @Deprecated\n  void open();\n  void open(int hour);\n  int size();\n}\n\nclass Big {\n  void run() {}\n}\n";

it("finds the interfaces, and the methods of those of Java", () => {
  const found = interfacesIn(EditorState.create({ doc: JAVA, extensions: java() }));
  expect(found).toEqual([
    { name: "Shop", line: 3 },
    { name: "open", line: 5 },
    { name: "open", line: 6 },
    { name: "size", line: 7 },
  ]);
  const script = "class A {}\nexport interface Api {\n  load(): void;\n}\n";
  expect(interfacesIn(EditorState.create({ doc: script, extensions: javascript({ typescript: true }) }))).toEqual([{ name: "Api", line: 2 }]);
});

describe("in the window", () => {
  let root: HTMLElement;
  beforeEach(() => {
    localStorage.clear();
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    document.body.innerHTML = '<div id="cli"></div>';
    root = document.querySelector<HTMLElement>("#cli")!;
  });

  const hit = (path: string, line: number): Hit => ({ path, line, column: 1, text: `${path} code` });
  const FOUND: Record<string, Partial<SymbolResult>> = {
    Shop: { implementations: [hit("Big.java", 9), hit("Small.java", 2)], usages: [hit("Use.java", 1)], total: 6 },
    open: { implementations: [hit("Big.java", 12)], usages: [hit("Use.java", 4)], total: 1 },
  };

  async function openShop() {
    const texts: Record<string, string> = { "Shop.java": JAVA };
    const api = {
      listSpaces: async () => [{ id: 1, kind: "project", missing: false, name: "one", path: "~/one", branch: "main", pinned: false, projects: [] } as Space],
      listTools: async () => ["shell"],
      listChats: async () => ({ chats: [], problem: null }),
      listDirectory: async () => ({ entries: [{ name: "Shop.java", path: "Shop.java", folder: false }], total: 1 }),
      readFile: async (_target: Target, path: string) => ({ text: texts[path] ?? "line\n".repeat(20), version: texts[path] ?? "1" }),
      writeFile: async (_target: Target, path: string, text: string) => (texts[path] = text),
      readBlame: async () => null,
      findSymbol: vi.fn(async (_target: Target, { name, path, line }: SymbolQuery): Promise<SymbolResult> => {
        if (name === "size") throw "git failed";
        return { definitions: [hit(path, line)], certain: true, implementations: [], usages: [], total: 0, ...FOUND[name] };
      }),
    };
    localStorage.setItem("carson-cli.changes", "files");
    await createCliApp(root, api as unknown as CliApi).ready;
    await flush();
    all(root, "tree-file")[0].dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
    await vi.waitFor(() => expect(all(root, "code-counts").length).toBeGreaterThan(0));
    return api;
  }
  const shown = (): EditorView => EditorView.findFromDOM(root.querySelector<HTMLElement>(".editor-pane:not([hidden])")!)!;
  const counts = () =>
    all(root, "code-counts").map((element) => [
      shown().state.doc.lineAt(shown().posAtDOM(element)).number,
      ...Array.from(element.children, (child) => child.textContent),
    ]);
  const tabs = () => all(root, "tab").map((tab) => tab.textContent!.replace(/[^\w.]/g, ""));

  it("counts usages and implementations, each name once", async () => {
    const api = await openShop();
    expect(counts()).toEqual([
      [3, "6 usages", "2 implementations"],
      [5, "1 usage", "1 implementation"],
      [6, "1 usage", "1 implementation"],
    ]);
    expect(api.findSymbol.mock.calls.map(([, { name }]) => name).sort()).toEqual(["Shop", "open", "size"]);
    expect(all(root, "implemented")).toHaveLength(3);
  });

  it("goes to the only implementation, and asks when there are several", async () => {
    await openShop();
    click(all(root, "code-implementations")[0]);
    await flush();
    expect(all(root, "finder-row").map((row) => row.textContent)).toEqual([expect.stringContaining("Big.java"), expect.stringContaining("Small.java")]);
    byId(root, "finder-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    click(all(root, "code-implementations")[1]);
    await flush();
    expect(tabs()).toEqual(["Shop.java", "Big.java"]);
    expect(shown().state.doc.lineAt(shown().state.selection.main.head).number).toBe(12);
  });

  it("moves along with edits, and counts again after saving", async () => {
    const api = await openShop();
    shown().dispatch({ changes: { from: 0, insert: "// one\n" } });
    expect(counts().map(([line]) => line)).toEqual([4, 6, 7]);
    click(all(root, "code-usages")[0]);
    await flush();
    expect(api.findSymbol).toHaveBeenLastCalledWith({ spaceId: 1, project: null }, { name: "Shop", path: "Shop.java", line: 4, qualifier: null });
    byId(root, "finder-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    api.findSymbol.mockClear();
    click(byId(root, "editor-save"));
    await flush();
    expect(api.findSymbol).toHaveBeenCalledTimes(3);
    expect(counts()).toHaveLength(3);
  });

  it("lets the user close a message", async () => {
    const api = await openShop();
    api.findSymbol.mockRejectedValueOnce("the library could not be opened");
    click(all(root, "code-usages")[0]);
    await flush();
    const bar = byId(root, "notice").parentElement!;
    expect(bar.hidden).toBe(false);
    expect(byId(root, "notice").textContent).toBe("the library could not be opened");
    click(byId(root, "close-notice"));
    expect(bar.hidden).toBe(true);
    expect(maybe(root, "finder-input")).toBeNull();
  });
});
