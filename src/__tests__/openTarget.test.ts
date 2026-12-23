// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import type { OpenRequest } from "../api";
import { createApp } from "../App";
import { activityEntry, all, byId, click, fakeApi, flush, maybe } from "./helpers";

let root: HTMLDivElement;

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  root = document.querySelector<HTMLDivElement>("#app")!;
});

const wikiEntry = () => {
  const entry = activityEntry(2, "Design doc");
  entry.event = { ...entry.event, kind: "confluence_mention", source_id: "123", url: "https://wiki.example.test/p/123" };
  return entry;
};

async function start(overrides: Parameters<typeof fakeApi>[0] = {}) {
  let emit: (request: OpenRequest) => void = () => {};
  const api = fakeApi({
    getWebUrls: async () => ({ jira: "https://jira.example.test", confluence: null }),
    listActivity: async () => ({ items: [activityEntry(1, "PROJ-1: Fix login"), wikiEntry()], next_cursor: null }),
    onOpenRequest: async (handler) => {
      emit = handler;
      return () => {};
    },
    ...overrides,
  });
  const app = createApp(root, api);
  await app.ready;
  await flush();
  return { api, emit: (request: OpenRequest) => emit(request) };
}

describe("opening from a notification click", () => {
  it("opens the ticket in the app", async () => {
    const { api, emit } = await start();

    emit({ type: "ticket", key: "PROJ-7" });
    await flush();

    expect(api.getIssueDetail).toHaveBeenCalledWith("PROJ-7");
    expect(byId(root, "detail-panel").textContent).toContain("PROJ-7");
  });

  it("keeps the ticket open when its notification is clicked again", async () => {
    const { emit } = await start();

    emit({ type: "ticket", key: "PROJ-7" });
    await flush();
    emit({ type: "ticket", key: "PROJ-7" });
    await flush();

    expect(maybe(root, "detail-panel")).not.toBeNull();
  });

  it("shows Activity for a wiki notification", async () => {
    const { emit } = await start();

    emit({ type: "activity" });
    await flush();

    expect(byId(root, "view-title").textContent).toBe("Activity");
  });
});

describe("Activity left open while new events arrive", () => {
  /** Starts on Activity with one read entry, then syncs a new one behind the app's back. */
  async function startThenSync() {
    const items = [activityEntry(1, "PROJ-1: Fix login", true)];
    const app = await start({
      listActivity: async () => ({ items: items.map((item) => ({ ...item })), next_cursor: null }),
      getStatus: async () => ({ last_sync: null, unread: items.filter((item) => !item.is_read).length }),
      markActivityRead: async (ids) => {
        for (const item of items) if (ids.includes(item.id)) item.is_read = true;
      },
    });
    click(byId(root, "nav-activity"));
    await flush();
    items.unshift(activityEntry(2, "PROJ-7: New comment"));
    return app;
  }

  const rows = () => all(root, "activity-row").map((row) => [row.dataset.id, row.classList.contains("unread")]);
  const withNewEntry = [
    ["2", true],
    ["1", false],
  ];

  it("shows them when the window comes back to the front", async () => {
    await startThenSync();

    window.dispatchEvent(new Event("focus"));
    await flush();

    expect(rows()).toEqual(withNewEntry);
  });

  it("shows them behind the ticket opened from a notification", async () => {
    const { emit } = await startThenSync();

    emit({ type: "ticket", key: "PROJ-7" });
    await flush();

    expect(byId(root, "detail-panel").textContent).toContain("PROJ-7");
    expect(rows()).toEqual(withNewEntry);
  });

  it("keeps the new mark when a click both focuses the window and opens Activity", async () => {
    const { emit } = await startThenSync();

    window.dispatchEvent(new Event("focus"));
    await flush(1);
    emit({ type: "activity" });
    await flush();

    expect(rows()).toEqual(withNewEntry);
  });
});

describe("Activity entries", () => {
  it("open the ticket in the app by default", async () => {
    const { api } = await start();
    click(byId(root, "nav-activity"));
    await flush();

    click(byId(root, "activity-open"));
    await flush();

    expect(api.getIssueDetail).toHaveBeenCalledWith("PROJ-1");
    expect(api.openExternalUrl).not.toHaveBeenCalled();
  });

  it("open the link in the browser when that is the setting", async () => {
    const { api } = await start({ getOpenTarget: async () => "browser" });
    click(byId(root, "nav-activity"));
    await flush();

    click(byId(root, "activity-open"));
    await flush();

    expect(api.openExternalUrl).toHaveBeenCalledWith("https://jira.example.test/browse/PROJ-1");
    expect(api.getIssueDetail).not.toHaveBeenCalled();
  });

  it("always offer an explicit button for the browser", async () => {
    const { api } = await start();
    click(byId(root, "nav-activity"));
    await flush();

    const buttons = root.querySelectorAll<HTMLElement>('[data-testid="activity-open-browser"]');
    click(buttons[1]);
    await flush();

    expect(api.openExternalUrl).toHaveBeenCalledWith("https://wiki.example.test/p/123");
  });
});

describe("the open-in setting", () => {
  it("is saved from Settings", async () => {
    const { api } = await start();
    click(byId(root, "nav-settings"));
    await flush();

    click(byId(root, "open-target-browser"));
    await flush();

    expect(api.setOpenTarget).toHaveBeenCalledWith("browser");
  });
});
