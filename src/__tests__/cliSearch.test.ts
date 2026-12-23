// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CliApi, Hit, SymbolResult, Target } from "../cli/api";
import { createCliApp } from "../cli/app";
import { bestEndpoints, bestMatches, endpointQuery, matchName } from "../cli/match";
import { symbolAt } from "../cli/navigation";
import { resetTextSearch } from "../cli/search";
import { all, byId, click, flush, maybe, type } from "./helpers";

let root: HTMLElement;

beforeEach(() => {
  // The page of a test has no layout, which the editor asks for when it scrolls.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.body.innerHTML = '<div id="cli"></div>';
  root = document.querySelector<HTMLElement>("#cli")!;
  localStorage.clear();
  resetTextSearch();
});

const hit = (path: string, line: number, text = "code", column = 1): Hit => ({ path, line, column, text });
const found = (overrides: Partial<SymbolResult> = {}): SymbolResult => ({
  definitions: [],
  certain: false,
  implementations: [],
  usages: [],
  total: 0,
  ...overrides,
});
const SOURCE = "class Shop {\n  run() {\n    this.orders.create(name);\n  }\n}\n";

async function start(overrides: Partial<CliApi> = {}) {
  const api = {
    listTools: async () => ["shell"],
    listSpaces: async () => [
      { id: 1, kind: "project", missing: false, name: "one", path: "~/one", branch: "main", pinned: false, projects: [] },
    ],
    listChanges: async () => ({
      repository: true,
      branch: "main",
      files: [{ path: "src/Shop.ts", old_path: null, status: "modified", staged: false, unstaged: true }],
      total: 1,
    }),
    readDiff: async () => ({ binary: false, truncated: false, lines: [] }),
    readFile: async (_target: Target, path: string) => ({
      text: path === "src/Shop.ts" ? SOURCE : Array.from({ length: 50 }, (_, index) => `line ${index + 1}`).join("\n"),
      version: "1",
    }),
    searchText: vi.fn(async () => ({ hits: [hit("src/a.ts", 7, "const Order = 1;", 7), hit("b.ts", 1, "order")], more: false })),
    searchSymbols: vi.fn(async () => [{ name: "createOrder", path: "src/a.ts", line: 3 }]),
    listNames: vi.fn(async () => ({
      files: ["src/OrderService.java", "src/OrderServiceImpl.java", "docs/orders.md"],
      types: [{ name: "OrderServiceImpl", path: "src/OrderServiceImpl.java", line: 12 }],
      endpoints: [
        { method: "POST", url: "/v1/orders/{orderId}/cancel", name: "cancel", path: "src/OrderController.java", line: 31, client: false },
        { method: "GET", url: "/v1/orders", name: "list", path: "src/OrderController.java", line: 20, client: false },
      ],
    })),
    findSymbol: vi.fn(async () => found()),
    ...overrides,
  } as unknown as CliApi;
  await createCliApp(root, api).ready;
  await flush();
  return api;
}

const press = (key: string, init: KeyboardEventInit = {}) =>
  (document.activeElement ?? document.body).dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
  );
/** One tap of Shift at a time in milliseconds. */
const tapShift = (time: number, between?: string) => {
  press("Shift", { shiftKey: true });
  if (between) press(between, { shiftKey: true });
  const up = new KeyboardEvent("keyup", { key: "Shift", bubbles: true });
  Object.defineProperty(up, "timeStamp", { value: time });
  document.body.dispatchEvent(up);
};
const rows = () => all(root, "finder-row").map((row) => row.querySelector(".finder-text")!.textContent);
const tabs = () => all(root, "tab").map((tab) => tab.querySelector(".tab-title")!.textContent);
const editor = () => {
  const visible = all(root, "editor").find((element) => !element.hidden)!;
  return EditorView.findFromDOM(visible)!;
};
const cursorLine = () => editor().state.doc.lineAt(editor().state.selection.main.head).number;
const wait = (time: number) => new Promise((resolve) => setTimeout(resolve, time));

async function openShop() {
  const row = byId(root, "change");
  row.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  byId(root, "change").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
  await flush();
}

/** Uses the shortcut at the cursor: a test page has no layout for the mouse. */
async function goFrom(text: string, key: KeyboardEventInit & { key: string } = { key: "b", ctrlKey: true }) {
  const view = editor();
  view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf(text) + 1 } });
  view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...key }));
  await flush();
}

describe("matching names", () => {
  it("finds humps, starts and parts, best first", () => {
    const names = ["reorder.ts", "OrderServiceImpl.java", "OrderService.java", "MyOrderStore.java", "Other.java"];
    expect(bestMatches(names, "order", (name) => name, 9)).toEqual([
      "OrderService.java",
      "OrderServiceImpl.java",
      "MyOrderStore.java",
      "reorder.ts",
    ]);
    expect(bestMatches(names, "OrSeIm", (name) => name, 9)).toEqual(["OrderServiceImpl.java"]);
    expect(bestMatches(names, "osi", (name) => name, 9)).toEqual(["OrderServiceImpl.java"]);
    expect(matchName("user_order_list", "uol")).toBeGreaterThan(0);
    expect(matchName("Dự_án", "dự")).toBeGreaterThan(0);
    expect(matchName("OrderService", "xyz")).toBe(0);
    expect(matchName("aAaAaAaAaAaAaAaAaAaAaAaAaAaA", "aaaaaaaaaaaaaaaab")).toBe(0);
  });
});

describe("matching endpoints", () => {
  const urls = [
    "GET /v1/orders",
    "GET /v1/orders/{orderId}",
    "POST /v1/orders/{orderId}/cancel",
    "POST /v1/payments/{paymentId:[0-9/]+}/cancel",
    "GET,HEAD /v1/orders/cancelled",
    "ANY /health",
    "PUT /grades/{type}/{code}",
  ];
  const items = urls.map((text) => {
    const [method, url] = text.split(" ");
    return { method, url, client: false, text };
  });
  const find = (text: string) => bestEndpoints(items, endpointQuery(text), 10).map((item) => item.text);

  it("finds a part of the path, with any or a named variable", () => {
    expect(find("/{}/cancel")).toEqual([urls[2], urls[3]]);
    expect(find("/{orderId}/cancel")).toEqual([urls[2], urls[3]]);
    expect(find("/{paymentId}/cancel")).toEqual([urls[3], urls[2]]);
    expect(find("{}/can")).toEqual([urls[2], urls[3]]);
    expect(find("/{").sort()).toEqual([urls[1], urls[2], urls[3], urls[6]].sort());
    expect(find("/nothing")).toEqual([]);
    expect(find("/{}/other")).toEqual([]);
    expect(find("/orders/{}/other")).toEqual([]);
  });

  it("finds the endpoint behind a real address", () => {
    expect(find("https://api.example.com:8080/v1/orders/123/cancel?reason=a/b")).toEqual([urls[2]]);
    expect(find("/v1/orders/123")).toEqual([urls[1], urls[2]]);
    expect(find("/v1/orders/cancelled")[0]).toBe(urls[4]);
  });

  it("filters by method, and puts calls to other services last", () => {
    expect(find("post /v1/orders")).toEqual([urls[2]]);
    expect(find("HEAD /v1")).toEqual([urls[4]]);
    expect(find("DELETE")).toEqual([urls[5]]);
    const client = { method: "GET", url: "/a", client: true };
    const own = { method: "GET", url: "/x/a/b", client: false };
    expect(bestEndpoints([client, own], endpointQuery("/a"), 10)).toEqual([own, client]);
  });
});

describe("Find in Files", () => {
  it("opens with Cmd+Shift+F, lists hits, and goes to the chosen place", async () => {
    const api = await start();
    press("F", { metaKey: true, shiftKey: true });
    expect(byId(root, "finder").textContent).toContain("Find in Files");
    type(byId<HTMLInputElement>(root, "finder-input"), "order");
    await wait(300);

    expect(api.searchText).toHaveBeenCalledWith(
      { spaceId: 1, project: null },
      { text: "order", case_sensitive: false, words: false, regex: false, files: "" },
    );
    expect(rows()).toEqual(["const Order = 1;", "order"]);
    expect(root.querySelector("mark")!.textContent).toBe("Order");
    expect(byId(root, "finder-note").textContent).toBe("2 matches in 2 files");

    press("ArrowDown");
    press("ArrowUp");
    press("Enter");
    await flush();
    expect(maybe(root, "finder")).toBeNull();
    expect(tabs()).toEqual(["a.ts"]);
    expect(cursorLine()).toBe(7);
    expect(editor().state.selection.main.head - editor().state.doc.line(7).from).toBe(6);
  });

  it("passes options and files on, and remembers them", async () => {
    const api = await start();
    press("F", { metaKey: true, shiftKey: true });
    type(byId<HTMLInputElement>(root, "finder-input"), "order");
    click(byId(root, "find-words"));
    type(byId<HTMLInputElement>(root, "find-files"), "*.java");
    await flush();
    expect(api.searchText).toHaveBeenLastCalledWith(expect.anything(), {
      text: "order",
      case_sensitive: false,
      words: true,
      regex: false,
      files: "*.java",
    });
    press("Escape");
    expect(maybe(root, "finder")).toBeNull();
    press("F", { metaKey: true, shiftKey: true });
    expect(byId<HTMLInputElement>(root, "finder-input").value).toBe("order");
    expect(byId(root, "find-words").getAttribute("aria-pressed")).toBe("true");
  });

  it("shows what is wrong with an expression and ignores late answers", async () => {
    let answer: (value: { hits: Hit[]; more: boolean }) => void = () => {};
    const searchText = vi
      .fn()
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
      .mockRejectedValueOnce("missing closing parenthesis");
    await start({ searchText });
    press("F", { metaKey: true, shiftKey: true });
    const input = byId<HTMLInputElement>(root, "finder-input");
    type(input, "old");
    press("Enter");
    type(input, "(");
    press("Enter");
    await flush();
    answer({ hits: [hit("late.ts", 1)], more: false });
    await flush();
    expect(byId(root, "finder-note").textContent).toBe("missing closing parenthesis");
    expect(rows()).toEqual([]);
  });
});

describe("Search Everywhere", () => {
  it("opens on two taps of Shift, but not while typing capitals or tapping slowly", async () => {
    await start();
    tapShift(1000);
    tapShift(1600);
    expect(maybe(root, "finder")).toBeNull();
    tapShift(3000, "A");
    tapShift(3100, "B");
    expect(maybe(root, "finder")).toBeNull();
    tapShift(5000);
    press("x");
    tapShift(5100);
    expect(maybe(root, "finder")).toBeNull();

    tapShift(9000);
    tapShift(9200);
    expect(byId(root, "finder").textContent).toContain("Search Everywhere");
  });

  it("finds classes, files and symbols, reading the names once", async () => {
    const api = await start();
    tapShift(100);
    tapShift(200);
    const input = byId<HTMLInputElement>(root, "finder-input");
    type(input, "order");
    await wait(180);
    expect(Array.from(root.querySelectorAll(".finder-list h2"), (title) => title.textContent)).toEqual([
      "Classes",
      "Files",
      "Symbols",
    ]);
    expect(rows()).toEqual(["OrderServiceImpl", "orders.md", "OrderService.java", "OrderServiceImpl.java", "createOrder"]);

    click(byId(root, "scope-files"));
    type(input, "OrSe:20");
    press("Enter");
    await flush();
    expect(rows()).toEqual(["OrderService.java", "OrderServiceImpl.java"]);
    expect(api.listNames).toHaveBeenCalledTimes(1);
    press("Enter");
    await flush();
    expect(tabs()).toEqual(["OrderService.java"]);
    expect(cursorLine()).toBe(20);
  });
});

describe("Endpoints in Search Everywhere", () => {
  it("shows them for a path and opens the method", async () => {
    const api = await start();
    tapShift(100);
    tapShift(200);
    const input = byId<HTMLInputElement>(root, "finder-input");
    type(input, "/{}/cancel");
    await wait(180);
    expect(rows()).toEqual(["POST /v1/orders/{orderId}/cancel"]);
    expect(api.searchSymbols).not.toHaveBeenCalled();

    // Without a slash only its own tab lists them.
    click(byId(root, "scope-endpoints"));
    type(input, "ord");
    await wait(180);
    expect(rows()).toEqual(["GET /v1/orders", "POST /v1/orders/{orderId}/cancel"]);
    press("Enter");
    await flush();
    expect(tabs()).toEqual(["OrderController.java"]);
    expect(cursorLine()).toBe(20);
  });
});

describe("Going through code", () => {
  it("opens the declaration in a new tab at its line", async () => {
    const api = await start({
      findSymbol: vi.fn(async () => found({ certain: true, definitions: [hit("src/Orders.ts", 30), hit("x.ts", 1)] })),
    });
    await openShop();
    await goFrom("create");

    expect(api.findSymbol).toHaveBeenCalledWith(
      { spaceId: 1, project: null },
      { name: "create", path: "src/Shop.ts", line: 3, qualifier: "orders" },
    );
    expect(tabs()).toEqual(["Shop.ts", "Orders.ts"]);
    expect(cursorLine()).toBe(30);
  });

  it("lets the user choose when several declarations are possible", async () => {
    await start({ findSymbol: async () => found({ definitions: [hit("a.ts", 1, "a"), hit("b.ts", 2, "b")] }) });
    await openShop();
    await goFrom("create");
    expect(rows()).toEqual(["a", "b"]);
    click(all(root, "finder-row")[1]);
    await flush();
    expect(tabs()).toEqual(["Shop.ts", "b.ts"]);
  });

  it("shows implementations and usages at the declaration itself, or for a library", async () => {
    const usages = [hit("a.ts", 5, "new Shop()")];
    await start({
      findSymbol: async () =>
        found({ certain: true, definitions: [hit("src/Shop.ts", 1)], implementations: [hit("Big.ts", 2, "class Big extends Shop")], usages, total: 1 }),
    });
    await openShop();
    await goFrom("Shop");
    expect(rows()).toEqual(["class Big extends Shop", "new Shop()"]);
    expect(Array.from(root.querySelectorAll("mark"), (mark) => mark.textContent)).toEqual(["Shop", "Shop"]);
    press("Escape");

    await goFrom("Shop", { key: "F7", altKey: true });
    expect(rows()).toEqual(["new Shop()"]);
    press("Escape");
    await goFrom("Shop", { key: "b", ctrlKey: true, altKey: true });
    expect(tabs()).toEqual(["Shop.ts", "Big.ts"]);
  });

  it("reads the name and the object before it", async () => {
    await start();
    await openShop();
    const view = editor();
    const at = (text: string) => symbolAt(view, SOURCE.indexOf(text) + 1);
    expect(at("orders")).toMatchObject({ name: "orders", qualifier: "this", line: 3 });
    expect(at("create")).toMatchObject({ name: "create", qualifier: "orders" });
    expect(at("Shop")).toMatchObject({ name: "Shop", qualifier: null, line: 1 });
    expect(symbolAt(view, SOURCE.indexOf("{\n  run"))).toBeNull();
  });
});
