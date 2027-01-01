// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

  it("closes a tab with the wheel of the mouse, and asks when something still runs", async () => {
    const { panes } = await start();
    open("claude");
    const press = async (index: number, button: number) => {
      for (const type of ["mousedown", "mouseup"]) all(root, "tab")[index].dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button }));
      await flush();
    };
    // The right button is not the wheel.
    await press(0, 2);
    expect(titles()).toEqual(["Terminal", "Claude Code"]);
    await press(0, 1);
    expect(titles()).toEqual(["Claude Code"]);

    panes[1].busy = true;
    await press(0, 1);
    expect(titles()).toEqual(["Claude Code"]);
    click(byId(root, "confirm-ok"));
    await flush();
    expect(titles()).toEqual([]);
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

  describe("more than fit", () => {
    const list = () => root.querySelector<HTMLElement>(".tab-list")!;
    const shownTabs: string[] = [];
    beforeEach(() => {
      shownTabs.length = 0;
      // There is no layout where the tests run.
      Element.prototype.scrollIntoView = function (this: Element) {
        shownTabs.push(this.querySelector(".tab-title")!.textContent!);
      };
    });
    afterEach(() => Reflect.deleteProperty(Element.prototype, "scrollIntoView"));

    it("scrolls to a tab when it comes up, and otherwise stays where the user scrolled", async () => {
      const { panes } = await start();
      open("claude");
      expect(shownTabs.at(-1)).toBe("Claude Code");
      // A longer title could reach out of sight.
      panes[1].setTitle("Sửa");
      expect(shownTabs.at(-1)).toBe("Sửa");

      list().scrollLeft = 70;
      shownTabs.length = 0;
      panes[1].setTitle("Sửa lỗi");
      expect(titles()).toEqual(["Terminal", "Sửa lỗi"]);
      expect(list().scrollLeft).toBe(70);
      expect(shownTabs).toEqual([]);

      click(all(root, "tab")[0]);
      expect(shownTabs.at(-1)).toBe("Terminal");
    });

    it("scrolls with a wheel that only turns up and down", async () => {
      await start();
      list().dispatchEvent(new WheelEvent("wheel", { deltaY: 30 }));
      expect(list().scrollLeft).toBe(30);
      // The page does this one by itself.
      list().dispatchEvent(new WheelEvent("wheel", { deltaX: 30, deltaY: 5 }));
      expect(list().scrollLeft).toBe(30);
    });
  });

  describe("dragging", () => {
    const boxes = () => Array.from(root.querySelectorAll<HTMLElement>(".tab"));
    /** Tabs of 100 pixels with a gap of 2, as the page has no layout here. */
    function layOut(): void {
      boxes().forEach((box, index) => {
        box.getBoundingClientRect = () => ({ left: index * 102, right: index * 102 + 100 }) as DOMRect;
      });
    }
    const point = (type: string, clientX: number, buttons = 1): void => {
      document.dispatchEvent(new MouseEvent(type, { clientX, buttons, bubbles: true }));
    };
    const press = (index: number): void => {
      layOut();
      all(root, "tab")[index].dispatchEvent(new MouseEvent("pointerdown", { clientX: index * 102 + 50, buttons: 1, bubbles: true }));
    };
    const settled = () => vi.advanceTimersByTime(500);

    async function three() {
      const started = await start();
      open("claude");
      open("codex");
      vi.useFakeTimers();
      return started;
    }
    afterEach(() => vi.useRealTimers());

    it("slides the others aside and puts the tab where it is dropped", async () => {
      const { panes, shown } = await three();

      press(0);
      point("pointermove", 170);
      expect(boxes().map((box) => box.style.transform)).toEqual(["translateX(120px)", "translateX(-102px)", ""]);
      point("pointermove", 9999);
      expect(boxes()[0].style.transform).toBe("translateX(204px)");
      point("pointerup", 9999, 0);
      settled();

      expect(titles()).toEqual(["Claude Code", "Codex", "Terminal"]);
      expect(boxes().map((box) => box.style.transform)).toEqual(["", "", ""]);
      // The one on screen stays, and nothing was started again.
      expect(shown()).toEqual([panes[2]]);
      expect(panes).toHaveLength(3);

      press(2);
      point("pointermove", 160);
      point("pointerup", 160, 0);
      settled();
      expect(titles()).toEqual(["Claude Code", "Terminal", "Codex"]);
    });

    it("reaches tabs that are out of sight", async () => {
      await three();
      const list = root.querySelector<HTMLElement>(".tab-list")!;
      Object.defineProperties(list, { scrollWidth: { value: 304 }, clientWidth: { value: 150 } });
      list.getBoundingClientRect = () => ({ left: 0, right: 150 }) as DOMRect;
      press(0);
      // In the middle nothing scrolls, at the edge it goes on by itself.
      point("pointermove", 100);
      expect(list.scrollLeft).toBe(0);
      point("pointermove", 140);
      expect(list.scrollLeft).toBe(8);
      list.dispatchEvent(new Event("scroll"));
      expect(list.scrollLeft).toBe(16);
      expect(boxes()[0].style.transform).toBe("translateX(98px)");

      list.scrollLeft = 154;
      list.dispatchEvent(new Event("scroll"));
      point("pointerup", 140, 0);
      settled();
      expect(titles()).toEqual(["Claude Code", "Codex", "Terminal"]);
    });

    it("leaves a click a click", async () => {
      const { panes, shown } = await three();
      press(0);
      point("pointermove", 52);
      point("pointerup", 52, 0);
      click(all(root, "tab")[0]);
      expect(shown()).toEqual([panes[0]]);
      expect(titles()).toEqual(["Terminal", "Claude Code", "Codex"]);
    });

    it("goes back with Escape", async () => {
      await three();
      press(0);
      point("pointermove", 250);
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      settled();
      point("pointerup", 250, 0);
      expect(titles()).toEqual(["Terminal", "Claude Code", "Codex"]);
      expect(boxes()[0].style.transform).toBe("");
    });

    it("goes on when a title changes meanwhile", async () => {
      const { panes } = await three();
      press(0);
      point("pointermove", 170);
      const dragged = boxes()[0];
      panes[1].setTitle("✳ Sửa lỗi");
      expect(boxes()[0]).toBe(dragged);
      point("pointerup", 170, 0);
      settled();
      expect(titles()).toEqual(["Sửa lỗi", "Terminal", "Codex"]);
    });

    it("ends when the button was let go unseen", async () => {
      await three();
      press(0);
      point("pointermove", 170);
      point("pointermove", 180, 0);
      settled();
      open("shell");
      expect(titles()).toHaveLength(4);
    });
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
