// Wire types mirroring the Rust serde output of the Tauri commands.

export type SyncHealth = "available" | "degraded" | "failed";
export type EventKind =
  | "new_assignment"
  | "delegated_ticket_progress"
  | "new_comment"
  | "confluence_mention";
export type ConnectionKind = "jira" | "confluence";
/** Where tickets and wiki pages open from notifications and Activity. */
export type OpenTarget = "app" | "browser";
export type BookmarkKind = "jira_issue" | "jira_jql" | "confluence_page" | "web_page";

export interface Ticket {
  key: string;
  summary: string;
  status: string;
  priority: string | null;
  assignee: string | null;
  reporter: string | null;
  updated_utc: string | null;
}

export interface Page<T> {
  items: T[];
  total: number | null;
  next_start: number | null;
}

export interface CommentDetail {
  author: string;
  body: string;
  created_utc: string;
}

export interface IssueDetail {
  ticket: Ticket;
  description: string | null;
  comments: CommentDetail[];
}

export interface Folder {
  id: number;
  name: string;
  parent_id: number | null;
}

export interface Bookmark {
  id: number;
  folder_id: number | null;
  kind: BookmarkKind;
  title: string;
  target: string;
}

export interface BookmarkTree {
  folders: Folder[];
  bookmarks: Bookmark[];
}

export interface BookmarkInput {
  id: number | null;
  folder_id: number | null;
  kind: BookmarkKind;
  title: string;
  target: string;
}

export type BookmarkAction =
  | { type: "open_url"; value: string }
  | { type: "run_jql"; value: string }
  | { type: "show_issue"; value: { key: string; web_url: string | null } };

export interface DomainEvent {
  kind: EventKind;
  source_id: string;
  title: string;
  url: string;
  actor: string | null;
  occurred_at: string;
}

export interface ActivityEntry {
  id: number;
  event: DomainEvent;
  is_read: boolean;
  created_at: string;
}

export interface ActivityPage {
  items: ActivityEntry[];
  next_cursor: number | null;
}

export interface SourceStatus {
  source: string;
  health: SyncHealth;
  message: string | null;
}

export interface SyncSummary {
  skipped: boolean;
  new_events: number;
  notifications_sent: number;
  notification_failures: number;
  health: SyncHealth;
  sources: SourceStatus[];
  finished_at: string;
}

export interface AppStatus {
  last_sync: SyncSummary | null;
  unread: number;
}

export interface NotificationSettings {
  assignment_since_utc: string;
  poll_interval_seconds: number;
  enabled_types: EventKind[];
}

export interface SettingsInput {
  assignment_since: string;
  poll_interval_seconds: number;
  enabled_types: EventKind[];
}

export interface ConnectionProfile {
  kind: ConnectionKind;
  endpoint: string;
  username: string;
}

export interface ConnectionView extends ConnectionProfile {
  configured: boolean;
}

export interface SettingsView {
  notifications: NotificationSettings;
  assignment_status: "active" | "scheduled";
  connections: ConnectionView[];
}

export interface WebUrls {
  jira: string | null;
  confluence: string | null;
}
