// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CliApi, Folder, Paths, Place, Target } from "../cli/api";
import { createCliApp } from "../cli/app";
import { createFilesPanel } from "../cli/files";
import { all, byId, click, flush, maybe, type } from "./helpers";

const ONE: Target = { spaceId: 1, project: null };
const TWO: Target = { spaceId: 2, project: "api" };

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});

/** Folders by path; names that end with a slash are folders. */
function start(tree: Record<string, string[]>, more: Partial<CliApi> = {}) {
  const listDirectory = vi.fn(async (_target: Target, path: string | null): Promise<Folder> => {
    const names = tree[path ?? ""];
    if (!names) throw "this file no longer exists";
    const entries = names.map((name) => {
      const plain = name.replace(/\/$/, "");
      return { name: plain, path: path ? `${path}/${plain}` : plain, folder: name.endsWith("/") };
    });
    return { path: path ?? "", entries, total: entries.length };
  });
  const onOpen = vi.fn();
  const panel = createFilesPanel({ listDirectory, ...more } as unknown as CliApi, onOpen);
  document.body.append(panel.element);
  panel.setOpen(true);
  return { panel, root: panel.element, listDirectory, onOpen, tree };
}

const names = (root: HTMLElement) =>
  Array.from(root.querySelectorAll("[role=treeitem]"), (row) => row.querySelector(".file-name")!.textContent);
const press = (element: HTMLElement, detail: number) =>
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));

describe("Files", () => {
  it("shows the project and reads a folder when it is opened", async () => {
    const { panel, root, listDirectory } = start({ "": ["src/", ".env.example"], src: ["cli/", "a.ts"], "src/cli": ["b.ts"] });
    panel.show(ONE);
    await flush();
    expect(names(root)).toEqual(["src", ".env.example"]);
    expect(listDirectory).toHaveBeenCalledTimes(1);

    press(all(root, "tree-folder")[0], 1);
    await flush();
    press(all(root, "tree-folder")[1], 1);
    await flush();
    expect(names(root)).toEqual(["src", "cli", "b.ts", "a.ts", ".env.example"]);

    // A double click on a folder opens it once, instead of opening and closing it.
    press(all(root, "tree-folder")[0], 1);
    press(all(root, "tree-folder")[0], 2);
    expect(names(root)).toEqual(["src", ".env.example"]);
  });

  it("opens a file on a double click or with the keyboard, not on one click", async () => {
    const { panel, root, onOpen } = start({ "": ["src/"], src: ["tệp.ts"] });
    panel.show(ONE);
    await flush();
    press(byId(root, "tree-folder"), 1);
    await flush();

    press(byId(root, "tree-file"), 1);
    expect(onOpen).not.toHaveBeenCalled();
    press(byId(root, "tree-file"), 2);
    press(byId(root, "tree-file"), 3);
    expect(onOpen.mock.calls).toEqual([["src/tệp.ts"]]);
    press(byId(root, "tree-file"), 0);
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it("follows the disk without drawing again for nothing", async () => {
    const { panel, root, tree } = start({ "": ["src/", "a.ts"], src: ["b.ts"] });
    panel.show(ONE);
    await flush();
    press(byId(root, "tree-folder"), 1);
    await flush();
    const row = byId(root, "tree-file");
    await panel.refresh();
    expect(byId(root, "tree-file")).toBe(row);

    tree[""] = ["a.ts", "new.ts"];
    delete tree.src;
    await panel.refresh();
    expect(names(root)).toEqual(["a.ts", "new.ts"]);
  });

  it("remembers opened folders of each project", async () => {
    const { panel, root } = start({ "": ["src/"], src: ["b.ts"] });
    panel.show(ONE);
    await flush();
    press(byId(root, "tree-folder"), 1);
    await flush();
    panel.show(TWO);
    await flush();
    expect(names(root)).toEqual(["src"]);
    panel.show(ONE);
    await flush();
    expect(names(root)).toEqual(["src", "b.ts"]);
  });

  it("keeps the rest when one folder cannot be read", async () => {
    const { panel, root } = start({ "": ["outside/", "a.ts"] });
    panel.show(ONE);
    await flush();
    press(byId(root, "tree-folder"), 1);
    await flush();
    expect(names(root)).toEqual(["outside", "a.ts"]);
    expect(byId(root, "files-note").textContent).toBe("this file no longer exists");
  });

  it("opens joined folders with one click", async () => {
    const path = "src/main/java/com/carson/social/coffice";
    const listDirectory = vi.fn(async (_target: Target, wanted: string | null): Promise<Folder> => ({
      path: wanted ?? "",
      entries: wanted
        ? [{ name: "Application.java", path: `${path}/Application.java`, folder: false }]
        : [{ name: "com.carson.social.coffice", path, folder: true }],
      total: 1,
    }));
    const panel = createFilesPanel({ listDirectory } as unknown as CliApi, () => {});
    document.body.append(panel.element);
    panel.setOpen(true);
    panel.show(ONE);
    await flush();
    press(byId(panel.element, "tree-folder"), 1);
    await flush();

    expect(listDirectory).toHaveBeenLastCalledWith(ONE, path);
    expect(names(panel.element)).toEqual(["com.carson.social.coffice", "Application.java"]);
  });
});

describe("The opened file in Files", () => {
  const TREE = { "": ["src/", "a.ts"], src: ["cli/"], "src/cli": ["b.ts"] };
  const marked = (root: HTMLElement) =>
    Array.from(root.querySelectorAll<HTMLElement>(".file-row.active"), (row) => row.dataset.id);
  const scrolled: string[] = [];

  beforeEach(() => {
    scrolled.length = 0;
    // There is no layout where the tests run.
    Element.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset.id!);
    };
  });
  afterEach(() => Reflect.deleteProperty(Element.prototype, "scrollIntoView"));

  it("is marked and scrolled to, with the folders above it opened", async () => {
    const { panel, root } = start(TREE);
    panel.show(ONE);
    panel.follow("src/cli/b.ts");
    await flush();
    expect(names(root)).toEqual(["src", "cli", "b.ts", "a.ts"]);
    expect(marked(root)).toEqual(["src/cli/b.ts"]);
    expect(scrolled).toEqual(["src/cli/b.ts"]);

    // The user closes the folder: it stays closed while the same file is open.
    press(all(root, "tree-folder")[0], 1);
    panel.follow("src/cli/b.ts");
    await panel.refresh();
    expect(names(root)).toEqual(["src", "a.ts"]);

    panel.follow("a.ts");
    expect(marked(root)).toEqual(["a.ts"]);
  });

  it("is found once Files is shown", async () => {
    const { panel, root } = start(TREE);
    panel.setOpen(false);
    panel.show(ONE);
    panel.follow("src/cli/b.ts");
    await flush();
    expect(scrolled).toEqual([]);
    panel.setOpen(true);
    await flush();
    expect(marked(root)).toEqual(["src/cli/b.ts"]);
    expect(scrolled).toEqual(["src/cli/b.ts"]);
  });

  it("is left alone when that is turned off, also the next time", async () => {
    const first = start(TREE);
    const button = byId(first.root, "files-follow");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    click(button);
    first.panel.show(ONE);
    first.panel.follow("src/cli/b.ts");
    await flush();
    expect(names(first.root)).toEqual(["src", "a.ts"]);
    expect(marked(first.root)).toEqual([]);

    const next = start(TREE);
    next.panel.show(ONE);
    next.panel.follow("src/cli/b.ts");
    await flush();
    expect(byId(next.root, "files-follow").getAttribute("aria-pressed")).toBe("false");
    expect(marked(next.root)).toEqual([]);
    // Turned on again, it goes to the file at once.
    click(byId(next.root, "files-follow"));
    await flush();
    expect(marked(next.root)).toEqual(["src/cli/b.ts"]);
  });
});

describe("Search in Files", () => {
  const TREE = { "": ["src/", "README.md"], src: ["order/"], "src/order": ["OrderServiceImpl.java"] };
  const PATHS = ["src/", "src/order/", "README.md", "src/order/OrderServiceImpl.java"];
  const found = (paths: string[], total = paths.length) => ({ paths, total });
  const search = (listPaths = vi.fn(async (_target: Target) => found(PATHS)), more: Partial<CliApi> = {}) => {
    const started = start(TREE, { listPaths, ...more });
    started.panel.show(ONE);
    return { ...started, listPaths, field: byId<HTMLInputElement>(started.root, "files-search") };
  };
  const enter = (field: HTMLElement, isComposing = false) =>
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing, bubbles: true, cancelable: true }));
  const marked = (root: HTMLElement) => root.querySelector<HTMLElement>(".file-row.active")?.dataset.id;

  it("finds files and folders by name, or by path with a slash", async () => {
    const { root, field, listPaths } = search();
    await flush();
    type(field, "orsi");
    await flush();
    expect(names(root)).toEqual(["OrderServiceImpl.java"]);
    expect(byId(root, "tree-file").querySelector(".change-folder")!.textContent).toBe("src/order");
    type(field, "order");
    expect(names(root)).toEqual(["order", "OrderServiceImpl.java"]);
    type(field, "SRC/ord");
    expect(names(root)).toEqual(["order", "OrderServiceImpl.java"]);
    type(field, "src/order/");
    expect(names(root)).toEqual(["order", "OrderServiceImpl.java"]);
    type(field, "nothing");
    expect(names(root)).toEqual([]);
    expect(byId(root, "files-note").textContent).toBe("Nothing found.");
    // Read once for all that is typed.
    expect(listPaths.mock.calls).toEqual([[ONE]]);
  });

  it("opens a file and keeps the results, and shows it in the tree afterwards", async () => {
    const { root, field, onOpen } = search();
    type(field, "impl");
    await flush();
    press(byId(root, "tree-file"), 1);
    expect(onOpen).not.toHaveBeenCalled();
    press(byId(root, "tree-file"), 2);
    expect(onOpen.mock.calls).toEqual([["src/order/OrderServiceImpl.java"]]);
    expect(names(root)).toEqual(["OrderServiceImpl.java"]);

    type(field, "");
    await flush();
    expect(names(root)).toEqual(["src", "order", "OrderServiceImpl.java", "README.md"]);
    expect(marked(root)).toBe("src/order/OrderServiceImpl.java");
  });

  it("goes to the first result with Enter, but not while a word is composed", async () => {
    const { root, field, onOpen } = search();
    type(field, "order");
    await flush();
    enter(field, true);
    expect(field.value).toBe("order");
    enter(field);
    await flush();
    expect(field.value).toBe("");
    expect(names(root)).toEqual(["src", "order", "OrderServiceImpl.java", "README.md"]);
    expect(marked(root)).toBe("src/order");

    type(field, "readme");
    await flush();
    enter(field);
    expect(onOpen.mock.calls).toEqual([["README.md"]]);
  });

  it("goes to the row that a folder shares with the one below it", async () => {
    const { root, field } = search(
      vi.fn(async () => found(["com/", "com/stove/", "com/stove/order/", "com/stove/order/A.java"])),
      {
        listDirectory: async (_target, path) => ({
          path: path ?? "",
          entries: path
            ? [{ name: "A.java", path: "com/stove/order/A.java", folder: false }]
            : [{ name: "com.stove.order", path: "com/stove/order", folder: true }],
          total: 1,
        }),
      },
    );
    type(field, "stove");
    await flush();
    press(byId(root, "tree-folder"), 1);
    // The second click of a double click must not land on a row of the tree.
    expect(field.value).toBe("stove");
    press(byId(root, "tree-folder"), 2);
    await flush();
    expect(names(root)).toEqual(["com.stove.order", "A.java"]);
    expect(marked(root)).toBe("com/stove/order");
  });

  it("lets the user begin with a space", () => {
    const { root, field } = search();
    type(field, " ");
    expect(field.value).toBe(" ");
    expect(maybe(root, "files-note")?.textContent).not.toBe("Searching…");
  });

  it("looks again for files when the user comes back to the field", async () => {
    const { root, field, listPaths } = search();
    type(field, "new");
    await flush();
    expect(names(root)).toEqual([]);
    listPaths.mockResolvedValueOnce(found([...PATHS, "new.ts"]));
    field.dispatchEvent(new FocusEvent("focus"));
    await flush();
    expect(names(root)).toEqual(["new.ts"]);
  });

  it("says how many results are not listed", async () => {
    const { root, field } = search(vi.fn(async () => found(Array.from({ length: 205 }, (_, index) => `a${index}.ts`))));
    type(field, "a");
    await flush();
    expect(names(root)).toHaveLength(200);
    expect(root.textContent).toContain("and 5 more");
    expect(maybe(root, "files-cut")).toBeNull();
  });

  it("says when the project is too large to be searched as a whole", async () => {
    const { root, field } = search(vi.fn(async () => found(PATHS, 9)));
    type(field, "zzz");
    await flush();
    expect(byId(root, "files-note").textContent).toBe("Nothing found.");
    expect(byId(root, "files-cut").textContent).toContain("only 4 of its 9 files and folders");
  });

  it("starts anew in another project, and leaves out an answer that comes too late", async () => {
    let answer: (paths: Paths) => void = () => {};
    const { panel, root, field } = search(vi.fn(() => new Promise<Paths>((resolve) => (answer = resolve))));
    type(field, "readme");
    expect(byId(root, "files-note").textContent).toBe("Searching…");
    panel.show(TWO);
    expect(field.value).toBe("");
    answer(found(["README.md"]));
    await flush();
    expect(names(root)).toEqual(["src", "README.md"]);
  });

  it("follows what was renamed or deleted, and says why nothing can be found", async () => {
    const { panel, root, field, listPaths } = search();
    type(field, "readme");
    await flush();
    listPaths.mockResolvedValueOnce(found([]));
    await panel.refresh();
    expect(names(root)).toEqual([]);

    listPaths.mockRejectedValueOnce("git is missing");
    await panel.refresh();
    expect(byId(root, "files-note").textContent).toBe("git is missing");

    await panel.refresh();
    expect(names(root)).toEqual(["README.md"]);
    panel.reveal("src/order");
    expect(field.value).toBe("");
  });
});

describe("Right click in Files", () => {
  let root: HTMLElement;
  let disk: Map<string, string>;
  let api: Record<"copyEntry" | "createEntry" | "renameEntry" | "deleteEntry" | "revealEntry", ReturnType<typeof vi.fn>>;

  /** A project with `src/a.ts`, `src/b.ts` and `c.ts`; every file holds its first path. */
  beforeEach(async () => {
    localStorage.setItem("carson-cli.changes", "files");
    disk = new Map(["src/a.ts", "src/b.ts", "c.ts"].map((path) => [path, path]));
    const under = (path: string) => [...disk.keys()].filter((file) => file === path || file.startsWith(`${path}/`));
    api = {
      copyEntry: vi.fn(async (from: Place, _to: Target, folder: string) => {
        const path = `${folder ? `${folder}/` : ""}${from.path.split("/").pop()}`;
        disk.set(path, disk.get(from.path)!);
        return path;
      }),
      createEntry: vi.fn(async ({ path }: Place, name: string, folder: boolean) => {
        const next = `${path ? `${path}/` : ""}${name}`;
        if (disk.has(next)) throw `“${name}” already exists here`;
        // A folder is only seen here by what is in it.
        disk.set(folder ? `${next}/.keep` : next, "");
        return next;
      }),
      renameEntry: vi.fn(async ({ path }: Place, name: string) => {
        if (name === "taken") throw "“taken” already exists here";
        const next = [...path.split("/").slice(0, -1), name].join("/");
        for (const file of under(path)) {
          disk.set(next + file.slice(path.length), disk.get(file)!);
          disk.delete(file);
        }
        return next;
      }),
      deleteEntry: vi.fn(async ({ path }: Place) => under(path).forEach((file) => disk.delete(file))),
      revealEntry: vi.fn(async () => {}),
    };
    const cliApi = {
      ...api,
      listTools: async () => ["shell"],
      listSpaces: async () => [
        { id: 1, kind: "project", missing: false, name: "one", path: "~/one", branch: "main", pinned: false, projects: [] },
      ],
      listChanges: async () => ({ repository: true, branch: "main", files: [], total: 0 }),
      listDirectory: async (_target: Target, path: string | null) => {
        const start = path ? `${path}/` : "";
        const found = new Map<string, boolean>();
        for (const file of [...disk.keys()].filter((name) => name.startsWith(start))) {
          const [name, ...rest] = file.slice(start.length).split("/");
          found.set(name, rest.length > 0);
        }
        return { path: start.slice(0, -1), entries: Array.from(found, ([name, folder]) => ({ name, path: start + name, folder })), total: found.size };
      },
      readFile: async (_target: Target, path: string) => {
        const text = disk.get(path);
        if (text === undefined) throw "this file no longer exists";
        return { text, version: text };
      },
    } as unknown as CliApi;
    root = document.createElement("div");
    document.body.append(root);
    await createCliApp(root, cliApi).ready;
    await flush();
  });

  const row = (path: string) => root.querySelector<HTMLElement>(`.file-row[data-id="${path}"]`)!;
  const tree = () => Array.from(root.querySelectorAll<HTMLElement>(".file-row"), (item) => item.dataset.id);
  const tabs = () => all(root, "tab").map((tab) => tab.querySelector(".tab-title")!.textContent);
  const open = async (path: string) => {
    press(row(path), 2);
    await flush();
  };
  const choose = async (path: string, item: string) => {
    row(path).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    click(byId(root, item));
    await flush();
  };
  const edit = () => {
    const shown = all(root, "editor").find((element) => !element.hidden)!;
    EditorView.findFromDOM(shown)!.dispatch({ changes: { from: 0, insert: "x" } });
  };
  const confirm = async () => {
    click(byId(root, "confirm-ok"));
    await flush();
  };
  const place = (path: string) => ({ spaceId: 1, project: null, path });
  const menuLabels = () => Array.from(byId(root, "menu").children, (item) => item.textContent);
  /** Next to the files. */
  const chooseBeside = async (item: string) => {
    root.querySelector("[aria-label=Files] .side-list")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(menuLabels()).toEqual(["New File…", "New Folder…"]);
    click(byId(root, item));
    await flush();
  };

  it("leaves the menu of the search field alone", () => {
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    byId(root, "files-search").dispatchEvent(event);
    expect(maybe(root, "menu")).toBeNull();
  });

  it("offers Paste only after Copy, and pastes into the folder or next to the file", async () => {
    row("c.ts").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(menuLabels()).toEqual(["Copy", "Rename…", "Delete…", "Reload from Disk", "Reveal in Finder"]);
    click(byId(root, "file-copy"));

    await choose("src", "file-paste");
    expect(api.copyEntry).toHaveBeenLastCalledWith(place("c.ts"), ONE, "src");
    // The folder is opened to show the copy.
    expect(tree()).toContain("src/c.ts");
    expect(row("src/c.ts").classList).toContain("active");
    await choose("src/a.ts", "file-paste");
    expect(api.copyEntry).toHaveBeenLastCalledWith(place("c.ts"), ONE, "src");
    await choose("c.ts", "file-paste");
    expect(api.copyEntry).toHaveBeenLastCalledWith(place("c.ts"), ONE, "");
  });

  const create = async (name: string) => {
    type(byId(root, "field-name"), name);
    click(byId(root, "dialog-save"));
    // The file is opened once the dialog is gone.
    await new Promise((resolve) => window.setTimeout(resolve));
    await flush();
  };

  it("creates a file in the folder or in the project, and opens it", async () => {
    await choose("src", "file-new");
    expect(byId(root, "dialog").querySelector("h2")!.textContent).toBe("New file in “src”");
    await create("a.ts");
    expect(byId(root, "dialog-error").textContent).toContain("already exists");
    expect(tabs()).toEqual([]);

    await create("new.ts");
    expect(maybe(root, "dialog")).toBeNull();
    expect(api.createEntry).toHaveBeenLastCalledWith(place("src"), "new.ts", false);
    expect(tabs()).toEqual(["new.ts"]);
    expect(row("src/new.ts").classList).toContain("active");

    await chooseBeside("file-new");
    expect(byId(root, "dialog").querySelector("h2")!.textContent).toBe("New file in the project");
    await create("top.ts");
    expect(api.createEntry).toHaveBeenLastCalledWith(place(""), "top.ts", false);
  });

  it("creates a folder and selects it, without opening a tab", async () => {
    await choose("src", "folder-new");
    await create("orders");
    expect(api.createEntry).toHaveBeenCalledExactlyOnceWith(place("src"), "orders", true);
    expect(row("src/orders").classList).toContain("active");
    expect(tabs()).toEqual([]);
  });

  it("renames a folder and keeps its open files with their edits", async () => {
    press(row("src"), 1);
    await flush();
    await open("src/a.ts");
    edit();
    await choose("src", "file-rename");
    expect(byId<HTMLInputElement>(root, "field-name").value).toBe("src");
    type(byId(root, "field-name"), "taken");
    click(byId(root, "dialog-save"));
    await flush();
    expect(byId(root, "dialog-error").textContent).toContain("already exists");

    type(byId(root, "field-name"), "lib");
    click(byId(root, "dialog-save"));
    await flush();
    expect(maybe(root, "dialog")).toBeNull();
    expect(tabs()).toEqual(["a.ts ●"]);
    expect(root.querySelector(".editor-path")!.textContent).toBe("lib/a.ts");
    // Opening it again goes to the same tab.
    await open("lib/a.ts");
    expect(tabs()).toEqual(["a.ts ●"]);
  });

  it("asks before it deletes, and closes the tabs of what is gone", async () => {
    press(row("src"), 1);
    await flush();
    await open("src/a.ts");
    await open("c.ts");
    await open("src/b.ts");
    edit();
    await choose("src", "file-delete");
    const message = byId(root, "confirm-message").textContent;
    expect(message).toContain("Move src and everything in it to the Trash?");
    expect(message).toContain("not saved are lost: src/b.ts.");
    click(byId(root, "dialog-cancel"));
    expect(api.deleteEntry).not.toHaveBeenCalled();

    await choose("src", "file-delete");
    await confirm();
    expect(api.deleteEntry).toHaveBeenCalledExactlyOnceWith(place("src"));
    expect(tabs()).toEqual(["c.ts"]);
    expect(tree()).toEqual(["c.ts"]);
  });

  it("reads from disk again, and asks first when edits would be lost", async () => {
    await open("c.ts");
    disk.set("c.ts", "new");
    disk.set("d.ts", "");
    await choose("c.ts", "file-reload");
    expect(maybe(root, "dialog")).toBeNull();
    expect(root.querySelector(".cm-content")!.textContent).toBe("new");
    expect(tree()).toContain("d.ts");

    edit();
    await choose("c.ts", "file-reload");
    expect(byId(root, "confirm-message").textContent).toContain("c.ts");
    expect(tabs()).toEqual(["c.ts ●"]);
    await confirm();
    expect(tabs()).toEqual(["c.ts"]);
    expect(root.querySelector(".cm-content")!.textContent).toBe("new");
  });

  it("shows it in Finder, or says why not", async () => {
    await choose("c.ts", "file-reveal");
    expect(api.revealEntry).toHaveBeenCalledExactlyOnceWith(place("c.ts"));
    api.revealEntry.mockRejectedValueOnce("this file no longer exists");
    await choose("c.ts", "file-reveal");
    expect(byId(root, "notice").textContent).toBe("this file no longer exists");
  });
});
