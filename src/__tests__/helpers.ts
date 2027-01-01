import { expect, vi } from "vitest";

import type { Api } from "../api";
import type {
  ActivityEntry,
  Bookmark,
  BookmarkTree,
  SettingsView,
  Ticket,
} from "../types";

export function ticket(key: string, summary: string, status = "To Do"): Ticket {
  return {
    key,
    summary,
    status,
    priority: "High",
    assignee: "Carson",
    reporter: "Alex",
    updated_utc: "2026-11-30T04:32:17Z",
  };
}

export function bookmark(id: number, title: string, overrides: Partial<Bookmark> = {}): Bookmark {
  return { id, folder_id: null, kind: "jira_jql", title, target: "project = X", ...overrides };
}

export function settingsView(connected = true): SettingsView {
  return {
    notifications: {
      assignment_since_utc: "2026-11-30T02:00:00Z",
      poll_interval_seconds: 300,
      enabled_types: ["new_assignment", "new_comment"],
    },
    assignment_status: "active",
    connections: connected
      ? [{ kind: "jira", endpoint: "https://jira.example.test/mcp", username: "carson", configured: true }]
      : [],
  };
}

export function activityEntry(id: number, title: string, isRead = false): ActivityEntry {
  return {
    id,
    is_read: isRead,
    created_at: "2026-11-30T05:00:00Z",
    event: {
      kind: "new_assignment",
      source_id: "PROJ-1",
      title,
      url: "",
      actor: null,
      occurred_at: "2026-11-30T05:00:00Z",
    },
  };
}

type Mocked = { [K in keyof Api]: ReturnType<typeof vi.fn> & Api[K] };

/** A fully mocked backend with sensible defaults; override per test. */
export function fakeApi(overrides: Partial<Api> = {}): Mocked {
  const tree: BookmarkTree = { folders: [], bookmarks: [] };
  const defaults: Api = {
    getSettings: async () => settingsView(),
    saveSettings: async () => settingsView(),
    saveConnection: async (profile) => ({ ...profile, configured: true }),
    testConnection: async (profile) => ({ ...profile, configured: true }),
    getWebUrls: async () => ({ jira: null, confluence: null }),
    setWebUrl: async () => {},
    getOpenTarget: async () => "app",
    setOpenTarget: async () => {},
    onOpenRequest: async () => () => {},
    listAssigned: async () => ({
      items: [ticket("PROJ-1", "Fix login"), ticket("PROJ-2", "Write docs", "In Progress")],
      total: 2,
      next_start: null,
    }),
    listCreated: async () => ({ items: [ticket("PROJ-9", "Created by me")], total: 1, next_start: null }),
    runJql: async () => ({ items: [ticket("PROJ-7", "From a query")], total: 1, next_start: null }),
    getIssueDetail: async (key) => ({
      ticket: ticket(key, "Detail"),
      description: "Plain description",
      comments: [],
    }),
    listBookmarks: async () => tree,
    createFolder: async () => 1,
    renameFolder: async () => {},
    moveFolder: async () => {},
    deleteFolder: async () => {},
    saveBookmark: async () => 1,
    moveBookmark: async () => {},
    deleteBookmark: async () => {},
    openBookmark: async () => ({ type: "run_jql", value: "project = X" }),
    openExternalUrl: async () => {},
    getStatus: async () => ({ last_sync: null, unread: 0 }),
    listActivity: async () => ({ items: [], next_cursor: null }),
    markActivityRead: async () => {},
    getRunAtLogin: async () => false,
    setRunAtLogin: async () => {},
    sendTestNotification: async () => {},
    openNotificationSettings: async () => {},
    openCli: async () => {},
    openNotes: async () => {},
    refreshNow: async () => ({
      skipped: false,
      new_events: 0,
      notifications_sent: 0,
      notification_failures: 0,
      health: "available",
      sources: [],
      finished_at: "2026-11-30T05:00:00Z",
    }),
  };
  const merged = { ...defaults, ...overrides };
  return Object.fromEntries(
    Object.entries(merged).map(([name, fn]) => [name, vi.fn(fn as (...args: never[]) => unknown)]),
  ) as unknown as Mocked;
}

export async function flush(times = 6): Promise<void> {
  for (let i = 0; i < times; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

export function byId<T extends HTMLElement = HTMLElement>(root: ParentNode, id: string): T {
  const element = root.querySelector<T>(`[data-testid="${id}"]`);
  if (!element) throw new Error(`missing [data-testid="${id}"]`);
  return element;
}

export function all<T extends HTMLElement = HTMLElement>(root: ParentNode, id: string): T[] {
  return Array.from(root.querySelectorAll<T>(`[data-testid="${id}"]`));
}

export function maybe<T extends HTMLElement = HTMLElement>(root: ParentNode, id: string): T | null {
  return root.querySelector<T>(`[data-testid="${id}"]`);
}

export function click(element: HTMLElement): void {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

export function type(element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string): void {
  element.value = value;
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

/** The draft of an edited file is kept a moment later, which must not be in the next test. */
export const draftKept = (): Promise<void> =>
  vi.waitFor(() => expect(Object.keys(localStorage).some((key) => key.startsWith("carson-cli.draft:"))).toBe(true));
