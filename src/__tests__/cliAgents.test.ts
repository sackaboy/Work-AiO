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

async function start() {
  const api = {
    listTools: async () => ["shell", "claude", "codex"],
    listSpaces: async () => [project(1, "one"), project(2, "two")],
    listChanges: async () => ({ repository: true, branch: "main", files: [], total: 0 }),
  } as unknown as CliApi;
  const panes: Array<{ element: HTMLElement; status: PaneState; setTitle(title: string): void; dispose: ReturnType<typeof vi.fn> }> = [];
  await createCliApp(root, api, (_api, _target, _tool, setTitle) => {
    const element = h("div");
    const pane = {
      element,
      status: "idle" as PaneState,
      setTitle,
      start: async () => {},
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
