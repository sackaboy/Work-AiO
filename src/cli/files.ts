import { errorMessage } from "../api";
import { findByFocusKey, focusKey, h } from "../dom";
import type { CliApi, Entry, Folder, Target } from "./api";
import { bestMatches } from "./match";
import type { SidePanel } from "./panel";
import { fileIcon, onLook } from "./plugins/look";

const FOLLOW_KEY = "carson-cli.follow";
const REFRESH_MS = 3000;
/** Key of the project's own folder among the folders that were read. */
const TOP = "";
/** More results would only slow the window down. */
const MAX_RESULTS = 200;

const keyOf = (target: Target): string => `${target.spaceId}/${target.project ?? ""}`;

/** The folder that `path` is in; empty for the top one. */
export const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** Whether `path` is `folder` itself or somewhere below it. */
export const isWithin = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`);

/** An entry from a path that ends with a slash when it is a folder. */
function entryOf(text: string): Entry {
  const folder = text.endsWith("/");
  const path = folder ? text.slice(0, -1) : text;
  return { name: path.slice(path.lastIndexOf("/") + 1), path, folder };
}

export interface FilesPanel extends SidePanel {
  /** Tells which file is open in the editor. It is shown in the tree unless the user turned that off. */
  follow(path: string | null): void;
  /** Opens the folders above, selects the row and scrolls to it. */
  reveal(path: string): void;
}

/**
 * All files of the project as a tree. A folder is read when it is opened. `onMenu` gets no entry for a right
 * click next to the rows; `folder` is then that of the project, and else the one that the entry is or is in.
 */
export function createFilesPanel(
  api: CliApi,
  onOpen: (path: string) => void,
  onMenu: (entry: Entry | null, folder: string, anchor: HTMLElement, point: { x: number; y: number }) => void = () => {},
): FilesPanel {
  let target: Target | null = null;
  let open = false;
  let folders = new Map<string, Folder>();
  let selected: string | null = null;
  let error: string | null = null;
  let turn = 0;
  let following = localStorage.getItem(FOLLOW_KEY) !== "off";
  /** The file in the editor. */
  let current: string | null = null;
  /** Scrolled to as soon as its row is there. */
  let wanted: string | null = null;
  /** Opened folders of each project, kept while another one is shown. */
  const expandedIn = new Map<string, Set<string>>();
  /** What is searched for; empty while the tree is shown. */
  let query = "";
  /** Everything that can be found; `null` until it is read, which a new search does. */
  let entries: Entry[] | null = null;
  /** Can be more than `entries` holds. */
  let total = 0;
  let results: Entry[] = [];
  let searchError: string | null = null;
  let searchTurn = 0;

  const followButton = h("button", {
    type: "button",
    class: "icon-button files-follow",
    testid: "files-follow",
    title: "Always select the opened file",
    "aria-label": "Always select the opened file",
    "aria-pressed": String(following),
    text: "◎",
    on: {
      click: () => {
        following = !following;
        localStorage.setItem(FOLLOW_KEY, following ? "on" : "off");
        followButton.setAttribute("aria-pressed", String(following));
        if (following && current !== null) showInTree(current);
      },
    },
  });
  const search = h("input", {
    type: "search",
    class: "space-search files-search",
    testid: "files-search",
    placeholder: "Search files and folders",
    "aria-label": "Search files and folders",
    autocomplete: "off",
    spellcheck: "false",
    on: {
      input: () => {
        const started = !query;
        query = search.value.trim();
        if (!query) {
          stopSearch();
          if (selected !== null) reveal(selected);
          else render();
          return;
        }
        findResults();
        list.scrollTop = 0;
        if (started) void readEntries();
      },
      // Files may have come or gone since the last search.
      focus: () => {
        if (query) void readEntries();
      },
      keydown: (event) => {
        // The input method uses this key itself while it composes a word.
        if (event.key !== "Enter" || event.isComposing || !results.length) return;
        event.preventDefault();
        openResult(results[0]);
      },
    },
  });
  const list = h("div", { class: "side-list", role: "tree", "aria-label": "Files" });
  const element = h(
    "section",
    {
      class: "side-view",
      "aria-label": "Files",
      testid: "files",
      hidden: true,
      on: {
        contextmenu: (event) => {
          const top = folders.get(TOP);
          if (!top || (event.target as Element).closest("input, .file-row")) return;
          event.preventDefault();
          onMenu(null, top.path, list, { x: event.clientX, y: event.clientY });
        },
      },
    },
    h("div", { class: "changes-heading" }, h("span", { text: "Files" }), followButton),
    search,
    list,
  );

  function expanded(): Set<string> {
    const key = target ? keyOf(target) : "";
    const set = expandedIn.get(key) ?? new Set<string>();
    expandedIn.set(key, set);
    return set;
  }

  /** A row of the tree, or a result of the search: that one names its folder and cannot be unfolded. */
  function row(entry: Entry, depth: number, found = false): HTMLElement {
    const isOpen = expanded().has(entry.path);
    const unfolds = entry.folder && !found;
    const doubleClick = entry.folder ? "Double-click to go to the folder" : "Double-click to open the file";
    return h(
      "button",
      {
        type: "button",
        class: `change file-row${entry.path === selected ? " active" : ""}`,
        role: "treeitem",
        testid: entry.folder ? "tree-folder" : "tree-file",
        data: { id: entry.path },
        "aria-expanded": unfolds ? String(isOpen) : null,
        style: `padding-left: ${8 + depth * 14}px`,
        title: unfolds ? entry.path : `${entry.path}\n${doubleClick}`,
        on: {
          click: (event) => {
            if (unfolds) {
              // The second click of a double click must not close it again.
              if (event.detail < 2) toggle(entry.path);
              return;
            }
            selected = entry.path;
            render();
            // No count means the keyboard.
            if (event.detail === 0 || event.detail === 2) openResult(entry);
          },
          contextmenu: (event) => {
            event.preventDefault();
            selected = entry.path;
            render();
            const folder = entry.folder ? entry.path : parentOf(entry.path);
            onMenu(entry, folder, rowAt(entry.path) ?? list, { x: event.clientX, y: event.clientY });
          },
        },
      },
      h("span", { class: "file-arrow", text: unfolds ? (isOpen ? "▾" : "▸") : "" }),
      (!entry.folder && fileIcon(entry.path)) ||
        h("span", { class: `file-icon ${entry.folder ? "folder" : "file"}`, "aria-hidden": "true" }),
      h("span", { class: "file-name", text: entry.name }),
      found && h("span", { class: "change-folder", text: parentOf(entry.path) }),
    );
  }

  /** Opens a file, or goes to a folder in the tree. */
  function openResult(entry: Entry): void {
    if (!entry.folder) return onOpen(entry.path);
    expanded().add(entry.path);
    showInTree(entry.path);
  }

  function stopSearch(): void {
    query = "";
    entries = null;
    results = [];
    searchTurn += 1;
  }

  function showInTree(path: string): void {
    search.value = "";
    stopSearch();
    reveal(path);
  }

  function findResults(): void {
    const wantedPath = query.toLowerCase();
    // With a slash the folders above count too.
    results = query.includes("/")
      ? (entries ?? []).filter(({ path, folder }) => `${path}${folder ? "/" : ""}`.toLowerCase().includes(wantedPath))
      : bestMatches(entries ?? [], query, (entry) => entry.name, Infinity);
    render();
  }

  async function readEntries(): Promise<void> {
    if (!target) return;
    const mine = (searchTurn += 1);
    let next: Entry[] = [];
    let count = 0;
    let failure: string | null = null;
    try {
      const found = await api.listPaths(target);
      next = found.paths.map(entryOf);
      count = found.total;
    } catch (thrown) {
      failure = errorMessage(thrown);
    }
    if (mine !== searchTurn) return;
    entries = next;
    total = count;
    searchError = failure;
    findResults();
  }

  function resultRows(): HTMLElement[] {
    const rows = results.slice(0, MAX_RESULTS).map((entry) => row(entry, 0, true));
    const hidden = results.length - rows.length;
    if (hidden > 0) rows.push(h("p", { class: "changes-note", text: `and ${hidden} more` }));
    if (entries && total > entries.length) {
      const text = `The project is too large: only ${entries.length} of its ${total} files and folders were searched.`;
      rows.push(h("p", { class: "changes-note", testid: "files-cut", text }));
    }
    return rows;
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
      : query
        ? !entries
          ? "Searching…"
          : (searchError ?? (results.length ? null : "Nothing found."))
        : (error ?? (!top ? "Reading files…" : top.entries.length ? null : "This folder is empty."));
    list.replaceChildren(
      ...(note ? [h("p", { class: "changes-note", testid: "files-note", text: note })] : []),
      ...(query ? resultRows() : rowsOf(TOP, 0)),
    );
    if (document.activeElement === document.body) findByFocusKey(list, focused)?.focus();
  }

  const rows = (): HTMLElement[] => Array.from(list.querySelectorAll<HTMLElement>("[data-id]"));
  const rowAt = (path: string): HTMLElement | undefined => rows().find((item) => item.dataset.id === path);

  function reveal(path: string): void {
    for (let folder = parentOf(path); folder; folder = parentOf(folder)) expanded().add(folder);
    selected = path;
    wanted = path;
    render();
    void load();
  }

  function toggle(path: string): void {
    if (!expanded().delete(path)) expanded().add(path);
    render();
    void load();
  }

  /** Reads the project's folder and every opened one again. */
  async function load(): Promise<void> {
    const project = target;
    if (!open || !project) return;
    const mine = (turn += 1);
    const next = new Map<string, Folder>();
    let failure: string | null = null;
    const read = async (path: string): Promise<void> => {
      try {
        const folder = await api.listDirectory(project, path || null);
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
    // Everything is read now: a row that is still missing is not going to come.
    if (wanted !== null) {
      const path = wanted;
      // A folder can share its row with the ones below it, such as `com.example.app`.
      const joined = !query && !rowAt(path) && rows().find((item) => isWithin(item.dataset.id!, path));
      if (joined) {
        const shared = joined.dataset.id!;
        // Chosen in the search, it is opened like any other folder.
        if (expanded().has(path)) expanded().add(shared);
        reveal(shared);
        return;
      }
      rowAt(path)?.scrollIntoView?.({ block: "nearest" });
    }
    wanted = null;
  }

  window.setInterval(() => {
    if (!document.hidden) void load();
  }, REFRESH_MS);
  onLook(render);
  render();

  return {
    element,
    show(next) {
      if (JSON.stringify(next) === JSON.stringify(target)) return;
      target = next;
      turn += 1;
      folders = new Map();
      selected = null;
      current = null;
      wanted = null;
      error = null;
      search.value = "";
      stopSearch();
      render();
      void load();
    },
    setOpen(next) {
      open = next;
      element.hidden = !next;
      void load();
    },
    async refresh() {
      await Promise.all([load(), query ? readEntries() : null]);
    },
    // Only when another file comes up, so that a folder the user closes stays closed.
    follow(path) {
      if (path === current) return;
      current = path;
      if (following && path !== null) reveal(path);
    },
    reveal: showInTree,
  };
}
