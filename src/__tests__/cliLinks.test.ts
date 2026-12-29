// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import type { ILink, ILinkProvider, Terminal } from "@xterm/xterm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CliApi, FoundFile, Target } from "../cli/api";
import { createCliApp } from "../cli/app";
import { addressesAt, createFinder, type Found, linkWords, placeIn, type PlaceInFile, type Row, rowOf, wordsAt } from "../cli/links";
import type { createTerminalPane } from "../cli/terminal";
import { all, byId, click, flush } from "./helpers";

const TARGET: Target = { spaceId: 1, project: null };
const row = (text: string): Row => ({ text, columns: Array.from(text, (_, index) => index + 1) });
const wordsOf = (rows: string[], y: number) => wordsAt((at) => (rows[at] === undefined ? null : row(rows[at])), y);
const textsOf = (rows: string[], y: number) => wordsOf(rows, y).map(({ texts }) => texts);
const file = (path: string, inside: string | null = null): FoundFile => ({ path, inside, modified: 1 });

describe("words of a row", () => {
  it("leaves out what is written around a path", () => {
    expect(textsOf(["⏺ Update(src/a.ts), `b.ts:3` and [c](d.md)"], 0).map(([text]) => text)).toEqual([
      "⏺", "Update", "src/a.ts", "b.ts:3", "and", "c", "d.md",
    ]);
    expect(wordsOf(["see (src/a.ts)"], 0)[1]).toMatchObject({ start: 6, end: 13 });
  });

  it("puts a path together that goes on in the next rows", () => {
    const rows = ["  - Tab: /private/tmp/one", "  two/three/fo", "  ur.png", "", "  end"];
    for (const y of [0, 1, 2]) {
      const [longest] = textsOf(rows, y).at(-1)!;
      expect(longest).toBe("/private/tmp/onetwo/three/four.png");
    }
    // A list of files: each one still stands for itself.
    expect(textsOf(["src/a.ts", "src/b.ts"], 1)[0]).toEqual(["src/a.tssrc/b.ts", "src/b.ts"]);
    expect(textsOf(rows, 4)).toEqual([["end"]]);
  });

  it("counts columns and not characters", () => {
    const cells = [["漢", 2], ["", 0], ["", 1], ["e\u0302", 1], ["x", 1]] as const;
    const line = { length: cells.length, getCell: (x: number) => ({ getChars: () => cells[x][0], getWidth: () => cells[x][1] }) };
    const [, word] = wordsAt((y) => (y === 0 ? rowOf(line as never) : null), 0);
    expect(word).toEqual({ start: 4, end: 5, texts: ["e\u0302x"] });
  });
});

describe("web addresses of a row", () => {
  const urlsOf = (rows: Array<string | Row>, y: number, width = 200) => {
    const given = rows.map((item) => (typeof item === "string" ? row(item) : item));
    return addressesAt((at) => given[at] ?? null, y, width).map(({ url }) => url);
  };

  it("leaves out the sentence around it", () => {
    const cases: Array<[string, string[]]> = [
      ["see https://a.vn/b?x=1&y=(2);z#top, or", ["https://a.vn/b?x=1&y=(2);z#top"]],
      ["(http://localhost:8080/api).", ["http://localhost:8080/api"]],
      ["[https://a.vn](https://a.vn/c) **https://b.vn**", ["https://a.vn", "https://a.vn/c", "https://b.vn"]],
      ["│ https://a.vn/wiki/A_(b) │", ["https://a.vn/wiki/A_(b)"]],
      ["file:///tmp/a ftp://a.vn a.vn", []],
    ];
    for (const [text, urls] of cases) expect(urlsOf([text], 0), text).toEqual(urls);
    expect(addressesAt((y) => (y === 0 ? row("see http://a.vn.") : null), 0, 80)).toEqual([{ start: 5, end: 15, url: "http://a.vn" }]);
  });

  it("puts one together that goes on in the next rows", () => {
    // Broken by the terminal, and by an agent that keeps the space in front.
    const terminal = [row("x http://a.vn/12"), { ...row("3456789012345678"), wrapped: true }, { ...row("90 end"), wrapped: true }];
    const agent = ["  http://a.vn/12", "  34567890123456", "  78 end"];
    for (const y of [0, 1, 2]) {
      expect(urlsOf(terminal, y, 16)).toEqual(["http://a.vn/12345678901234567890"]);
      expect(urlsOf(agent, y, 16)).toEqual(["http://a.vn/123456789012345678"]);
    }
    // There was room for more, so it ends there.
    expect(urlsOf(["http://a.vn/1", "next"], 0, 80)).toEqual(["http://a.vn/1"]);
    expect(urlsOf(["http://a.vn/1", "http://a.vn/2"], 0, 13)).toEqual(["http://a.vn/1"]);
  });
});

it("reads the line and the column behind a path", () => {
  const cases: Array<[string, PlaceInFile | null]> = [
    ["src/a.ts", { path: "src/a.ts" }],
    ["src/a.ts:12", { path: "src/a.ts", line: 12 }],
    ["src/a.ts:12:5.", { path: "src/a.ts", line: 12, column: 5 }],
    ["a.ts:12-20", { path: "a.ts", line: 12 }],
    ["a.ts#L12-L20", { path: "a.ts", line: 12 }],
    ["a.ts:12:const", { path: "a.ts", line: 12 }],
    ["@src/a.ts:", { path: "src/a.ts" }],
    ["file:///tmp/a.png", { path: "/tmp/a.png" }],
    ["https://a.vn/b.png", null],
    ["...", null],
  ];
  for (const [text, place] of cases) expect(placeIn(text), text).toEqual(place);
});

describe("finding", () => {
  const start = (found: Record<string, FoundFile> = {}) => {
    const api = {
      findFiles: vi.fn(async (_target: Target, paths: string[]) => paths.map((path) => found[path] ?? null)),
      listNames: vi.fn(async () => ({
        files: ["src/shop/Shop.java", "web/index.ts", "api/index.ts"],
        types: [
          { name: "Shop", path: "src/shop/Shop.java", line: 7 },
          { name: "Item", path: "src/a.ts", line: 1 },
          { name: "Item", path: "src/b.ts", line: 2 },
        ],
        endpoints: [],
      })),
    };
    return { api, find: createFinder(api as unknown as CliApi, TARGET) };
  };

  it("takes the longest path that is there", async () => {
    const { api, find } = start({ "/tmp/one.png": file("/tmp/one.png"), "src/a.ts": file("/p/src/a.ts", "src/a.ts") });
    expect(await find(["/tmp/one.pngnext", "/tmp/one.png"])).toEqual({ image: file("/tmp/one.png") });
    expect(await find(["src/a.ts:9:2"])).toEqual({ name: "src/a.ts", places: [{ path: "src/a.ts", line: 9, column: 2 }] });
    expect(api.listNames).not.toHaveBeenCalled();
  });

  it("finds a shortened path and a class", async () => {
    const { api, find } = start();
    expect(await find(["Shop.java:42"])).toEqual({ name: "Shop.java", places: [{ path: "src/shop/Shop.java", line: 42 }] });
    expect(await find(["…/shop/Shop.java"])).toMatchObject({ places: [{ path: "src/shop/Shop.java" }] });
    for (const text of ["Shop", "com.example.Shop", "Shop.open", "Shop::open"]) {
      expect(await find([text]), text).toEqual({ name: "Shop", places: [{ path: "src/shop/Shop.java", line: 7 }] });
    }
    expect(await find(["Item"])).toHaveProperty("places.length", 2);
    expect(await find(["index.ts"])).toHaveProperty("places.length", 2);
    expect(await find(["nothing"])).toBeNull();
    expect(await find(["12:30"])).toBeNull();
    // Once for all of them.
    expect(api.listNames).toHaveBeenCalledOnce();
  });

  it("offers no text file outside of the project", async () => {
    const { find } = start({ "/etc/hosts.txt": file("/etc/hosts.txt") });
    expect(await find(["/etc/hosts.txt"])).toBeNull();
  });
});

describe("Cmd+click", () => {
  const place: Found = { name: "a.ts", places: [{ path: "a.ts" }] };
  function start(found: Found | null) {
    let provider: ILinkProvider | null = null;
    const text = "a.ts";
    const line = { length: 4, getCell: (x: number) => ({ getChars: () => text[x], getWidth: () => 1 }) };
    const term = {
      buffer: { active: { getLine: (y: number) => (y === 0 ? line : undefined) } },
      registerLinkProvider: (given: ILinkProvider) => ((provider = given), { dispose() {} }),
    };
    const find = vi.fn(async () => found);
    const open = vi.fn();
    const links = linkWords(term as unknown as Terminal, find, open);
    let link!: ILink;
    provider!.provideLinks(1, (given) => ([link] = given!));
    return { link, links, find, open };
  }
  const mouse = (metaKey: boolean) => new MouseEvent("click", { metaKey });

  it("underlines only while Cmd is held", async () => {
    const { link, links, find } = start(place);
    expect(link.range).toEqual({ start: { x: 1, y: 1 }, end: { x: 4, y: 1 } });
    link.hover!(mouse(false), "");
    await flush();
    expect(find).not.toHaveBeenCalled();
    expect(link.decorations!.underline).toBe(false);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Meta" }));
    await flush();
    expect(link.decorations!.underline).toBe(true);
    window.dispatchEvent(new Event("blur"));
    await flush();
    expect(link.decorations!.underline).toBe(false);
    links.dispose();
  });

  it("opens with Cmd and not without", async () => {
    const { link, links, find, open } = start(place);
    link.hover!(mouse(false), "");
    link.activate(mouse(false), "");
    await flush();
    expect(open).not.toHaveBeenCalled();
    link.hover!(mouse(true), "");
    link.activate(mouse(true), "");
    await flush();
    expect(open.mock.calls).toEqual([[place]]);
    expect(find).toHaveBeenCalledOnce();
    links.dispose();
  });

  it("does nothing for a word that leads nowhere", async () => {
    const { link, links, open } = start(null);
    link.hover!(mouse(true), "");
    link.activate(mouse(true), "");
    await flush();
    expect(link.decorations!.underline).toBe(false);
    expect(open).not.toHaveBeenCalled();
    links.dispose();
  });
});

describe("in the window", () => {
  let root: HTMLElement;
  beforeEach(() => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    localStorage.clear();
    document.body.innerHTML = '<div id="cli"></div>';
    root = document.querySelector<HTMLElement>("#cli")!;
  });

  it("opens a tab at the line, and asks when there are several places", async () => {
    const api = {
      listSpaces: async () => [
        { id: 1, kind: "project", missing: false, name: "one", path: "~/one", branch: "main", pinned: false, projects: [] },
      ],
      listTools: async () => ["shell"],
      listChats: async () => ({ chats: [], problem: null }),
      readFile: async () => ({ text: "one\ntwo\nthree\n", version: "1" }),
    };
    let open!: (name: string, places: PlaceInFile[]) => void;
    const createPane = ((...given: Parameters<typeof createTerminalPane>) => {
      open = given[6]!;
      return {
        element: document.createElement("div"),
        start: async () => {},
        focus() {},
        isBusy: async () => false,
        state: () => "idle" as const,
        dispose() {},
      };
    }) as typeof createTerminalPane;
    await createCliApp(root, api as unknown as CliApi, createPane).ready;
    await flush();
    click(byId(root, "empty-new-shell"));
    await flush();

    open("a.ts", [{ path: "src/a.ts", line: 2 }]);
    await flush();
    const editor = EditorView.findFromDOM(root.querySelector<HTMLElement>(".editor-pane:not([hidden])")!)!;
    expect(editor.state.doc.lineAt(editor.state.selection.main.head).number).toBe(2);
    expect(all(root, "tab")).toHaveLength(2);

    open("Item", [{ path: "src/a.ts", line: 1 }, { path: "src/b.ts", line: 3 }]);
    await flush();
    expect(all(root, "tab")).toHaveLength(2);
    expect(byId(root, "finder-input")).toBeTruthy();
  });
});
