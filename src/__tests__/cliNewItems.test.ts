// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CliApi, NewContent, Place, Target } from "../cli/api";
import { createCliApp } from "../cli/app";
import type { Manifest, NewItem, Plugin } from "../cli/plugins/api";
import { asksName, fits, newEntry } from "../cli/plugins/create";
import { all, byId, click, flush, maybe, type } from "./helpers";

const item = (more: Partial<NewItem>): NewItem => ({ title: "A", text: "", packages: false, ...more });
const CLASS = item({
  title: "Java Class",
  icon: "class.svg",
  file: "${name}.java",
  text: "package ${package};\n\npublic class ${name} {\n}\n",
  packages: true,
});
const FILE = item({ title: "File", file: "${name}" });
const PACKAGE = item({ title: "Package", packages: true });
const INFO = item({ title: "package-info.java", file: "package-info.java", text: "package ${package};\n" });

describe("What a plugin can create", () => {
  const code = "app/src/main/java/com/shop";

  it("fills in the name and the package of the folder", () => {
    expect(newEntry(CLASS, code, "Order")).toEqual({
      name: "Order.java",
      folder: false,
      more: { above: [], text: "package com.shop;\n\npublic class Order {\n}\n" },
    });
    // What replaces a text must not be read as a pattern.
    expect(newEntry(CLASS, code, "A$$B").more!.text).toContain("class A$$B {");
  });

  it("leaves out the package where there is none", () => {
    for (const folder of ["", "app", "src/main/resources", "src/main/java"]) {
      expect(newEntry(CLASS, folder, "Order").more!.text).toBe("public class Order {\n}\n");
    }
  });

  it("takes dots for packages, but only where folders are packages", () => {
    const deep = newEntry(CLASS, code, "order.api.Order");
    expect(deep.name).toBe("Order.java");
    expect(deep.more).toEqual({ above: ["order", "api"], text: "package com.shop.order.api;\n\npublic class Order {\n}\n" });
    expect(newEntry(CLASS, "src/test/java", "a.B").more!.text).toContain("package a;");

    expect(newEntry(PACKAGE, "src/main/java", "com.shop")).toEqual({ name: "shop", folder: true, more: { above: ["com"], text: "" } });
    expect(newEntry(PACKAGE, "deploy", "v1.2")).toEqual({ name: "v1.2", folder: true, more: { above: [], text: "" } });
    expect(newEntry(FILE, code, "a.b.txt")).toEqual({ name: "a.b.txt", folder: false, more: { above: [], text: "" } });
  });

  it("forgives the ending, and refuses what cannot be a name", () => {
    expect(newEntry(CLASS, code, "Order.java").name).toBe("Order.java");
    expect(newEntry(CLASS, code, "Order.java").more!.above).toEqual([]);
    for (const typed of ["a b", "1a", "a-b", "a..B", ".java", "a/B"]) {
      expect(() => newEntry(CLASS, code, typed), typed).toThrow("is not a valid name");
    }
  });

  it("does not ask for a name that is known, and needs a package for a file about it", () => {
    expect([CLASS, FILE, PACKAGE, INFO].map(asksName)).toEqual([true, true, true, false]);
    expect(newEntry(INFO, code, "")).toEqual({ name: "package-info.java", folder: false, more: { above: [], text: "package com.shop;\n" } });
    expect([code, "src/main/java", "docs"].map((folder) => fits(INFO, folder))).toEqual([true, false, false]);
    expect(fits(CLASS, "docs")).toBe(true);
  });
});

describe("The menu of Files with such a plugin", () => {
  const ID = "github.com/a/java";
  const ICON = "data:image/svg+xml,a";
  const manifest: Manifest = {
    name: "Java", description: "", themes: [], icons: {}, commands: [], menus: [], checks: [], sources: [], panels: [],
    new: { projects: ["pom.xml"], items: [CLASS, FILE, PACKAGE, INFO] },
  };
  const NEW = ["Java Class", "File", "Package", "package-info.java"];
  const USUAL = ["New File…", "New Folder…"];
  let root: HTMLElement;
  let disk: string[];
  let createEntry: ReturnType<typeof vi.fn>;

  async function start(files: string[], more: Partial<Plugin> = {}): Promise<void> {
    localStorage.clear();
    localStorage.setItem("carson-cli.changes", "files");
    document.body.innerHTML = '<div id="cli"></div>';
    root = document.querySelector<HTMLElement>("#cli")!;
    disk = files;
    createEntry = vi.fn(async ({ path }: Place, name: string, folder: boolean, content?: NewContent) => {
      const next = [path, ...(content?.above ?? []), name].filter(Boolean).join("/");
      disk.push(folder ? `${next}/.keep` : next);
      return next;
    });
    const plugin: Plugin = { id: ID, name: "Java", description: "", enabled: true, version: "v1.0.0", problem: null, manifest, ...more };
    const api = {
      listTools: async () => ["shell"],
      listSpaces: async () => [
        { id: 1, kind: "project", missing: false, name: "one", path: "~/one", branch: "main", pinned: false, projects: [] },
      ],
      listChanges: async () => ({ repository: true, branch: "main", files: [], total: 0 }),
      listPlugins: async () => [plugin],
      readPluginNewIcons: async () => [ICON, null, null, null],
      listDirectory: async (_target: Target, path: string | null) => {
        const start = path ? `${path}/` : "";
        const found = new Map<string, boolean>();
        for (const file of disk.filter((name) => name.startsWith(start))) {
          const [name, ...rest] = file.slice(start.length).split("/");
          found.set(name, rest.length > 0);
        }
        return { path: path ?? "", entries: Array.from(found, ([name, folder]) => ({ name, path: start + name, folder })), total: found.size };
      },
      readFile: async () => ({ text: "", version: "" }),
      createEntry,
    } as unknown as CliApi;
    await createCliApp(root, api).ready;
    await flush();
  }

  const row = (path: string) => root.querySelector<HTMLElement>(`.file-row[data-id="${path}"]`)!;
  const rightClick = async (element: HTMLElement) => {
    element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await flush();
  };
  const closeMenu = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  const blank = () => byId(root, "files").querySelector<HTMLElement>(".side-list")!;
  const labels = () => Array.from(byId(root, "menu").children, (entry) => entry.textContent);
  const choose = async (label: string) => {
    click(Array.from(byId(root, "menu").querySelectorAll("button")).find((button) => button.textContent === label)!);
    await flush();
  };

  beforeEach(() => start(["pom.xml", "src/main/java/com/shop/A.java"]));

  it("offers its own items for folders and next to the files, but nothing new for a file", async () => {
    await rightClick(row("src"));
    expect(labels()).toEqual([...NEW, "Copy", "Rename…", "Delete…", "Reload from Disk", "Reveal in Finder"]);
    expect(byId(root, "menu").querySelector("img")!.getAttribute("src")).toBe(ICON);
    // It would not be in a package.
    expect(all<HTMLButtonElement>(root, "plugin-new").map((button) => button.disabled)).toEqual([false, false, false, true]);

    closeMenu();
    await rightClick(blank());
    expect(labels()).toEqual(NEW);

    closeMenu();
    await rightClick(row("pom.xml"));
    expect(labels()[0]).toBe("Copy");
  });

  it("creates a class with its package and opens it", async () => {
    await rightClick(blank());
    await choose("Java Class");
    expect(byId(root, "dialog").querySelector("h2")!.textContent).toBe("New Java Class in the project");
    type(byId(root, "field-name"), "a b");
    click(byId(root, "dialog-save"));
    await flush();
    expect(byId(root, "dialog-error").textContent).toContain("not a valid name");
    expect(createEntry).not.toHaveBeenCalled();

    type(byId(root, "field-name"), "Order");
    click(byId(root, "dialog-save"));
    await new Promise((resolve) => window.setTimeout(resolve));
    await flush();
    expect(maybe(root, "dialog")).toBeNull();
    expect(createEntry).toHaveBeenCalledExactlyOnceWith(
      { spaceId: 1, project: null, path: "" }, "Order.java", false, { above: [], text: "public class Order {\n}\n" },
    );
    expect(all(root, "tab").map((tab) => tab.querySelector(".tab-title")!.textContent)).toEqual(["Order.java"]);
  });

  it("creates a file with a known name at once", async () => {
    for (const path of ["src", "src/main", "src/main/java", "src/main/java/com"]) {
      row(path).dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      await flush();
    }
    await rightClick(row("src/main/java/com/shop"));
    await choose("package-info.java");
    expect(maybe(root, "dialog")).toBeNull();
    expect(createEntry.mock.lastCall!.slice(1)).toEqual(["package-info.java", false, { above: [], text: "package com.shop;\n" }]);
  });

  it("only counts for the part of a repository that is such a project", async () => {
    await start(["api/pom.xml", "api/src/A.java", "web/a.ts"]);
    await rightClick(row("api"));
    expect(labels().slice(0, 4)).toEqual(NEW);
    closeMenu();
    await rightClick(row("web"));
    expect(labels().slice(0, 2)).toEqual(USUAL);
    closeMenu();
    await rightClick(blank());
    expect(labels()).toEqual(USUAL);
  });

  it("shows one menu, for the last click, and the usual one when the plugin is off", async () => {
    row("src").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await rightClick(blank());
    expect(all(root, "menu")).toHaveLength(1);
    expect(labels()).toEqual(NEW);

    await start(["pom.xml", "src/A.java"], { enabled: false });
    await rightClick(row("src"));
    expect(labels().slice(0, 2)).toEqual(USUAL);
  });
});
