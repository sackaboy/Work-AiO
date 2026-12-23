// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CliApi, Space, Target } from "../cli/api";
import { createCliApp } from "../cli/app";
import { h } from "../dom";
import { all, byId, click, flush, maybe, type } from "./helpers";

let root: HTMLElement;

beforeEach(() => {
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
  projects: [],
});
const folder = (id: number, name: string, ...names: string[]): Space => ({
  ...project(id, name, null),
  kind: "folder",
  projects: names.map((child) => ({ name: child, path: `~/${name}/${child}`, branch: "dev" })),
});

async function start(spaces: Space[], overrides: Partial<CliApi> = {}) {
  const api = {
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
    const pane = { target, element, start: async () => {}, focus: vi.fn(), isBusy: async () => false, dispose: vi.fn(() => element.remove()) };
    opened.push(pane);
    return pane;
  }).ready;
  const visible = () => opened.filter((pane) => pane.element.isConnected && !pane.element.hidden).map((pane) => pane.target);
  return { api, opened, visible };
}

const projectRow = (id: string) => all(root, "project").find((row) => row.dataset.id === id)!;

describe("Spaces", () => {
  it("lists projects with their branch and opens a terminal in the first", async () => {
    const { visible } = await start([project(1, "work-noti"), folder(2, "GitHub", "api", "web")]);

    expect(all(root, "project").map((row) => row.textContent)).toEqual(["work-notimain", "apidev", "webdev"]);
    expect(visible()).toEqual([{ spaceId: 1, project: null }]);
    expect(byId(root, "project-path").textContent).toBe("~/code/work-noti · main");
  });

  it("keeps each terminal while another project is shown", async () => {
    const { opened, visible } = await start([project(1, "work-noti"), folder(2, "GitHub", "api")]);

    click(projectRow("2/api"));
    expect(visible()).toEqual([{ spaceId: 2, project: "api" }]);
    click(projectRow("1/"));

    expect(visible()).toEqual([{ spaceId: 1, project: null }]);
    expect(opened).toHaveLength(2);
  });

  it("offers both ways to add when the list is empty, then opens the new project", async () => {
    const spaces: Space[] = [];
    const { visible } = await start(spaces, {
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
    expect(visible()).toEqual([{ spaceId: 7, project: "api" }]);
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
    click(projectRow("12/"));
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
});
