// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CliApi, Space, Target } from "../cli/api";
import { createCliApp } from "../cli/app";
import { h } from "../dom";
import { all, byId, click, flush, maybe, type } from "./helpers";

let root: HTMLElement;

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("style");
  document.body.innerHTML = '<div id="cli"></div>';
  root = document.querySelector<HTMLElement>("#cli")!;
});

const project = (id: number, name: string, branch: string | null = "main"): Space => ({
  id,
  kind: "project",
  missing: false,
  name,
  path: `~/code/${name}`,
  branch,
  pinned: false,
  projects: [],
});
const folder = (id: number, name: string, ...names: string[]): Space => ({
  ...project(id, name, null),
  kind: "folder",
  projects: names.map((child) => ({ name: child, path: `~/${name}/${child}`, branch: "dev", pinned: false })),
});

async function start(spaces: Space[], overrides: Partial<CliApi> = {}) {
  const api = {
    listChanges: async () => ({ repository: true, branch: spaces[0]?.branch ?? null, files: [], total: 0 }),
    listTools: vi.fn(async () => ["shell"]),
    listSpaces: vi.fn(async () => structuredClone(spaces)),
    addSpace: vi.fn(async () => null),
    renameSpace: vi.fn(async (id: number, name: string) => {
      spaces.find((space) => space.id === id)!.name = name;
    }),
    removeSpace: vi.fn(async (id: number) => {
      spaces.splice(
        spaces.findIndex((space) => space.id === id),
        1,
      );
    }),
    ...overrides,
  } as unknown as CliApi;
  const opened: Array<{ target: Target; element: HTMLElement; dispose: ReturnType<typeof vi.fn> }> = [];
  await createCliApp(root, api, (_api, target) => {
    const element = h("div");
    const pane = { target, element, start: async () => {}, focus: vi.fn(), isBusy: async () => false, state: () => "idle" as const, dispose: vi.fn(() => element.remove()) };
    opened.push(pane);
    return pane;
  }).ready;
  const visible = () => opened.filter((pane) => pane.element.isConnected && !pane.element.hidden).map((pane) => pane.target);
  return { api, opened, visible };
}

/** As the user does it: nothing opens by itself. */
const openTerminal = () => click(byId(root, "empty-new-shell"));
const projectRow = (id: string) => all(root, "project").find((row) => row.dataset.id === id)!;

describe("Spaces", () => {
  it("lists projects with their branch and chooses the first, but starts nothing", async () => {
    const { opened } = await start([project(1, "work-noti"), folder(2, "GitHub", "api", "web")]);

    expect(all(root, "project").map((row) => row.textContent)).toEqual(["work-notimain", "apidev", "webdev"]);
    expect(opened).toEqual([]);
    click(projectRow("2/api"));
    click(projectRow("1/"));
    expect(opened).toEqual([]);
    expect(byId(root, "empty").hidden).toBe(false);
    expect(byId(root, "project-path").textContent).toBe("~/code/work-noti · main");
  });

  it("keeps each terminal while another project is shown", async () => {
    const { opened, visible } = await start([project(1, "work-noti"), folder(2, "GitHub", "api")]);
    openTerminal();

    click(projectRow("2/api"));
    expect(visible()).toEqual([]);
    openTerminal();
    expect(visible()).toEqual([{ spaceId: 2, project: "api" }]);
    click(projectRow("1/"));

    expect(visible()).toEqual([{ spaceId: 1, project: null }]);
    expect(opened).toHaveLength(2);
  });

  it("offers both ways to add when the list is empty, then chooses the new project", async () => {
    const spaces: Space[] = [];
    const { opened } = await start(spaces, {
      addSpace: async (kind) => {
        spaces.push(folder(7, kind, "api"));
        return 7;
      },
    });
    expect(byId(root, "empty").hidden).toBe(false);

    click(byId(root, "add-space"));
    expect(maybe(root, "add-project")).not.toBeNull();
    click(byId(root, "add-folder"));
    await flush();

    expect(maybe(root, "menu")).toBeNull();
    expect(byId(root, "folder").textContent).toContain("folder");
    expect(byId(root, "project-name").textContent).toBe("api");
    expect(opened).toEqual([]);
  });

  it("shows why a folder could not be added", async () => {
    await start([], { addSpace: () => Promise.reject("this folder name is not supported") });

    click(byId(root, "empty-add-project"));
    await flush();

    expect(byId(root, "notice").textContent).toBe("this folder name is not supported");
  });

  it("collapses a folder", async () => {
    await start([folder(2, "GitHub", "api")]);

    click(byId(root, "folder"));

    expect(all(root, "project")).toHaveLength(0);
  });

  it("renames a space", async () => {
    await start([project(1, "work-noti")]);

    click(byId(root, "space-edit"));
    click(byId(root, "space-rename"));
    type(byId<HTMLInputElement>(root, "field-name"), "Thông báo");
    click(byId(root, "dialog-save"));
    await flush();

    expect(byId(root, "project-name").textContent).toBe("Thông báo");
  });

  it("removes a space with its terminals and leaves the others alone", async () => {
    const { opened, visible } = await start([project(1, "one"), project(12, "two")]);
    openTerminal();
    click(projectRow("12/"));
    openTerminal();
    click(projectRow("1/"));

    click(all(root, "space-edit")[0]);
    click(byId(root, "space-remove"));
    expect(opened[0].dispose).not.toHaveBeenCalled();
    click(byId(root, "confirm-ok"));
    await flush();

    expect(opened.map((pane) => pane.dispose.mock.calls.length)).toEqual([1, 0]);
    expect(visible()).toEqual([]);
    expect(all(root, "project").map((row) => row.dataset.id)).toEqual(["12/"]);
  });

  it("does not open a space whose folder is gone", async () => {
    const { opened } = await start([{ ...project(1, "old"), missing: true }]);

    expect(byId<HTMLButtonElement>(root, "project").disabled).toBe(true);
    expect(byId(root, "project").textContent).toContain("Not found");
    expect(opened).toHaveLength(0);
  });

  it("reads branches again when the window comes to the front", async () => {
    const spaces = [project(1, "work-noti")];
    await start(spaces);
    spaces[0].branch = "feature/carson-cli";

    window.dispatchEvent(new Event("focus"));
    await flush();

    expect(byId(root, "project-path").textContent).toContain("feature/carson-cli");
  });

  describe("search", () => {
    const names = () => all(root, "project").map((row) => row.querySelector(".space-name")!.textContent);
    const search = (text: string) => type(byId<HTMLInputElement>(root, "space-search"), text);
    const list = () => [project(1, "work-noti"), folder(2, "GitHub", "api", "Dự án Đỏ"), folder(3, "Work", "web")];

    it("finds projects by name without accents or case, also in a collapsed folder", async () => {
      await start(list());
      click(byId(root, "folder"));

      search("DU AN do");
      expect(names()).toEqual(["Dự án Đỏ"]);
      search("work");
      // A folder that matches shows everything in it.
      expect(names()).toEqual(["work-noti", "web"]);
      search("");
      expect(names()).toEqual(["work-noti", "web"]);
    });

    it("says when nothing matches", async () => {
      await start(list());
      search("xyz");
      expect(byId(root, "no-match").textContent).toContain("xyz");
      expect(names()).toEqual([]);
    });

    it("keeps the field and its focus while the window is drawn again", async () => {
      const spaces = list();
      await start(spaces);
      const input = byId<HTMLInputElement>(root, "space-search");
      input.focus();
      search("api");
      spaces[1].projects[0].branch = "fix";

      window.dispatchEvent(new Event("focus"));
      await flush();

      expect(byId(root, "space-search")).toBe(input);
      expect(document.activeElement).toBe(input);
      expect(byId(root, "project").textContent).toBe("apifix");
    });
  });

  describe("pin", () => {
    const names = (container: HTMLElement) =>
      all(container, "project").map((row) => row.querySelector(".space-name")!.textContent);
    const pinButton = (id: string) => all(root, "pin").find((button) => button.dataset.id === id)!;

    it("moves projects to the top, also one from a collapsed folder, and back", async () => {
      const spaces = [project(1, "one"), folder(2, "GitHub", "api", "web"), project(3, "three")];
      const pinProject = vi.fn(async (target: Target, pinned: boolean) => {
        const space = spaces.find((item) => item.id === target.spaceId)!;
        (space.projects.find((item) => item.name === target.project) ?? space).pinned = pinned;
      });
      await start(spaces, { pinProject });

      click(pinButton("2/web"));
      await flush();
      click(pinButton("3/"));
      await flush();
      click(byId(root, "folder"));

      expect(names(byId(root, "pinned"))).toEqual(["web", "three"]);
      expect(names(root)).toEqual(["web", "three", "one"]);

      click(pinButton("2/web"));
      await flush();
      click(pinButton("3/"));
      await flush();
      click(byId(root, "folder"));
      expect(maybe(root, "pinned")).toBeNull();
      expect(names(root)).toEqual(["one", "api", "web", "three"]);
    });

    it("chooses the first pinned project when the window starts", async () => {
      const spaces = [project(1, "one"), { ...project(3, "three"), pinned: true }];
      await start(spaces);
      expect(byId(root, "project-name").textContent).toBe("three");
    });

    describe("order", () => {
      const pinned = (space: Space, pin_order: number): Space => ({ ...space, pinned: true, pin_order });
      const list = () => {
        const group = folder(2, "GitHub", "api", "web");
        Object.assign(group.projects[1], { pinned: true, pin_order: 0 });
        return [pinned(project(1, "one"), 1), group, pinned(project(3, "three"), 2)];
      };
      const rows = () => Array.from(byId(root, "pinned").children) as HTMLElement[];
      /** Rows are 32 pixels high; drags the first one down to `clientY`. */
      function dragFirst(clientY: number): void {
        rows().forEach((row, index) => {
          row.getBoundingClientRect = () => ({ top: index * 32, bottom: index * 32 + 32 }) as DOMRect;
        });
        const send = (target: EventTarget, type: string, y: number, buttons = 1) =>
          target.dispatchEvent(new MouseEvent(type, { clientY: y, buttons, bubbles: true }));
        send(rows()[0].querySelector("button")!, "pointerdown", 16);
        send(document, "pointermove", clientY);
        send(document, "pointerup", clientY, 0);
      }
      const slid = () => new Promise((resolve) => setTimeout(resolve, 300));

      it("is the one that was saved, and its first project is chosen", async () => {
        await start(list());
        expect(names(byId(root, "pinned"))).toEqual(["web", "one", "three"]);
        expect(byId(root, "project-name").textContent).toBe("web");
      });

      it("changes by dragging, but only after ⚙ is pressed", async () => {
        const spaces = list();
        const reorderPins = vi.fn<CliApi["reorderPins"]>(async (order) => {
          order.forEach((target, index) => {
            const space = spaces.find((item) => item.id === target.spaceId)!;
            (space.projects.find((item) => item.name === target.project) ?? space).pin_order = index;
          });
        });
        await start(spaces, { reorderPins });
        dragFirst(50);
        await slid();
        expect(reorderPins).not.toHaveBeenCalled();

        click(byId(root, "arrange-pins"));
        expect(byId(root, "arrange-pins").getAttribute("aria-pressed")).toBe("true");
        dragFirst(50);
        await slid();

        expect(reorderPins.mock.calls).toEqual([
          [[{ spaceId: 1, project: null }, { spaceId: 2, project: "web" }, { spaceId: 3, project: null }]],
        ]);
        expect(names(byId(root, "pinned"))).toEqual(["one", "web", "three"]);
      });

      it("goes back and says why when it could not be saved", async () => {
        await start(list(), { reorderPins: () => Promise.reject("disk full") });
        click(byId(root, "arrange-pins"));
        dragFirst(50);
        await slid();
        expect(names(byId(root, "pinned"))).toEqual(["web", "one", "three"]);
        expect(byId(root, "notice").textContent).toBe("disk full");
      });

      it("stops arranging with ⚙ or Escape, and is not offered in a search", async () => {
        await start(list());
        const arranging = () => maybe(root, "arrange-pins")?.getAttribute("aria-pressed");
        click(byId(root, "arrange-pins"));
        click(byId(root, "arrange-pins"));
        expect(arranging()).toBe("false");
        click(byId(root, "arrange-pins"));
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        expect(arranging()).toBe("false");
        type(byId<HTMLInputElement>(root, "space-search"), "one");
        expect(maybe(root, "arrange-pins")).toBeNull();
      });
    });
  });

  describe("resizing", () => {
    const width = (name: string) => document.documentElement.style.getPropertyValue(name);
    const drag = (handle: HTMLElement, from: number, to: number) => {
      for (const [name, clientX] of [["pointerdown", from], ["pointermove", to], ["pointerup", to], ["pointermove", 0]] as const) {
        handle.dispatchEvent(new MouseEvent(name, { clientX, bubbles: true, cancelable: true }));
      }
    };
    const withWidth = (element: HTMLElement, value: number) => {
      element.getBoundingClientRect = () => ({ width: value }) as DOMRect;
    };

    it("follows the dragged edge within limits and remembers the width", async () => {
      await start([project(1, "one")]);
      const spaces = byId(root, "resize-spaces");
      const changes = byId(root, "resize-changes");
      withWidth(spaces.parentElement!, 250);
      withWidth(changes.parentElement!, 400);

      drag(spaces, 250, 330);
      drag(changes, 900, 800);
      expect([width("--spaces-width"), width("--changes-width")]).toEqual(["330px", "500px"]);
      drag(spaces, 250, 20);
      expect(width("--spaces-width")).toBe("180px");

      document.documentElement.removeAttribute("style");
      await start([project(1, "one")]);
      expect([width("--spaces-width"), width("--changes-width")]).toEqual(["180px", "500px"]);

      byId(root, "resize-changes").dispatchEvent(new MouseEvent("dblclick"));
      expect(width("--changes-width")).toBe("");
    });
  });
});
