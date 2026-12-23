// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CliApi, Folder, Target } from "../cli/api";
import { createFilesPanel } from "../cli/files";
import { all, byId, flush } from "./helpers";

const ONE: Target = { spaceId: 1, project: null };
const TWO: Target = { spaceId: 2, project: "api" };

beforeEach(() => {
  document.body.innerHTML = "";
});

/** Folders by path; names that end with a slash are folders. */
function start(tree: Record<string, string[]>) {
  const listDirectory = vi.fn(async (_target: Target, path: string | null): Promise<Folder> => {
    const names = tree[path ?? ""];
    if (!names) throw "this file no longer exists";
    const entries = names.map((name) => {
      const plain = name.replace(/\/$/, "");
      return { name: plain, path: path ? `${path}/${plain}` : plain, folder: name.endsWith("/") };
    });
    return { entries, total: entries.length };
  });
  const onOpen = vi.fn();
  const panel = createFilesPanel({ listDirectory } as unknown as CliApi, onOpen);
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
    const path = "src/main/java/com/stove/social/coffice";
    const listDirectory = vi.fn(async (_target: Target, wanted: string | null): Promise<Folder> => ({
      entries: wanted
        ? [{ name: "Application.java", path: `${path}/Application.java`, folder: false }]
        : [{ name: "com.stove.social.coffice", path, folder: true }],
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
    expect(names(panel.element)).toEqual(["com.stove.social.coffice", "Application.java"]);
  });
});
