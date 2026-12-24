// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Chat, Chats, CliApi, Space, Target } from "../cli/api";
import { createCliApp } from "../cli/app";
import { h } from "../dom";
import { all, byId, click, flush, maybe, type } from "./helpers";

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
const chat = (id: string, tool: Chat["tool"], title: string): Chat => ({
  id,
  tool,
  title,
  updated: new Date(Date.now() - 5 * 60_000).toISOString(),
  folder: `~/${id}`,
});
const chats = [chat("a", "claude", "Sửa lỗi"), chat("b", "codex", "Viết test")];

async function start(listChats: (target: Target) => Promise<Chats>, more: Partial<CliApi> = {}) {
  const api = {
    listChanges: async () => ({ repository: true, branch: "main", files: [], total: 0 }),
    listTools: async () => ["shell", "claude", "codex"],
    listSpaces: async () => [project(1, "one"), project(2, "two")],
    listChats: vi.fn(listChats),
    ...more,
  };
  const createPane = vi.fn((..._args: unknown[]) => {
    const element = h("div");
    return {
      element,
      start: async () => {},
      focus: () => {},
      isBusy: async () => false,
      state: () => "idle" as const,
      dispose: () => element.remove(),
    };
  });
  await createCliApp(root, api as unknown as CliApi, createPane).ready;
  await flush();
  return { api, createPane };
}

/** The list on screen; the other one is hidden or gone. */
const shown = () => all(root, "chat-history").find((list) => !list.closest("[hidden]"))!;
const rows = () => all(shown(), "chat").map((row) => row.textContent);
const titles = () => all(root, "tab").map((tab) => tab.querySelector(".tab-title")!.textContent);

function openHistory(): void {
  click(byId(root, "add-tab"));
  click(byId(root, "open-history"));
}

describe("AI Chat History", () => {
  it("lists the chats of the project while no tab is open", async () => {
    const { api } = await start(async ({ spaceId }) => ({ chats: spaceId === 1 ? chats : [], problem: null }));
    expect(byId(root, "empty").hidden).toBe(false);
    expect(rows()).toEqual(["✻Sửa lỗi5 min ago", "◎Viết test5 min ago"]);
    expect(api.listChats).toHaveBeenCalledOnce();

    click(all(root, "project")[1]);
    await flush();

    expect(rows()).toEqual([]);
    expect(byId(shown(), "chats-note").textContent).toContain("No chats");
  });

  it("goes on with a chat in a new tab, and only once", async () => {
    const { createPane } = await start(async () => ({ chats, problem: null }));

    click(all(shown(), "chat")[1]);

    expect(createPane.mock.calls[0].slice(1, 3)).toEqual([{ spaceId: 1, project: null }, "codex"]);
    expect(createPane.mock.calls[0][4]).toBe("b");
    expect(titles()).toEqual(["Viết test"]);

    openHistory();
    await flush();
    expect(titles()).toEqual(["Viết test", "AI Chat History"]);
    click(all(shown(), "chat")[1]);
    expect(createPane).toHaveBeenCalledOnce();
    expect(byId(root, "empty").hidden).toBe(true);
    expect(all(root, "tab")[0].getAttribute("aria-selected")).toBe("true");
  });

  it("has one tab in each project, which is no agent", async () => {
    await start(async () => ({ chats, problem: null }));

    openHistory();
    click(byId(root, "add-tab"));
    click(byId(root, "new-shell"));
    openHistory();
    await flush();

    expect(titles()).toEqual(["AI Chat History", "Terminal"]);
    expect(rows()).toHaveLength(2);
    expect(root.querySelector(".side-count")).toBeNull();
    click(all(root, "tab-close")[0]);
    await flush();
    expect(titles()).toEqual(["Terminal"]);
  });

  it("looks again when the last tab is closed", async () => {
    let found: Chat[] = [];
    await start(async () => ({ chats: found, problem: null }));
    click(byId(root, "empty-new-claude"));
    found = chats;

    click(byId(root, "tab-close"));
    await flush();

    expect(rows()).toHaveLength(2);
  });

  it("says what could not be read, next to what could", async () => {
    await start(async ({ spaceId }) => {
      if (spaceId === 2) throw "this space was removed";
      return { chats: chats.slice(0, 1), problem: "Could not read the chats of Codex: locked" };
    });
    expect(rows()).toHaveLength(1);
    expect(byId(shown(), "chats-note").textContent).toBe("Could not read the chats of Codex: locked");

    click(all(root, "project")[1]);
    await flush();
    expect(byId(shown(), "chats-note").textContent).toContain("this space was removed");
  });

  it("ignores an answer for a project that was left", async () => {
    let answer: (chats: Chats) => void = () => {};
    await start(({ spaceId }) =>
      spaceId === 1 ? new Promise((resolve) => (answer = resolve)) : Promise.resolve({ chats: [], problem: null }),
    );
    click(all(root, "project")[1]);
    await flush();

    answer({ chats, problem: null });
    await flush();

    expect(rows()).toEqual([]);
  });
});

describe("Delete a chat", () => {
  const rightClick = (index: number) =>
    all(shown(), "chat")[index].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));

  it("moves it to the Trash after asking, and takes it off the list", async () => {
    let found = chats;
    const deleteChat = vi.fn<CliApi["deleteChat"]>(async () => {
      found = chats.slice(1);
    });
    await start(async () => ({ chats: found, problem: null }), { deleteChat });

    rightClick(0);
    click(byId(root, "chat-delete"));
    expect(byId(root, "confirm-message").textContent).toContain("Move “Sửa lỗi” to the Trash?");
    expect(deleteChat).not.toHaveBeenCalled();
    click(byId(root, "confirm-ok"));
    await flush();

    expect(deleteChat.mock.calls).toEqual([[{ spaceId: 1, project: null }, "a"]]);
    expect(maybe(root, "dialog")).toBeNull();
    expect(rows()).toHaveLength(1);
  });

  it("is not offered for Codex, which keeps its own list", async () => {
    await start(async () => ({ chats, problem: null }));
    rightClick(1);
    expect(maybe(root, "menu")).toBeNull();
  });

  it("refuses while the chat is open in a tab", async () => {
    const deleteChat = vi.fn<CliApi["deleteChat"]>(async () => {});
    await start(async () => ({ chats, problem: null }), { deleteChat });
    click(all(shown(), "chat")[0]);
    openHistory();
    await flush();

    rightClick(0);
    click(byId(root, "chat-delete"));

    expect(maybe(root, "dialog")).toBeNull();
    expect(byId(root, "notice").textContent).toBe("“Sửa lỗi” is open in a tab. Close the tab to delete the chat.");
  });

  it("says why it could not be deleted", async () => {
    await start(async () => ({ chats, problem: null }), { deleteChat: () => Promise.reject("this chat no longer exists") });
    rightClick(0);
    click(byId(root, "chat-delete"));
    click(byId(root, "confirm-ok"));
    await flush();
    expect(byId(root, "dialog-error").textContent).toBe("this chat no longer exists");
  });
});

describe("Import chats", () => {
  const others = [chat("x", "claude", "Dự án khác"), chat("y", "claude", "Viết tài liệu"), chat("z", "claude", "Sửa API")];
  const boxes = () => all<HTMLInputElement>(root, "import-chat").filter((box) => !box.closest("[hidden]"));
  const submit = () => byId<HTMLButtonElement>(root, "import-submit");
  const choose = (index: number) => boxes()[index].click();
  const send = async () => {
    byId(root, "dialog").dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
  };

  async function openImport(importChats: CliApi["importChats"], listOtherChats = async () => others) {
    const found: Chat[] = [];
    const started = await start(async () => ({ chats: [...found], problem: null }), { importChats, listOtherChats });
    click(byId(shown(), "import-chats"));
    await flush();
    return { ...started, found };
  }

  it("copies one or more chosen chats and shows them", async () => {
    const importChats = vi.fn<CliApi["importChats"]>(async () => []);
    const { found } = await openImport(importChats);
    expect(submit().disabled).toBe(true);

    choose(0);
    expect(submit().textContent).toBe("Import 1 chat");
    choose(2);
    expect(submit().textContent).toBe("Import 2 chats");
    choose(2);
    choose(1);
    found.push(others[0], others[1]);
    await send();

    expect(importChats.mock.calls).toEqual([[{ spaceId: 1, project: null }, ["x", "y"]]]);
    expect(maybe(root, "dialog")).toBeNull();
    expect(rows()).toHaveLength(2);
  });

  it("keeps what is chosen while searching without accents, by title or folder", async () => {
    const importChats = vi.fn<CliApi["importChats"]>(async () => []);
    await openImport(importChats);
    choose(1);

    type(byId<HTMLInputElement>(root, "import-search"), "du an");
    expect(boxes().map((box) => box.dataset.id)).toEqual(["x"]);
    choose(0);
    type(byId<HTMLInputElement>(root, "import-search"), "~/z");
    expect(boxes().map((box) => box.dataset.id)).toEqual(["z"]);
    type(byId<HTMLInputElement>(root, "import-search"), "nothing");
    expect(byId(root, "import-note").textContent).toBe("No chat matches.");
    expect(submit().textContent).toBe("Import 2 chats");
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    expect(byId(root, "import-search").dispatchEvent(enter)).toBe(false);
    await send();

    expect(importChats.mock.calls[0][1]).toEqual(["x", "y"]);
  });

  it("names the chats that failed and tries only those again", async () => {
    const importChats = vi
      .fn<CliApi["importChats"]>()
      .mockResolvedValueOnce([["y", "disk full"]])
      .mockResolvedValue([]);
    await openImport(importChats);
    choose(0);
    choose(1);

    await send();
    expect(byId(root, "dialog-error").textContent).toBe("Could not import “Viết tài liệu”: disk full");
    expect(submit().textContent).toBe("Import 1 chat");
    await send();

    expect(importChats.mock.calls[1][1]).toEqual(["y"]);
    expect(maybe(root, "dialog")).toBeNull();
  });

  it("says why there is nothing to choose", async () => {
    await openImport(async () => [], async () => []);
    expect(byId(root, "import-note").textContent).toContain("No other chats");
    click(byId(root, "dialog-cancel"));

    await openImport(async () => [], async () => {
      throw "no permission";
    });
    expect(byId(root, "import-note").textContent).toBe("no permission");
    expect(submit().disabled).toBe(true);
  });

  it("works from the tab too", async () => {
    const { found } = await openImport(async () => []);
    click(byId(root, "dialog-cancel"));
    openHistory();
    await flush();
    click(byId(shown(), "import-chats"));
    await flush();
    choose(0);
    found.push(others[0]);
    await send();

    expect(rows()).toHaveLength(1);
  });
});
