import { h } from "../dom";
import type { Entry } from "./api";
import { inFolder, isNote, nameOf, parentOf, titleOf } from "./links";

export interface TreeOptions {
  onOpen(path: string): void;
  onMenu(entry: Entry | null, anchor: HTMLElement, point: { x: number; y: number }): void;
  /** `folder` is empty for the vault itself. */
  onMove(path: string, folder: string): void;
  onExpand(folders: string[]): void;
}

export interface Tree {
  element: HTMLElement;
  show(entries: Entry[], active: string | null): void;
  setExpanded(folders: string[]): void;
  /** Opens the folders a file is in and scrolls to it. */
  reveal(path: string): void;
}

const DRAG_DISTANCE = 5;
const byName = new Intl.Collator("vi", { numeric: true, sensitivity: "base" });

/** The folders and files of a vault. Drag one to move it into another folder. */
export function createTree(options: TreeOptions): Tree {
  const element = h("div", { class: "note-tree", role: "tree", testid: "note-tree", "aria-label": "Files" });
  let entries: Entry[] = [];
  let active: string | null = null;
  let expanded = new Set<string>();
  let drag: { path: string; x: number; y: number; moving: boolean } | null = null;
  /** The click at the end of a drag opens nothing. */
  let dragged = false;

  function toggle(path: string): void {
    if (!expanded.delete(path)) expanded.add(path);
    options.onExpand([...expanded]);
    draw();
  }

  function row(entry: Entry, depth: number): HTMLElement {
    const open = expanded.has(entry.path);
    const note = isNote(entry.path);
    return h(
      "button",
      {
        type: "button",
        class: `change file-row${entry.path === active ? " active" : ""}${entry.folder || note ? "" : " other"}`,
        role: "treeitem",
        testid: entry.folder ? "tree-folder" : "tree-file",
        data: { id: entry.path, folder: entry.folder ? entry.path : parentOf(entry.path) },
        style: `padding-left: ${8 + depth * 14}px`,
        title: entry.path,
        "aria-expanded": entry.folder ? String(open) : null,
        "aria-selected": String(entry.path === active),
        on: {
          click: () => {
            if (dragged) return;
            if (entry.folder) toggle(entry.path);
            else options.onOpen(entry.path);
          },
          contextmenu: (event) => {
            event.preventDefault();
            event.stopPropagation();
            options.onMenu(entry, event.currentTarget as HTMLElement, { x: event.clientX, y: event.clientY });
          },
          pointerdown: (event) => {
            dragged = false;
            if (event.button === 0) drag = { path: entry.path, x: event.clientX, y: event.clientY, moving: false };
          },
        },
      },
      h("span", { class: "file-arrow", "aria-hidden": "true", text: entry.folder ? (open ? "▾" : "▸") : "" }),
      h("span", { class: "file-name", text: note ? titleOf(entry.path) : nameOf(entry.path) }),
    );
  }

  function draw(): void {
    const children = new Map<string, Entry[]>();
    for (const entry of entries) {
      const folder = parentOf(entry.path);
      const list = children.get(folder);
      if (list) list.push(entry);
      else children.set(folder, [entry]);
    }
    const rows: HTMLElement[] = [];
    const add = (folder: string, depth: number): void => {
      const list = children.get(folder) ?? [];
      list.sort((a, b) => Number(b.folder) - Number(a.folder) || byName.compare(nameOf(a.path), nameOf(b.path)));
      for (const entry of list) {
        rows.push(row(entry, depth));
        if (entry.folder && expanded.has(entry.path)) add(entry.path, depth + 1);
      }
    };
    add("", 0);
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.id;
    const had = element.contains(document.activeElement);
    element.replaceChildren(...(rows.length ? rows : [h("p", { class: "changes-note", text: "No notes yet." })]));
    if (had) rows.find((item) => item.dataset.id === focused)?.focus({ preventScroll: true });
  }

  /** The folder under the mouse; nothing when it is outside or changes nothing. */
  function dropFolder(target: EventTarget | null): string | null {
    if (!drag || !(target instanceof Element) || !element.contains(target)) return null;
    const folder = target.closest<HTMLElement>("[data-folder]")?.dataset.folder ?? "";
    const inside = folder === drag.path || folder.startsWith(`${drag.path}/`);
    return inside || inFolder(folder, nameOf(drag.path)) === drag.path ? null : folder;
  }

  function highlight(folder: string | null): void {
    element.classList.toggle("drop", folder === "");
    for (const item of element.querySelectorAll<HTMLElement>("[role=treeitem]")) {
      item.classList.toggle("drop", folder !== null && folder !== "" && item.dataset.id === folder);
    }
  }

  document.addEventListener("pointermove", (event) => {
    if (!drag) return;
    if (!drag.moving && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_DISTANCE) return;
    drag.moving = true;
    document.body.classList.add("dragging-note");
    highlight(dropFolder(event.target));
  });
  const stop = (): void => {
    drag = null;
    document.body.classList.remove("dragging-note");
    highlight(null);
  };
  document.addEventListener("pointerup", (event) => {
    const moved = drag?.moving ? { path: drag.path, folder: dropFolder(event.target) } : null;
    dragged = moved !== null;
    stop();
    if (moved && moved.folder !== null) options.onMove(moved.path, moved.folder);
  });
  document.addEventListener("pointercancel", stop);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && drag) stop();
  });
  element.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    options.onMenu(null, element, { x: event.clientX, y: event.clientY });
  });

  return {
    element,
    show(next, path) {
      if (next === entries && path === active) return;
      entries = next;
      active = path;
      draw();
    },
    setExpanded(folders) {
      expanded = new Set(folders);
      draw();
    },
    reveal(path) {
      const before = expanded.size;
      for (let folder = parentOf(path); folder; folder = parentOf(folder)) expanded.add(folder);
      if (expanded.size !== before) {
        options.onExpand([...expanded]);
        draw();
      }
      const item = [...element.querySelectorAll<HTMLElement>("[role=treeitem]")].find(({ dataset }) => dataset.id === path);
      item?.scrollIntoView?.({ block: "nearest" });
    },
  };
}
