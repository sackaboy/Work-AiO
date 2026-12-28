import { errorMessage } from "../../api";
import { field, openDialog } from "../../dialog";
import { openConfirmDialog, openMoveDialog, openNameDialog } from "../../bookmarkDialogs";
import { findByFocusKey, focusKey, h } from "../../dom";
import type { Folder } from "../../types";
import { formatDateTime, formatRelative } from "../../format";
import { type MenuItem, openMenu } from "../menu";
import type { SidePanel } from "../panel";
import { plain } from "../spaces";
import type { CodeSource, CurlApi, ImportFolder, SavedCurl, SavedRequest, SentRequest } from "./api";
import { type Format, FORMATS, writeCollection } from "./export";
import { countRequests, readCollection } from "./import";
import { codeName, withPaths } from "./pane";

export interface CurlPanelEvents {
  open(saved: SavedRequest): void;
  /** A request that is not kept yet. */
  create(): void;
  openSamples(): void;
  renamed(id: number, name: string): void;
  openCode(source: CodeSource): void;
  /** One of the history. */
  openSent(sent: SentRequest): void;
}

const MAX_IMPORT_BYTES = 20_000_000;

const VIEWS = { saved: "Saved", history: "History" };
type View = keyof typeof VIEWS;

/** The requests that the user keeps, in folders, and those that were sent. They are the same in all projects. */
export function createCurlPanel(api: CurlApi, host: HTMLElement, events: CurlPanelEvents): SidePanel {
  let view: View = "saved";
  let saved: SavedCurl | null = null;
  let sent: SentRequest[] | null = null;
  let error: string | null = null;
  let open = false;
  const closed = new Set<number>();
  /** The same during a search, which begins with all folders open. */
  const closedFound = new Set<number>();

  const file = h("input", {
    type: "file",
    accept: ".json,.yaml,.yml",
    hidden: true,
    testid: "curl-import-file",
    "aria-label": "File to import",
    on: { change: () => void importFile() },
  });
  const add = h("button", {
    type: "button",
    class: "icon-button files-follow",
    testid: "curl-add",
    title: "New, sample variables, import or export",
    "aria-label": "New, sample variables, import or export",
    text: "＋",
    on: {
      click: () =>
        openMenu(host, add, [
          { label: "New request", testid: "curl-new-request", run: events.create },
          { label: "New folder…", testid: "curl-new-folder", run: () => newFolder(null) },
          { label: "Sample variables", testid: "curl-open-samples", run: events.openSamples },
          { label: "Import…", testid: "curl-import", run: () => file.click() },
          { label: "Export all…", testid: "curl-export", run: () => exportFile("CarsonCurl", (all) => folderOf(all, null, "CarsonCurl")) },
        ]),
    },
  });
  const tabs = Object.entries(VIEWS).map(([key, text]) =>
    h("button", {
      type: "button",
      class: "curl-tab",
      role: "tab",
      testid: `curl-view-${key}`,
      text,
      on: { click: () => showView(key as View) },
    }),
  );
  const search = h("input", {
    type: "search",
    class: "space-search",
    testid: "curl-search",
    autocomplete: "off",
    spellcheck: "false",
    on: {
      input: () => {
        closedFound.clear();
        render();
      },
    },
  });
  const list = h("div", { class: "side-list", role: "tree", "aria-label": "Requests" });
  const element = h(
    "section",
    { class: "side-view", "aria-label": "Curl", testid: "curl-panel", hidden: true },
    h("div", { class: "changes-heading" }, h("span", { text: "CarsonCurl" }), add),
    file,
    h("div", { class: "curl-tabs curl-views", role: "tablist" }, ...tabs),
    h("div", { class: "search-row curl-search" }, search),
    list,
  );

  function showView(next: View): void {
    if (next === view) return;
    view = next;
    error = null;
    render();
    void load();
  }

  /** So that what was added is on screen. */
  function showAll(): void {
    view = "saved";
    search.value = "";
  }

  async function load(): Promise<void> {
    if (!open) return;
    try {
      if (view === "history") sent = await api.listCurlHistory();
      else saved = await api.listCurl();
      error = null;
    } catch (thrown) {
      error = errorMessage(thrown);
    }
    render();
  }

  const row = (
    id: string,
    depth: number,
    title: string,
    more: { testid: string; expanded?: boolean; click(): void; menu: MenuItem[] },
    ...children: HTMLElement[]
  ): HTMLElement =>
    h(
      "button",
      {
        type: "button",
        class: "change file-row",
        role: "treeitem",
        testid: more.testid,
        data: { id },
        "aria-expanded": more.expanded === undefined ? null : String(more.expanded),
        style: `padding-left: ${8 + depth * 14}px`,
        title,
        on: {
          click: more.click,
          contextmenu: (event) => {
            event.preventDefault();
            openMenu(host, event.currentTarget as HTMLElement, more.menu, { x: event.clientX, y: event.clientY });
          },
        },
      },
      ...children,
    );

  const closedNow = (): Set<number> => (plain(search.value) ? closedFound : closed);

  function folderRow(folder: Folder, depth: number): HTMLElement {
    const expanded = !closedNow().has(folder.id);
    return row(
      `folder:${folder.id}`,
      depth,
      folder.name,
      {
        testid: "curl-folder-row",
        expanded,
        click() {
          if (!closedNow().delete(folder.id)) closedNow().add(folder.id);
          render();
        },
        menu: [
          { label: "New folder…", testid: "curl-inner-folder", run: () => newFolder(folder.id) },
          { label: "Rename…", testid: "curl-rename", run: () => renameFolder(folder) },
          { label: "Move…", testid: "curl-move", run: () => moveFolder(folder) },
          { label: "Export…", testid: "curl-export", run: () => exportFile(folder.name, (all) => folderOf(all, folder.id, folder.name)) },
          { label: "Delete…", testid: "curl-delete", run: () => deleteFolder(folder) },
        ],
      },
      h("span", { class: "file-arrow", text: expanded ? "▾" : "▸" }),
      h("span", { class: "file-icon folder", "aria-hidden": "true" }),
      h("span", { class: "file-name", text: folder.name }),
    );
  }

  function requestRow(item: SavedRequest, depth: number): HTMLElement {
    const { method, url, source } = item.request;
    return row(
      `request:${item.id}`,
      depth,
      `${method} ${url}${source ? `\nFrom ${codeName(source)}` : ""}`,
      {
        testid: "curl-request-row",
        click: () => events.open(item),
        menu: [
          ...(source ? [{ label: "Go to code", testid: "curl-code", run: () => events.openCode(source) }] : []),
          { label: "Rename…", testid: "curl-rename", run: () => renameRequest(item) },
          { label: "Move…", testid: "curl-move", run: () => moveRequest(item) },
          {
            label: "Export…",
            testid: "curl-export",
            run: () =>
              exportFile(item.name, ({ requests }) => ({
                name: item.name,
                folders: [],
                requests: requests.filter(({ id }) => id === item.id),
              })),
          },
          { label: "Delete…", testid: "curl-delete", run: () => deleteRequest(item) },
        ],
      },
      h("span", { class: "file-arrow" }),
      h("span", { class: `curl-method ${method.toLowerCase()}`, text: method }),
      h("span", { class: "file-name", text: item.name }),
      ...(source ? [h("span", { class: "curl-from-code", testid: "curl-from-code", text: "ƒ" })] : []),
    );
  }

  function sentRow(item: SentRequest): HTMLElement {
    const { method, url, status } = item;
    return row(
      `sent:${item.id}`,
      0,
      `${method} ${url}\n${item.name}\n${formatDateTime(item.sent_at)}`,
      {
        testid: "curl-history-row",
        click: () => events.openSent(item),
        menu: [
          { label: "Delete", testid: "curl-history-delete", run: () => void deleteSent(item.id) },
          { label: "Clear history…", testid: "curl-history-clear", run: clearHistory },
        ],
      },
      h("span", { class: `curl-method ${method.toLowerCase()}`, text: method }),
      h(
        "span",
        { class: "curl-sent" },
        h("span", { class: "curl-sent-url", text: url }),
        h(
          "span",
          { class: "curl-sent-more" },
          formatRelative(item.sent_at),
          h("span", {
            class: `curl-status ${status !== null && status < 400 ? "good" : "error"}`,
            text: status === null ? "No answer" : String(status),
          }),
        ),
      ),
    );
  }

  /** What is in a folder and has `wanted` in its name, its address or the name of a folder. */
  function rowsOf(all: SavedCurl, parent: number | null, depth: number, wanted: string): HTMLElement[] {
    const has = (text: string): boolean => plain(text).includes(wanted);
    return [
      ...all.folders
        .filter((folder) => folder.parent_id === parent)
        .flatMap((folder) => {
          const isFound = has(folder.name);
          const isClosed = closedNow().has(folder.id);
          const inner = isFound && isClosed ? [] : rowsOf(all, folder.id, depth + 1, isFound ? "" : wanted);
          if (!isFound && !inner.length) return [];
          return [folderRow(folder, depth), ...(isClosed ? [] : inner)];
        }),
      ...all.requests
        .filter((item) => item.folder_id === parent && (has(item.name) || has(item.request.url)))
        .map((item) => requestRow(item, depth)),
    ];
  }

  function render(): void {
    for (const tab of tabs) {
      const active = tab.dataset.testid === `curl-view-${view}`;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
    }
    search.placeholder = view === "history" ? "Search by address" : "Search by name, address or folder";
    search.setAttribute("aria-label", search.placeholder);
    const focused = focusKey(document.activeElement);
    const wanted = plain(search.value);
    const rows =
      view === "history"
        ? (sent ?? []).filter((item) => plain(item.url).includes(wanted)).map(sentRow)
        : saved
          ? rowsOf(saved, null, 0, wanted)
          : [];
    const note =
      error ??
      (!(view === "history" ? sent : saved)
        ? "Reading requests…"
        : rows.length
          ? null
          : wanted
            ? `No request matches “${search.value.trim()}”.`
            : view === "history"
              ? "Nothing was sent yet. Requests are listed here when you press Send."
              : "Nothing is saved yet. Press ▶ next to an HTTP annotation in the code, or ＋ here, and then Save. ＋ also imports files of Hoppscotch, Postman and OpenAPI.");
    list.replaceChildren(note ? h("p", { class: "changes-note", testid: "curl-note", text: note }) : "", ...rows);
    if (document.activeElement === document.body) findByFocusKey(list, focused)?.focus();
  }

  async function importFile(): Promise<void> {
    const chosen = file.files?.[0];
    if (!chosen) return;
    let title = "Imported";
    let lines: string[];
    try {
      if (chosen.size > MAX_IMPORT_BYTES) throw new Error("This file is larger than 20 MB.");
      const { folders, notes } = await readCollection(await chosen.text());
      await api.importCurl(folders);
      showAll();
      const count = folders.reduce((sum, folder) => sum + countRequests(folder), 0);
      const names = folders.map((folder) => `“${folder.name}”`).join(", ");
      lines = [`Added ${count} ${count === 1 ? "request" : "requests"} in ${names}.`, ...notes];
    } catch (thrown) {
      title = "Nothing was imported";
      lines = [errorMessage(thrown)];
    }
    // So that the same file can be chosen again.
    file.value = "";
    await load();
    tell(title, "curl-import-result", lines);
  }

  function tell(title: string, testid: string, lines: string[]): void {
    openDialog(host, {
      title,
      body: h("div", { class: "dialog-body", testid }, ...lines.map((text) => h("p", { text }))),
      submitLabel: "OK",
      noCancel: true,
      onSubmit: async () => null,
    });
  }

  /** A folder with all that is in it; null for the top of the list. */
  function folderOf(all: SavedCurl, id: number | null, name: string): ImportFolder {
    return {
      name,
      folders: all.folders.filter((folder) => folder.parent_id === id).map((folder) => folderOf(all, folder.id, folder.name)),
      requests: all.requests.filter((item) => item.folder_id === id),
    };
  }

  function exportFile(name: string, choose: (all: SavedCurl) => ImportFolder): void {
    const format = h(
      "select",
      { testid: "curl-export-format" },
      ...Object.entries(FORMATS).map(([value, text]) => h("option", { value, text })),
    );
    const signIn = h("input", { type: "checkbox", testid: "curl-export-sign-in" });
    openDialog(host, {
      title: `Export “${name}”`,
      body: h(
        "div",
        { class: "dialog-body db-form" },
        field("Format", format),
        h("label", { class: "check" }, signIn, "Include sign-in values"),
        h("p", {
          class: "db-hint",
          text: "Without them, headers and parameters such as Authorization, cookies, tokens and keys are left empty. Bodies and addresses are written as they are saved.",
        }),
      ),
      submitLabel: "Export…",
      onSubmit: async () => {
        const folder = choose(await api.listCurl());
        const { text, extension, notes } = await writeCollection(folder, format.value as Format, signIn.checked);
        const saved = await api.saveCurlExport(`${name.replace(/[/:\\]/g, "-")}.${extension}`, text);
        // Once this dialog is gone.
        if (saved !== null) window.setTimeout(() => tell("Exported", "curl-export-result", [`Saved in “${saved}”.`, ...notes]));
        return null;
      },
    });
  }

  function newFolder(parent: number | null): void {
    openNameDialog(host, {
      title: "New folder",
      name: "",
      submitLabel: "Create",
      submit: async (name) => {
        await api.saveCurlFolder({ id: null, parent_id: parent, name });
        if (parent !== null) closed.delete(parent);
        showAll();
        await load();
      },
    });
  }

  function renameFolder(folder: Folder): void {
    openNameDialog(host, {
      title: "Rename folder",
      name: folder.name,
      submitLabel: "Rename",
      submit: async (name) => {
        await api.saveCurlFolder({ ...folder, name });
        await load();
      },
    });
  }

  function renameRequest(item: SavedRequest): void {
    openNameDialog(host, {
      title: "Rename request",
      label: "Name",
      name: item.name,
      submitLabel: "Rename",
      submit: async (name) => {
        await api.saveCurlRequest({ ...item, name });
        events.renamed(item.id!, name);
        await load();
      },
    });
  }

  const tree = () => ({ folders: withPaths(saved?.folders ?? []), bookmarks: [] });

  function moveFolder(folder: Folder): void {
    openMoveDialog(host, {
      title: `Move “${folder.name}”`,
      tree: tree(),
      current: folder.parent_id,
      excludeFolder: folder.id,
      submit: async (parent) => {
        await api.saveCurlFolder({ ...folder, parent_id: parent });
        await load();
      },
    });
  }

  function moveRequest(item: SavedRequest): void {
    openMoveDialog(host, {
      title: `Move “${item.name}”`,
      tree: tree(),
      current: item.folder_id,
      submit: async (folder) => {
        await api.saveCurlRequest({ ...item, folder_id: folder });
        await load();
      },
    });
  }

  function deleteFolder(folder: Folder): void {
    openConfirmDialog(host, {
      title: "Delete folder?",
      message: `Delete “${folder.name}”? The folders and requests in it are kept and move up.`,
      confirmLabel: "Delete",
      confirm: async () => {
        await api.deleteCurlFolder(folder.id);
        await load();
      },
    });
  }

  function deleteRequest(item: SavedRequest): void {
    openConfirmDialog(host, {
      title: "Delete request?",
      message: `Delete “${item.name}”? This cannot be undone.`,
      confirmLabel: "Delete",
      confirm: async () => {
        await api.deleteCurlRequest(item.id!);
        await load();
      },
    });
  }

  async function deleteSent(id: number): Promise<void> {
    try {
      await api.deleteCurlHistory(id);
      await load();
    } catch (thrown) {
      error = errorMessage(thrown);
      render();
    }
  }

  function clearHistory(): void {
    openConfirmDialog(host, {
      title: "Clear history?",
      message: "All requests in the history are deleted. Saved requests are kept. This cannot be undone.",
      confirmLabel: "Clear",
      confirm: async () => {
        await api.deleteCurlHistory(null);
        await load();
      },
    });
  }

  render();
  return {
    element,
    show() {},
    setOpen(next) {
      if (next === open) return;
      open = next;
      element.hidden = !next;
      void load();
    },
    refresh: load,
  };
}
