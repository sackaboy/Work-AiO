// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../App";
import type { BookmarkTree } from "../types";
import { all, bookmark, byId, click, fakeApi, flush, maybe, ticket, type } from "./helpers";

let root: HTMLDivElement;

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  root = document.querySelector<HTMLDivElement>("#app")!;
});

const tree: BookmarkTree = {
  folders: [
    { id: 1, name: "Project A", parent_id: null },
    { id: 2, name: "Sprint queries", parent_id: 1 },
    { id: 3, name: "Wiki documents", parent_id: null },
  ],
  bookmarks: [
    bookmark(10, "Open bugs", { folder_id: 1, target: "project = A AND type = Bug" }),
    bookmark(11, "Sprint 12", { folder_id: 2, target: "sprint = 12" }),
    bookmark(12, "Runbook", { folder_id: 3, kind: "web_page", target: "https://wiki.example.test/runbook" }),
  ],
};

async function start(overrides = {}) {
  const api = fakeApi({ listBookmarks: async () => tree, ...overrides });
  const app = createApp(root, api);
  await app.ready;
  await flush();
  return api;
}

function folderLink(id: number): HTMLElement {
  const link = all(root, "folder-link").find((element) => element.dataset.id === String(id));
  if (!link) throw new Error(`no folder link ${id}`);
  return link;
}

describe("folders", () => {
  it("shows a folder's bookmarks and subfolders in the main area when it is selected", async () => {
    await start();

    click(folderLink(1));
    await flush();

    const view = byId(root, "folder-view");
    expect(view.textContent).toContain("Project A");
    expect(all(root, "bookmark-row").map((row) => row.textContent)).toEqual([
      expect.stringContaining("Open bugs"),
    ]);
    expect(view.textContent).toContain("Sprint queries");
  });

  it("creates a subfolder inside the open folder", async () => {
    const api = await start();
    click(folderLink(1));
    await flush();

    click(byId(root, "folder-new-subfolder"));
    await flush();
    type(byId<HTMLInputElement>(root, "field-name"), "  Releases ");
    click(byId(root, "dialog-save"));
    await flush();

    expect(api.createFolder).toHaveBeenCalledWith("Releases", 1);
  });

  it("explains that deleting a folder moves its contents up and needs confirmation", async () => {
    const api = await start();
    click(folderLink(1));
    await flush();

    click(byId(root, "folder-delete"));
    await flush();
    expect(byId(root, "confirm-message").textContent).toMatch(/moved up|move.*parent/i);
    expect(api.deleteFolder).not.toHaveBeenCalled();

    click(byId(root, "dialog-cancel"));
    await flush();
    expect(api.deleteFolder).not.toHaveBeenCalled();

    click(byId(root, "folder-delete"));
    await flush();
    click(byId(root, "confirm-ok"));
    await flush();
    expect(api.deleteFolder).toHaveBeenCalledWith(1);
  });

  it("does not offer a folder or its descendants as the destination when moving it", async () => {
    const api = await start();
    click(folderLink(1));
    await flush();

    click(byId(root, "folder-move"));
    await flush();

    const options = Array.from(byId<HTMLSelectElement>(root, "field-parent").options).map(
      (option) => option.textContent,
    );
    expect(options).toContain("Top level");
    expect(options).toContain("Wiki documents");
    expect(options).not.toContain("Project A");
    expect(options).not.toContain("Sprint queries");

    type(byId<HTMLSelectElement>(root, "field-parent"), "3");
    click(byId(root, "dialog-save"));
    await flush();
    expect(api.moveFolder).toHaveBeenCalledWith(1, 3);
  });
});

describe("adding bookmarks", () => {
  async function openAddDialog() {
    const api = await start();
    click(byId(root, "add-bookmark"));
    await flush();
    return api;
  }

  it("does not submit an empty JQL bookmark", async () => {
    const api = await openAddDialog();

    type(byId<HTMLInputElement>(root, "field-title"), "Empty query");
    type(byId<HTMLSelectElement>(root, "field-kind"), "jira_jql");
    type(byId<HTMLInputElement>(root, "field-target"), "   ");
    click(byId(root, "dialog-save"));
    await flush();

    expect(api.saveBookmark).not.toHaveBeenCalled();
    expect(byId(root, "dialog-error").textContent).toMatch(/jql/i);
    expect(maybe(root, "dialog")).not.toBeNull();
  });

  it("rejects an invalid issue key and a non-http URL", async () => {
    const api = await openAddDialog();
    type(byId<HTMLInputElement>(root, "field-title"), "Item");

    type(byId<HTMLSelectElement>(root, "field-kind"), "jira_issue");
    type(byId<HTMLInputElement>(root, "field-target"), "proj-1");
    click(byId(root, "dialog-save"));
    await flush();
    expect(byId(root, "dialog-error").textContent).toMatch(/issue key/i);

    type(byId<HTMLSelectElement>(root, "field-kind"), "web_page");
    type(byId<HTMLInputElement>(root, "field-target"), "javascript:alert(1)");
    click(byId(root, "dialog-save"));
    await flush();
    expect(byId(root, "dialog-error").textContent).toMatch(/http/i);
    expect(api.saveBookmark).not.toHaveBeenCalled();
  });

  it("saves a valid bookmark into the chosen folder and reloads the tree", async () => {
    const api = await openAddDialog();
    const loads = api.listBookmarks.mock.calls.length;

    type(byId<HTMLInputElement>(root, "field-title"), " Release notes ");
    type(byId<HTMLSelectElement>(root, "field-kind"), "web_page");
    type(byId<HTMLInputElement>(root, "field-target"), "https://wiki.example.test/notes");
    type(byId<HTMLSelectElement>(root, "field-folder"), "3");
    click(byId(root, "dialog-save"));
    await flush();

    expect(api.saveBookmark).toHaveBeenCalledWith({
      id: null,
      folder_id: 3,
      kind: "web_page",
      title: "Release notes",
      target: "https://wiki.example.test/notes",
    });
    expect(api.listBookmarks.mock.calls.length).toBe(loads + 1);
    expect(maybe(root, "dialog")).toBeNull();
  });

  it("keeps the dialog open and shows the backend's message when saving fails", async () => {
    const api = await start({
      saveBookmark: async () => {
        throw "folder not found";
      },
    });
    click(byId(root, "add-bookmark"));
    await flush();
    type(byId<HTMLInputElement>(root, "field-title"), "Item");
    type(byId<HTMLSelectElement>(root, "field-kind"), "jira_jql");
    type(byId<HTMLInputElement>(root, "field-target"), "project = X");

    click(byId(root, "dialog-save"));
    await flush();

    expect(api.saveBookmark).toHaveBeenCalled();
    expect(byId(root, "dialog-error").textContent).toContain("folder not found");
  });

  it("prefills the dialog from a ticket row", async () => {
    await start();

    click(all(root, "ticket-bookmark")[0]);
    await flush();

    expect(byId<HTMLInputElement>(root, "field-target").value).toBe("PROJ-1");
    expect(byId<HTMLInputElement>(root, "field-title").value).toBe("PROJ-1: Fix login");
    expect(byId<HTMLSelectElement>(root, "field-kind").value).toBe("jira_issue");
  });

  it("closes with Escape and returns focus to the button that opened it", async () => {
    await start();
    const opener = byId(root, "add-bookmark");
    opener.focus();

    click(opener);
    await flush();
    expect(maybe(root, "dialog")).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flush();

    expect(maybe(root, "dialog")).toBeNull();
    expect(document.activeElement).toBe(byId(root, "add-bookmark"));
  });
});

describe("opening and managing bookmarks", () => {
  const openJql = {
    openBookmark: async () => ({ type: "run_jql" as const, value: "project = A AND type = Bug" }),
  };

  it("runs a JQL bookmark on the server and offers a way back", async () => {
    const api = await start(openJql);
    click(folderLink(1));
    await flush();

    click(byId(root, "bookmark-open"));
    await flush();

    expect(api.runJql).toHaveBeenCalledWith("project = A AND type = Bug", 0);
    expect(byId(root, "view-title").textContent).toBe("Open bugs");
    expect(byId(root, "ticket-summary").textContent).toBe("From a query");
    expect(byId(root, "search-scope").textContent).toMatch(/loaded/i);

    click(byId(root, "back-to-assigned"));
    await flush();
    expect(byId(root, "view-title").textContent).toBe("Assigned to me");
  });

  it("saves a query from JQL results with its exact text", async () => {
    await start(openJql);
    click(folderLink(1));
    await flush();
    click(byId(root, "bookmark-open"));
    await flush();

    click(byId(root, "save-query"));
    await flush();

    expect(byId<HTMLInputElement>(root, "field-target").value).toBe("project = A AND type = Bug");
    expect(byId<HTMLSelectElement>(root, "field-kind").value).toBe("jira_jql");
  });

  it("opens a web page bookmark through the backend opener", async () => {
    const api = await start({
      openBookmark: async () => ({ type: "open_url", value: "https://wiki.example.test/runbook" }),
    });
    click(folderLink(3));
    await flush();

    click(byId(root, "bookmark-open"));
    await flush();

    expect(api.openBookmark).toHaveBeenCalledWith(12);
    expect(api.openExternalUrl).toHaveBeenCalledWith("https://wiki.example.test/runbook");
  });

  it("moves a bookmark to another folder or to the top level", async () => {
    const api = await start();
    click(folderLink(1));
    await flush();

    click(byId(root, "bookmark-move"));
    await flush();
    type(byId<HTMLSelectElement>(root, "field-parent"), "3");
    click(byId(root, "dialog-save"));
    await flush();

    expect(api.moveBookmark).toHaveBeenCalledWith(10, 3);
  });

  it("asks before deleting a bookmark", async () => {
    const api = await start();
    click(folderLink(1));
    await flush();

    click(byId(root, "bookmark-delete"));
    await flush();
    expect(api.deleteBookmark).not.toHaveBeenCalled();
    click(byId(root, "confirm-ok"));
    await flush();

    expect(api.deleteBookmark).toHaveBeenCalledWith(10);
  });

  it("opens a Jira issue bookmark in the quick view", async () => {
    const api = await start({
      openBookmark: async () => ({ type: "show_issue", value: { key: "PROJ-5", web_url: null } }),
      listBookmarks: async () => ({
        folders: [],
        bookmarks: [bookmark(20, "Pinned ticket", { kind: "jira_issue", target: "PROJ-5" })],
      }),
    });

    click(byId(root, "recent-bookmark-open"));
    await flush();

    expect(api.getIssueDetail).toHaveBeenCalledWith("PROJ-5");
    expect(byId(root, "detail-panel").textContent).toContain("PROJ-5");
  });

  it("keeps the ticket row available alongside the bookmarks", async () => {
    await start({ listAssigned: async () => ({ items: [ticket("A-1", "Only")], total: 1, next_start: null }) });

    expect(all(root, "ticket-row")).toHaveLength(1);
    expect(all(root, "ticket-bookmark")).toHaveLength(1);
  });
});

describe("bookmarks listed in the sidebar", () => {
  const sidebarItems = () => all(root, "sidebar-bookmark").map((item) => item.textContent);

  it("shows the items inside every expanded folder without opening it", async () => {
    await start();

    expect(sidebarItems()).toEqual(["Sprint 12", "Open bugs", "Runbook"]);
  });

  it("hides a folder's items, including nested ones, when it is collapsed", async () => {
    await start();

    click(root.querySelector<HTMLElement>('[aria-label="Collapse Project A"]')!);
    await flush();

    expect(sidebarItems()).toEqual(["Runbook"]);
  });

  it("opens an item straight from the sidebar", async () => {
    const api = await start();
    const item = all(root, "sidebar-bookmark").find((element) => element.dataset.id === "10")!;

    click(item);
    await flush();

    expect(api.openBookmark).toHaveBeenCalledWith(10);
  });

  it("lists unfiled items under Unfiled", async () => {
    await start({
      listBookmarks: async () => ({ folders: [], bookmarks: [bookmark(20, "Loose query")] }),
    });

    expect(sidebarItems()).toEqual(["Loose query"]);
  });
});
