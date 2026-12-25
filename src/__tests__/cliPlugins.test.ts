// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CliApi, Space } from "../cli/api";
import { createCliApp } from "../cli/app";
import type { Plugin } from "../cli/plugins/api";
import { all, byId, click, flush, maybe, type } from "./helpers";

let root: HTMLElement;

beforeEach(() => {
  localStorage.clear();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.body.innerHTML = '<div id="cli"></div>';
  root = document.querySelector<HTMLElement>("#cli")!;
});

const space = { id: 1, kind: "project", missing: false, name: "one", path: "~/one", branch: "main", pinned: false, projects: [] } as Space;

/** The window with a Java file open. */
async function openApp({ enabled = true, view = "files" } = {}) {
  const curl: Plugin = { id: "curl", name: "Curl", description: "HTTP requests", enabled };
  const api = {
    listSpaces: async () => [space],
    listTools: async () => ["shell"],
    listChats: async () => ({ chats: [], problem: null }),
    listChanges: async () => ({ repository: true, branch: "main", files: [{ path: "A.java", old_path: null, status: "modified", staged: false, unstaged: true }], total: 1 }),
    listDirectory: async () => ({ entries: [{ name: "A.java", path: "A.java", folder: false }], total: 1 }),
    readFile: async () => ({ text: 'class A {\n  @GetMapping("/a")\n  void a() {}\n}\n', version: "1" }),
    listRunPoints: vi.fn(async () => [{ line: 2, method: "GET", urls: ["/a"] }]),
    listCurl: vi.fn(async () => ({ folders: [], requests: [] })),
    stopRequest: vi.fn(async () => {}),
    listPlugins: vi.fn(async () => [{ ...curl }]),
    setPluginEnabled: vi.fn(async (_id: string, next: boolean) => {
      curl.enabled = next;
    }),
  };
  localStorage.setItem("carson-cli.changes", view);
  await createCliApp(root, api as unknown as CliApi).ready;
  await flush();
  return api;
}

async function openFile(): Promise<void> {
  byId(root, "tree-file").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
  await flush();
}

const newRequest = async (): Promise<void> => {
  click(byId(root, "toggle-curl"));
  await flush();
  click(byId(root, "curl-add"));
  click(byId(root, "curl-new-request"));
  await flush();
};
const openSettings = async (): Promise<void> => {
  click(byId(root, "open-settings"));
  await flush();
};
const toggle = async (): Promise<void> => {
  byId<HTMLInputElement>(root, "plugin-toggle").click();
  await flush();
};
const titles = (): string[] => all(root, "tab").map((tab) => tab.querySelector(".tab-title")!.textContent!);

describe("Curl as a plugin", () => {
  it("is taken out of the window when it is turned off, and comes back", async () => {
    const api = await openApp();
    await openFile();
    await vi.waitFor(() => expect(all(root, "run-endpoint")).toHaveLength(1));
    await newRequest();
    expect(titles()).toEqual(["A.java", "New request"]);

    await openSettings();
    expect(byId<HTMLInputElement>(root, "plugin-toggle").checked).toBe(true);
    await toggle();

    expect(api.setPluginEnabled).toHaveBeenCalledWith("curl", false);
    expect(maybe(root, "toggle-curl")).toBeNull();
    expect(byId(root, "curl-panel").hidden).toBe(true);
    expect(byId(root, "toggle-changes").getAttribute("aria-pressed")).toBe("true");
    expect(all(root, "run-endpoint")).toHaveLength(0);
    expect(titles()).toEqual(["A.java"]);
    // The dialog stays, and so does the focus in it.
    expect(document.activeElement).toBe(byId(root, "plugin-toggle"));

    // The file is still open and need not be opened again.
    await toggle();
    expect(api.setPluginEnabled).toHaveBeenLastCalledWith("curl", true);
    expect(maybe(root, "toggle-curl")).not.toBeNull();
    await vi.waitFor(() => expect(all(root, "run-endpoint")).toHaveLength(1));
  });

  it("asks before requests that are not saved are lost", async () => {
    const api = await openApp();
    await newRequest();
    type(byId(root, "curl-url"), "http://localhost/a");
    await openSettings();

    await toggle();
    expect(api.setPluginEnabled).not.toHaveBeenCalled();
    expect(byId<HTMLInputElement>(root, "plugin-toggle").checked).toBe(true);
    expect(byId(root, "plugin-note").textContent).toContain("New request");
    expect(all(root, "tab")).toHaveLength(1);

    click(byId(root, "plugin-off"));
    await flush();
    expect(api.setPluginEnabled).toHaveBeenCalledWith("curl", false);
    expect(byId<HTMLInputElement>(root, "plugin-toggle").checked).toBe(false);
    expect(all(root, "tab")).toHaveLength(0);
  });

  it("is not there at all when the app starts with it off", async () => {
    const api = await openApp({ enabled: false, view: "curl" });
    expect(maybe(root, "toggle-curl")).toBeNull();
    // What was open on the right last time belongs to it.
    expect(byId(root, "toggle-changes").getAttribute("aria-pressed")).toBe("true");
    byId(root, "change").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
    await flush();
    expect(titles()).toEqual(["A.java"]);
    expect(all(root, "run-endpoint")).toHaveLength(0);
    expect(api.listRunPoints).not.toHaveBeenCalled();
    expect(api.listCurl).not.toHaveBeenCalled();
  });

  it("stays as it was when that cannot be saved", async () => {
    const api = await openApp();
    api.setPluginEnabled.mockRejectedValueOnce("the disk is full");
    await openSettings();
    await toggle();
    expect(byId(root, "plugin-note").textContent).toContain("the disk is full");
    expect(byId<HTMLInputElement>(root, "plugin-toggle").checked).toBe(true);
    expect(maybe(root, "toggle-curl")).not.toBeNull();
  });
});
