import type { Ctx, View } from "../context";
import { h } from "../dom";
import { childFolders } from "../folders";
import type { Bookmark, Folder } from "../types";

function isCurrent(view: View, kind: View["kind"]): boolean {
  return view.kind === kind;
}

function navButton(ctx: Ctx, testid: string, label: string, view: View, badge?: number): HTMLElement {
  const current = isCurrent(ctx.state.view, view.kind);
  return h(
    "button",
    {
      type: "button",
      class: `nav-item${current ? " active" : ""}`,
      testid,
      "aria-current": current ? "page" : null,
      on: { click: () => ctx.actions.navigate(view) },
    },
    h("span", { class: "nav-label", text: label }),
    badge ? h("span", { class: "badge", testid: "unread-badge", text: String(badge) }) : null,
  );
}

/** One saved item listed under its folder; a click opens it like in the folder view. */
function bookmarkItem(ctx: Ctx, bookmark: Bookmark): HTMLElement {
  return h(
    "li",
    { class: "tree-node" },
    h(
      "div",
      { class: "tree-row" },
      h("span", { class: "tree-spacer" }),
      h("button", {
        type: "button",
        class: "tree-link tree-item",
        testid: "sidebar-bookmark",
        data: { id: bookmark.id },
        title: bookmark.title,
        text: bookmark.title,
        on: { click: () => ctx.actions.openBookmark(bookmark) },
      }),
    ),
  );
}

function folderNode(ctx: Ctx, folder: Folder): HTMLElement {
  const { state, actions } = ctx;
  const children = childFolders(state.tree, folder.id);
  const items = state.tree.bookmarks.filter((bookmark) => bookmark.folder_id === folder.id);
  const expandable = children.length > 0 || items.length > 0;
  const collapsed = state.collapsed.has(folder.id);
  const selected = state.view.kind === "folder" && state.view.id === folder.id;
  return h(
    "li",
    { class: "tree-node" },
    h(
      "div",
      { class: `tree-row${selected ? " active" : ""}` },
      expandable
        ? h("button", {
            type: "button",
            class: "tree-toggle",
            "aria-label": `${collapsed ? "Expand" : "Collapse"} ${folder.name}`,
            "aria-expanded": String(!collapsed),
            text: collapsed ? "▸" : "▾",
            on: { click: () => actions.toggleFolder(folder.id) },
          })
        : h("span", { class: "tree-spacer" }),
      h("button", {
        type: "button",
        class: "tree-link",
        testid: "folder-link",
        data: { id: folder.id },
        "aria-current": selected ? "page" : null,
        text: folder.name,
        on: { click: () => actions.navigate({ kind: "folder", id: folder.id }) },
      }),
    ),
    expandable && !collapsed
      ? h(
          "ul",
          { class: "tree" },
          ...children.map((child) => folderNode(ctx, child)),
          ...items.map((item) => bookmarkItem(ctx, item)),
        )
      : null,
  );
}

export function renderSidebar(ctx: Ctx): HTMLElement {
  const { state, actions } = ctx;
  const roots = childFolders(state.tree, null);
  const hasUnfiled = state.tree.bookmarks.some((bookmark) => bookmark.folder_id === null);
  const unfiledSelected = state.view.kind === "folder" && state.view.id === null;
  const unread = state.appStatus?.unread ?? 0;

  return h(
    "aside",
    { class: "sidebar", "aria-label": "Navigation" },
    h(
      "div",
      { class: "brand" },
      h("div", { class: "brand-name", text: "Work-AiO" }),
      h("div", { class: "brand-account", text: state.username ?? "Not connected" }),
    ),
    h(
      "nav",
      { class: "nav", "aria-label": "Workspace" },
      h("div", { class: "nav-heading", text: "Workspace" }),
      navButton(ctx, "nav-assigned", "Assigned to me", { kind: "assigned" }),
      navButton(ctx, "nav-created", "Created by me", { kind: "created" }),
      navButton(ctx, "nav-activity", "Activity", { kind: "activity" }, unread),
    ),
    h(
      "div",
      { class: "nav bookmarks" },
      h(
        "div",
        { class: "nav-heading row" },
        h("span", { text: "Bookmarks" }),
        h("button", {
          type: "button",
          class: "icon-button",
          testid: "new-folder",
          "aria-label": "New folder",
          text: "＋",
          on: { click: () => actions.newFolder(null) },
        }),
      ),
      h(
        "ul",
        { class: "tree", "aria-label": "Bookmark folders" },
        ...roots.map((folder) => folderNode(ctx, folder)),
        hasUnfiled
          ? h(
              "li",
              { class: "tree-node" },
              h(
                "div",
                { class: `tree-row${unfiledSelected ? " active" : ""}` },
                h("span", { class: "tree-spacer" }),
                h("button", {
                  type: "button",
                  class: "tree-link",
                  testid: "folder-link",
                  data: { id: "root" },
                  text: "Unfiled",
                  on: { click: () => actions.navigate({ kind: "folder", id: null }) },
                }),
              ),
              h(
                "ul",
                { class: "tree" },
                ...state.tree.bookmarks
                  .filter((bookmark) => bookmark.folder_id === null)
                  .map((item) => bookmarkItem(ctx, item)),
              ),
            )
          : null,
      ),
      roots.length === 0 && !hasUnfiled
        ? h("p", { class: "muted small", text: "No bookmarks yet." })
        : null,
    ),
    h(
      "div",
      { class: "sidebar-footer" },
      h(
        "button",
        { type: "button", class: "nav-item", testid: "open-cli", on: { click: () => actions.openCli() } },
        h("span", { class: "nav-label", text: "Carson CLI" }),
      ),
      h(
        "button",
        { type: "button", class: "nav-item", testid: "open-notes", on: { click: () => actions.openNotes() } },
        h("span", { class: "nav-label", text: "Carson Notes" }),
      ),
      navButton(ctx, "nav-settings", "Settings", { kind: "settings" }),
    ),
  );
}
