// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CliApi, Space, Tool } from "../cli/api";
import { createCliApp } from "../cli/app";
import { cleanTitle } from "../cli/tabs";
import { h } from "../dom";
import { all, byId, click, flush, maybe } from "./helpers";

let root: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = '<div id="cli"></div>';
  root = document.querySelector<HTMLElement>("#cli")!;
});

const project = (id: number, name: string): Space => ({
  id,
  kind: "project",
  missing: false,
  name,
  path: `~/${name}`,
  branch: "main",
  pinned: false,
  projects: [],
});

async function start(tools: Tool[] = ["shell", "claude", "codex"]) {
  const api = {
    listChanges: async () => ({ repository: true, branch: "main", files: [], total: 0 }),
    listTools: async () => tools,
    listSpaces: async () => [project(1, "one"), project(2, "two")],
  } as unknown as CliApi;
  const panes: Array<{ tool: Tool; element: HTMLElement; busy: boolean; setTitle(title: string): void; dispose: ReturnType<typeof vi.fn> }> = [];
  await createCliApp(root, api, (_api, _target, tool, setTitle) => {
    const element = h("div");
    const pane = {
      tool,
      element,
      busy: false,
      setTitle,
      start: async () => {},
      focus: () => {},
      isBusy: async () => pane.busy,
      state: () => "idle" as const,
      dispose: vi.fn(() => element.remove()),
    };
    panes.push(pane);
    return pane;
  }).ready;
  await flush();
  // Nothing opens by itself; these tests begin with a terminal that the user opened.
  open("shell");
  const shown = () => panes.filter((pane) => pane.element.isConnected && !pane.element.hidden);
  return { panes, shown };
}

const titles = () => all(root, "tab").map((tab) => tab.querySelector(".tab-title")!.textContent);
const active = () => all(root, "tab").findIndex((tab) => tab.getAttribute("aria-selected") === "true");

function open(tool: Tool): void {
  click(byId(root, "add-tab"));
  click(byId(root, `new-${tool}`));
}

async function close(index: number): Promise<void> {
  click(all(root, "tab-close")[index]);
  await flush();
}

describe("Tabs", () => {
  it("offers only the installed tools", async () => {
    await start(["shell", "claude"]);

    click(byId(root, "add-tab"));

    expect(Array.from(byId(root, "menu").children, (item) => item.textContent)).toEqual([
      "❯Terminal",
      "✻Claude Code",
      "↺AI Chat History",
    ]);
  });

  it("opens the chosen tool next to the others and shows one at a time", async () => {
    const { panes, shown } = await start();

    open("claude");
    expect(titles()).toEqual(["Terminal", "Claude Code"]);
    expect(shown()).toEqual([panes[1]]);

    click(all(root, "tab")[0]);
    expect(shown()).toEqual([panes[0]]);
    expect(active()).toBe(0);
  });

  it("keeps the tabs of each project apart", async () => {
    const { panes, shown } = await start();
    open("codex");

    click(all(root, "project")[1]);
    expect(titles()).toEqual([]);
    expect(shown()).toEqual([]);
    click(all(root, "project")[0]);

    expect(titles()).toEqual(["Terminal", "Codex"]);
    expect(shown()).toEqual([panes[1]]);
    expect(panes).toHaveLength(2);
  });

  it("closes an idle tab at once and shows its neighbour", async () => {
    const { panes, shown } = await start();
    open("shell");
    open("shell");
    click(all(root, "tab")[1]);

    await close(1);

    expect(maybe(root, "dialog")).toBeNull();
    expect(panes[1].dispose).toHaveBeenCalledOnce();
    expect(shown()).toEqual([panes[2]]);
    await close(1);
    expect(shown()).toEqual([panes[0]]);
  });

  it("asks before it closes a running tab", async () => {
    const { panes } = await start();
    open("claude");
    panes[1].busy = true;

    panes[1].setTitle("✳ Sửa lỗi");

    await close(1);
    expect(byId(root, "dialog").querySelector("h2")!.textContent).toBe("End Claude Code session?");
    expect(byId(root, "confirm-message").textContent).toBe(
      "Claude Code “Sửa lỗi” is still open in one. Closing the tab ends the session.",
    );
    click(byId(root, "dialog-cancel"));
    expect(panes[1].dispose).not.toHaveBeenCalled();

    await close(1);
    click(byId(root, "confirm-ok"));
    await flush();
    expect(panes[1].dispose).toHaveBeenCalledOnce();
    expect(titles()).toEqual(["Terminal"]);
  });

  it("asks before it closes a terminal that runs a command", async () => {
    const { panes } = await start();
    panes[0].busy = true;

    await close(0);

    expect(byId(root, "confirm-message").textContent).toContain("A command is still running in this terminal of one");
    expect(panes[0].dispose).not.toHaveBeenCalled();
  });

  it("offers the tools again after the last tab is closed", async () => {
    const { shown } = await start();
    await close(0);
    expect(byId(root, "empty").hidden).toBe(false);
    // Coming back must not start a terminal the user has closed.
    click(all(root, "project")[1]);
    click(all(root, "project")[0]);
    expect(titles()).toEqual([]);

    click(byId(root, "empty-new-claude"));

    expect(titles()).toEqual(["Claude Code"]);
    expect(shown()).toHaveLength(1);
    expect(byId(root, "empty").hidden).toBe(true);
  });

  it("names an agent's tab after its conversation, without redrawing for each frame", async () => {
    const { panes } = await start();
    open("claude");
    panes[1].setTitle("✳ Lỗi cập nhật tab Activity");
    expect(titles()).toEqual(["Terminal", "Lỗi cập nhật tab Activity"]);

    const tab = all(root, "tab")[1];
    panes[1].setTitle("⠂ Lỗi cập nhật tab Activity");
    panes[0].setTitle("carson@mac:~");

    expect(all(root, "tab")[1]).toBe(tab);
    expect(titles()[0]).toBe("Terminal");
    expect(cleanTitle("✳ ")).toBeNull();
  });

  describe("Cmd+W", () => {
    const press = (init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", { key: "w", metaKey: true, bubbles: true, cancelable: true, ...init });
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    };

    it("closes the tab on screen, never the window", async () => {
      const { panes, shown } = await start();
      open("shell");

      expect(press()).toBe(true);
      await flush();
      expect(panes[1].dispose).toHaveBeenCalledOnce();
      expect(shown()).toEqual([panes[0]]);

      press();
      await flush();
      expect(titles()).toEqual([]);
      // Without this the system would close the window.
      expect(press()).toBe(true);
    });

    it("asks once before it ends a session, however often it is pressed", async () => {
      const { panes } = await start();
      open("claude");
      panes[1].busy = true;

      press();
      press({ repeat: true });
      await flush();
      press();
      await flush();

      expect(all(root, "dialog")).toHaveLength(1);
      expect(panes[1].dispose).not.toHaveBeenCalled();
      expect(titles()).toHaveLength(2);
    });

    it("leaves other shortcuts alone", async () => {
      await start();
      expect(press({ metaKey: false, ctrlKey: true })).toBe(false);
      expect(press({ shiftKey: true })).toBe(false);
      expect(titles()).toHaveLength(1);
    });
  });

  describe("right click", () => {
    const rightClick = (element: HTMLElement) => {
      const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 90 });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    };

    it("on a project offers the tools and opens only the chosen one there", async () => {
      const { panes, shown } = await start();

      expect(rightClick(all(root, "project")[1])).toBe(true);
      expect(Array.from(byId(root, "menu").children, (item) => item.textContent)).toEqual([
        "❯Terminal",
        "✻Claude Code",
        "◎Codex",
      ]);
      // Looking at the menu does not leave the current project.
      expect(byId(root, "project-name").textContent).toBe("one");
      click(byId(root, "new-claude"));

      expect(byId(root, "project-name").textContent).toBe("two");
      expect(titles()).toEqual(["Claude Code"]);
      expect(shown()).toEqual([panes[1]]);
    });

    it("adds a tab to a project that is already open", async () => {
      await start();
      rightClick(all(root, "project")[0]);
      click(byId(root, "new-codex"));
      expect(titles()).toEqual(["Terminal", "Codex"]);
    });

    it("never offers to reload the window, but keeps the menu for text", async () => {
      await start();
      expect(rightClick(byId(root, "add-tab"))).toBe(true);
      expect(rightClick(byId(root, "space-search"))).toBe(false);
    });
  });
});
