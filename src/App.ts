import { type Api, errorMessage } from "./api";
import {
  openBookmarkDialog,
  openConfirmDialog,
  openMoveDialog,
  openNameDialog,
} from "./bookmarkDialogs";
import { renderDetailPanel } from "./components/DetailPanel";
import { renderSidebar } from "./components/Sidebar";
import { renderErrorBanner, renderSetupPrompt, renderSyncNotes } from "./components/StatusBanner";
import type { Actions, Ctx, State, View } from "./context";
import { clear, findByFocusKey, focusKey, h } from "./dom";
import { folderName } from "./folders";
import { formatRelative } from "./format";
import { applyWidth, loadWidth } from "./panelWidth";
import type { Bookmark, BookmarkInput, Page, Ticket } from "./types";
import { renderActivity } from "./views/ActivityView";
import { renderFolderView, renderRecentBookmarks } from "./views/BookmarksView";
import { createSettingsView } from "./views/SettingsView";
import { renderTickets, visibleTickets } from "./views/TicketsView";

/** How often the window looks whether a sync brought something. */
const STATUS_MS = 30_000;
const TICKET_VIEWS = new Set<View["kind"]>(["assigned", "created", "jql"]);

function initialState(): State {
  return {
    view: { kind: "assigned" },
    connected: null,
    username: null,
    openOnly: true,
    tickets: [],
    ticketsTotal: null,
    nextStart: null,
    ticketsPhase: "idle",
    ticketsError: null,
    loadingMore: false,
    search: "",
    statusFilter: "",
    sort: "updated",
    detail: null,
    tree: { folders: [], bookmarks: [] },
    collapsed: new Set(),
    activity: [],
    activityCursor: null,
    activityPhase: "idle",
    activityError: null,
    appStatus: null,
    webUrls: { jira: null, confluence: null },
    openTarget: "app",
    refreshing: false,
    syncError: null,
  };
}

function viewTitle(state: State): string {
  const view = state.view;
  switch (view.kind) {
    case "assigned":
      return "Assigned to me";
    case "created":
      return "Created by me";
    case "activity":
      return "Activity";
    case "settings":
      return "Settings";
    case "folder":
      return folderName(state.tree, view.id);
    case "jql":
      return view.title;
  }
}

export function createApp(root: HTMLElement, api: Api): { ready: Promise<void> } {
  const state = initialState();
  const container = h("div", { class: "app" });
  const dialogHost = h("div", { class: "dialog-host" });
  clear(root);
  root.append(container, dialogHost);
  applyWidth(loadWidth());

  let ticketSeq = 0;
  let detailSeq = 0;
  let activitySeq = 0;
  /** What each part of the window showed when it was drawn last. */
  const shown: Record<string, string | undefined> = {};

  const ctx = {} as Ctx;
  // Kept alive across renders so unsaved edits survive background refreshes.
  const settingsView = createSettingsView({
    api,
    onChanged: () => void refreshConnection(),
    onOpenTargetChanged: (target) => {
      state.openTarget = target;
      render();
    },
  });

  /** Re-reads what Settings may have changed: who is connected and the link URLs. */
  async function refreshConnection(): Promise<void> {
    try {
      const [settings, urls, openTarget] = await Promise.all([
        api.getSettings(),
        api.getWebUrls(),
        api.getOpenTarget(),
      ]);
      const jira = settings.connections.find((connection) => connection.kind === "jira");
      state.connected = Boolean(jira?.configured);
      state.username = jira?.username ?? null;
      state.webUrls = urls;
      state.openTarget = openTarget;
    } catch {
      // Keep the previous values; Settings itself reports its own errors.
    }
    await reloadStatus();
    render();
  }

  // ---------- rendering ----------

  function renderHeader(): HTMLElement {
    const view = state.view;
    const showCount = TICKET_VIEWS.has(view.kind) && state.connected !== false;
    const loaded = state.tickets.length;
    const visible = visibleTickets(state).length;
    const filtered = state.search.trim() !== "" || state.statusFilter !== "";
    const count = state.ticketsTotal ?? loaded;
    const countText = filtered
      ? `${visible} of ${loaded} loaded tickets`
      : `${count} ticket${count === 1 ? "" : "s"}`;
    const lastSync = state.appStatus?.last_sync;
    return h(
      "header",
      { class: "page-header" },
      h(
        "div",
        { class: "page-title" },
        view.kind === "jql"
          ? h("button", {
              type: "button",
              class: "link-button",
              testid: "back-to-assigned",
              text: "← Assigned to me",
              on: { click: () => actions.navigate({ kind: "assigned" }) },
            })
          : null,
        h("h1", { testid: "view-title", text: viewTitle(state) }),
        showCount && state.ticketsPhase !== "idle"
          ? h("p", { class: "muted", testid: "result-count", text: countText })
          : null,
      ),
      h(
        "div",
        { class: "page-tools" },
        view.kind === "jql"
          ? h("button", {
              type: "button",
              class: "button",
              testid: "save-query",
              text: "Save query",
              on: {
                click: () =>
                  actions.addBookmark({ kind: "jira_jql", target: view.jql, title: view.title }),
              },
            })
          : null,
        h("button", {
          type: "button",
          class: "button",
          testid: "refresh",
          disabled: state.refreshing,
          text: state.refreshing ? "Refreshing…" : "↻ Refresh",
          on: { click: () => actions.refresh() },
        }),
        h("span", {
          class: "muted small",
          testid: "last-sync",
          text: lastSync ? `Last synced ${formatRelative(lastSync.finished_at)}` : "Not synced yet",
        }),
      ),
    );
  }

  function renderContent(): Array<HTMLElement | null> {
    const view = state.view;
    switch (view.kind) {
      case "activity":
        return [state.activityError ? renderErrorBanner(ctx, state.activityError) : null, renderActivity(ctx)];
      case "folder":
        return [renderFolderView(ctx, view.id)];
      case "settings":
        return [settingsView.element];
      default: {
        if (state.connected === false) return [renderSetupPrompt(ctx)];
        return [
          state.ticketsError ? renderErrorBanner(ctx, state.ticketsError) : null,
          renderTickets(ctx),
          view.kind === "assigned" ? renderRecentBookmarks(ctx) : null,
        ];
      }
    }
  }

  function render(): void {
    const active = document.activeElement;
    const key = focusKey(active);
    const selection =
      active instanceof HTMLInputElement
        ? { start: active.selectionStart, end: active.selectionEnd }
        : null;

    const main = h(
      "main",
      { class: "main" },
      renderHeader(),
      state.syncError ? renderErrorBanner(ctx, state.syncError) : null,
      renderSyncNotes(ctx),
      ...renderContent(),
    );
    // What still shows the same stays where it was scrolled to.
    const shows = { ".sidebar": "", ".main": JSON.stringify(state.view), ".detail-panel": state.detail?.key };
    const parts = Object.entries(shows).map(([part, now]) => ({ part, now, top: container.querySelector(part)?.scrollTop ?? 0 }));
    container.replaceChildren(renderSidebar(ctx), main, renderDetailPanel(ctx) ?? "");
    for (const { part, now, top } of parts) {
      const element = container.querySelector(part);
      if (element && top && now === shown[part]) element.scrollTop = top;
      shown[part] = now;
    }

    const restored = findByFocusKey(container, key);
    if (restored && restored !== document.activeElement) {
      restored.focus();
      if (selection && restored instanceof HTMLInputElement && selection.start !== null) {
        restored.setSelectionRange(selection.start, selection.end ?? selection.start);
      }
    }
  }

  // ---------- data loading ----------

  function fetchTickets(start: number): Promise<Page<Ticket>> {
    const view = state.view;
    if (view.kind === "created") return api.listCreated(start);
    if (view.kind === "jql") return api.runJql(view.jql, start);
    return api.listAssigned(state.openOnly, start);
  }

  async function loadTickets(append = false): Promise<void> {
    if (!TICKET_VIEWS.has(state.view.kind) || state.connected === false) return;
    const seq = (ticketSeq += 1);
    state.ticketsPhase = "loading";
    state.ticketsError = null;
    state.loadingMore = append;
    render();
    try {
      const page = await fetchTickets(append ? (state.nextStart ?? 0) : 0);
      if (seq !== ticketSeq) return;
      state.tickets = append ? [...state.tickets, ...page.items] : page.items;
      state.ticketsTotal = page.total;
      state.nextStart = page.next_start;
      state.ticketsPhase = "ready";
    } catch (error) {
      if (seq !== ticketSeq) return;
      state.ticketsError = errorMessage(error);
      // Keep what is already on screen; only a first load becomes an error state.
      state.ticketsPhase = state.tickets.length ? "ready" : "error";
    }
    state.loadingMore = false;
    render();
  }

  async function reloadStatus(): Promise<void> {
    try {
      state.appStatus = await api.getStatus();
    } catch {
      // Status is informational; keep the previous value.
    }
  }

  async function loadActivity(append = false): Promise<void> {
    const seq = (activitySeq += 1);
    state.activityPhase = "loading";
    state.activityError = null;
    render();
    try {
      const page = await api.listActivity(append ? state.activityCursor : null);
      if (seq !== activitySeq) return;
      state.activity = append ? [...state.activity, ...page.items] : page.items;
      state.activityCursor = page.next_cursor;
      const unread = page.items.filter((entry) => !entry.is_read).map((entry) => entry.id);
      if (unread.length) {
        await api.markActivityRead(unread);
        await reloadStatus();
      }
      state.activityPhase = "ready";
    } catch (error) {
      if (seq !== activitySeq) return;
      state.activityError = errorMessage(error);
      state.activityPhase = state.activity.length ? "ready" : "error";
    }
    render();
  }

  /** Shows what syncs brought meanwhile. Draws nothing when that is nothing. */
  async function followSyncs(): Promise<void> {
    const before = JSON.stringify(state.appStatus);
    await reloadStatus();
    if (JSON.stringify(state.appStatus) !== before) render();
    // A load already running picks them up; a second one would drop their "new" mark.
    if (state.view.kind !== "activity" || state.activityPhase === "loading") return;
    if (state.appStatus?.unread) await loadActivity();
  }

  async function reloadTree(): Promise<void> {
    state.tree = await api.listBookmarks();
    render();
  }

  // ---------- actions ----------

  const bookmarkInput = (
    prefill: Partial<Pick<BookmarkInput, "kind" | "title" | "target">> = {},
    folderId: number | null = null,
  ): BookmarkInput => ({
    id: null,
    folder_id: folderId,
    kind: prefill.kind ?? "jira_jql",
    title: prefill.title ?? "",
    target: prefill.target ?? "",
  });

  const saveBookmark = async (input: BookmarkInput): Promise<void> => {
    await api.saveBookmark(input);
    await reloadTree();
  };

  const actions: Actions = {
    navigate(view) {
      const sameTicketList =
        view.kind === state.view.kind &&
        (view.kind !== "jql" || (state.view.kind === "jql" && state.view.jql === view.jql));
      state.view = view;
      state.search = "";
      state.statusFilter = "";
      state.syncError = null;
      if (!sameTicketList) {
        state.tickets = [];
        state.ticketsTotal = null;
        state.nextStart = null;
        state.ticketsPhase = "idle";
        state.ticketsError = null;
      }
      render();
      if (TICKET_VIEWS.has(view.kind)) void loadTickets();
      else if (view.kind === "activity") void loadActivity();
      else if (view.kind === "settings") void settingsView.load();
    },
    setOpenOnly(openOnly) {
      if (state.openOnly === openOnly) return;
      state.openOnly = openOnly;
      state.tickets = [];
      state.nextStart = null;
      void loadTickets();
    },
    setSearch(value) {
      state.search = value;
      render();
    },
    setStatusFilter(value) {
      state.statusFilter = value;
      render();
    },
    setSort(value) {
      state.sort = value;
      render();
    },
    loadMore() {
      if (state.nextStart !== null && !state.loadingMore) void loadTickets(true);
    },
    retry() {
      state.syncError = null;
      if (state.view.kind === "activity") void loadActivity();
      else void loadTickets();
    },
    async refresh() {
      if (state.refreshing) return;
      state.refreshing = true;
      state.syncError = null;
      render();
      try {
        await api.refreshNow();
      } catch (error) {
        state.syncError = errorMessage(error);
      }
      await reloadStatus();
      state.refreshing = false;
      if (state.view.kind === "activity") await loadActivity();
      else await loadTickets();
      render();
    },
    async selectTicket(key) {
      if (key === null || state.detail?.key === key) {
        // An answer that is still on its way must not open it again.
        detailSeq += 1;
        state.detail = null;
        render();
        return;
      }
      const seq = (detailSeq += 1);
      state.detail = { key, phase: "loading", data: null, error: null };
      render();
      try {
        const data = await api.getIssueDetail(key);
        if (seq !== detailSeq) return;
        state.detail = { key, phase: "ready", data, error: null };
      } catch (error) {
        if (seq !== detailSeq) return;
        state.detail = { key, phase: "error", data: null, error: errorMessage(error) };
      }
      render();
    },
    async openInJira(key) {
      const base = state.webUrls.jira;
      if (!base) return;
      try {
        await api.openExternalUrl(`${base.replace(/\/+$/, "")}/browse/${key}`);
      } catch (error) {
        state.syncError = errorMessage(error);
        render();
      }
    },

    async openLink(url) {
      try {
        await api.openExternalUrl(url);
      } catch (error) {
        state.syncError = errorMessage(error);
        render();
      }
    },

    async openCli() {
      try {
        await api.openCli();
      } catch (error) {
        state.syncError = errorMessage(error);
        render();
      }
    },

    async openNotes() {
      try {
        await api.openNotes();
      } catch (error) {
        state.syncError = errorMessage(error);
        render();
      }
    },

    openActivity(entry) {
      const isTicket = entry.event.kind !== "confluence_mention";
      if (state.openTarget === "browser") {
        void actions.openActivityInBrowser(entry);
      } else if (isTicket && state.detail?.key !== entry.event.source_id) {
        void actions.selectTicket(entry.event.source_id);
      }
    },

    async openActivityInBrowser(entry) {
      const { kind, source_id, url } = entry.event;
      if (url) await actions.openLink(url);
      else if (kind !== "confluence_mention") await actions.openInJira(source_id);
      else {
        state.syncError = "Set the Confluence link URL in Settings to open wiki pages in the browser.";
        render();
      }
    },

    addBookmark(prefill) {
      const folderId = state.view.kind === "folder" ? state.view.id : null;
      openBookmarkDialog(dialogHost, state.tree, bookmarkInput(prefill, folderId), saveBookmark);
    },
    editBookmark(bookmark) {
      openBookmarkDialog(
        dialogHost,
        state.tree,
        {
          id: bookmark.id,
          folder_id: bookmark.folder_id,
          kind: bookmark.kind,
          title: bookmark.title,
          target: bookmark.target,
        },
        saveBookmark,
      );
    },
    moveBookmark(bookmark) {
      openMoveDialog(dialogHost, {
        title: `Move “${bookmark.title}”`,
        tree: state.tree,
        current: bookmark.folder_id,
        submit: async (parentId) => {
          await api.moveBookmark(bookmark.id, parentId);
          await reloadTree();
        },
      });
    },
    deleteBookmark(bookmark) {
      openConfirmDialog(dialogHost, {
        title: "Delete bookmark",
        message: `Delete “${bookmark.title}”? This cannot be undone.`,
        confirmLabel: "Delete",
        confirm: async () => {
          await api.deleteBookmark(bookmark.id);
          await reloadTree();
        },
      });
    },
    async openBookmark(bookmark: Bookmark) {
      try {
        const action = await api.openBookmark(bookmark.id);
        if (action.type === "open_url") await api.openExternalUrl(action.value);
        else if (action.type === "run_jql") {
          actions.navigate({ kind: "jql", title: bookmark.title, jql: action.value });
        } else void actions.selectTicket(action.value.key);
      } catch (error) {
        state.syncError = errorMessage(error);
        render();
      }
    },
    newFolder(parentId) {
      openNameDialog(dialogHost, {
        title: "New folder",
        name: "",
        submitLabel: "Create",
        submit: async (name) => {
          await api.createFolder(name, parentId);
          await reloadTree();
        },
      });
    },
    renameFolder(folder) {
      openNameDialog(dialogHost, {
        title: "Rename folder",
        name: folder.name,
        submitLabel: "Rename",
        submit: async (name) => {
          await api.renameFolder(folder.id, name);
          await reloadTree();
        },
      });
    },
    moveFolder(folder) {
      openMoveDialog(dialogHost, {
        title: `Move “${folder.name}”`,
        tree: state.tree,
        current: folder.parent_id,
        excludeFolder: folder.id,
        submit: async (parentId) => {
          await api.moveFolder(folder.id, parentId);
          await reloadTree();
        },
      });
    },
    deleteFolder(folder) {
      openConfirmDialog(dialogHost, {
        title: "Delete folder",
        message: `Delete “${folder.name}”? Its bookmarks and subfolders are moved up to the parent folder; nothing inside is deleted.`,
        confirmLabel: "Delete folder",
        confirm: async () => {
          await api.deleteFolder(folder.id);
          if (state.view.kind === "folder" && state.view.id === folder.id) {
            actions.navigate({ kind: "assigned" });
          }
          await reloadTree();
        },
      });
    },
    toggleFolder(id) {
      if (state.collapsed.has(id)) state.collapsed.delete(id);
      else state.collapsed.add(id);
      render();
    },
    loadMoreActivity() {
      if (state.activityCursor !== null) void loadActivity(true);
    },
  };

  ctx.state = state;
  ctx.actions = actions;

  // ---------- startup ----------

  async function boot(): Promise<void> {
    render();
    const [settings, status, tree, urls, openTarget] = await Promise.all([
      api.getSettings().catch(() => null),
      api.getStatus().catch(() => null),
      api.listBookmarks().catch(() => state.tree),
      api.getWebUrls().catch(() => state.webUrls),
      api.getOpenTarget().catch(() => state.openTarget),
    ]);
    const jira = settings?.connections.find((connection) => connection.kind === "jira");
    state.connected = settings ? Boolean(jira?.configured) : true;
    state.username = jira?.username ?? null;
    state.appStatus = status;
    state.tree = tree;
    state.webUrls = urls;
    state.openTarget = openTarget;
    render();
    await loadTickets();
  }

  // A click on a system notification asks the app to show a ticket or Activity.
  void api
    .onOpenRequest((request) => {
      if (request.type === "ticket") {
        if (state.detail?.key !== request.key) void actions.selectTicket(request.key);
        void followSyncs();
      }
      else if (state.view.kind === "activity") void followSyncs();
      else actions.navigate({ kind: "activity" });
    })
    .catch(() => {});

  // macOS may only bring the window forward on a notification click, without an open request.
  window.addEventListener("focus", () => void followSyncs());
  window.setInterval(() => {
    if (!document.hidden) void followSyncs();
  }, STATUS_MS);

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.detail && !dialogHost.hasChildNodes()) void actions.selectTicket(null);
  });

  return { ready: boot() };
}
