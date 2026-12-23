import { errorMessage } from "../api";
import { findByFocusKey, focusKey, h } from "../dom";
import type { CliApi, Entry, Folder, Target } from "./api";
import type { SidePanel } from "./panel";

const REFRESH_MS = 3000;
/** Key of the project's own folder among the folders that were read. */
const TOP = "";

const keyOf = (target: Target): string => `${target.spaceId}/${target.project ?? ""}`;

/** All files of the project as a tree. A folder is read when it is opened. */
export function createFilesPanel(api: CliApi, onOpen: (path: string) => void): SidePanel {
  let target: Target | null = null;
  let open = false;
  let folders = new Map<string, Folder>();
  let selected: string | null = null;
  let error: string | null = null;
  let turn = 0;
  /** Opened folders of each project, kept while another one is shown. */
  const expandedIn = new Map<string, Set<string>>();

  const list = h("div", { class: "side-list", role: "tree", "aria-label": "Files" });
  const element = h(
    "section",
    { class: "side-view", "aria-label": "Files", testid: "files", hidden: true },
    h("div", { class: "changes-heading" }, h("span", { text: "Files" })),
    list,
  );

  function expanded(): Set<string> {
    const key = target ? keyOf(target) : "";
    const set = expandedIn.get(key) ?? new Set<string>();
    expandedIn.set(key, set);
    return set;
  }

  function row(entry: Entry, depth: number): HTMLElement {
    const isOpen = expanded().has(entry.path);
    return h(
      "button",
      {
        type: "button",
        class: `change file-row${entry.path === selected ? " active" : ""}`,
        role: "treeitem",
        testid: entry.folder ? "tree-folder" : "tree-file",
        data: { id: entry.path },
        "aria-expanded": entry.folder ? String(isOpen) : null,
        style: `padding-left: ${8 + depth * 14}px`,
        title: entry.folder ? entry.path : `${entry.path}\nDouble-click to open the file`,
        on: {
          click: (event) => {
            if (entry.folder) {
              // The second click of a double click must not close it again.
              if (event.detail < 2) toggle(entry.path);
              return;
            }
            selected = entry.path;
            render();
            // No count means the keyboard.
            if (event.detail === 0 || event.detail === 2) onOpen(entry.path);
          },
        },
      },
      h("span", { class: "file-arrow", text: entry.folder ? (isOpen ? "▾" : "▸") : "" }),
      h("span", { class: `file-icon ${entry.folder ? "folder" : "file"}`, "aria-hidden": "true" }),
      h("span", { class: "file-name", text: entry.name }),
    );
  }

  function rowsOf(path: string, depth: number): HTMLElement[] {
    const folder = folders.get(path);
    if (!folder) return [];
    const rows = folder.entries.flatMap((entry) => [
      row(entry, depth),
      ...(entry.folder && expanded().has(entry.path) ? rowsOf(entry.path, depth + 1) : []),
    ]);
    const hidden = folder.total - folder.entries.length;
    if (hidden > 0) rows.push(h("p", { class: "changes-note", text: `and ${hidden} more` }));
    return rows;
  }

  function render(): void {
    const focused = focusKey(document.activeElement);
    const top = folders.get(TOP);
    const note = !target
      ? "Choose a project to see its files."
      : (error ?? (!top ? "Reading files…" : top.entries.length ? null : "This folder is empty."));
    list.replaceChildren(
      ...(note ? [h("p", { class: "changes-note", testid: "files-note", text: note })] : []),
      ...rowsOf(TOP, 0),
    );
    if (document.activeElement === document.body) findByFocusKey(list, focused)?.focus();
  }

  function toggle(path: string): void {
    if (!expanded().delete(path)) expanded().add(path);
    render();
    void load();
  }

  /** Reads the project's folder and every opened one again. */
  async function load(): Promise<void> {
    const current = target;
    if (!open || !current) return;
    const mine = (turn += 1);
    const next = new Map<string, Folder>();
    let failure: string | null = null;
    const read = async (path: string): Promise<void> => {
      try {
        const folder = await api.listDirectory(current, path || null);
        next.set(path, folder);
        await Promise.all(
          folder.entries.filter((entry) => entry.folder && expanded().has(entry.path)).map((entry) => read(entry.path)),
        );
      } catch (thrown) {
        // The project itself, or a folder that leads out of it.
        failure = errorMessage(thrown);
        if (path) expanded().delete(path);
      }
    };
    await read(TOP);
    if (mine !== turn) return;
    const same = failure === error && JSON.stringify([...next]) === JSON.stringify([...folders]);
    folders = next;
    error = failure;
    if (!same) render();
  }

  window.setInterval(() => {
    if (!document.hidden) void load();
  }, REFRESH_MS);
  render();

  return {
    element,
    show(next) {
      if (JSON.stringify(next) === JSON.stringify(target)) return;
      target = next;
      turn += 1;
      folders = new Map();
      selected = null;
      error = null;
      render();
      void load();
    },
    setOpen(next) {
      open = next;
      element.hidden = !next;
      void load();
    },
    refresh: load,
  };
}
