// @vitest-environment jsdom
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChangedFile, CliApi, Target } from "../cli/api";
import { createCliApp } from "../cli/app";
import { createFilePane, keptDrafts, lineSeparatorOf, moveDrafts, selectedLines } from "../cli/editor";
import { openFinder } from "../cli/finder";
import { openMenu } from "../cli/menu";
import { openDialog } from "../dialog";
import { h } from "../dom";
import { all, byId, click, flush, maybe } from "./helpers";

const TARGET: Target = { spaceId: 1, project: null };

beforeEach(() => {
  // The page of a test has no layout, which the editor asks for when it scrolls.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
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

  it("ends pasted lines like those of the file", async () => {
    const paste = (view: EditorView, text: string): void => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.assign(event, { clipboardData: { getData: (type: string) => (type === "text/plain" ? text : "") } });
      view.contentDOM.dispatchEvent(event);
    };
    for (const [end, other] of [["\r\n", "\n"], ["\n", "\r\n"]]) {
      const { disk, view, save } = await openEditor(`a${end}b${end}`);
      paste(view, `x${other}y${other}`);
      expect(view.state.doc.lines).toBe(5);
      await save();
      expect(disk.text).toBe(["x", "y", "a", "b", ""].join(end));
    }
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

  it("saves by itself only what was edited, and leaves a conflict to the user", async () => {
    const { api, disk, pane, insert, root } = await openEditor("a");
    await pane.autoSave();
    expect(api.writeFile).not.toHaveBeenCalled();
    insert(1, "b");
    await pane.autoSave();
    expect(disk.text).toBe("ab");
    expect(await pane.isBusy()).toBe(false);

    insert(2, "c");
    disk.text = "from an agent";
    await pane.autoSave();
    expect(byId(root, "editor-conflict").hidden).toBe(false);
    await pane.autoSave();
    expect(api.writeFile).toHaveBeenCalledTimes(2);
    expect(disk.text).toBe("from an agent");
    expect(await pane.isBusy()).toBe(true);
  });

  it("goes on with a file that was renamed, with its unsaved edits", async () => {
    const { api, disk, pane, insert, save, onTitle, root } = await openEditor("a");
    insert(1, "b");
    pane.move("lib/New.txt");
    expect(onTitle).toHaveBeenLastCalledWith("New.txt ●");
    expect(root.querySelector(".editor-path")!.textContent).toBe("lib/New.txt");
    await save();
    expect(disk.text).toBe("ab");
    expect(api.writeFile).toHaveBeenLastCalledWith(TARGET, "lib/New.txt", "ab", "a");
  });

  it("drops unsaved edits when it is read from disk again", async () => {
    const { disk, pane, view, insert } = await openEditor("a");
    insert(1, "b");
    disk.text = "new";
    await pane.reload();
    expect(view.state.sliceDoc()).toBe("new");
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

  it("move along with a renamed folder of the same project", () => {
    const draft = (spaceId: number, path: string) => `carson-cli.draft:${JSON.stringify([spaceId, null, path])}`;
    for (const key of [draft(1, "src/a.ts"), draft(1, "src2/a.ts"), draft(2, "src/a.ts")]) localStorage.setItem(key, "{}");
    moveDrafts(TARGET, "src", "lib");
    expect(Object.keys(localStorage).sort()).toEqual([draft(1, "lib/a.ts"), draft(1, "src2/a.ts"), draft(2, "src/a.ts")]);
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

  it("stay when the tab is closed before the file could be read", async () => {
    const first = await openEditor("a");
    first.insert(0, "b");
    await pause();
    first.api.readFile.mockRejectedValueOnce("Permission denied");
    const unread = createFilePane(first.api as unknown as CliApi, TARGET, "src/App.txt", () => {}, () => {});
    await unread.start();
    unread.dispose();
    expect(keptDrafts([1])).toEqual(["src/App.txt"]);
  });
});

// Without this WebKit scrolls the code to its first line.
describe("Focus goes back to the code without scrolling it", () => {
  const escape = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  const item = { label: "Cut", testid: "cut", run: () => {} };

  async function focusOptions(show: (host: HTMLElement, code: HTMLElement) => void, leave: () => void) {
    const { view } = await openEditor("one\ntwo\n");
    const host = h("div");
    document.body.append(host);
    view.focus();
    show(host, view.contentDOM);
    const focus = vi.spyOn(view.contentDOM, "focus");
    leave();
    expect(focus).toHaveBeenCalled();
    expect(document.activeElement).toBe(view.contentDOM);
    return focus.mock.calls.map(([options]) => options);
  }

  it.each<[string, () => void]>([
    ["choosing an item", () => click(byId(document.body, "cut"))],
    ["Escape", escape],
    ["a click elsewhere", () => document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))],
  ])("when a menu closes by %s", async (_how, leave) => {
    const calls = await focusOptions((host, code) => openMenu(host, code, [item]), leave);
    expect(calls.every((options) => options?.preventScroll)).toBe(true);
  });

  it("when the finder closes", async () => {
    const calls = await focusOptions(
      (host) => void openFinder(host, { title: "", placeholder: "", query: "", delay: 0, search: async () => ({ sections: [] }) }),
      escape,
    );
    expect(calls).toEqual([{ preventScroll: true }]);
  });

  it("when a dialog closes", async () => {
    const calls = await focusOptions(
      (host) => void openDialog(host, { title: "", body: h("p"), submitLabel: "OK", onSubmit: async () => null }),
      escape,
    );
    expect(calls).toEqual([{ preventScroll: true }]);
  });
});

describe("Find in the file", () => {
  async function openFind(text: string, selection = { anchor: 0, head: 0 }) {
    const editor = await openEditor(text);
    const { root, view } = editor;
    view.dispatch({ selection });
    press(view.contentDOM, "f", { ctrlKey: true });
    const field = byId(root, "find-field") as HTMLInputElement;
    const type = (value: string, testid = "find-field") => {
      const input = byId(root, testid) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const selected = () => [view.state.selection.main.from, view.state.selection.main.to];
    const count = () => byId(root, "find-count").textContent;
    return { ...editor, field, type, selected, count };
  }
  const press = (element: Element, key: string, init: KeyboardEventInit = {}) =>
    element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));

  it("goes to the match at the cursor while typing, and counts", async () => {
    const { type, selected, count } = await openFind("foo bar\nFoo\nfob\n", { anchor: 1, head: 1 });
    type("fo");
    expect([selected(), count()]).toEqual([[8, 10], "2/3"]);
    // More letters stay on the match that is shown.
    type("foo");
    expect([selected(), count()]).toEqual([[8, 11], "2/2"]);
    type("bar");
    expect([selected(), count()]).toEqual([[4, 7], "1/1"]);
    type("nope");
    expect(count()).toBe("No results");
    type("");
    expect(count()).toBe("");
  });

  it("goes forward and back with Enter, but not while a word is composed", async () => {
    const { field, type, selected, count } = await openFind("a b a b a");
    type("a");
    press(field, "Enter");
    expect([selected(), count()]).toEqual([[4, 5], "2/3"]);
    press(field, "Enter", { isComposing: true });
    expect(count()).toBe("2/3");
    press(field, "Enter", { shiftKey: true });
    press(field, "Enter", { shiftKey: true });
    expect([selected(), count()]).toEqual([[8, 9], "3/3"]);
  });

  it("matches case, whole words and regular expressions", async () => {
    const { root, type, count } = await openFind("cat Cat cats a\\nb");
    type("cat");
    expect(count()).toBe("1/3");
    click(byId(root, "find-case"));
    expect(count()).toBe("1/2");
    click(byId(root, "find-word"));
    expect(count()).toBe("1/1");
    click(byId(root, "find-case"));
    click(byId(root, "find-word"));
    // What is typed is what is looked for, also with a backslash.
    type("\\n");
    expect(count()).toBe("1/1");
    click(byId(root, "find-regexp"));
    type("c.ts?");
    expect(count()).toBe("1/3");
    type("c(");
    expect(count()).toBe("Invalid regex");
  });

  it("starts with the selected text, but not with several lines", async () => {
    const one = await openFind("foo bar foo", { anchor: 8, head: 11 });
    expect([one.field.value, one.count()]).toEqual(["foo", "2/2"]);
    one.pane.dispose();
    const lines = await openFind("foo\nbar\n", { anchor: 0, head: 7 });
    expect([lines.field.value, lines.count(), lines.selected()]).toEqual(["", "", [0, 7]]);
  });

  it("replaces one and all, after the replace row is shown", async () => {
    const { root, view, type, count } = await openFind("a b a b a");
    type("a");
    const row = byId(root, "find-replace-row");
    expect(row.hidden).toBe(true);
    click(byId(root, "find-toggle-replace"));
    expect(row.hidden).toBe(false);
    type("xy", "find-replace-field");
    click(byId(root, "find-replace"));
    expect([view.state.doc.toString(), count()]).toEqual(["xy b a b a", "1/2"]);
    click(byId(root, "find-replace-all"));
    expect([view.state.doc.toString(), count()]).toEqual(["xy b xy b xy", "No results"]);
    // The next match is then past the end of the text as it was.
    type("xy");
    type("a longer text", "find-replace-field");
    click(byId(root, "find-replace"));
    click(byId(root, "find-replace"));
    expect([view.state.doc.toString(), count()]).toEqual(["xy b a longer text b a longer text", "1/1"]);
  });

  it("counts again when the file changes, and closes on the match", async () => {
    const { root, view, field, type, insert, selected, count } = await openFind("a b a");
    type("a");
    press(field, "Enter");
    insert(0, "a ");
    expect(count()).toBe("3/3");
    press(field, "Escape");
    expect(maybe(root, "find-field")).toBeNull();
    expect(document.activeElement).toBe(view.contentDOM);
    expect(selected()).toEqual([6, 7]);
  });
});

it("names the selected lines", () => {
  const lines = (anchor: number, head: number) =>
    selectedLines(EditorState.create({ doc: "one\ntwo\nthree\n", selection: { anchor, head } }), "src/A.java");
  expect(lines(1, 2)).toBe("src/A.java:1");
  expect(lines(1, 10)).toBe("src/A.java:1-3");
  expect(lines(10, 1)).toBe("src/A.java:1-3");
  // Whole lines end at the start of the next one.
  expect(lines(0, 8)).toBe("src/A.java:1-2");
  expect(lines(0, 4)).toBe("src/A.java:1");
});

describe("Tabs with files and programs", () => {
  let panes: Array<{ tool: string; state: "idle" | "ended"; paste: ReturnType<typeof vi.fn>; setTitle(title: string): void }>;
  let root: HTMLElement;
  let files: Array<ReturnType<typeof createFilePane>> = [];
  const writeFile = vi.fn(async (_target: Target, _path: string, text: string, _version: string | null) => text);
  // An editor keeps its draft a moment later, which must not reach the next test.
  afterEach(() => files.splice(0).forEach((pane) => pane.dispose()));

  async function start(paths: string[], tools: string[]) {
    panes = [];
    root = h("div");
    document.body.append(root);
    const api = {
      listTools: async () => ["shell", "claude", "codex"],
      listSpaces: async () =>
        ["one", "two"].map((name, index) => ({
          id: index + 1, kind: "project", missing: false, name, path: `~/${name}`, branch: "main", pinned: false, projects: [],
        })),
      listDirectory: async () => ({ entries: paths.map((path) => ({ name: path, path, folder: false })), total: paths.length }),
      readFile: async () => ({ text: "one\ntwo\nthree\n", version: "1" }),
      writeFile,
    } as unknown as CliApi;
    localStorage.setItem("carson-cli.changes", "files");
    await createCliApp(root, api, (_api, _target, tool, setTitle) => {
      const element = h("div");
      const pane = { tool, state: "idle" as "idle" | "ended", paste: vi.fn(), setTitle };
      panes.push(pane);
      return {
        element,
        start: async () => {},
        focus: () => {},
        isBusy: async () => true,
        state: () => pane.state,
        paste: pane.paste,
        dispose: () => element.remove(),
      };
    }, (...given) => {
      const pane = createFilePane(...given);
      files.push(pane);
      return pane;
    }).ready;
    await flush();
    for (const tool of tools) open(tool);
    for (const [index] of paths.entries()) {
      all(root, "tree-file")[index].dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
      await flush();
    }
  }
  const open = (tool: string) => {
    click(byId(root, "add-tab"));
    click(byId(root, `new-${tool}`));
  };
  const titles = () => all(root, "tab").map((tab) => tab.querySelector(".tab-title")!.textContent);
  const shown = () => all(root, "tab").findIndex((tab) => tab.getAttribute("aria-selected") === "true");
  const items = () => Array.from(root.querySelectorAll(".menu-item"), (item) => item.textContent);
  const rightClick = (element: Element) => {
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const editor = () => EditorView.findFromDOM(all(root, "editor").find((element) => !element.hidden)!)!;
  /** Right click at `at`, while `from`-`to` is selected. */
  const rightClickCode = (from: number, to: number, at = from) => {
    const view = editor();
    view.dispatch({ selection: { anchor: from, head: to } });
    // There is no layout where the tests run.
    vi.spyOn(view, "posAtCoords").mockReturnValue(at);
    return rightClick(view.contentDOM);
  };

  it("sends the selected lines to an agent of this project and shows its tab", async () => {
    await start(["src/A.java"], ["shell", "claude", "codex", "claude"]);
    panes[1].setTitle("✳ Sửa lỗi");
    panes[3].state = "ended";

    expect(rightClickCode(1, 10)).toBe(true);
    expect(items()).toEqual(["✻Send to Claude Code · Sửa lỗi", "◎Send to Codex", "Reformat file (⌥⌘L)", "Cut", "Copy", "Paste"]);
    click(all(root, "send-code")[1]);

    expect(shown()).toBe(2);
    expect(panes[2].paste).toHaveBeenCalledExactlyOnceWith(" src/A.java:1-3 ");
    expect(panes[1].paste).not.toHaveBeenCalled();
    expect(maybe(root, "menu")).toBeNull();
  });

  it("leaves other right clicks in the code to the system", async () => {
    await start(["src/A.java"], ["claude"]);
    expect(rightClickCode(2, 2)).toBe(false);
    expect(rightClickCode(1, 3, 9)).toBe(false);
    expect(maybe(root, "menu")).toBeNull();

    // No agent in this project; the one of another project does not count.
    panes[0].state = "ended";
    click(all(root, "project")[1]);
    open("codex");
    click(all(root, "project")[0]);
    expect(rightClickCode(1, 3)).toBe(false);
  });

  describe("edits from its own menu", () => {
    const writeText = vi.fn(async (_text: string) => {});
    const readText = vi.fn(async () => "new\n");
    const choose = async (id: string) => {
      click(byId(root, id));
      await flush();
    };
    beforeEach(() => {
      vi.clearAllMocks();
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText, readText } });
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("cuts, copies and pastes", async () => {
      await start(["src/A.java"], ["claude"]);
      rightClickCode(0, 4);
      await choose("code-copy");
      expect(editor().state.sliceDoc()).toBe("one\ntwo\nthree\n");
      rightClickCode(0, 4);
      await choose("code-cut");
      expect(editor().state.sliceDoc()).toBe("two\nthree\n");
      expect(writeText.mock.calls).toEqual([["one\n"], ["one\n"]]);
      rightClickCode(0, 4);
      await choose("code-paste");
      expect(editor().state.sliceDoc()).toBe("new\nthree\n");
    });

    it("follows the selection when the file changes while the menu is open", async () => {
      await start(["src/A.java"], ["claude"]);
      rightClickCode(4, 8);
      editor().dispatch({ changes: { from: 0, insert: "zero\n" } });
      await choose("code-cut");
      expect(writeText).toHaveBeenCalledExactlyOnceWith("two\n");
      expect(editor().state.sliceDoc()).toBe("zero\none\nthree\n");

      rightClickCode(5, 9);
      editor().dispatch({ changes: { from: 0, insert: "more\n" } });
      await choose("send-code");
      expect(panes[0].paste).toHaveBeenCalledExactlyOnceWith(" src/A.java:3 ");
    });

    it("puts every selected part on the clipboard", async () => {
      await start(["src/A.java"], ["claude"]);
      rightClickCode(0, 3);
      const ranges = [EditorSelection.range(0, 3), EditorSelection.range(4, 7)];
      editor().dispatch({ selection: EditorSelection.create(ranges) });
      expect(editor().state.selection.ranges).toHaveLength(2);
      await choose("code-cut");
      expect(writeText).toHaveBeenCalledExactlyOnceWith("one\ntwo");
      expect(editor().state.sliceDoc()).toBe("\n\nthree\n");
    });

    it("cuts nothing when the clipboard refuses, and says so", async () => {
      await start(["src/A.java"], ["claude"]);
      writeText.mockRejectedValueOnce(new Error("Not allowed"));
      rightClickCode(0, 4);
      await choose("code-cut");
      expect(editor().state.sliceDoc()).toBe("one\ntwo\nthree\n");
      expect(byId(root, "editor-status").textContent).toBe("Not allowed");
    });
  });

  it("sends no control characters of a file name to the terminal", async () => {
    await start(["a\n\x1b[201~\x9bb.ts"], ["claude"]);
    rightClickCode(0, 3);
    click(byId(root, "send-code"));
    expect(panes[0].paste).toHaveBeenCalledExactlyOnceWith(" a[201~b.ts:1 ");
  });

  it("gives the focus back when the menu of a tab or its question is cancelled", async () => {
    await start(["a.ts"], ["claude"]);
    const code = editor().contentDOM;
    code.focus();
    rightClick(all(root, "tab")[0]);
    expect(document.activeElement).toBe(byId(root, "close-files"));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(code);

    editor().dispatch({ changes: { from: 0, insert: "x" } });
    rightClick(all(root, "tab")[0]);
    click(byId(root, "close-files"));
    await flush();
    click(byId(root, "dialog-cancel"));
    expect(document.activeElement).toBe(code);
  });

  it("closes all code tabs but no terminal or agent", async () => {
    await start(["a.ts", "b.ts"], ["shell", "claude"]);
    rightClick(all(root, "tab")[1]);
    expect(items()).toEqual(["Close all code tabs"]);
    click(byId(root, "close-files"));
    await flush();
    expect(maybe(root, "dialog")).toBeNull();
    expect(titles()).toEqual(["Terminal", "Claude Code"]);
    expect(shown()).toBe(1);

    // Nothing left to close.
    expect(rightClick(all(root, "tab")[0])).toBe(true);
    expect(maybe(root, "menu")).toBeNull();
  });

  it("closes the other code tabs and shows the one that stays", async () => {
    await start(["a.ts", "b.ts", "c.ts"], ["claude"]);
    rightClick(all(root, "tab")[1]);
    click(byId(root, "close-other-files"));
    await flush();
    expect(titles()).toEqual(["Claude Code", "a.ts"]);
    expect(shown()).toBe(1);

    rightClick(all(root, "tab")[1]);
    expect(items()).toEqual(["Close all code tabs", "Reformat file (⌥⌘L)", "Annotate with Git Blame"]);
  });

  it("asks once before unsaved edits are lost, and closes nothing when cancelled", async () => {
    await start(["a.ts", "b.ts"], ["claude"]);
    editor().dispatch({ changes: { from: 0, insert: "x" } });
    const closeAll = async () => {
      rightClick(all(root, "tab")[0]);
      click(byId(root, "close-files"));
      await flush();
    };
    await closeAll();
    expect(byId(root, "confirm-message").textContent).toContain("not saved: b.ts.");
    click(byId(root, "dialog-cancel"));
    expect(titles()).toEqual(["Claude Code", "a.ts", "b.ts ●"]);

    await closeAll();
    click(byId(root, "confirm-ok"));
    await flush();
    expect(titles()).toEqual(["Claude Code"]);
  });

  it("saves all open files every 5 seconds once that is turned on, but not behind a question", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      writeFile.mockClear();
      const pass = async (ms: number) => {
        vi.advanceTimersByTime(ms);
        await flush();
      };
      const saved = () => writeFile.mock.calls.map(([, path]) => path);
      await start(["a.ts", "b.ts", "c.ts"], []);
      for (const index of [0, 1]) {
        click(all(root, "tab")[index]);
        editor().dispatch({ changes: { from: 0, insert: "x" } });
      }
      click(all(root, "tab")[2]);
      await pass(5000);
      expect(saved()).toEqual([]);

      click(byId(root, "open-settings"));
      await flush();
      click(byId(root, "settings-editor"));
      const option = byId<HTMLInputElement>(root, "auto-save");
      expect(option.checked).toBe(false);
      option.click();
      byId(root, "dialog").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await flush();
      await pass(5000);
      expect(saved()).toEqual(["a.ts", "b.ts"]);
      expect(titles()).toEqual(["a.ts", "b.ts", "c.ts"]);

      editor().dispatch({ changes: { from: 0, insert: "x" } });
      rightClick(all(root, "tab")[0]);
      click(byId(root, "close-files"));
      await flush();
      await pass(5000);
      expect(byId(root, "confirm-message").textContent).toContain("c.ts");
      expect(saved()).toHaveLength(2);
      click(byId(root, "dialog-cancel"));
      await pass(5000);
      expect(saved()).toEqual(["a.ts", "b.ts", "c.ts"]);
    } finally {
      vi.useRealTimers();
    }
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
      listBranches: async () => ({
        repository: true, current: "main", default: "main", branches: [], has_remote: false,
        published: false, ahead: 0, behind: 0, merging: false, changed: 3,
      }),
      readVersions: async (_target: Target, path: string) => ({ before: "old\n", after: path === "gone.ts" ? null : "new\n" }),
      readDiff: async () => ({ binary: false, truncated: false, lines: [] }),
      listCommits: async () => ({
        commits: [{ id: "abcdef0123", short: "abcdef0", author: "alex", date: "2026-12-20T03:00:00Z", subject: "One", avatar: null, co_authors: [], tags: [], unpushed: false }],
        more: false,
      }),
      readCommit: async () => ({ message: "One", files: [{ path: "src/a.ts", old_path: null, status: "modified" }], total: 1 }),
      readCommitVersions: async () => ({ before: "before\n", after: "after\n" }),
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

  it("keeps one click for the short difference, and shows all in a tab on the second", async () => {
    const root = await start();

    press(root, 0, 1);
    await flush();
    expect(byId(root, "diff").hidden).toBe(false);
    expect(titles(root)).toEqual(["Terminal"]);
    press(root, 0, 2);
    await flush();

    expect(byId(root, "diff").hidden).toBe(true);
    expect(titles(root)).toEqual(["Terminal", "Changes: a.ts"]);
    expect(byId(root, "diff-tab").querySelector(".cm-deletedChunk")!.textContent).toContain("old");

    click(byId(root, "diff-open"));
    await flush();
    expect(titles(root)).toEqual(["Terminal", "Changes: a.ts", "a.ts"]);
    expect(byId(root, "editor").textContent).toContain("src/a.ts");
  });

  it("goes back to changes that are already open", async () => {
    const root = await start();
    await doubleClick(root, 0);
    await doubleClick(root, 1);
    await doubleClick(root, 0);

    expect(titles(root)).toEqual(["Terminal", "Changes: a.ts", "Changes: b.ts"]);
    expect(all(root, "tab")[1].getAttribute("aria-selected")).toBe("true");
  });

  it("keeps a file of a commit apart from its uncommitted changes", async () => {
    const root = await start();
    await doubleClick(root, 0);
    click(byId(root, "git-history"));
    await flush();
    click(all(root, "log-commit")[0]);
    await flush();
    for (let times = 0; times < 2; times += 1) {
      click(byId(root, "log-file-open"));
      await flush();
    }
    expect(titles(root)).toEqual(["Terminal", "Changes: a.ts", "abcdef0: a.ts"]);
    expect(all(root, "diff-tab").at(-1)!.querySelector(".cm-deletedChunk")!.textContent).toContain("before");
  });

  it("shows what a deleted file had, with nothing to open", async () => {
    const root = await start();
    await doubleClick(root, 2);
    expect(titles(root)).toEqual(["Terminal", "Changes: gone.ts"]);
    expect(byId(root, "diff-open").hidden).toBe(true);
  });

  it("closes changes along with the code tabs", async () => {
    const root = await start();
    await doubleClick(root, 0);
    all(root, "tab")[1].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    click(byId(root, "close-files"));
    await flush();
    expect(titles(root)).toEqual(["Terminal"]);
  });

  it("asks before unsaved edits are thrown away, and does not list files as agents", async () => {
    const root = await start();
    await doubleClick(root, 1);
    click(byId(root, "diff-open"));
    await flush();
    click(all(root, "tab-close")[1]);
    await flush();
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
