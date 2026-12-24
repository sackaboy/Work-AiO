import { errorMessage } from "../../api";
import { openConfirmDialog, openMoveDialog, openNameDialog } from "../../bookmarkDialogs";
import { findByFocusKey, focusKey, h } from "../../dom";
import type { Folder } from "../../types";
import { type MenuItem, openMenu } from "../menu";
import type { SidePanel } from "../panel";
import type { CurlApi, SavedCurl, SavedRequest } from "./api";
import { withPaths } from "./pane";

export interface CurlPanelEvents {
  open(saved: SavedRequest): void;
  /** A request that is not kept yet. */
  create(): void;
  renamed(id: number, name: string): void;
}

/** The requests that the user keeps, in folders. They are the same in all projects. */
export function createCurlPanel(api: CurlApi, host: HTMLElement, events: CurlPanelEvents): SidePanel {
  let saved: SavedCurl | null = null;
  let error: string | null = null;
  let open = false;
  const closed = new Set<number>();

  const add = h("button", {
    type: "button",
    class: "icon-button files-follow",
    testid: "curl-add",
    title: "New request or folder",
    "aria-label": "New request or folder",
    text: "＋",
    on: {
      click: () =>
        openMenu(host, add, [
          { label: "New request", testid: "curl-new-request", run: events.create },
          { label: "New folder…", testid: "curl-new-folder", run: () => newFolder(null) },
        ]),
    },
  });
  const list = h("div", { class: "side-list", role: "tree", "aria-label": "Requests" });
  const element = h(
    "section",
    { class: "side-view", "aria-label": "Curl", testid: "curl-panel", hidden: true },
    h("div", { class: "changes-heading" }, h("span", { text: "CarsonCurl" }), add),
    list,
  );

  async function load(): Promise<void> {
    if (!open) return;
    try {
      saved = await api.listCurl();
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

  function folderRow(folder: Folder, depth: number): HTMLElement {
    const expanded = !closed.has(folder.id);
    return row(
      `folder:${folder.id}`,
      depth,
      folder.name,
      {
        testid: "curl-folder-row",
        expanded,
        click() {
          if (!closed.delete(folder.id)) closed.add(folder.id);
          render();
        },
        menu: [
          { label: "New folder…", testid: "curl-inner-folder", run: () => newFolder(folder.id) },
          { label: "Rename…", testid: "curl-rename", run: () => renameFolder(folder) },
          { label: "Move…", testid: "curl-move", run: () => moveFolder(folder) },
          { label: "Delete…", testid: "curl-delete", run: () => deleteFolder(folder) },
        ],
      },
      h("span", { class: "file-arrow", text: expanded ? "▾" : "▸" }),
      h("span", { class: "file-icon folder", "aria-hidden": "true" }),
      h("span", { class: "file-name", text: folder.name }),
    );
  }

  function requestRow(item: SavedRequest, depth: number): HTMLElement {
    const { method, url } = item.request;
    return row(
      `request:${item.id}`,
      depth,
      `${method} ${url}`,
      {
        testid: "curl-request-row",
        click: () => events.open(item),
        menu: [
          { label: "Rename…", testid: "curl-rename", run: () => renameRequest(item) },
          { label: "Move…", testid: "curl-move", run: () => moveRequest(item) },
          { label: "Delete…", testid: "curl-delete", run: () => deleteRequest(item) },
        ],
      },
      h("span", { class: "file-arrow" }),
      h("span", { class: `curl-method ${method.toLowerCase()}`, text: method }),
      h("span", { class: "file-name", text: item.name }),
    );
  }

  function rowsOf({ folders, requests }: SavedCurl, parent: number | null, depth: number): HTMLElement[] {
    return [
      ...folders
        .filter((folder) => folder.parent_id === parent)
        .flatMap((folder) => [
          folderRow(folder, depth),
          ...(closed.has(folder.id) ? [] : rowsOf({ folders, requests }, folder.id, depth + 1)),
        ]),
      ...requests.filter((item) => item.folder_id === parent).map((item) => requestRow(item, depth)),
    ];
  }

  function render(): void {
    const focused = focusKey(document.activeElement);
    const rows = saved ? rowsOf(saved, null, 0) : [];
    const note =
      error ??
      (!saved
        ? "Reading requests…"
        : rows.length
          ? null
          : "Nothing is saved yet. Press ▶ next to an HTTP annotation in the code, or ＋ here, and then Save.");
    list.replaceChildren(note ? h("p", { class: "changes-note", testid: "curl-note", text: note }) : "", ...rows);
    if (document.activeElement === document.body) findByFocusKey(list, focused)?.focus();
  }

  function newFolder(parent: number | null): void {
    openNameDialog(host, {
      title: "New folder",
      name: "",
      submitLabel: "Create",
      submit: async (name) => {
        await api.saveCurlFolder({ id: null, parent_id: parent, name });
        if (parent !== null) closed.delete(parent);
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
