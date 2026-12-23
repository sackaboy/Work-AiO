// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ChangedFile, CliApi, Target } from "../cli/api";
import { createCliApp } from "../cli/app";
import { createFilePane, keptDrafts, lineSeparatorOf } from "../cli/editor";
import { h } from "../dom";
import { all, byId, click, flush, maybe } from "./helpers";

const TARGET: Target = { spaceId: 1, project: null };

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});

/** A disk with one file; its version is its text. */
async function openEditor(text: string, path = "src/App.txt", disk = { text }) {
  const api = {
    readFile: vi.fn(async () => ({ text: disk.text, version: disk.text })),
    writeFile: vi.fn(async (_target: Target, _path: string, next: string, version: string | null) => {
      if (version !== null && version !== disk.text) return null;
      disk.text = next;
      return next;
    }),
  };
  const onTitle = vi.fn();
  const onSaved = vi.fn();
  const pane = createFilePane(api as unknown as CliApi, TARGET, path, onTitle, onSaved);
  document.body.append(pane.element);
  await pane.start();
  const view = EditorView.findFromDOM(pane.element)!;
  const insert = (at: number, value: string) => view.dispatch({ changes: { from: at, insert: value } });
  const save = async () => {
    click(byId(pane.element, "editor-save"));
    await flush();
  };
  return { disk, api, pane, view, insert, save, onTitle, onSaved, root: pane.element };
}

describe("File editor", () => {
  it("shows the whole file and saves an edit", async () => {
    const { disk, pane, view, insert, save, onTitle, onSaved, root } = await openEditor("một\nhai\n");
    expect(view.state.sliceDoc()).toBe("một\nhai\n");
    expect(byId<HTMLButtonElement>(root, "editor-save").disabled).toBe(true);
    expect(await pane.isBusy()).toBe(false);

    insert(3, " đường");
    expect(onTitle).toHaveBeenLastCalledWith("App.txt ●");
    expect(await pane.isBusy()).toBe(true);
    await save();

    expect(disk.text).toBe("một đường\nhai\n");
    expect(onTitle).toHaveBeenLastCalledWith("App.txt");
    expect(onSaved).toHaveBeenCalledOnce();
    expect(await pane.isBusy()).toBe(false);
  });

  it("saves with Cmd+S or Ctrl+S", async () => {
    const { disk, view, insert } = await openEditor("a");
    insert(1, "b");
    // "Mod" is Ctrl where the tests run and Cmd on a Mac.
    for (const init of [{ ctrlKey: true }, { metaKey: true }]) {
      view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true, cancelable: true, ...init }));
    }
    await flush();
    expect(disk.text).toBe("ab");
  });

  it("keeps line ends as they are", async () => {
    for (const text of ["a\r\nb\r\n", "a\nb\n", "a\r\nb\nc", "a\rb"]) {
      const { disk, insert, save } = await openEditor(text);
      insert(0, "x");
      await save();
      expect(disk.text).toBe(`x${text}`);
    }
    expect(lineSeparatorOf("\r\na\nb")).toBe("\n");
  });

  it("follows other programs while there are no edits, and keeps the cursor", async () => {
    const { disk, pane, view, root } = await openEditor("one\ntwo\nthree\n");
    view.dispatch({ selection: { anchor: 10 } });

    disk.text = "zero\none\ntwo\nthree\n";
    await pane.refresh();

    expect(view.state.sliceDoc()).toBe(disk.text);
    expect(view.state.selection.main.anchor).toBe(15);
    expect(await pane.isBusy()).toBe(false);
    expect(byId(root, "editor-status").textContent).toBe("");
  });

  it("never loses either side when both changed the file", async () => {
    const { disk, pane, view, insert, save, root } = await openEditor("base");
    insert(4, " mine");
    disk.text = "from an agent";

    await pane.refresh();
    expect(view.state.sliceDoc()).toBe("base mine");
    await save();
    expect(disk.text).toBe("from an agent");
    expect(byId(root, "editor-conflict").hidden).toBe(false);

    click(byId(root, "editor-overwrite"));
    await flush();
    expect(disk.text).toBe("base mine");
    expect(byId(root, "editor-conflict").hidden).toBe(true);

    insert(0, "more ");
    disk.text = "agent again";
    await save();
    click(byId(root, "editor-reload"));
    await flush();
    expect(view.state.sliceDoc()).toBe("agent again");
    expect(await pane.isBusy()).toBe(false);
  });

  it("says why a file cannot be opened or saved, and keeps the edit", async () => {
    const { api, pane, view, insert, save, root } = await openEditor("a");
    insert(1, "b");
    api.writeFile.mockRejectedValueOnce("Permission denied");
    await save();
    expect(byId(root, "editor-status").textContent).toBe("Permission denied");
    expect(view.state.sliceDoc()).toBe("ab");
    expect(await pane.isBusy()).toBe(true);

    api.readFile.mockRejectedValueOnce("this is not a text file");
    const broken = createFilePane(api as unknown as CliApi, TARGET, "a.png", () => {}, () => {});
    await broken.start();
    expect(byId(broken.element, "editor-status").textContent).toBe("this is not a text file");
  });
});

describe("Edits that were not saved when the app was closed", () => {
  const pause = () => new Promise((resolve) => setTimeout(resolve, 350));

  it("come back as unsaved edits, and are gone once saved", async () => {
    const first = await openEditor("một\r\nhai");
    first.insert(3, " đường");
    await pause();
    expect(keptDrafts([1])).toEqual(["src/App.txt"]);

    const second = await openEditor("", "src/App.txt", first.disk);
    expect(second.view.state.sliceDoc()).toBe("một đường\r\nhai");
    expect(await second.pane.isBusy()).toBe(true);
    expect(first.disk.text).toBe("một\r\nhai");
    await second.save();
    expect(first.disk.text).toBe("một đường\r\nhai");
    expect(keptDrafts([1])).toEqual([]);
  });

  it("do not overwrite what an agent wrote meanwhile", async () => {
    const first = await openEditor("base");
    first.insert(4, " mine");
    await pause();
    first.disk.text = "agent";

    const second = await openEditor("", "src/App.txt", first.disk);
    await second.save();
    expect(first.disk.text).toBe("agent");
    expect(byId(second.root, "editor-conflict").hidden).toBe(false);
  });

  it("are dropped when the tab is closed or the space was removed", async () => {
    const closed = await openEditor("a");
    closed.insert(0, "b");
    await pause();
    closed.pane.dispose();
    expect(keptDrafts([1])).toEqual([]);

    const removed = await openEditor("a");
    removed.insert(0, "b");
    await pause();
    expect(keptDrafts([2])).toEqual([]);
    expect(localStorage.length).toBe(0);
  });
});

describe("Opening files from Changes", () => {
  const file = (path: string, status: ChangedFile["status"] = "modified"): ChangedFile => ({
    path,
    old_path: null,
    status,
    staged: false,
    unstaged: true,
  });

  async function start() {
    const root = h("div");
    document.body.append(root);
    const api = {
      listTools: async () => ["shell"],
      listSpaces: async () => [
        { id: 1, kind: "project", missing: false, name: "one", path: "~/one", branch: "main", pinned: false, projects: [] },
      ],
      listChanges: async () => ({
        repository: true,
        branch: "main",
        files: [file("src/a.ts"), file("b.ts"), file("gone.ts", "deleted")],
        total: 3,
      }),
      readDiff: async () => ({ binary: false, truncated: false, lines: [] }),
      readFile: async (_target: Target, path: string) => ({ text: path, version: "1" }),
    } as unknown as CliApi;
    await createCliApp(root, api, () => ({
      element: h("div"),
      start: async () => {},
      focus: () => {},
      isBusy: async () => false,
      state: () => "idle",
      dispose: () => {},
    })).ready;
    await flush();
    click(byId(root, "empty-new-shell"));
    return root;
  }

  const press = (root: HTMLElement, index: number, detail: number) =>
    all(root, "change")[index].dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
  const doubleClick = async (root: HTMLElement, index: number) => {
    press(root, index, 1);
    press(root, index, 2);
    await flush();
  };
  const titles = (root: HTMLElement) => all(root, "tab").map((tab) => tab.querySelector(".tab-title")!.textContent);

  it("keeps one click for the difference and opens the file on the second", async () => {
    const root = await start();

    press(root, 0, 1);
    await flush();
    expect(byId(root, "diff").hidden).toBe(false);
    expect(titles(root)).toEqual(["Terminal"]);
    press(root, 0, 2);
    await flush();

    expect(byId(root, "diff").hidden).toBe(false);
    expect(titles(root)).toEqual(["Terminal", "a.ts"]);
    expect(byId(root, "editor").textContent).toContain("src/a.ts");
  });

  it("goes back to a file that is already open", async () => {
    const root = await start();
    await doubleClick(root, 0);
    await doubleClick(root, 1);
    await doubleClick(root, 0);

    expect(titles(root)).toEqual(["Terminal", "a.ts", "b.ts"]);
    expect(all(root, "tab")[1].getAttribute("aria-selected")).toBe("true");
  });

  it("explains that a deleted file cannot be opened", async () => {
    const root = await start();
    await doubleClick(root, 2);
    expect(titles(root)).toEqual(["Terminal"]);
    expect(byId(root, "notice").textContent).toContain("gone.ts was deleted");
  });

  it("asks before unsaved edits are thrown away, and does not list files as agents", async () => {
    const root = await start();
    await doubleClick(root, 1);
    EditorView.findFromDOM(byId(root, "editor"))!.dispatch({ changes: { from: 0, insert: "x" } });
    expect(titles(root)).toEqual(["Terminal", "b.ts ●"]);
    expect(maybe(root, "agents-count")).toBeNull();

    click(all(root, "tab-close")[1]);
    await flush();
    expect(byId(root, "confirm-message").textContent).toContain("b.ts has edits that are not saved");
    click(byId(root, "confirm-ok"));
    await flush();
    expect(titles(root)).toEqual(["Terminal"]);
  });
});
