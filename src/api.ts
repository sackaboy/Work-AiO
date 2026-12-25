import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import type {
  ActivityPage,
  AppStatus,
  BookmarkAction,
  BookmarkInput,
  BookmarkTree,
  ConnectionKind,
  ConnectionProfile,
  ConnectionView,
  IssueDetail,
  OpenTarget,
  Page,
  SettingsInput,
  SettingsView,
  SyncSummary,
  Ticket,
  WebUrls,
} from "./types";

/** Sent by the backend when the user clicks a system notification and the app is the target. */
export type OpenRequest = { type: "ticket"; key: string } | { type: "activity" };

/** Everything the UI may ask of the backend. The only module that touches Tauri. */
export interface Api {
  getSettings(): Promise<SettingsView>;
  saveSettings(input: SettingsInput): Promise<SettingsView>;
  saveConnection(profile: ConnectionProfile, token: string): Promise<ConnectionView>;
  /** With an empty `token` the one that is saved is meant, here and above. */
  testConnection(profile: ConnectionProfile, token: string): Promise<ConnectionView>;
  getWebUrls(): Promise<WebUrls>;
  setWebUrl(kind: ConnectionKind, url: string): Promise<void>;
  getOpenTarget(): Promise<OpenTarget>;
  setOpenTarget(target: OpenTarget): Promise<void>;
  /** Resolves to an unsubscribe function. */
  onOpenRequest(handler: (request: OpenRequest) => void): Promise<() => void>;

  listAssigned(openOnly: boolean, start: number): Promise<Page<Ticket>>;
  listCreated(start: number): Promise<Page<Ticket>>;
  runJql(jql: string, start: number): Promise<Page<Ticket>>;
  getIssueDetail(key: string): Promise<IssueDetail>;

  listBookmarks(): Promise<BookmarkTree>;
  createFolder(name: string, parentId: number | null): Promise<number>;
  renameFolder(id: number, name: string): Promise<void>;
  moveFolder(id: number, parentId: number | null): Promise<void>;
  deleteFolder(id: number): Promise<void>;
  saveBookmark(input: BookmarkInput): Promise<number>;
  moveBookmark(id: number, folderId: number | null): Promise<void>;
  deleteBookmark(id: number): Promise<void>;
  openBookmark(id: number): Promise<BookmarkAction>;
  openExternalUrl(url: string): Promise<void>;

  getStatus(): Promise<AppStatus>;
  listActivity(cursor: number | null): Promise<ActivityPage>;
  markActivityRead(ids: number[]): Promise<void>;
  refreshNow(): Promise<SyncSummary>;

  getRunAtLogin(): Promise<boolean>;
  setRunAtLogin(enabled: boolean): Promise<void>;
  sendTestNotification(): Promise<void>;
  openNotificationSettings(): Promise<void>;

  openCli(): Promise<void>;
  openNotes(): Promise<void>;
}

export const tauriApi: Api = {
  getSettings: () => invoke("get_settings"),
  saveSettings: (input) => invoke("save_settings", { input }),
  saveConnection: (profile, token) => invoke("save_connection", { profile, token }),
  testConnection: (profile, token) => invoke("test_connection", { profile, token }),
  getWebUrls: () => invoke("get_web_urls"),
  setWebUrl: (kind, url) => invoke("set_web_url", { kind, url }),
  getOpenTarget: () => invoke("get_open_target"),
  setOpenTarget: (target) => invoke("set_open_target", { target }),
  onOpenRequest: async (handler) => {
    const stops = await Promise.all([
      listen<string>("open-ticket", (event) => handler({ type: "ticket", key: event.payload })),
      listen("open-activity", () => handler({ type: "activity" })),
    ]);
    return () => stops.forEach((stop) => stop());
  },

  listAssigned: (openOnly, start) => invoke("list_assigned_tickets", { openOnly, start }),
  listCreated: (start) => invoke("list_created_tickets", { start }),
  runJql: (jql, start) => invoke("run_jql", { jql, start }),
  getIssueDetail: (key) => invoke("get_issue_detail", { key }),

  listBookmarks: () => invoke("list_bookmarks"),
  createFolder: (name, parentId) => invoke("create_folder", { name, parentId }),
  renameFolder: (id, name) => invoke("rename_folder", { id, name }),
  moveFolder: (id, parentId) => invoke("move_folder", { id, parentId }),
  deleteFolder: (id) => invoke("delete_folder", { id }),
  saveBookmark: (input) => invoke("save_bookmark", { input }),
  moveBookmark: (id, folderId) => invoke("move_bookmark", { id, folderId }),
  deleteBookmark: (id) => invoke("delete_bookmark", { id }),
  openBookmark: (id) => invoke("open_bookmark", { id }),
  openExternalUrl: (url) => invoke("open_external_url", { url }),

  getStatus: () => invoke("get_status"),
  listActivity: (cursor) => invoke("list_activity", { cursor }),
  markActivityRead: (ids) => invoke("mark_activity_read", { ids }),
  refreshNow: () => invoke("refresh_now"),

  getRunAtLogin: () => invoke("get_run_at_login"),
  setRunAtLogin: (enabled) => invoke("set_run_at_login", { enabled }),
  sendTestNotification: () => invoke("send_test_notification"),
  openNotificationSettings: () => invoke("open_notification_settings"),

  openCli: () => invoke("open_cli"),
  openNotes: () => invoke("open_notes"),
};

/** Tauri rejects with a plain string; normalise anything thrown to a message. */
export function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return "Something went wrong";
}
