// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../App";
import {
  activityEntry,
  all,
  bookmark,
  byId,
  click,
  fakeApi,
  flush,
  maybe,
  settingsView,
  ticket,
  type,
} from "./helpers";

let root: HTMLDivElement;

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  root = document.querySelector<HTMLDivElement>("#app")!;
});

async function start(api = fakeApi()) {
  const app = createApp(root, api);
  await app.ready;
  await flush();
  return api;
}

describe("Assigned to me", () => {
  it("loads open tickets by default and shows the real result count", async () => {
    const api = await start();

    expect(api.listAssigned).toHaveBeenCalledWith(true, 0);
    expect(all(root, "ticket-row")).toHaveLength(2);
    expect(byId(root, "result-count").textContent).toContain("2");
    expect(byId(root, "view-title").textContent).toBe("Assigned to me");
  });

  it("reloads including finished tickets when All is chosen", async () => {
    const api = await start();

    click(byId(root, "filter-all"));
    await flush();

    expect(api.listAssigned).toHaveBeenLastCalledWith(false, 0);
  });

  it("appends the next page when Load more is clicked", async () => {
    const api = fakeApi({
      listAssigned: async (_openOnly, start) =>
        start === 0
          ? { items: [ticket("A-1", "First")], total: 2, next_start: 1 }
          : { items: [ticket("A-2", "Second")], total: 2, next_start: null },
    });
    await start(api);
    expect(all(root, "ticket-row")).toHaveLength(1);

    click(byId(root, "load-more"));
    await flush();

    expect(api.listAssigned).toHaveBeenLastCalledWith(true, 1);
    expect(all(root, "ticket-row")).toHaveLength(2);
    expect(maybe(root, "load-more")).toBeNull();
  });

  it("filters only the already loaded tickets when searching", async () => {
    const api = await start();
    const calls = api.listAssigned.mock.calls.length;

    type(byId<HTMLInputElement>(root, "search"), "docs");
    await flush();

    expect(all(root, "ticket-row")).toHaveLength(1);
    expect(api.listAssigned.mock.calls.length).toBe(calls);
    expect(byId(root, "search-scope").textContent).toMatch(/loaded/i);

    type(byId<HTMLInputElement>(root, "search"), "nothing-matches");
    await flush();
    expect(all(root, "ticket-row")).toHaveLength(0);
    expect(byId(root, "local-empty").textContent).toMatch(/loaded/i);
  });

  it("renders HTML in a summary as text, never as markup", async () => {
    const api = fakeApi({
      listAssigned: async () => ({
        items: [ticket("X-1", '<img src=x onerror="window.pwned=1"><b>bold</b>')],
        total: 1,
        next_start: null,
      }),
    });
    await start(api);

    const summary = byId(root, "ticket-summary");
    expect(summary.textContent).toContain("<img");
    expect(root.querySelector("img")).toBeNull();
    expect(summary.querySelector("b")).toBeNull();
  });

  it("opens a read-only quick view and never runs script from the description", async () => {
    const api = fakeApi({
      getIssueDetail: async (key) => ({
        ticket: ticket(key, "Fix login"),
        description: "<script>alert(1)</script> steps",
        comments: [{ author: "Alex", body: "ping", created_utc: "2026-11-30T03:00:00Z" }],
      }),
    });
    await start(api);

    click(all(root, "ticket-row")[0]);
    await flush();

    expect(api.getIssueDetail).toHaveBeenCalledWith("PROJ-1");
    expect(byId(root, "detail-description").textContent).toContain("steps");
    expect(byId(root, "detail-description").textContent).not.toContain("alert");
    expect(root.querySelector("script")).toBeNull();
    expect(byId(root, "detail-panel").textContent).toContain("ping");

    click(byId(root, "detail-close"));
    await flush();
    expect(maybe(root, "detail-panel")).toBeNull();
  });
});

describe("loading, errors and setup", () => {
  it("asks to connect Jira instead of showing tickets when no connection exists", async () => {
    const api = fakeApi({ getSettings: async () => settingsView(false) });
    await start(api);

    expect(api.listAssigned).not.toHaveBeenCalled();
    expect(all(root, "ticket-row")).toHaveLength(0);
    expect(byId(root, "setup-prompt").textContent).toMatch(/connect jira/i);

    click(byId(root, "open-settings"));
    await flush();
    expect(byId(root, "nav-settings").getAttribute("aria-current")).toBe("page");
  });

  it("shows an error state with Retry when the first load fails", async () => {
    let attempt = 0;
    const api = fakeApi({
      listAssigned: async () => {
        attempt += 1;
        if (attempt === 1) throw "Jira is not reachable";
        return { items: [ticket("A-1", "Recovered")], total: 1, next_start: null };
      },
    });
    await start(api);

    expect(byId(root, "error-banner").textContent).toContain("Jira is not reachable");
    expect(all(root, "ticket-row")).toHaveLength(0);

    click(byId(root, "retry"));
    await flush();
    expect(all(root, "ticket-row")).toHaveLength(1);
    expect(maybe(root, "error-banner")).toBeNull();
  });

  it("keeps the loaded tickets and reports the failure when a refresh fails", async () => {
    let fail = false;
    const api = fakeApi({
      listAssigned: async () => {
        if (fail) throw "network down";
        return { items: [ticket("A-1", "Cached")], total: 1, next_start: null };
      },
    });
    await start(api);

    fail = true;
    click(byId(root, "refresh"));
    await flush(10);

    expect(all(root, "ticket-row")).toHaveLength(1);
    expect(byId(root, "error-banner").textContent).toContain("network down");
  });

  it("runs a sync on Refresh and then reloads the tickets", async () => {
    const api = await start();
    const loads = api.listAssigned.mock.calls.length;

    click(byId(root, "refresh"));
    await flush(10);

    expect(api.refreshNow).toHaveBeenCalledTimes(1);
    expect(api.listAssigned.mock.calls.length).toBe(loads + 1);
  });
});

describe("other menus", () => {
  it("opens Carson CLI and reports a failure", async () => {
    const api = await start(fakeApi({ openCli: () => Promise.reject("no window") }));

    click(byId(root, "open-cli"));
    await flush();

    expect(api.openCli).toHaveBeenCalled();
    expect(root.textContent).toContain("no window");
  });

  it("opens Carson Notes", async () => {
    const api = await start();
    click(byId(root, "open-notes"));
    await flush();
    expect(api.openNotes).toHaveBeenCalled();
  });

  it("loads Created by me from its own query", async () => {
    const api = await start();

    click(byId(root, "nav-created"));
    await flush();

    expect(api.listCreated).toHaveBeenCalledWith(0);
    expect(byId(root, "view-title").textContent).toBe("Created by me");
    expect(byId(root, "ticket-summary").textContent).toBe("Created by me");
  });

  it("lists activity, shows the unread count and marks entries read when opened", async () => {
    const api = fakeApi({
      getStatus: async () => ({ last_sync: null, unread: 2 }),
      listActivity: async () => ({
        items: [activityEntry(1, "PROJ-1: Fix login"), activityEntry(2, "PROJ-2: Docs", true)],
        next_cursor: null,
      }),
    });
    await start(api);
    expect(byId(root, "unread-badge").textContent).toBe("2");

    click(byId(root, "nav-activity"));
    await flush();

    expect(all(root, "activity-row")).toHaveLength(2);
    expect(api.markActivityRead).toHaveBeenCalledWith([1]);
  });

  it("shows recent bookmarks under the ticket list with an add button", async () => {
    const api = fakeApi({
      listBookmarks: async () => ({
        folders: [],
        bookmarks: [bookmark(1, "Old query"), bookmark(2, "Newest query")],
      }),
    });
    await start(api);

    const recent = all(root, "recent-bookmark");
    expect(recent.map((item) => item.textContent)).toEqual([
      expect.stringContaining("Newest query"),
      expect.stringContaining("Old query"),
    ]);
    expect(maybe(root, "add-bookmark")).not.toBeNull();
  });
});
