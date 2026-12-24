// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createActivity } from "../cli/activity";
import type { CliApi, Space, Tool } from "../cli/api";
import { createCliApp } from "../cli/app";
import type { PaneState } from "../cli/terminal";
import { h } from "../dom";
import { all, byId, click, maybe } from "./helpers";

let root: HTMLElement;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  document.body.innerHTML = '<div id="cli"></div>';
  root = document.querySelector<HTMLElement>("#cli")!;
});
afterEach(() => {
  vi.useRealTimers();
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

async function start(more: Partial<CliApi> = {}) {
  const api = {
    listTools: async () => ["shell", "claude", "codex"],
    listSpaces: async () => [project(1, "one"), project(2, "two")],
    listChanges: async () => ({ repository: true, branch: "main", files: [], total: 0 }),
    listChats: async () => ({ chats: [], problem: null }),
    ...more,
  } as unknown as CliApi;
  const panes: Array<{
    element: HTMLElement;
    status: PaneState;
    /** What it was started with, and the chat that it is in now. */
    began: string;
    inChat: string | null;
    setTitle(title: string): void;
    start: ReturnType<typeof vi.fn>;
    chat: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
  }> = [];
  await createCliApp(root, api, (_api, target, tool, setTitle, chat) => {
    const element = h("div");
    const pane = {
      element,
      status: "idle" as PaneState,
      began: [target.spaceId, tool, chat].join(" "),
      inChat: null as string | null,
      setTitle,
      start: vi.fn(async () => {}),
      chat: vi.fn(async () => pane.inChat),
      focus: () => {},
      isBusy: async () => true,
      state: () => pane.status,
      dispose: vi.fn(() => element.remove()),
    };
    panes.push(pane);
    return pane;
  }).ready;
  await vi.advanceTimersByTimeAsync(10);
  return panes;
}

function open(tool: Tool): void {
  click(byId(root, "add-tab"));
  click(byId(root, `new-${tool}`));
}

/** Claude in project "one" (pane 1) and Codex in project "two" (pane 3); panes 0 and 2 are shells. */
async function startWithAgents() {
  const panes = await start();
  open("shell");
  open("claude");
  click(all(root, "project")[1]);
  open("shell");
  open("codex");
  click(byId(root, "side-agents"));
  return panes;
}

const rows = () =>
  all(root, "agent").map((row) => [
    row.querySelector(".agent-title")!.textContent,
    row.querySelector(".agent-project")!.textContent,
  ]);
const headings = () => all(root, "agents-heading").map((heading) => heading.textContent);

describe("Agents", () => {
  it("lists running agents of every project, but no plain terminals", async () => {
    const panes = await startWithAgents();
    panes[1].setTitle("✳ Sửa lỗi");

    expect(rows()).toEqual([
      ["Sửa lỗi", "one"],
      ["Codex", "two"],
    ]);
    expect(byId(root, "agents-count").textContent).toBe("2");
    expect(byId(root, "space-search").closest("[hidden]")).not.toBeNull();
  });

  it("moves agents between working and idle, and drops the ones that ended", async () => {
    const panes = await startWithAgents();
    expect(headings()).toEqual(["Idle 2"]);

    panes[3].status = "working";
    await vi.advanceTimersByTimeAsync(1000);
    expect(headings()).toEqual(["Working 1", "Idle 1"]);
    expect(rows()[0]).toEqual(["Codex", "two"]);

    panes[1].status = "ended";
    await vi.advanceTimersByTimeAsync(1000);
    expect(headings()).toEqual(["Working 1"]);
    expect(byId(root, "agents-count").textContent).toBe("1");
  });

  it("goes to the agent's tab in its project", async () => {
    const panes = await startWithAgents();

    click(all(root, "agent")[0]);

    expect(byId(root, "project-name").textContent).toBe("one");
    expect(panes.map((pane) => pane.element.hidden)).toEqual([true, false, true, true]);
    expect(all(root, "agent")[0].getAttribute("aria-current")).toBe("true");
  });

  it("closes an agent of another project after asking, and stays where it is", async () => {
    const panes = await startWithAgents();

    click(all(root, "agent-close")[0]);
    await vi.advanceTimersByTimeAsync(10);
    expect(panes[1].dispose).not.toHaveBeenCalled();
    click(byId(root, "confirm-ok"));
    await vi.advanceTimersByTimeAsync(10);

    expect(panes[1].dispose).toHaveBeenCalledOnce();
    expect(rows()).toEqual([["Codex", "two"]]);
    expect(byId(root, "project-name").textContent).toBe("two");
  });

  it("says when none is running", async () => {
    await start();
    click(byId(root, "side-agents"));
    expect(maybe(root, "agents-empty")).not.toBeNull();
    expect(maybe(root, "agents-count")).toBeNull();
  });
});

describe("After the app went down", () => {
  /** What the window leaves behind; the next one starts in an empty page. */
  async function crash() {
    await vi.advanceTimersByTimeAsync(5000);
    vi.clearAllTimers();
    root.replaceChildren();
  }

  it("brings agents back to their projects, and starts one only when it is shown", async () => {
    const before = await startWithAgents();
    before[1].inChat = "chat-1";
    before[1].setTitle("✳ Sửa lỗi");
    await crash();

    const panes = await start();
    click(byId(root, "side-agents"));

    expect(headings()).toEqual(["Interrupted 2"]);
    expect(rows()).toEqual([
      ["Sửa lỗi", "one"],
      ["Codex", "two"],
    ]);
    // Terminals are not brought back.
    expect(panes.map((pane) => pane.began)).toEqual(["1 claude chat-1", "2 codex "]);
    expect(panes.map((pane) => pane.start.mock.calls.length)).toEqual([0, 0]);

    click(all(root, "agent")[1]);
    expect(byId(root, "project-name").textContent).toBe("two");
    expect(panes.map((pane) => pane.start.mock.calls.length)).toEqual([0, 1]);
    expect(headings()).toEqual(["Idle 1", "Interrupted 1"]);
  });

  it("still knows them when it goes down again before they were shown", async () => {
    const before = await startWithAgents();
    before[1].inChat = "chat-1";
    await crash();
    await start();
    await crash();

    expect((await start()).map((pane) => pane.began)).toEqual(["1 claude chat-1", "2 codex "]);
  });

  it("goes on with the chat that the agent was in last", async () => {
    const before = await startWithAgents();
    before[1].inChat = "chat-1";
    await vi.advanceTimersByTimeAsync(5000);
    before[1].inChat = "chat-2";
    before[1].status = "working";
    await vi.advanceTimersByTimeAsync(5000);
    // While a command has its terminal, nobody can tell.
    before[1].inChat = null;
    await crash();

    expect((await start())[0].began).toBe("1 claude chat-2");
  });

  it("does not ask an agent that waits for its chat over and over", async () => {
    const panes = await startWithAgents();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(panes[1].chat).toHaveBeenCalledOnce();
  });

  it("forgets agents that ended or were closed, and those of removed spaces", async () => {
    const before = await startWithAgents();
    before[1].status = "ended";
    await crash();
    const panes = await start({ listSpaces: async () => [project(1, "one")] });

    expect(panes).toEqual([]);
    click(byId(root, "side-agents"));
    expect(maybe(root, "agents-empty")).not.toBeNull();
  });

  it("keeps what it knows until the projects can be read", async () => {
    await startWithAgents();
    await crash();
    let fails = true;
    const panes = await start({
      listSpaces: async () => {
        if (fails) throw new Error("busy");
        return [project(1, "one"), project(2, "two")];
      },
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(panes).toEqual([]);

    fails = false;
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(10);
    expect(panes).toHaveLength(2);
  });
});

it("reads past chats again when the window comes to the front, not all the time", async () => {
  const listChats = vi.fn(async () => ({ chats: [], problem: null }));
  await start({ listChats });
  click(byId(root, "add-tab"));
  click(byId(root, "open-history"));
  await vi.advanceTimersByTimeAsync(10);
  listChats.mockClear();

  await vi.advanceTimersByTimeAsync(10_000);
  expect(listChats).not.toHaveBeenCalled();
  window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(10);
  expect(listChats).toHaveBeenCalledOnce();
});

describe("The list of projects", () => {
  const open = () => all(root, "open-tabs").map((dot) => dot.closest("[data-id]")!.getAttribute("data-id"));

  it("marks projects with an open tab", async () => {
    await start();
    expect(open()).toEqual([]);
    click(byId(root, "add-tab"));
    click(byId(root, "new-shell"));
    expect(open()).toEqual(["1/"]);

    click(byId(root, "tab-close"));
    await vi.advanceTimersByTimeAsync(10);
    click(byId(root, "confirm-ok"));
    await vi.advanceTimersByTimeAsync(10);
    expect(open()).toEqual([]);
  });

  it("is not drawn again when an agent only starts to work", async () => {
    const panes = await startWithAgents();
    click(byId(root, "side-spaces"));
    const row = all(root, "project")[0];

    panes[1].status = "working";
    await vi.advanceTimersByTimeAsync(1000);
    expect(row.isConnected).toBe(true);

    panes[1].status = "ended";
    await vi.advanceTimersByTimeAsync(1000);
    expect(byId(root, "agents-count").textContent).toBe("1");
  });
});

describe("activity", () => {
  it("counts what a program prints by itself, not the echo of typing", () => {
    let time = 0;
    const activity = createActivity(() => time);
    expect(activity.working()).toBe(false);

    activity.touched();
    time = 50;
    activity.printed();
    expect(activity.working()).toBe(false);

    time = 1000;
    activity.printed();
    expect(activity.working()).toBe(true);
    time = 2900;
    expect(activity.working()).toBe(true);
    time = 3100;
    expect(activity.working()).toBe(false);
  });
});
