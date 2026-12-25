// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createSettingsView } from "../views/SettingsView";
import { byId, click, fakeApi, flush, maybe, settingsView, type } from "./helpers";

const NOW = new Date("2026-11-30T05:00:00Z"); // 12:00 local (UTC+07:00)

let host: HTMLDivElement;

beforeEach(() => {
  document.body.innerHTML = '<div id="host"></div>';
  host = document.querySelector<HTMLDivElement>("#host")!;
});

async function open(overrides = {}, changed = () => {}) {
  const api = fakeApi(overrides);
  const view = createSettingsView({ api, onChanged: changed, onOpenTargetChanged: () => {}, now: () => NOW });
  host.append(view.element);
  await view.load();
  await flush();
  return api;
}

const input = (id: string) => byId<HTMLInputElement>(host, id);
const select = (id: string) => byId<HTMLSelectElement>(host, id);

describe("assignment start time", () => {
  it("shows the saved UTC instant in local time with the timezone", async () => {
    await open();

    expect(input("since-date").value).toBe("2026-11-30");
    expect(input("since-time").value).toBe("09:00");
    expect(byId(host, "tz-label").textContent).toContain("UTC+07:00");
  });

  it("saves a custom local date and time as the equivalent UTC instant", async () => {
    const api = await open();

    click(byId(host, "cutoff-custom"));
    type(input("since-date"), "2026-12-01");
    type(input("since-time"), "10:30");
    click(byId(host, "settings-save"));
    await flush();

    expect(api.saveSettings).toHaveBeenCalledWith({
      assignment_since: "2026-12-01T03:30:00Z",
      poll_interval_seconds: 300,
      enabled_types: ["new_assignment", "new_comment"],
    });
  });

  it("previews what will be monitored and marks a future start as scheduled", async () => {
    await open();
    expect(byId(host, "cutoff-preview").textContent).toMatch(/will be monitored/i);
    expect(byId(host, "cutoff-preview").textContent).not.toMatch(/scheduled/i);

    type(input("since-date"), "2026-12-05");
    await flush();
    expect(byId(host, "cutoff-preview").textContent).toMatch(/scheduled/i);
  });

  it("offers Now and Start of today shortcuts", async () => {
    await open();

    click(byId(host, "cutoff-now"));
    expect(input("since-date").value).toBe("2026-11-30");
    expect(input("since-time").value).toBe("12:00");

    click(byId(host, "cutoff-today"));
    expect(input("since-date").value).toBe("2026-11-30");
    expect(input("since-time").value).toBe("00:00");
  });

  it("restores the saved values and saves nothing on Cancel", async () => {
    const api = await open();

    type(input("since-date"), "2026-12-24");
    type(input("interval"), "30");
    click(byId(host, "settings-cancel"));
    await flush();

    expect(input("since-date").value).toBe("2026-11-30");
    expect(input("interval").value).toBe("5");
    expect(api.saveSettings).not.toHaveBeenCalled();
  });

  it("blocks an empty date and an out-of-range interval", async () => {
    const api = await open();

    type(input("since-date"), "");
    click(byId(host, "settings-save"));
    await flush();
    expect(byId(host, "settings-error").textContent).toMatch(/date/i);

    type(input("since-date"), "2026-11-30");
    type(input("interval"), "0");
    click(byId(host, "settings-save"));
    await flush();
    expect(byId(host, "settings-error").textContent).toMatch(/1.*60/);

    type(input("interval"), "61");
    click(byId(host, "settings-save"));
    await flush();
    expect(byId(host, "settings-error").textContent).toMatch(/1.*60/);
    expect(api.saveSettings).not.toHaveBeenCalled();
  });

  it("keeps the form and shows the reason when saving fails", async () => {
    await open({
      saveSettings: async () => {
        throw "interval must be valid";
      },
    });
    type(input("since-date"), "2026-12-02");

    click(byId(host, "settings-save"));
    await flush();

    expect(byId(host, "settings-error").textContent).toContain("interval must be valid");
    expect(input("since-date").value).toBe("2026-12-02");
  });

  it("reports how many events a past start found", async () => {
    const api = await open();
    type(input("since-date"), "2026-11-29");

    click(byId(host, "settings-save"));
    await flush(10);

    expect(api.refreshNow).toHaveBeenCalled();
    expect(byId(host, "history-note").textContent).toContain("0");
  });

  it("does not report a result while the lookup still runs", async () => {
    const skipped = { skipped: true, new_events: 0, notifications_sent: 0, notification_failures: 0, health: "available", sources: [] };
    await open({ refreshNow: async () => ({ ...skipped, finished_at: NOW.toISOString() }) });
    type(input("since-date"), "2026-11-29");
    vi.useFakeTimers();
    click(byId(host, "settings-save"));
    await vi.advanceTimersByTimeAsync(20_000);
    vi.useRealTimers();
    expect(byId(host, "history-note").textContent).toContain("still running");
  });

  it("states the limitation instead of claiming a scan when history is unavailable", async () => {
    await open({
      refreshNow: async () => ({
        skipped: false,
        new_events: 0,
        notifications_sent: 0,
        notification_failures: 0,
        health: "degraded",
        finished_at: NOW.toISOString(),
        sources: [
          {
            source: "jira_assignments_observed",
            health: "degraded",
            message: "Historical assignments unavailable (no changelog)",
          },
        ],
      }),
    });
    type(input("since-date"), "2026-11-29");

    click(byId(host, "settings-save"));
    await flush(10);

    expect(byId(host, "history-note").textContent).toContain("Historical assignments unavailable");
  });

  it("does not look up history for a start in the future", async () => {
    const api = await open();
    type(input("since-date"), "2026-12-10");

    click(byId(host, "settings-save"));
    await flush();

    expect(api.saveSettings).toHaveBeenCalled();
    expect(api.refreshNow).not.toHaveBeenCalled();
    expect(maybe(host, "history-note")).toBeNull();
  });
});

describe("notification types and interval", () => {
  it("saves only the enabled types and converts minutes to seconds", async () => {
    const api = await open();

    click(byId(host, "type-new_comment"));
    click(byId(host, "type-confluence_mention"));
    type(input("interval"), "10");
    click(byId(host, "settings-save"));
    await flush();

    expect(api.saveSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        poll_interval_seconds: 600,
        enabled_types: ["new_assignment", "confluence_mention"],
      }),
    );
  });
});

describe("connections", () => {
  it("never shows the token again after saving it", async () => {
    let changed = 0;
    const api = await open({}, () => (changed += 1));

    type(input("jira-username"), "carson");
    type(input("jira-endpoint"), "https://jira.example.test/mcp");
    type(input("jira-token"), "secret-token-123");
    click(byId(host, "jira-save"));
    await flush();

    expect(api.saveConnection).toHaveBeenCalledWith(
      { kind: "jira", endpoint: "https://jira.example.test/mcp", username: "carson" },
      "secret-token-123",
    );
    expect(input("jira-token").value).toBe("");
    expect(host.textContent).not.toContain("secret-token-123");
    expect(host.innerHTML).not.toContain("secret-token-123");
    expect(byId(host, "jira-status").textContent).toMatch(/token saved/i);
    expect(changed).toBeGreaterThan(0);
  });

  it("requires a username, an http(s) endpoint and a token", async () => {
    const api = await open({ getSettings: async () => ({ ...settingsView(false) }) });

    click(byId(host, "jira-save"));
    await flush();
    expect(byId(host, "jira-status").textContent).toMatch(/username/i);

    type(input("jira-username"), "carson");
    type(input("jira-endpoint"), "ftp://jira.example.test");
    click(byId(host, "jira-save"));
    await flush();
    expect(byId(host, "jira-status").textContent).toMatch(/http/i);

    type(input("jira-endpoint"), "https://jira.example.test/mcp");
    click(byId(host, "jira-save"));
    await flush();
    expect(byId(host, "jira-status").textContent).toMatch(/token/i);
    expect(api.saveConnection).not.toHaveBeenCalled();
  });

  it("keeps the saved token when only the endpoint changes, but not for another user", async () => {
    const api = await open();
    type(input("jira-endpoint"), "https://new.example.test/mcp");
    click(byId(host, "jira-save"));
    await flush();
    expect(api.saveConnection).toHaveBeenCalledWith(expect.objectContaining({ endpoint: "https://new.example.test/mcp" }), "");

    type(input("jira-username"), "someone-else");
    click(byId(host, "jira-save"));
    await flush();
    expect(byId(host, "jira-status").textContent).toMatch(/enter a token/i);
    expect(api.saveConnection).toHaveBeenCalledOnce();
  });

  it("tests the token that was typed", async () => {
    const api = await open();
    click(byId(host, "jira-test"));
    await flush();
    expect(api.testConnection).toHaveBeenLastCalledWith(expect.anything(), "");
    type(input("jira-token"), "new-token");
    click(byId(host, "jira-test"));
    await flush();
    expect(api.testConnection).toHaveBeenLastCalledWith(expect.anything(), "new-token");
  });

  it("keeps the entered values and the saved settings when Test connection fails", async () => {
    const api = await open({
      testConnection: async () => {
        throw "401 unauthorized";
      },
    });
    type(input("jira-username"), "someone-else");

    click(byId(host, "jira-test"));
    await flush();

    expect(byId(host, "jira-status").textContent).toContain("401 unauthorized");
    expect(input("jira-username").value).toBe("someone-else");
    expect(api.saveSettings).not.toHaveBeenCalled();
    expect(api.saveConnection).not.toHaveBeenCalled();
  });

  it("validates and saves the browser link URL per connection", async () => {
    const api = await open();

    type(input("jira-web-url"), "javascript:alert(1)");
    click(byId(host, "jira-web-save"));
    await flush();
    expect(api.setWebUrl).not.toHaveBeenCalled();
    expect(byId(host, "jira-status").textContent).toMatch(/http/i);

    type(input("jira-web-url"), "https://jira.example.test");
    click(byId(host, "jira-web-save"));
    await flush();
    expect(api.setWebUrl).toHaveBeenCalledWith("jira", "https://jira.example.test");
  });
});

describe("system", () => {
  it("starts with Run at login off and enables it only on request", async () => {
    const api = await open();
    expect(byId<HTMLInputElement>(host, "run-at-login").checked).toBe(false);

    click(byId(host, "run-at-login"));
    await flush();

    expect(api.setRunAtLogin).toHaveBeenCalledWith(true);
  });

  it("reverts the toggle and explains when Run at login cannot be changed", async () => {
    await open({
      setRunAtLogin: async () => {
        throw "launch agent could not be created";
      },
    });

    click(byId(host, "run-at-login"));
    await flush();

    expect(byId<HTMLInputElement>(host, "run-at-login").checked).toBe(false);
    expect(byId(host, "system-message").textContent).toContain("launch agent");
  });

  it("surfaces a denied notification permission from the test notification", async () => {
    await open({
      sendTestNotification: async () => {
        throw "notification permission denied";
      },
    });

    click(byId(host, "test-notification"));
    await flush();

    expect(byId(host, "system-message").textContent).toContain("permission denied");
  });

  it("opens the macOS notification settings", async () => {
    const api = await open();

    click(byId(host, "open-notification-settings"));
    await flush();

    expect(api.openNotificationSettings).toHaveBeenCalled();
  });
});
