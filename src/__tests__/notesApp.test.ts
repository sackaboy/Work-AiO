// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Moved, NotesApi, Overview, Vault } from "../notes/api";
import { createNotesApp } from "../notes/app";
import { createResolver, isNote, parentOf } from "../notes/links";
import { all, byId, click, flush, maybe, type } from "./helpers";

const WORK: Vault = { id: 1, name: "Work", path: "/v/Work" };
const HOME: Vault = { id: 2, name: "Home", path: "/v/Home" };

/** A vault in memory that behaves like the one in Rust, as far as the window can tell. */
function fakeNotes(contents: Record<number, Record<string, string>>, overrides: Partial<NotesApi> = {}) {
  const vaults = [WORK, HOME].filter(({ id }) => contents[id]);
  let clock = 1;
  const times = new Map<string, number>();
  const version = (id: number, path: string) => `${times.get(`${id}:${path}`) ?? 0}:${contents[id][path]}`;
  const set = (id: number, path: string, text: string) => {
    contents[id][path] = text;
    times.set(`${id}:${path}`, (clock += 1));
  };
  const read = (id: number, path: string) => {
    if (contents[id]?.[path] === undefined) throw "this file no longer exists";
    return { text: contents[id][path], version: version(id, path) };
  };
  const overview = (id: number): Overview => {
    const files = Object.keys(contents[id]).sort();
    const folders = new Set<string>();
    for (const file of files) for (let folder = parentOf(file); folder; folder = parentOf(folder)) folders.add(folder);
    const resolve = createResolver(files);
    return {
      version: JSON.stringify(files.map((path) => version(id, path))),
      entries: [
        ...[...folders].map((path) => ({ path, folder: true, modified: 0 })),
        ...files.map((path) => ({ path, folder: false, modified: times.get(`${id}:${path}`) ?? 0 })),
      ],
      notes: files.filter(isNote).map((path) => ({
        path,
        aliases: [],
        tags: [...contents[id][path].matchAll(/#(\w+)/g)].map((found) => found[1]),
        links: [...contents[id][path].matchAll(/\[\[([^\]]+)\]\]/g)].flatMap((found) => resolve(path, found[1], true) ?? []),
      })),
    };
  };
  const api: NotesApi = {
    listVaults: async () => [...vaults],
    createVault: async () => null,
    openVault: async () => null,
    removeVault: async (id) => void vaults.splice(vaults.findIndex((vault) => vault.id === id), 1),
    findObsidianVaults: async () => [],
    importObsidianVaults: async () => [],
    readVault: async (id, known) => {
      const next = overview(id);
      return next.version === known ? null : next;
    },
    readNote: async (id, path) => read(id, path),
    writeNote: async (id, path, text, expected) => {
      if (expected !== null && read(id, path).version !== expected) return null;
      set(id, path, text);
      return version(id, path);
    },
    createNote: async (id, path, text) => {
      if (contents[id][path] !== undefined) throw `“${path}” already exists`;
      set(id, path, text);
    },
    createFolder: async () => {},
    moveEntry: async (id, from, to): Promise<Moved> => {
      for (const path of Object.keys(contents[id])) {
        if (path !== from && !path.startsWith(`${from}/`)) continue;
        set(id, to + path.slice(from.length), contents[id][path]);
        delete contents[id][path];
      }
      return { updated: [], failed: [] };
    },
    deleteEntry: async (id, path) => {
      for (const file of Object.keys(contents[id])) if (file === path || file.startsWith(`${path}/`)) delete contents[id][file];
    },
    revealEntry: async () => {},
    readAttachment: async () => new ArrayBuffer(1),
    search: async () => ({ total: 0, hits: [] }),
    listBacklinks: async () => [],
    readHabits: async () => ({ daily_folder: "Daily", daily_format: "YYYY-MM-DD", daily_template: null, template_folder: "Templates" }),
    getAiAccess: async () => false,
    setAiAccess: async (enabled) => ({ enabled, reports: [{ agent: "Claude Code", error: null }] }),
    openUrl: async () => {},
    ...overrides,
  };
  const spied = Object.fromEntries(Object.entries(api).map(([name, run]) => [name, vi.fn(run as (...values: never[]) => unknown)]));
  return { api: spied as unknown as NotesApi & Record<keyof NotesApi, ReturnType<typeof vi.fn>>, contents, set };
}

let root: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  root = document.createElement("div");
  document.body.append(root);
  vi.useFakeTimers({ toFake: ["setInterval"] });
});
afterEach(() => vi.useRealTimers());

async function start(fake: ReturnType<typeof fakeNotes>) {
  createNotesApp(root, fake.api);
  await flush(12);
  return fake;
}

const file = (path: string) => all(root, "tree-file").find((row) => row.dataset.id === path)!;
const tabs = () => all(root, "tab").map((tab) => tab.textContent);
const editor = () => EditorView.findFromDOM(byId(root, "note-pane"))!;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const append = (text: string) => editor().dispatch({ changes: { from: editor().state.doc.length, insert: text } });
const key = (value: string, more: KeyboardEventInit = {}) =>
  document.dispatchEvent(new KeyboardEvent("keydown", { key: value, metaKey: true, bubbles: true, cancelable: true, ...more }));

async function open(path: string) {
  click(file(path));
  await flush(12);
}

async function choose(testid: string, index = 0) {
  click(all(root, testid)[index]);
  await flush(12);
}

describe("vaults", () => {
  it("offers three ways to begin when there is none", async () => {
    const fake = await start(fakeNotes({}, { createVault: async () => WORK, listVaults: async () => [] }));
    expect(byId(root, "welcome")).toBeTruthy();
    fake.contents[1] = { "a.md": "" };
    await choose("welcome-create");
    type(byId<HTMLInputElement>(root, "vault-name"), "Work");
    await choose("dialog-save");
    expect(fake.api.createVault).toHaveBeenCalledWith("Work", false);
    expect(maybe(root, "dialog")).toBeNull();
    expect(byId(root, "vault-button").textContent).toContain("Work");
    expect(file("a.md")).toBeTruthy();
  });

  it("keeps the tabs of each vault", async () => {
    await start(fakeNotes({ 1: { "a.md": "", "b.md": "" }, 2: { "c.md": "" } }));
    await open("a.md");
    await open("b.md");
    await choose("vault-button");
    await choose("choose-vault", 1);
    expect(tabs()).toEqual([]);
    await open("c.md");
    await choose("vault-button");
    await choose("choose-vault", 0);
    expect(tabs()).toEqual(["a", "b"]);
    expect(byId(root, "note-path").textContent).toBe("b");
  });

  it("remembers the tabs of a vault that cannot be read just now", async () => {
    const kept = { tabs: ["a.md", "b.md"], active: "b.md", expanded: [] };
    localStorage.setItem("carson-notes.vault:1", JSON.stringify(kept));
    const fake = fakeNotes({ 1: { "a.md": "", "b.md": "", "c.md": "" } });
    const read = fake.api.readVault.getMockImplementation()!;
    fake.api.readVault.mockImplementation(async () => {
      throw "the folder is not there";
    });
    await start(fake);
    expect(tabs()).toEqual([]);
    expect(JSON.parse(localStorage.getItem("carson-notes.vault:1")!)).toEqual(kept);
    fake.api.readVault.mockImplementation(read);
    window.dispatchEvent(new Event("focus"));
    await flush(12);
    expect(tabs()).toEqual(["a", "b"]);
    await open("c.md");
    expect(JSON.parse(localStorage.getItem("carson-notes.vault:1")!).tabs).toEqual(["a.md", "b.md", "c.md"]);
  });

  it("imports the chosen vaults and says what failed", async () => {
    const found = [
      { id: "x", name: "One", path: "/o/One", notes: 3, problem: null },
      { id: "y", name: "Two", path: "/o/Two", notes: 1, problem: null },
      { id: "z", name: "Bad", path: "/o/Bad", notes: 0, problem: "cannot be read" },
    ];
    const fake = await start(
      fakeNotes(
        { 1: {}, 2: { "c.md": "" } },
        {
          findObsidianVaults: async () => found,
          importObsidianVaults: async () => [
            { id: "x", name: "Same", vault: HOME, skipped: [], error: null },
            { id: "y", name: "Same", vault: null, skipped: [], error: "disk full" },
          ],
        },
      ),
    );
    await choose("vault-button");
    await choose("import-obsidian");
    const submit = byId<HTMLButtonElement>(root, "import-vaults");
    expect(submit.disabled).toBe(true);
    const boxes = all<HTMLInputElement>(root, "obsidian-vault");
    expect(boxes.map((box) => box.disabled)).toEqual([false, false, true]);
    for (const box of boxes.slice(0, 2)) {
      box.checked = true;
      box.dispatchEvent(new Event("change"));
    }
    expect(submit.textContent).toBe("Import 2 vaults");
    click(submit);
    await flush(20);
    expect(fake.api.importObsidianVaults).toHaveBeenCalledWith(["x", "y"]);
    expect(byId(root, "dialog-error").textContent).toBe("Same: disk full");
    expect(boxes.map((box) => box.checked)).toEqual([false, true, false]);
    expect(byId(root, "vault-button").textContent).toContain("Home");
  });
});

describe("notes", () => {
  it("saves by itself what was typed", async () => {
    const fake = await start(fakeNotes({ 1: { "Folder/a.md": "one" } }));
    click(all(root, "tree-folder")[0]);
    await open("Folder/a.md");
    append(" two");
    expect(fake.api.writeNote).not.toHaveBeenCalled();
    await wait(500);
    expect(fake.contents[1]["Folder/a.md"]).toBe("one two");
  });

  it("saves before a tab closes", async () => {
    const fake = await start(fakeNotes({ 1: { "a.md": "one" } }));
    await open("a.md");
    append("!");
    key("w");
    await flush(12);
    expect(fake.contents[1]["a.md"]).toBe("one!");
    expect(tabs()).toEqual([]);
  });

  it("shows what others wrote, and asks when both changed it", async () => {
    const fake = await start(fakeNotes({ 1: { "a.md": "one" } }));
    await open("a.md");
    fake.set(1, "a.md", "from an agent");
    window.dispatchEvent(new Event("focus"));
    await flush(12);
    expect(editor().state.doc.toString()).toBe("from an agent");

    append(" mine");
    fake.set(1, "a.md", "theirs");
    await wait(500);
    expect(byId(root, "note-conflict").hidden).toBe(false);
    expect(fake.contents[1]["a.md"]).toBe("theirs");
    // It neither closes nor changes the vault with something that is not saved.
    key("w");
    await flush(12);
    expect(byId(root, "dialog").textContent).toContain("Close without saving?");
    click(byId(root, "dialog-cancel"));
    click(byId(root, "keep-mine"));
    await flush(12);
    expect(fake.contents[1]["a.md"]).toBe("from an agent mine");
    expect(byId(root, "note-conflict").hidden).toBe(true);
  });

  it("brings back what was typed when the app was quit", async () => {
    const fake = await start(fakeNotes({ 1: { "a.md": "one", "b.md": "one" } }));
    const quit = async () => {
      document.body.innerHTML = "";
      root = document.createElement("div");
      document.body.append(root);
      createNotesApp(root, fake.api);
      await flush(12);
    };
    await open("a.md");
    append(" two");
    // Nothing is saved any more by the window that is gone.
    const write = fake.api.writeNote.getMockImplementation() as (...values: unknown[]) => unknown;
    fake.api.writeNote.mockImplementation(async () => new Promise(() => {}));
    await quit();
    expect(editor().state.doc.toString()).toBe("one two");
    fake.api.writeNote.mockImplementation(write);
    await quit();
    await wait(500);
    expect(fake.contents[1]["a.md"]).toBe("one two");

    // When somebody else changed the note since, both texts are still there.
    append(" three");
    fake.api.writeNote.mockImplementation(async () => new Promise(() => {}));
    fake.set(1, "a.md", "theirs");
    fake.api.writeNote.mockImplementation(write);
    await quit();
    await wait(500);
    expect(editor().state.doc.toString()).toBe("one two three");
    expect(byId(root, "note-conflict").hidden).toBe(false);
    expect(fake.contents[1]["a.md"]).toBe("theirs");
    click(byId(root, "take-theirs"));
    await flush(12);
    expect(editor().state.doc.toString()).toBe("theirs");
    expect(Object.keys(localStorage).filter((name) => name.includes("draft"))).toEqual([]);
  });

  describe("when a note is gone", () => {
    it("offers to make it again with what was typed", async () => {
      const fake = await start(fakeNotes({ 1: { "a.md": "one" } }));
      await open("a.md");
      append(" two");
      delete fake.contents[1]["a.md"];
      await wait(500);
      expect(byId(root, "note-conflict").hidden).toBe(false);
      click(byId(root, "keep-mine"));
      await flush(12);
      expect(fake.contents[1]["a.md"]).toBe("one two");
      expect(byId(root, "note-conflict").hidden).toBe(true);
      append(" three");
      await wait(500);
      expect(fake.contents[1]["a.md"]).toBe("one two three");
    });

    it("brings back what was typed also after the app was quit", async () => {
      const fake = fakeNotes({ 1: { "b.md": "b" } });
      localStorage.setItem("carson-notes.vault:1", JSON.stringify({ tabs: ["a.md", "b.md"], active: "b.md", expanded: [] }));
      localStorage.setItem("carson-notes.draft:1:a.md", JSON.stringify({ version: "x", text: "typed last" }));
      await start(fake);
      expect(fake.contents[1]["a.md"]).toBe("typed last");
      expect(tabs()).toContain("a");
      expect(byId(root, "notes-notice").textContent).toContain("a.md");
      expect(Object.keys(localStorage).filter((name) => name.includes("draft"))).toEqual([]);
    });

    it("forgets what was typed in one that the user deletes", async () => {
      const fake = fakeNotes({ 1: { "a.md": "one", "b.md": "b" } });
      localStorage.setItem("carson-notes.vault:1", JSON.stringify({ tabs: ["a.md", "b.md"], active: "b.md", expanded: [] }));
      localStorage.setItem("carson-notes.draft:1:a.md", JSON.stringify({ version: "x", text: "typed last" }));
      await start(fake);
      file("a.md").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      await choose("menu-delete");
      await choose("dialog-save");
      expect(Object.keys(localStorage).filter((name) => name.includes("draft"))).toEqual([]);
    });
  });

  it("does not take its own slow saving for somebody else's", async () => {
    const fake = await start(fakeNotes({ 1: { "a.md": "" } }));
    await open("a.md");
    const write = fake.api.writeNote.getMockImplementation() as (...values: unknown[]) => unknown;
    fake.api.writeNote.mockImplementation(async (...values: unknown[]) => {
      await wait(30);
      return write(...values);
    });
    const save = () => window.dispatchEvent(new Event("blur"));
    append("1");
    save();
    append("2");
    save();
    save();
    await wait(5);
    append("3");
    save();
    await wait(250);
    expect(byId(root, "note-conflict").hidden).toBe(true);
    expect(fake.contents[1]["a.md"]).toBe("123");
  });

  it("makes the note that a link names", async () => {
    const fake = await start(fakeNotes({ 1: { "a.md": "[[New one]] [[b]] [[lost.png]]", "b.md": "" } }));
    await open("a.md");
    click(byId(root, "mode-reading"));
    const link = (index: number) => byId(root, "note-reading").querySelectorAll<HTMLElement>("a.note-link")[index];
    click(link(1));
    await flush(12);
    expect(tabs()).toEqual(["a", "b"]);
    await choose("tab", 0);
    click(link(2));
    await flush(12);
    expect(byId(root, "notes-notice").textContent).toContain("lost.png");
    click(link(0));
    await flush(12);
    expect(fake.contents[1]["New one.md"]).toBe("");
    expect(tabs()).toEqual(["a", "b", "New one"]);
  });

  it("ticks a task in the text", async () => {
    const fake = await start(fakeNotes({ 1: { "a.md": "---\nx: y\n---\n- [ ] one\n  - [x] two" } }));
    await open("a.md");
    click(byId(root, "mode-reading"));
    click(all(root, "task-box")[1]);
    click(all(root, "task-box")[0]);
    expect(all<HTMLInputElement>(root, "task-box").map((box) => box.checked)).toEqual([true, false]);
    await wait(500);
    expect(fake.contents[1]["a.md"]).toBe("---\nx: y\n---\n- [x] one\n  - [ ] two");
  });

  it("renames, and keeps the tab with the note", async () => {
    const fake = await start(fakeNotes({ 1: { "a.md": "one", "b.md": "" } }));
    await open("a.md");
    append("!");
    file("a.md").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await choose("menu-rename");
    expect(byId<HTMLInputElement>(root, "entry-name").value).toBe("a");
    type(byId<HTMLInputElement>(root, "entry-name"), "Tên mới");
    await choose("dialog-save");
    // Saved first: the links are changed in the files.
    expect(fake.contents[1]).toEqual({ "b.md": "", "Tên mới.md": "one!" });
    expect(tabs()).toEqual(["Tên mới"]);
    append("?");
    await wait(500);
    expect(fake.contents[1]["Tên mới.md"]).toBe("one!?");
  });

  it("takes the draft of a tab that was not looked at along with a rename", async () => {
    localStorage.setItem("carson-notes.vault:1", JSON.stringify({ tabs: ["a.md", "b.md"], active: "a.md", expanded: [] }));
    localStorage.setItem("carson-notes.draft:1:b.md", JSON.stringify({ version: "0:two", text: "two, typed" }));
    await start(fakeNotes({ 1: { "a.md": "one", "b.md": "two" } }));
    file("b.md").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await choose("menu-rename");
    type(byId<HTMLInputElement>(root, "entry-name"), "c");
    await choose("dialog-save");
    await choose("tab", 1);
    expect(editor().state.doc.toString()).toBe("two, typed");
  });

  it("moves a note that is dragged into a folder", async () => {
    const fake = await start(fakeNotes({ 1: { "a.md": "", "Folder/b.md": "" } }));
    const pointer = (target: Element, name: string, x: number) =>
      target.dispatchEvent(new MouseEvent(name, { bubbles: true, clientX: x, clientY: 0, button: 0 }));
    pointer(file("a.md"), "pointerdown", 0);
    pointer(all(root, "tree-folder")[0], "pointermove", 30);
    pointer(all(root, "tree-folder")[0], "pointerup", 30);
    click(file("a.md"));
    await flush(12);
    expect(fake.api.moveEntry).toHaveBeenCalledWith(1, "a.md", "Folder/a.md");
    // The click at the end of the drag opened nothing.
    expect(tabs()).toEqual([]);
  });

  it("deletes only after a question, and closes the tab", async () => {
    const fake = await start(fakeNotes({ 1: { "a.md": "", "b.md": "" } }));
    await open("a.md");
    file("a.md").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await choose("menu-delete");
    expect(fake.api.deleteEntry).not.toHaveBeenCalled();
    await choose("dialog-save");
    expect(fake.api.deleteEntry).toHaveBeenCalledWith(1, "a.md");
    expect(tabs()).toEqual([]);
    expect(file("a.md")).toBeUndefined();
  });

  it("does not delete a note while what was typed is in conflict", async () => {
    const fake = await start(fakeNotes({ 1: { "a.md": "one" } }));
    await open("a.md");
    append(" mine");
    fake.set(1, "a.md", "theirs");
    file("a.md").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await choose("menu-delete");
    await choose("dialog-save");
    expect(fake.api.deleteEntry).not.toHaveBeenCalled();
    expect(byId(root, "dialog-error").textContent).toContain("not saved");
    expect(editor().state.doc.toString()).toBe("one mine");
  });

  it("goes to a heading, not into a note that is shown below it", async () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    await start(fakeNotes({ 1: { "a.md": "intro\n\n\n\n# Here\n\n![[b]]", "b.md": "inside" } }));
    await open("a.md");
    click(byId(root, "mode-reading"));
    await flush(20);
    scrolled.length = 0;
    click(all(root, "outline-row")[0]);
    expect(scrolled.at(-1)?.textContent).toBe("Here");
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it("opens today's note, and makes it only once", async () => {
    const fake = await start(fakeNotes({ 1: { "T/Day.md": "# {{title}}" } }, {
      readHabits: async () => ({ daily_folder: "", daily_format: "YYYY[-day]", daily_template: "T/Day", template_folder: "T" }),
    }));
    const name = `${new Date().getFullYear()}-day`;
    await choose("daily-note");
    expect(fake.contents[1][`${name}.md`]).toBe(`# ${name}`);
    await choose("daily-note");
    expect(fake.api.createNote).toHaveBeenCalledTimes(1);
    expect(tabs()).toEqual([name]);
  });
});

describe("finding", () => {
  it("goes to a note by its name, or makes it", async () => {
    const fake = await start(fakeNotes({ 1: { "Đơn hàng.md": "", "b.md": "" } }));
    key("o");
    await flush();
    type(byId<HTMLInputElement>(root, "finder-input"), "don hang");
    await flush();
    expect(all(root, "finder-row").map((row) => row.textContent)).toEqual(["Đơn hàng", "Make “don hang”New note"]);
    click(all(root, "finder-row")[0]);
    await flush(12);
    expect(tabs()).toEqual(["Đơn hàng"]);
    key("o");
    await flush();
    type(byId<HTMLInputElement>(root, "finder-input"), "Folder/x");
    await flush();
    click(all(root, "finder-row")[0]);
    await flush(12);
    expect(fake.contents[1]["Folder/x.md"]).toBe("");
  });

  it("searches, and a tag searches for itself", async () => {
    const search = async () => ({ total: 1, hits: [{ path: "a.md", count: 1, matches: [{ line: 2, text: "see <b>it</b>", from: 4, to: 7 }] }] });
    const fake = await start(fakeNotes({ 1: { "a.md": "x\nsee <b>it</b> #work" } }, { search }));
    click(byId(root, "tab-tags"));
    await choose("tag-row");
    expect(fake.api.search).toHaveBeenCalledWith(1, "tag:work");
    expect(byId(root, "search-line").innerHTML).toBe("see <mark>&lt;b&gt;</mark>it&lt;/b&gt;");
    await choose("search-line");
    expect(tabs()).toEqual(["a"]);
    expect(editor().state.doc.lineAt(editor().state.selection.main.head).number).toBe(2);
  });

  it("lists commands, and shows the outline and backlinks", async () => {
    const listBacklinks = async () => [{ path: "b.md", lines: [{ line: 1, text: "[[a]]" }] }];
    await start(fakeNotes({ 1: { "a.md": "# One\n## Two", "b.md": "[[a]]" } }, { listBacklinks }));
    await open("a.md");
    expect(byId(root, "backlink").textContent).toBe("b");
    expect(all(root, "outline-row").map((row) => row.textContent)).toEqual(["One", "Two"]);
    key("p");
    await flush();
    type(byId<HTMLInputElement>(root, "finder-input"), "graph");
    await flush();
    click(all(root, "finder-row")[0]);
    await flush();
    expect(byId(root, "graph-count").textContent).toBe("2 notes, 1 links");
  });
});

describe("AI access", () => {
  it("is turned on by the user and tells what came of it", async () => {
    const fake = await start(
      fakeNotes({ 1: {} }, {
        setAiAccess: async (enabled) => ({
          enabled,
          reports: [
            { agent: "Claude Code", error: null },
            { agent: "Codex", error: "another MCP server is already called carson-notes" },
          ],
        }),
      }),
    );
    await choose("notes-settings");
    expect(byId(root, "ai-state").textContent).toBe("Off");
    expect(fake.api.setAiAccess).not.toHaveBeenCalled();
    await choose("ai-toggle");
    expect(fake.api.setAiAccess).toHaveBeenCalledWith(true);
    expect(byId(root, "ai-state").textContent).toBe("On");
    expect(byId(root, "ai-result").textContent).toContain("Codex: another MCP server");
  });
});
