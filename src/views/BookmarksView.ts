import type { Ctx } from "../context";
import { h } from "../dom";
import { childFolders } from "../folders";
import type { Bookmark, BookmarkKind } from "../types";

const KIND_NAMES: Record<BookmarkKind, string> = {
  jira_issue: "Jira issue",
  jira_jql: "JQL",
  confluence_page: "Wiki",
  web_page: "Web",
};

function kindChip(kind: BookmarkKind): HTMLElement {
  return h("span", { class: "kind-chip", text: KIND_NAMES[kind] });
}

function bookmarkRow(ctx: Ctx, bookmark: Bookmark): HTMLElement {
  const { actions } = ctx;
  const named = (label: string) => `${label} ${bookmark.title}`;
  return h(
    "li",
    { class: "bookmark-row", testid: "bookmark-row", data: { id: bookmark.id } },
    kindChip(bookmark.kind),
    h(
      "div",
      { class: "bookmark-text" },
      h("div", { class: "bookmark-title", text: bookmark.title }),
      h("div", { class: "bookmark-target muted small", text: bookmark.target }),
    ),
    h(
      "div",
      { class: "row-actions" },
      h("button", {
        type: "button",
        class: "button small primary",
        testid: "bookmark-open",
        text: "Open",
        "aria-label": named("Open"),
        on: { click: () => actions.openBookmark(bookmark) },
      }),
      h("button", {
        type: "button",
        class: "button small",
        testid: "bookmark-edit",
        text: "Edit",
        "aria-label": named("Edit"),
        on: { click: () => actions.editBookmark(bookmark) },
      }),
      h("button", {
        type: "button",
        class: "button small",
        testid: "bookmark-move",
        text: "Move to…",
        "aria-label": named("Move"),
        on: { click: () => actions.moveBookmark(bookmark) },
      }),
      h("button", {
        type: "button",
        class: "button small danger",
        testid: "bookmark-delete",
        text: "Delete",
        "aria-label": named("Delete"),
        on: { click: () => actions.deleteBookmark(bookmark) },
      }),
    ),
  );
}

/** The latest bookmarks, shown under the ticket list on the default screen. */
export function renderRecentBookmarks(ctx: Ctx): HTMLElement {
  const recent = [...ctx.state.tree.bookmarks].sort((a, b) => b.id - a.id).slice(0, 5);
  return h(
    "section",
    { class: "recent", "aria-label": "Recent bookmarks" },
    h(
      "div",
      { class: "section-head" },
      h("h2", { text: "Bookmarks" }),
      h("button", {
        type: "button",
        class: "button small",
        testid: "add-bookmark",
        text: "＋ Add",
        on: { click: () => ctx.actions.addBookmark() },
      }),
    ),
    recent.length
      ? h(
          "ul",
          { class: "recent-list" },
          ...recent.map((bookmark) =>
            h(
              "li",
              { class: "recent-item", testid: "recent-bookmark" },
              kindChip(bookmark.kind),
              h("button", {
                type: "button",
                class: "link-button",
                testid: "recent-bookmark-open",
                text: bookmark.title,
                on: { click: () => ctx.actions.openBookmark(bookmark) },
              }),
            ),
          ),
        )
      : h("p", { class: "muted small", text: "Save tickets, JQL queries and pages here for quick access." }),
  );
}

/** Everything inside one folder: subfolders first, then its bookmarks. */
export function renderFolderView(ctx: Ctx, folderId: number | null): HTMLElement {
  const { state, actions } = ctx;
  const folder = folderId === null ? null : state.tree.folders.find((item) => item.id === folderId);
  const subfolders = childFolders(state.tree, folderId);
  const bookmarks = state.tree.bookmarks.filter((bookmark) => bookmark.folder_id === folderId);

  return h(
    "section",
    { class: "folder-view", testid: "folder-view" },
    h(
      "div",
      { class: "section-head" },
      h("h2", { text: folder?.name ?? "Unfiled bookmarks" }),
      h(
        "div",
        { class: "row-actions" },
        h("button", {
          type: "button",
          class: "button small primary",
          testid: "folder-add-bookmark",
          text: "＋ Add bookmark",
          on: { click: () => actions.addBookmark() },
        }),
        h("button", {
          type: "button",
          class: "button small",
          testid: "folder-new-subfolder",
          text: "New folder",
          on: { click: () => actions.newFolder(folderId) },
        }),
        ...(folder
          ? [
              h("button", {
                type: "button",
                class: "button small",
                testid: "folder-rename",
                text: "Rename",
                on: { click: () => actions.renameFolder(folder) },
              }),
              h("button", {
                type: "button",
                class: "button small",
                testid: "folder-move",
                text: "Move to…",
                on: { click: () => actions.moveFolder(folder) },
              }),
              h("button", {
                type: "button",
                class: "button small danger",
                testid: "folder-delete",
                text: "Delete",
                on: { click: () => actions.deleteFolder(folder) },
              }),
            ]
          : []),
      ),
    ),
    subfolders.length
      ? h(
          "ul",
          { class: "subfolders", "aria-label": "Subfolders" },
          ...subfolders.map((child) =>
            h(
              "li",
              {},
              h("button", {
                type: "button",
                class: "link-button",
                testid: "subfolder-link",
                data: { id: child.id },
                text: `📁 ${child.name}`,
                on: { click: () => actions.navigate({ kind: "folder", id: child.id }) },
              }),
            ),
          ),
        )
      : null,
    bookmarks.length
      ? h("ul", { class: "bookmark-list" }, ...bookmarks.map((bookmark) => bookmarkRow(ctx, bookmark)))
      : h("p", { class: "empty-note", text: "No bookmarks in this folder yet." }),
  );
}
