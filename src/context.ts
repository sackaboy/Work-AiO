import type {
  ActivityEntry,
  AppStatus,
  Bookmark,
  BookmarkTree,
  Folder,
  IssueDetail,
  OpenTarget,
  Ticket,
  WebUrls,
} from "./types";

export type View =
  | { kind: "assigned" }
  | { kind: "created" }
  | { kind: "activity" }
  | { kind: "settings" }
  | { kind: "folder"; id: number | null }
  | { kind: "jql"; title: string; jql: string };

export type Sort = "updated" | "key" | "status";
export type Phase = "idle" | "loading" | "ready" | "error";

export interface DetailState {
  key: string;
  phase: Phase;
  data: IssueDetail | null;
  error: string | null;
}

export interface State {
  view: View;
  /** null until settings have been read. */
  connected: boolean | null;
  username: string | null;
  openOnly: boolean;

  tickets: Ticket[];
  ticketsTotal: number | null;
  nextStart: number | null;
  ticketsPhase: Phase;
  ticketsError: string | null;
  loadingMore: boolean;
  search: string;
  statusFilter: string;
  sort: Sort;
  detail: DetailState | null;

  tree: BookmarkTree;
  collapsed: Set<number>;

  activity: ActivityEntry[];
  activityCursor: number | null;
  activityPhase: Phase;
  activityError: string | null;

  appStatus: AppStatus | null;
  webUrls: WebUrls;
  openTarget: OpenTarget;
  refreshing: boolean;
  syncError: string | null;
}

export interface Actions {
  navigate(view: View): void;
  setOpenOnly(openOnly: boolean): void;
  setSearch(value: string): void;
  setStatusFilter(value: string): void;
  setSort(value: Sort): void;
  loadMore(): void;
  retry(): void;
  refresh(): void;
  selectTicket(key: string | null): void;
  openInJira(key: string): void;
  openLink(url: string): void;
  openCli(): void;
  openNotes(): void;
  /** Opens an Activity entry where the user chose: in the app or in the browser. */
  openActivity(entry: ActivityEntry): void;
  openActivityInBrowser(entry: ActivityEntry): void;

  addBookmark(prefill?: Partial<{ kind: Bookmark["kind"]; title: string; target: string }>): void;
  editBookmark(bookmark: Bookmark): void;
  moveBookmark(bookmark: Bookmark): void;
  deleteBookmark(bookmark: Bookmark): void;
  openBookmark(bookmark: Bookmark): void;
  newFolder(parentId: number | null): void;
  renameFolder(folder: Folder): void;
  moveFolder(folder: Folder): void;
  deleteFolder(folder: Folder): void;
  toggleFolder(id: number): void;
  loadMoreActivity(): void;
}

export interface Ctx {
  state: State;
  actions: Actions;
}
