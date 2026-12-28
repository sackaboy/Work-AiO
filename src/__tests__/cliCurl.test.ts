// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CliApi, Space, Target } from "../cli/api";
import { createCliApp } from "../cli/app";
import type {
  Answer,
  CodeSource,
  CurlRequest,
  CurlSample,
  ImportFolder,
  Outgoing,
  PreparedRequest,
  SavedCurl,
  SavedRequest,
  SentInput,
} from "../cli/curl/api";
import { formatJson } from "../cli/curl/json";
import { emptyRequest, finalUrl, moveTo, withPaths } from "../cli/curl/pane";
import { all, byId, click, draftKept, flush, maybe, type } from "./helpers";

let root: HTMLElement;

beforeEach(() => {
  localStorage.clear();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.body.innerHTML = '<div id="cli"></div>';
  root = document.querySelector<HTMLElement>("#cli")!;
});

const space: Space = {
  id: 1,
  kind: "project",
  missing: false,
  name: "one",
  path: "~/one",
  branch: "main",
  pinned: false,
  projects: [],
};
const CODE = 'class A {\n  @PostMapping("/a/{id}")\n  void a() {}\n  @GetMapping({"/b", "/c"})\n  void b() {}\n}\n';
const request = (more: Partial<CurlRequest> = {}): CurlRequest => ({ ...emptyRequest(), ...more });
const answer = (more: Partial<Answer> = {}): Answer => ({
  status: 200,
  reason: "OK",
  headers: [["Content-Type", "application/json"]],
  body: '{"id":12345678901234567890}',
  binary: false,
  truncated: false,
  size: 27,
  ms: 12,
  ...more,
});
const environments = [
  { name: "dev", url: "http://dev.test/pay" },
  { name: "live", url: "https://live.test/pay" },
];

/** The window with a file open, and a backend that keeps requests. */
async function openApp(prepared: PreparedRequest) {
  const kept: SavedCurl = { folders: [], requests: [] };
  /** The history, which the backend writes when it sends something. */
  let sent: Array<SentInput & { id: number; url: string; status: number | null }> = [];
  let last = 0;
  const api = {
    listSpaces: vi.fn(async () => [space]),
    listTools: async () => ["shell"],
    listChats: async () => ({ chats: [], problem: null }),
    listChanges: async () => ({ repository: true, branch: "main", files: [], total: 0 }),
    listDirectory: async () => ({ entries: [{ name: "A.java", path: "src/A.java", folder: false }], total: 1 }),
    readFile: async () => ({ text: CODE, version: "1" }),
    listRunPoints: vi.fn(async (_target: Target, _path: string, text: string) =>
      text.split("\n").flatMap((line, index) => {
        const urls = Array.from(line.matchAll(/"([^"]+)"/g), (found) => found[1]);
        return line.includes("Mapping") ? [{ line: index + 1, method: "POST", urls }] : [];
      }),
    ),
    prepareRequest: vi.fn(async () => structuredClone(prepared)),
    findRequestCode: vi.fn(async (_source: CodeSource, _text: string | null): Promise<number | null> => 3),
    saveCurlExport: vi.fn(async (name: string, _text: string): Promise<string | null> => name),
    importCurl: vi.fn(async (_folders: ImportFolder[]) => {}),
    sendRequest: vi.fn(async (_id: string, { url }: Outgoing, input: SentInput) => {
      sent = [{ ...structuredClone(input), url, status: 200, id: (last += 1) }, ...sent];
      return answer();
    }),
    stopRequest: vi.fn(async () => {}),
    listCurlSamples: vi.fn(async (): Promise<CurlSample[]> => [{ name: "userId", value: "42" }]),
    saveCurlSamples: vi.fn(async (_samples: CurlSample[]) => {}),
    listCurl: vi.fn(async () => structuredClone(kept)),
    saveCurlRequest: vi.fn(async (input: SavedRequest) => {
      const id = input.id ?? (last += 1);
      kept.requests = [...kept.requests.filter((item) => item.id !== id), { ...structuredClone(input), id }];
      return id;
    }),
    deleteCurlRequest: vi.fn(async (id: number) => {
      kept.requests = kept.requests.filter((item) => item.id !== id);
    }),
    saveCurlFolder: vi.fn(async (input: { id: number | null; parent_id: number | null; name: string }) => {
      const id = input.id ?? (last += 1);
      kept.folders = [...kept.folders.filter((item) => item.id !== id), { ...input, id }];
      return id;
    }),
    deleteCurlFolder: vi.fn(async () => {}),
    listCurlHistory: vi.fn(async () => sent.map(({ request, ...item }) => ({ ...item, method: request.method }))),
    readCurlHistory: vi.fn(async (id: number) => structuredClone(sent.find((item) => item.id === id)!.request)),
    deleteCurlHistory: vi.fn(async (id: number | null) => {
      sent = id === null ? [] : sent.filter((item) => item.id !== id);
    }),
  };
  localStorage.setItem("carson-cli.changes", "files");
  await createCliApp(root, api as unknown as CliApi).ready;
  await flush();
  byId(root, "tree-file").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
  await vi.waitFor(() => expect(all(root, "run-endpoint")).toHaveLength(2));
  const run = async (index = 0): Promise<void> => {
    const file = all(root, "tab").find((tab) => tab.textContent?.includes("A.java"))!;
    click(file);
    click(all(root, "run-endpoint")[index]);
    await flush();
  };
  const titles = (): string[] => all(root, "tab").map((tab) => tab.querySelector(".tab-title")!.textContent!);
  return { api, kept, run, titles };
}

const text = (id: string): string => EditorView.findFromDOM(byId(root, id))!.state.doc.toString();
const submit = async (): Promise<void> => {
  byId(root, "dialog").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await flush();
};

describe("Addresses", () => {
  it("fills in variables and parameters", () => {
    const made = request({
      url: "localhost:8080/a/{id}/{id}/{name}?x=1",
      variables: { id: "a/b" },
      params: [
        { name: "q", value: "đ &", enabled: true },
        { name: "off", value: "1", enabled: false },
        { name: " ", value: "1", enabled: true },
      ],
    });
    expect(finalUrl(made)).toEqual({
      url: "http://localhost:8080/a/a%2Fb/a%2Fb/{name}?x=1&q=%C4%91%20%26",
      missing: ["name"],
    });
    // A setting that is not known can only be replaced in the address.
    expect(finalUrl(request({ url: "${a.url}/x", variables: { "a.url": "y" } })).missing).toEqual(["a.url"]);
    // Before the path it can be a whole address.
    const base = request({ url: "{base}/a/{id}", variables: { base: "https://a.test:1/v1", id: "x/y" } });
    expect(finalUrl(base).url).toBe("https://a.test:1/v1/a/x%2Fy");
  });

  it("moves to another environment and keeps the rest of the address", () => {
    const made = request({ url: "http://dev.test/pay/v1?a=1", environments, environment: "dev" });
    moveTo(made, "live");
    expect([made.url, made.environment]).toEqual(["https://live.test/pay/v1?a=1", "live"]);
    made.url = "http://localhost:9000/v1";
    moveTo(made, "dev");
    expect(made.url).toBe("http://dev.test/pay/v1");
    moveTo(made, "nowhere");
    expect(made.environment).toBe("dev");
  });

  it("takes the address and the headers of the first environment that is chosen", () => {
    const made = request({
      url: "{server}/v1",
      headers: [
        { name: "X-Key", value: "", enabled: false },
        { name: "X-Own", value: "typed", enabled: true },
      ],
      environments: [
        {
          name: "live",
          url: "https://live.test",
          headers: [
            { name: "X-Key", value: "secret", enabled: true },
            { name: "X-Own", value: "other", enabled: true },
          ],
        },
      ],
    });
    moveTo(made, "live");
    expect(made).toMatchObject({ url: "https://live.test/v1", environment: "live" });
    expect(made.headers.map(({ value, enabled }) => [value, enabled])).toEqual([["secret", true], ["typed", true]]);
  });

  it("takes the path of the other environment, with what follows it", () => {
    const made = request({
      url: "http://dev.test/v1/pay?a=1",
      environments: [
        { name: "dev", url: "http://dev.test", path: "/v1/pay" },
        { name: "stg", url: "http://stg.test", path: "/v2/pay" },
      ],
      environment: "dev",
    });
    moveTo(made, "stg");
    expect(made.url).toBe("http://stg.test/v2/pay?a=1");
    made.url = "http://stg.test/mine";
    moveTo(made, "dev");
    expect(made.url).toBe("http://dev.test/mine");
  });

  it("puts parameters before the fragment of an address", () => {
    const params = [{ name: "x", value: "1", enabled: true }];
    expect(finalUrl(request({ url: "http://h/a#f", params })).url).toBe("http://h/a?x=1#f");
    expect(finalUrl(request({ url: "http://h/a?b=2#f?g", params })).url).toBe("http://h/a?b=2&x=1#f?g");
  });

  it("takes the headers of the other environment, but not over what was typed", () => {
    const header = (name: string, value: string) => ({ name, value, enabled: value !== "" });
    const made = request({
      url: "http://dev.test/x",
      headers: [header("X-Key", "dev key"), header("X-Other", "dev"), header("X-App", "shop")],
      environments: [
        { name: "dev", url: "http://dev.test", headers: [header("X-Key", "dev key"), header("X-Other", "dev")] },
        { name: "qa", url: "http://qa.test", headers: [header("X-Key", ""), header("X-Other", "qa")] },
      ],
      environment: "dev",
    });
    made.headers[1].value = "typed";
    moveTo(made, "qa");
    expect(made.headers).toEqual([header("X-Key", ""), header("X-Other", "typed"), header("X-App", "shop")]);
    moveTo(made, "dev");
    expect(made.headers[0]).toEqual(header("X-Key", "dev key"));
  });

  it("names folders with those they are in", () => {
    const folders = [
      { id: 1, name: "Deep", parent_id: 2 },
      { id: 2, name: "Shop", parent_id: null },
    ];
    expect(withPaths(folders).map((folder) => folder.name)).toEqual(["Shop", "Shop / Deep"]);
  });
});

describe("JSON", () => {
  it("is laid out without changing a value", () => {
    const long = '{"id":12345678901234567890,"a":[],"b":{ },"c":[1.0,{"x":"{\\"y\\": [1,2]}"}],"d":null}';
    expect(formatJson(long)).toBe(
      '{\n  "id": 12345678901234567890,\n  "a": [],\n  "b": {},\n  "c": [\n    1.0,\n    {\n      "x": "{\\"y\\": [1,2]}"\n    }\n  ],\n  "d": null\n}',
    );
    expect(formatJson("true")).toBe("true");
    expect(formatJson("<html>")).toBeNull();
  });
});

describe("Run buttons", () => {
  it("open the request of the annotation, also after edits above it", async () => {
    const { api, run, titles } = await openApp({
      name: "a",
      request: request({ method: "POST", url: "http://localhost:8080/a/{id}", body: '{\n  "x": 1\n}' }),
      notes: ["Not in this project, so the fields are unknown: Money."],
    });
    expect(byId(root, "run-endpoint").getAttribute("aria-label")).toBe("Run POST /a/{id}");
    const view = EditorView.findFromDOM(byId(root, "editor"))!;
    view.dispatch({ changes: { from: 0, insert: "// new\n" } });
    await run();
    expect(api.prepareRequest).toHaveBeenCalledWith({ spaceId: 1, project: null }, "src/A.java", `// new\n${CODE}`, 3, 0);

    expect(titles()).toEqual(["A.java ●", "a"]);
    expect(byId<HTMLSelectElement>(root, "curl-method").value).toBe("POST");
    expect(byId<HTMLInputElement>(root, "curl-url").value).toBe("http://localhost:8080/a/{id}");
    expect(text("curl-body")).toBe('{\n  "x": 1\n}');
    expect(byId(root, "curl-notes").textContent).toContain("Money");
    expect(byId(root, "curl-environment").hidden).toBe(true);
    // The list of requests comes up on the right.
    expect(byId(root, "curl-panel").hidden).toBe(false);
    expect(api.sendRequest).not.toHaveBeenCalled();
    await draftKept();
  });

  it("let the user choose between several paths", async () => {
    const { api, run } = await openApp({ name: "b", request: request(), notes: [] });
    await run(1);
    expect(all(root, "run-url").map((item) => item.textContent)).toEqual(["/b", "/c"]);
    click(all(root, "run-url")[1]);
    await flush();
    expect(api.prepareRequest).toHaveBeenLastCalledWith(expect.anything(), "src/A.java", CODE, 4, 1);
  });

  it("go back to the tab that is open, which keeps what the user changed", async () => {
    const prepared = { name: "a", request: request({ url: "http://localhost:8080/a" }), notes: [] };
    const { api, run, titles } = await openApp(prepared);
    await run();
    api.prepareRequest.mockResolvedValue({ ...prepared, request: request({ url: "http://localhost:8080/new" }) });
    await run();
    expect(byId<HTMLInputElement>(root, "curl-url").value).toBe("http://localhost:8080/new");
    type(byId(root, "curl-url"), "http://localhost:8080/mine");
    api.prepareRequest.mockResolvedValue(prepared);
    await run();
    expect(byId<HTMLInputElement>(root, "curl-url").value).toBe("http://localhost:8080/mine");
    expect(titles()).toEqual(["A.java", "a ●"]);
  });

  it("keep methods of the same name and path apart", async () => {
    const prepared = { name: "a", request: request({ url: "http://localhost:8080/a" }), notes: [] };
    const { api, run, titles } = await openApp(prepared);
    await run();
    type(byId(root, "curl-url"), "http://localhost:8080/mine");
    api.prepareRequest.mockResolvedValue({ ...prepared, request: request({ method: "PUT", url: "http://localhost:8080/a" }) });
    await run();
    expect(all<HTMLSelectElement>(root, "curl-method").at(-1)!.value).toBe("PUT");
    expect(titles()).toEqual(["A.java", "a ●", "a"]);
  });

  it("do not show an answer to what is another request by now", async () => {
    const prepared = { name: "a", request: request({ url: "http://localhost:8080/a", body: "one\r\ntwo" }), notes: [] };
    const { api, run, titles } = await openApp(prepared);
    await run();
    // Other line ends are no change that the user made.
    expect(titles()).toEqual(["A.java", "a"]);
    click(byId(root, "curl-send"));
    await flush();
    await run();
    expect(byId(root, "curl-status").textContent).toContain("200 OK");
    api.prepareRequest.mockResolvedValue({ ...prepared, request: request({ url: "http://localhost:8080/new" }) });
    await run();
    expect(byId(root, "curl-status").textContent).toBe("Not sent yet");
  });

  it("show why a request cannot be made", async () => {
    const { api, run } = await openApp({ name: "a", request: request(), notes: [] });
    api.prepareRequest.mockRejectedValue("this endpoint is not there any more");
    await run();
    expect(byId(root, "notice").textContent).toBe("this endpoint is not there any more");
  });
});

describe("Sample variables", () => {
  const open = async (): Promise<void> => {
    click(byId(root, "curl-add"));
    click(byId(root, "curl-open-samples"));
    await flush();
  };
  const names = (): string[] => all<HTMLInputElement>(root, "curl-sample-name").map((box) => box.value);

  it("are added, changed and removed in a tab of their own", async () => {
    const { api, titles } = await openApp({ name: "a", request: request(), notes: [] });
    await open();
    expect(titles()).toEqual(["A.java", "Sample variables"]);
    expect(names()).toEqual(["userId"]);

    click(byId(root, "curl-sample-add"));
    // Nothing is typed yet, so there is nothing to save.
    expect(titles()[1]).toBe("Sample variables");
    type(all<HTMLInputElement>(root, "curl-sample-name")[1], "lang");
    type(all<HTMLInputElement>(root, "curl-sample-value")[1], "vi");
    type(all<HTMLInputElement>(root, "curl-sample-value")[0], "43");
    expect(titles()[1]).toBe("Sample variables ●");
    click(byId(root, "curl-samples-save"));
    await flush();
    expect(api.saveCurlSamples).toHaveBeenLastCalledWith([{ name: "userId", value: "43" }, { name: "lang", value: "vi" }]);
    expect(titles()[1]).toBe("Sample variables");

    click(all(root, "curl-sample-remove")[0]);
    expect(names()).toEqual(["lang"]);
    byId(root, "curl-sample-name").dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true }));
    await flush();
    expect(api.saveCurlSamples).toHaveBeenLastCalledWith([{ name: "lang", value: "vi" }]);
  });

  it("have one tab, which asks before changes are lost", async () => {
    const { api, titles } = await openApp({ name: "a", request: request(), notes: [] });
    await open();
    type(byId(root, "curl-sample-name"), "mine");
    await open();
    expect(titles()).toEqual(["A.java", "Sample variables ●"]);
    expect(names()).toEqual(["mine"]);

    api.saveCurlSamples.mockRejectedValue("“a” and “A” are the same name");
    click(byId(root, "curl-samples-save"));
    await flush();
    expect(byId(root, "curl-samples-status").textContent).toBe("“a” and “A” are the same name");
    expect(titles()[1]).toBe("Sample variables ●");

    click(all(root, "tab-close")[1]);
    await flush();
    expect(byId(root, "dialog").textContent).toContain("The list of sample variables has changes");
    await submit();
    expect(titles()).toEqual(["A.java"]);
  });

  it("cannot be saved over when they could not be read", async () => {
    const { api } = await openApp({ name: "a", request: request(), notes: [] });
    api.listCurlSamples.mockRejectedValue("database lock poisoned");
    await open();
    expect(byId(root, "curl-samples-status").textContent).toBe("database lock poisoned");
    click(byId(root, "curl-samples-save"));
    await flush();
    expect(api.saveCurlSamples).not.toHaveBeenCalled();
  });
});

describe("The code of a request", () => {
  const source: CodeSource = {
    space_id: 1,
    project: null,
    path: "src/A.java",
    class: "A",
    function: "a",
    method: "POST",
    url: "/a/{id}",
  };
  const cursorLine = (): number => {
    const { state } = EditorView.findFromDOM(byId(root, "editor"))!;
    return state.doc.lineAt(state.selection.main.head).number;
  };

  it("opens in the tab that the file has, with the text on screen", async () => {
    const { api, run, titles } = await openApp({ name: "a", request: request({ source }), notes: [] });
    EditorView.findFromDOM(byId(root, "editor"))!.dispatch({ changes: { from: 0, insert: "//\n" } });
    await run();
    expect(byId(root, "curl-source").textContent).toBe("ƒ A.a()");
    click(byId(root, "curl-source"));
    await flush();
    expect(api.findRequestCode).toHaveBeenCalledWith(source, `//\n${CODE}`);
    expect(titles()).toEqual(["A.java ●", "a"]);
    expect(root.querySelector('.tab.active')!.textContent).toContain("A.java");
    expect(cursorLine()).toBe(3);
    await draftKept();
  });

  it("opens in a new tab from the list, and says when the method is gone", async () => {
    const { api, kept, run, titles } = await openApp({ name: "a", request: request({ source }), notes: [] });
    kept.requests.push(
      { id: 1, folder_id: null, name: "Code", request: request({ source }) },
      { id: 2, folder_id: null, name: "Mine", request: request() },
    );
    await run();
    // One is kept for this method already.
    click(byId(root, "run-new"));
    await flush();
    expect(all(root, "curl-from-code")).toHaveLength(1);
    const menuOf = (index: number): void => {
      const row = all(root, "curl-request-row")[index];
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    };
    menuOf(1);
    expect(maybe(root, "curl-code")).toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    click(all(root, "tab-close")[0]);
    await flush();
    expect(titles()).toEqual(["a"]);
    menuOf(0);
    click(byId(root, "curl-code"));
    await flush();
    expect(api.findRequestCode).toHaveBeenCalledWith(source, null);
    expect(titles()).toEqual(["a", "A.java"]);
    expect(cursorLine()).toBe(3);

    api.findRequestCode.mockResolvedValue(null);
    menuOf(0);
    click(byId(root, "curl-code"));
    await flush();
    expect(titles()).toHaveLength(2);
    expect(byId(root, "notice").textContent).toBe("A.a() is not in src/A.java any more.");
  });

  it("lets the user open one that is kept, or make a new one", async () => {
    const { api, kept, run, titles } = await openApp({ name: "a", request: request({ source }), notes: [] });
    const keep = (id: number, name: string, more: Partial<CodeSource>, folder_id: number | null = null): void => {
      kept.requests.push({ id, folder_id, name, request: request({ url: `http://a.test/${id}`, source: { ...source, ...more } }) });
    };
    kept.folders.push({ id: 50, name: "Shop", parent_id: null }, { id: 51, name: "Orders", parent_id: 50 });
    keep(1, "Good", {}, 51);
    // The path in the annotation was changed since.
    keep(2, "Before", { url: "/old" });
    keep(3, "Overload", { url: "/a/all" });
    keep(4, "Other project", { space_id: 2 });
    keep(5, "Other class", { class: "B" });
    // The project with this id was another one then.
    keep(7, "Removed project", { root: "/old" });
    kept.requests.push({ id: 6, folder_id: null, name: "Imported", request: request() });
    api.findRequestCode.mockImplementation(async ({ url }) => (url === "/a/all" ? 9 : 3));

    await run();
    const labels = (): Array<string | null> => Array.from(byId(root, "menu").children, (item) => item.textContent);
    expect(labels()).toEqual(["Open “Good” · Shop / Orders", "Open “Before”", "New request"]);
    // The text on screen decides, as it may not be saved.
    expect(api.findRequestCode).toHaveBeenCalledWith(expect.objectContaining({ url: "/old" }), CODE);
    expect(titles()).toEqual(["A.java"]);
    click(all(root, "run-saved")[1]);
    await flush();
    expect(titles()).toEqual(["A.java", "Before"]);
    expect(byId<HTMLInputElement>(root, "curl-url").value).toBe("http://a.test/2");

    // Its tab is used again, with what the user changed in it.
    type(byId(root, "curl-url"), "http://a.test/mine");
    await run();
    click(all(root, "run-saved")[1]);
    await flush();
    expect(titles()).toEqual(["A.java", "Before ●"]);
    expect(byId<HTMLInputElement>(root, "curl-url").value).toBe("http://a.test/mine");

    await run();
    click(byId(root, "run-new"));
    await flush();
    expect(titles()).toEqual(["A.java", "Before ●", "a"]);
  });

  it("offers what is kept for the path that was chosen", async () => {
    const own = { ...source, function: "b", url: "/b" };
    const { kept, run } = await openApp({ name: "b", request: request({ source: own }), notes: [] });
    kept.requests.push(
      { id: 1, folder_id: null, name: "B", request: request({ source: own }) },
      { id: 2, folder_id: null, name: "C", request: request({ source: { ...own, url: "/c" } }) },
    );
    await run(1);
    click(all(root, "run-url")[0]);
    await flush();
    expect(all(root, "run-saved").map((item) => item.textContent)).toEqual(["Open “B”"]);
  });

  it("goes to the project that it is in, unless that was removed", async () => {
    const { api, kept, run } = await openApp({ name: "a", request: request(), notes: [] });
    const other = { ...space, id: 2, name: "two" };
    api.listSpaces.mockResolvedValue([space, other]);
    kept.requests.push(
      { id: 1, folder_id: null, name: "Other", request: request({ source: { ...source, space_id: 2 } }) },
      { id: 2, folder_id: null, name: "Gone", request: request({ source: { ...source, space_id: 9 } }) },
    );
    window.dispatchEvent(new Event("focus"));
    await flush();
    await run();
    expect(byId(root, "curl-source").hidden).toBe(true);
    const go = async (index: number): Promise<void> => {
      const row = all(root, "curl-request-row")[index];
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      click(byId(root, "curl-code"));
      await flush();
    };
    await go(1);
    expect(byId(root, "notice").textContent).toContain("The project of A.a() is not in the list");
    expect(all(root, "tab")).toHaveLength(2);
    await go(0);
    // Only the tab of the other project is there.
    expect(all(root, "tab").map((tab) => tab.textContent)).toEqual([expect.stringContaining("A.java")]);
  });
});

describe("Import", () => {
  const choose = async (text: string): Promise<void> => {
    const input = byId<HTMLInputElement>(root, "curl-import-file");
    Object.defineProperty(input, "files", { configurable: true, value: [{ size: text.length, text: async () => text }] });
    input.dispatchEvent(new Event("change"));
    await vi.waitFor(() => byId(root, "curl-import-result"));
  };

  it("adds what is in a file and says what was left out", async () => {
    const { api, run } = await openApp({ name: "a", request: request(), notes: [] });
    await run();
    const item = { name: "One", request: { method: "POST", url: "http://a.test", body: { mode: "formdata" } } };
    await choose(JSON.stringify({ info: { name: "Shop" }, item: [item] }));
    const [[folders]] = api.importCurl.mock.calls;
    expect(folders[0].requests[0].request.source).toBeUndefined();
    const lines = Array.from(byId(root, "curl-import-result").children, (line) => line.textContent);
    expect(lines).toEqual(["Added 1 request in “Shop”.", expect.stringContaining("form-data")]);
  });

  it("adds nothing from another file", async () => {
    const { api, run } = await openApp({ name: "a", request: request(), notes: [] });
    await run();
    await choose('{"a": 1}');
    expect(api.importCurl).not.toHaveBeenCalled();
    expect(byId(root, "dialog").textContent).toContain("Nothing was imported");
  });
});

describe("Export", () => {
  it("writes all, a folder or a request, as it is saved", async () => {
    const { api, kept, run } = await openApp({ name: "a", request: request(), notes: [] });
    kept.folders.push({ id: 50, name: "Shop/VN", parent_id: null }, { id: 51, name: "Orders", parent_id: 50 });
    const secret = [{ name: "Authorization", value: "Bearer abc", enabled: true }];
    kept.requests.push(
      { id: 1, folder_id: null, name: "Top", request: request() },
      { id: 2, folder_id: 51, name: "Deep", request: request({ headers: secret }) },
    );
    await run();
    const save = async (format: string, signIn = false): Promise<[string, string]> => {
      type(byId(root, "curl-export-format"), format);
      byId<HTMLInputElement>(root, "curl-export-sign-in").checked = signIn;
      const before = api.saveCurlExport.mock.calls.length;
      await submit();
      // What writes YAML is loaded when it is needed first, which can take a while.
      await vi.waitFor(() => expect(api.saveCurlExport).toHaveBeenCalledTimes(before + 1));
      await flush();
      return api.saveCurlExport.mock.lastCall!;
    };
    const menuOf = (row: HTMLElement): void => {
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      click(byId(root, "curl-export"));
    };
    click(byId(root, "curl-add"));
    click(byId(root, "curl-export"));
    let [name, text] = await save("postman");
    expect(name).toBe("CarsonCurl.json");
    expect(text).toContain('"Top"');
    expect(text).toContain('"Deep"');
    expect(text).not.toContain("abc");
    expect(byId(root, "curl-export-result").textContent).toContain("Sign-in values are left empty");
    await submit();

    menuOf(all(root, "curl-folder-row")[0]);
    [name, text] = await save("openapi-yaml", true);
    expect(name).toBe("Shop-VN.yaml");
    expect(text).toContain("title: Shop/VN");
    expect(text).not.toContain("Top");
    await submit();

    // Cancelled where the file is chosen: nothing more is said.
    api.saveCurlExport.mockResolvedValueOnce(null);
    menuOf(all(root, "curl-request-row")[1]);
    [name, text] = await save("hoppscotch");
    expect(name).toBe("Top.json");
    expect(text).not.toContain("Deep");
    expect(maybe(root, "dialog")).toBeNull();
  });

  it("says when there is nothing", async () => {
    const { api, run } = await openApp({ name: "a", request: request(), notes: [] });
    await run();
    click(byId(root, "curl-add"));
    click(byId(root, "curl-export"));
    await submit();
    expect(byId(root, "dialog-error").textContent).toBe("There are no requests to export.");
    expect(api.saveCurlExport).not.toHaveBeenCalled();
  });
});

describe("Search", () => {
  const rows = (): string[] =>
    Array.from(byId(root, "curl-panel").querySelectorAll('[role="treeitem"] .file-name'), (name) => name.textContent!);

  it("finds saved requests by name, address and folder", async () => {
    const { kept, run } = await openApp({ name: "a", request: request(), notes: [] });
    kept.folders.push(
      { id: 50, name: "Cửa hàng", parent_id: null },
      { id: 51, name: "Orders", parent_id: 50 },
      { id: 52, name: "Empty", parent_id: null },
    );
    kept.requests.push(
      { id: 1, folder_id: 51, name: "Cancel", request: request({ url: "http://a.test/v1/stop" }) },
      { id: 2, folder_id: 50, name: "List", request: request({ url: "http://a.test/v1/all" }) },
      { id: 3, folder_id: null, name: "Top", request: request({ url: "http://b.test/health" }) },
    );
    await run();
    const every = ["Cửa hàng", "Orders", "Cancel", "List", "Empty", "Top"];
    expect(rows()).toEqual(every);
    const find = (text: string): string[] => {
      type(byId(root, "curl-search"), text);
      return rows();
    };
    expect(find("cancel")).toEqual(["Cửa hàng", "Orders", "Cancel"]);
    expect(find(" V1/ALL ")).toEqual(["Cửa hàng", "List"]);
    expect(find("order")).toEqual(["Cửa hàng", "Orders", "Cancel"]);
    // All that is in the folder, without the accents too.
    expect(find("cua hang")).toEqual(["Cửa hàng", "Orders", "Cancel", "List"]);
    expect(find("nothing")).toEqual([]);
    expect(byId(root, "curl-note").textContent).toBe("No request matches “nothing”.");
    expect(find("")).toEqual(every);
  });

  it("looks into closed folders, which stay closed afterwards", async () => {
    const { kept, run } = await openApp({ name: "a", request: request(), notes: [] });
    kept.folders.push({ id: 50, name: "Shop", parent_id: null });
    kept.requests.push({ id: 1, folder_id: 50, name: "Cancel", request: request() });
    await run();
    click(byId(root, "curl-folder-row"));
    expect(rows()).toEqual(["Shop"]);
    type(byId(root, "curl-search"), "cancel");
    expect(rows()).toEqual(["Shop", "Cancel"]);
    click(byId(root, "curl-folder-row"));
    expect(rows()).toEqual(["Shop"]);
    click(byId(root, "curl-folder-row"));
    expect(rows()).toEqual(["Shop", "Cancel"]);
    type(byId(root, "curl-search"), "");
    expect(rows()).toEqual(["Shop"]);
  });
});

describe("History", () => {
  const urls = (): string[] =>
    all(root, "curl-history-row").map((row) => row.querySelector(".curl-sent-url")!.textContent!);
  const send = async (url: string): Promise<void> => {
    type(byId(root, "curl-url"), url);
    click(byId(root, "curl-send"));
    await flush();
  };
  const choose = async (row: HTMLElement, item: string): Promise<void> => {
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    click(byId(root, item));
    await flush();
  };

  it("lists what was sent, finds it by its address and removes it", async () => {
    const { api, run } = await openApp({ name: "a", request: request({ method: "POST" }), notes: [] });
    await run();
    click(byId(root, "curl-view-history"));
    await flush();
    expect(byId(root, "curl-note").textContent).toContain("Nothing was sent yet");

    await send("http://a.test/orders");
    api.listCurlHistory.mockImplementationOnce(async () => [
      { id: 90, name: "a", method: "POST", url: "http://a.test/users", status: null, sent_at: "2026-12-28T09:30:00.000Z" },
      { id: 91, name: "a", method: "POST", url: "http://a.test/orders", status: 200, sent_at: "2026-12-28T09:29:00.000Z" },
    ]);
    // Without an answer the list is read again too.
    api.sendRequest.mockRejectedValueOnce("Could not connect");
    await send("http://a.test/users");
    // It cannot be sent, so it was not.
    await send("http://a.test/{id}");
    expect(urls()).toEqual(["http://a.test/users", "http://a.test/orders"]);
    const texts = all(root, "curl-history-row").map((row) => row.textContent);
    expect(texts).toEqual([expect.stringMatching(/^POST.*No answer$/), expect.stringMatching(/^POST.*200$/)]);

    type(byId(root, "curl-search"), "ORDERS");
    expect(urls()).toEqual(["http://a.test/orders"]);
    type(byId(root, "curl-search"), "");
    await choose(all(root, "curl-history-row")[0], "curl-history-delete");
    expect(urls()).toEqual(["http://a.test/orders"]);
    await choose(byId(root, "curl-history-row"), "curl-history-clear");
    expect(urls()).toHaveLength(1);
    await submit();
    expect(api.deleteCurlHistory).toHaveBeenLastCalledWith(null);
    expect(urls()).toEqual([]);
  });

  it("opens a request again as it was sent", async () => {
    const { api, run, titles } = await openApp({
      name: "pay",
      request: request({ url: "http://dev.test/pay/{id}", variables: { id: "7" }, environments, environment: "dev" }),
      notes: [],
    });
    await run();
    click(byId(root, "curl-view-history"));
    click(byId(root, "curl-send"));
    // What is changed while it waits was not sent.
    type(byId(root, "curl-url"), "http://dev.test/pay/other");
    await flush();
    expect(urls()).toEqual(["http://dev.test/pay/7"]);
    // Another environment was chosen since.
    localStorage.setItem("carson-cli.curl-environment", "live");
    const last = <T extends HTMLElement>(id: string): T => all<T>(root, id).at(-1)!;

    click(byId(root, "curl-history-row"));
    await flush();
    expect(titles()).toEqual(["A.java", "pay ●", "pay"]);
    expect(last<HTMLInputElement>("curl-url").value).toBe("http://dev.test/pay/{id}");
    expect(last<HTMLSelectElement>("curl-environment").value).toBe("dev");
    expect(last("curl-final").textContent).toBe("http://dev.test/pay/7");
    expect(api.sendRequest).toHaveBeenCalledOnce();

    // It has one tab, which keeps what the user changes there.
    type(last("curl-url"), "http://dev.test/mine");
    click(byId(root, "curl-history-row"));
    await flush();
    expect(titles()).toEqual(["A.java", "pay ●", "pay ●"]);
    expect(last<HTMLInputElement>("curl-url").value).toBe("http://dev.test/mine");
  });

  it("goes back to all saved requests when a folder is added", async () => {
    const { kept, run } = await openApp({ name: "a", request: request(), notes: [] });
    kept.requests.push({ id: 1, folder_id: null, name: "One", request: request() });
    await run();
    click(byId(root, "curl-view-history"));
    type(byId(root, "curl-search"), "something else");
    click(byId(root, "curl-add"));
    click(byId(root, "curl-new-folder"));
    type(byId(root, "field-name"), "Orders");
    await submit();
    expect(byId(root, "curl-view-saved").getAttribute("aria-selected")).toBe("true");
    expect(byId(root, "curl-folder-row").textContent).toContain("Orders");
    expect(all(root, "curl-request-row")).toHaveLength(1);
  });

  it("does not hide an answer that it cannot keep", async () => {
    const { api, run } = await openApp({ name: "a", request: request(), notes: [] });
    await run();
    api.sendRequest.mockResolvedValue(answer({ history_problem: "disk full" }));
    click(byId(root, "curl-send"));
    await flush();
    expect(byId(root, "curl-status").textContent).toContain("200 OK");
    expect(byId(root, "notice").textContent).toBe("This request is not in the history: disk full");
  });
});

describe("CarsonCurl", () => {
  it("sends only what is ticked, once everything is filled in", async () => {
    const { api, run } = await openApp({
      name: "a",
      request: request({
        method: "POST",
        url: "http://localhost:8080/a/{id}",
        params: [
          { name: "dry", value: "", enabled: false },
          { name: "page", value: "1", enabled: true },
        ],
        headers: [
          { name: "x-lang", value: " vi ", enabled: true },
          { name: "x-off", value: "1", enabled: false },
        ],
        body: "{}",
      }),
      notes: [],
    });
    await run();
    click(byId(root, "curl-send"));
    await flush();
    expect(api.sendRequest).not.toHaveBeenCalled();
    expect(byId(root, "curl-status").textContent).toBe("Fill in id first.");
    expect(document.activeElement).toBe(byId(root, "curl-variable"));

    type(byId(root, "curl-variable"), "7");
    // Filling in a value ticks it.
    type(all<HTMLInputElement>(root, "curl-field-value")[0], "true");
    expect(byId(root, "curl-final").textContent).toBe("http://localhost:8080/a/7?dry=true&page=1");
    click(byId(root, "curl-send"));
    await flush();
    expect(api.sendRequest).toHaveBeenCalledWith(expect.any(String), {
      method: "POST",
      url: "http://localhost:8080/a/7?dry=true&page=1",
      headers: [["x-lang", "vi"]],
      body: "{}",
    }, expect.objectContaining({ name: "a" }));
    expect(byId(root, "curl-status").textContent).toBe("200 OK · 12 ms · 27 B");
    expect(text("curl-answer")).toBe('{\n  "id": 12345678901234567890\n}');
    click(byId(root, "curl-answer-headers"));
    expect(text("curl-answer")).toBe("Content-Type: application/json");
  });

  it("shows errors, and can stop waiting", async () => {
    const { api, run } = await openApp({ name: "a", request: request(), notes: [] });
    await run();
    let refuse: (reason: string) => void = () => {};
    api.sendRequest.mockImplementation(() => new Promise((_, reject) => (refuse = reject)));
    click(byId(root, "curl-send"));
    await flush();
    expect(byId(root, "curl-send").hidden).toBe(true);
    click(byId(root, "curl-stop"));
    const [id] = api.sendRequest.mock.calls[0] as unknown as [string];
    expect(api.stopRequest).toHaveBeenCalledWith(id);
    refuse("The request was stopped.");
    await flush();
    expect(byId(root, "curl-status").textContent).toBe("The request was stopped.");
    expect(byId(root, "curl-send").hidden).toBe(false);

    api.sendRequest.mockResolvedValue(answer({ status: 500, reason: "", body: "<b>no</b>" }));
    click(byId(root, "curl-send"));
    await flush();
    expect(byId(root, "curl-status").classList.contains("error")).toBe(true);
    expect(text("curl-answer")).toBe("<b>no</b>");
  });

  it("chooses the environment of a client, but never production by itself", async () => {
    const prepared = {
      name: "pay",
      request: request({ url: "http://dev.test/pay/v1", environments, environment: "dev" }),
      notes: [],
    };
    const { run } = await openApp(prepared);
    await run();
    const choice = byId<HTMLSelectElement>(root, "curl-environment");
    expect(Array.from(choice.options, (option) => option.value)).toEqual(["dev", "live"]);
    type(choice, "live");
    expect(byId<HTMLInputElement>(root, "curl-url").value).toBe("https://live.test/pay/v1");
    // Only looking at another environment is no change.
    expect(byId(root, "curl-final").textContent).toBe("https://live.test/pay/v1");
    expect(localStorage.getItem("carson-cli.curl-environment")).toBeNull();
    await run();
    expect(byId<HTMLSelectElement>(root, "curl-environment").value).toBe("dev");
  });

  it("sends nothing before an environment is chosen when there is only production", async () => {
    const { api, run } = await openApp({
      name: "a",
      request: request({ url: "{server}/v1", environments: [environments[1]], environment: null }),
      notes: [],
    });
    await run();
    const choice = byId<HTMLSelectElement>(root, "curl-environment");
    expect(choice.selectedOptions[0].textContent).toBe("Choose…");
    click(byId(root, "curl-send"));
    await flush();
    expect(api.sendRequest).not.toHaveBeenCalled();
    type(choice, "live");
    expect(byId<HTMLInputElement>(root, "curl-url").value).toBe("https://live.test/pay/v1");
    click(byId(root, "curl-send"));
    await flush();
    expect(api.sendRequest).toHaveBeenCalledOnce();
  });

  it("remembers an environment by its profile, whatever its module is called", async () => {
    const names = ["dev · product-api", "qa · delivery", "prd · orders"];
    const { run } = await openApp({
      name: "pay",
      request: request({
        url: "http://0.test/v1",
        environments: names.map((name, index) => ({ name, url: `http://${index}.test` })),
        environment: names[0],
      }),
      notes: [],
    });
    await run();
    const choose = (name: string) => type(byId<HTMLSelectElement>(root, "curl-environment"), name);
    choose(names[1]);
    expect(localStorage.getItem("carson-cli.curl-environment")).toBe(names[1]);
    choose(names[0]);
    expect(localStorage.getItem("carson-cli.curl-environment")).toBe(names[0]);
    choose(names[2]);
    expect(localStorage.getItem("carson-cli.curl-environment")).toBe(names[0]);
  });

  it("says that a project has to be chosen first", async () => {
    const api = {
      listSpaces: async () => [],
      listTools: async () => ["shell"],
      listCurl: async () => ({ folders: [], requests: [{ id: 1, folder_id: null, name: "Kept", request: request() }] }),
    };
    localStorage.setItem("carson-cli.changes", "curl");
    await createCliApp(root, api as unknown as CliApi).ready;
    await flush();
    click(byId(root, "curl-request-row"));
    await flush();
    expect(root.textContent).toContain("Choose a project first");
  });

  it("saves a request in a folder and opens it from the list", async () => {
    const { api, kept, run, titles } = await openApp({
      name: "a",
      request: request({ url: "http://localhost:8080/a" }),
      notes: [],
    });
    await run();
    click(byId(root, "curl-save"));
    await flush();
    expect(byId<HTMLInputElement>(root, "curl-name").value).toBe("a");
    type(byId(root, "curl-name"), "List all");
    type(byId(root, "curl-new-folder"), "Shop");
    await submit();
    expect(kept.folders).toEqual([{ id: 1, name: "Shop", parent_id: null }]);
    expect(kept.requests[0]).toMatchObject({ id: 2, folder_id: 1, name: "List all" });
    expect(titles()).toEqual(["A.java", "List all"]);
    expect(byId(root, "curl-folder-row").textContent).toContain("Shop");
    expect(byId(root, "curl-request-row").textContent).toContain("List all");

    // Closing asks only when something changed.
    type(byId(root, "curl-url"), "http://localhost:8080/b");
    click(all(root, "tab-close")[1]);
    await flush();
    expect(byId(root, "confirm-message").textContent).toContain("List all has changes");
    click(byId(root, "dialog-cancel"));

    // Moved in the list meanwhile, it stays where it is now.
    kept.requests[0].folder_id = null;
    byId(root, "curl-url").dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true }));
    await flush();
    expect(maybe(root, "dialog")).toBeNull();
    expect(kept.requests[0]).toMatchObject({ folder_id: null, request: { url: "http://localhost:8080/b" } });
    click(all(root, "tab-close")[1]);
    await flush();
    expect(titles()).toEqual(["A.java"]);

    click(byId(root, "curl-request-row"));
    expect(titles()).toEqual(["A.java", "List all"]);
    click(byId(root, "curl-request-row"));
    expect(all(root, "tab")).toHaveLength(2);
    expect(api.saveCurlRequest).toHaveBeenCalledTimes(2);
  });

  it("makes folders in folders, and renames and deletes from the list", async () => {
    const { api, kept, run } = await openApp({ name: "a", request: request(), notes: [] });
    kept.folders.push({ id: 50, name: "Shop", parent_id: null });
    kept.requests.push({ id: 60, folder_id: 50, name: "One", request: request() });
    await run();
    const choose = async (row: HTMLElement, item: string): Promise<void> => {
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      click(byId(root, item));
      await flush();
    };
    await choose(byId(root, "curl-folder-row"), "curl-inner-folder");
    type(byId(root, "field-name"), "Orders");
    await submit();
    expect(api.saveCurlFolder).toHaveBeenCalledWith({ id: null, parent_id: 50, name: "Orders" });
    expect(all(root, "curl-folder-row").map((row) => row.style.paddingLeft)).toEqual(["8px", "22px"]);

    click(byId(root, "curl-request-row"));
    await choose(byId(root, "curl-request-row"), "curl-rename");
    type(byId(root, "field-name"), "Two");
    await submit();
    expect(all(root, "tab").at(-1)!.textContent).toContain("Two");

    // Not into itself or a folder in it.
    await choose(byId(root, "curl-folder-row"), "curl-move");
    expect(Array.from(byId<HTMLSelectElement>(root, "field-parent").options, (item) => item.text)).toEqual(["Top level"]);
    click(byId(root, "dialog-cancel"));

    await choose(byId(root, "curl-request-row"), "curl-delete");
    await submit();
    expect(maybe(root, "curl-request-row")).toBeNull();
    // A folder closes and opens.
    click(byId(root, "curl-folder-row"));
    expect(all(root, "curl-folder-row")).toHaveLength(1);
  });
});
