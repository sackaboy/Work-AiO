import { errorMessage } from "../api";
import { openFinder } from "../cli/finder";
import { bestMatches } from "../cli/match";
import { type MenuItem, openMenu } from "../cli/menu";
import { createResizer } from "../cli/resize";
import { plain } from "../cli/spaces";
import { field, openDialog } from "../dialog";
import { h } from "../dom";
import type { Entry, NotesApi, Overview, Vault } from "./api";
import { fillTemplate, formatDate } from "./daily";
import { createNotePane, draftOf, forgetDrafts, type Mode, MODES, type NotePane } from "./editor";
import { createGraph, type GraphView } from "./graph";
import { openImport } from "./importVaults";
import { createResolver, fold, inFolder, isNote, nameOf, parentOf, type Resolve, titleOf } from "./links";
import type { Links } from "./reading";
import { createSearch } from "./search";
import { openSettings } from "./settings";
import { createSidePanel, type SideTab } from "./sidePanel";
import { createTree } from "./tree";

const POLL_MS = 3000;
const OUTLINE_MS = 200;
const MAX_FOUND = 100;
/** A link to one of these that leads nowhere does not mean a note to be made. */
const OTHER_FILE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico|pdf|canvas|base|mp3|m4a|wav|ogg|mp4|mov|webm|zip|docx?|xlsx?|pptx?|csv)$/i;
const MIME: Record<string, string> = { jpg: "image/jpeg", svg: "image/svg+xml", ico: "image/x-icon" };

interface Tab {
  id: number;
  /** One of the two. */
  pane: NotePane | null;
  graph: GraphView | null;
}

/** What the window remembers, for each vault. */
interface Kept {
  tabs: string[];
  active: string | null;
  expanded: string[];
}

function remembered<T>(key: string, fallback: T): T {
  try {
    return { ...fallback, ...(JSON.parse(localStorage.getItem(key) ?? "{}") as Partial<T>) };
  } catch {
    return fallback;
  }
}

function dataUrl(bytes: ArrayBuffer, path: string): Promise<string> {
  const ending = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  const reader = new FileReader();
  return new Promise((resolve, reject) => {
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([bytes], { type: MIME[ending] ?? `image/${ending}` }));
  });
}

export function createNotesApp(root: HTMLElement, api: NotesApi): void {
  const WINDOW = "carson-notes.window";
  const kept = remembered(WINDOW, { vault: null as number | null, mode: "live" as Mode, side: "backlinks" as SideTab, sideOpen: true });
  const keep = (): void => localStorage.setItem(WINDOW, JSON.stringify(kept));

  let vaults: Vault[] = [];
  let vault: Vault | null = null;
  let overview: Overview | null = null;
  let resolve: Resolve = () => null;
  let tabs: Tab[] = [];
  let active: Tab | null = null;
  let nextId = 1;
  let expanded: string[] = [];
  let images = new Map<string, Promise<string>>();
  /** Set while tabs are opened again, which must not be remembered half done. */
  let restoring = false;
  /** What the vault had open the last time, until it can be read. */
  let waiting: Kept | null = null;

  // ---------- layout ----------

  const vaultButton = h("button", { type: "button", class: "vault-button", testid: "vault-button", on: { click: () => vaultMenu(vaultButton) } });
  const settingsButton = h("button", {
    type: "button",
    class: "icon-button",
    testid: "notes-settings",
    title: "Settings",
    "aria-label": "Settings",
    text: "⚙",
    on: { click: () => openSettings(root, api) },
  });
  const tree = createTree({
    onOpen: (path) => void openFile(path),
    onMenu: treeMenu,
    onMove: (path, folder) => void move(path, inFolder(folder, nameOf(path))),
    onExpand(folders) {
      expanded = folders;
      keepVault();
    },
  });
  const search = createSearch(
    (query) => (vault ? api.search(vault.id, query) : Promise.resolve({ total: 0, hits: [] })),
    (path, line) => void openNote(path, line ?? undefined),
  );
  const filesTab = h("button", { type: "button", class: "side-tab", role: "tab", testid: "show-files", text: "Files", on: { click: () => showLeft("files") } });
  const searchTab = h("button", {
    type: "button",
    class: "side-tab",
    role: "tab",
    testid: "show-search",
    title: "Search in all notes (⇧⌘F)",
    text: "Search",
    on: { click: () => showLeft("search") },
  });
  const tools = h(
    "div",
    { class: "tree-tools" },
    toolButton("new-note", "New note (⌘N)", "＋ Note", () => newNote("")),
    toolButton("new-folder", "New folder", "＋ Folder", () => newFolder("")),
    toolButton("daily-note", "Today's note", "Today", () => void openDaily()),
    toolButton("open-graph", "Graph view", "Graph", openGraph),
  );
  const filesView = h("div", { class: "side-view" }, tools, tree.element);
  const sidebar = h(
    "nav",
    { class: "sidebar notes-sidebar", "aria-label": "Notes" },
    h("div", { class: "window-buttons", "data-tauri-drag-region": true }),
    h("div", { class: "vault-bar" }, vaultButton, settingsButton),
    h("div", { class: "side-tabs", role: "tablist" }, filesTab, searchTab),
    filesView,
    search.element,
  );
  sidebar.append(
    createResizer({ label: "Width of the files", testid: "resize-files", panel: sidebar, edge: "right", variable: "--notes-files-width", min: 180, max: 480 }),
  );

  const side = createSidePanel(kept.side, {
    onOpen: (path, line) => void openNote(path, line),
    onLine: (line) => active?.pane?.reveal(line),
    onTag: searchTag,
    onTab(tab) {
      kept.side = tab;
      keep();
    },
  });
  side.element.append(
    createResizer({ label: "Width of the side panel", testid: "resize-side", panel: side.element, edge: "left", variable: "--notes-side-width", min: 200, max: 560 }),
  );
  const tabBar = h("div", { class: "titlebar", "data-tauri-drag-region": true });
  const notice = h("div", { class: "notice app-notice", role: "alert", testid: "notes-notice", hidden: true });
  const stage = h("div", { class: "panel" });
  const main = h("main", { class: "main" }, tabBar, notice, h("div", { class: "work" }, stage, side.element));
  root.append(sidebar, main);

  function toolButton(testid: string, title: string, text: string, run: () => void): HTMLElement {
    return h("button", { type: "button", class: "icon-button", testid, title, "aria-label": title, text, on: { click: run } });
  }

  function tell(text: string | null): void {
    notice.hidden = !text;
    notice.replaceChildren(h("span", { text: text ?? "" }), toolButton("notice-close", "Close", "×", () => tell(null)));
  }

  /** Runs what a click asked for and shows why when it fails. */
  async function attempt(action: () => Promise<void>): Promise<boolean> {
    tell(null);
    try {
      await action();
      return true;
    } catch (thrown) {
      tell(errorMessage(thrown));
      return false;
    }
  }

  function showLeft(view: "files" | "search"): void {
    filesView.hidden = view !== "files";
    search.element.hidden = view !== "search";
    filesTab.classList.toggle("active", view === "files");
    searchTab.classList.toggle("active", view === "search");
    if (view === "search") search.open();
  }

  function searchTag(tag: string): void {
    showLeft("search");
    search.open(`tag:${tag}`);
  }

  // ---------- drawing ----------

  function drawTabs(): void {
    const title = (tab: Tab): string => (tab.pane ? titleOf(tab.pane.path()) : "Graph view");
    tabBar.replaceChildren(
      h(
        "div",
        { class: "tab-list", role: "tablist", "data-tauri-drag-region": true },
        ...tabs.map((tab) =>
          h(
            "div",
            {
              class: `tab${tab === active ? " active" : ""}`,
              role: "presentation",
              on: { auxclick: (event) => event.button === 1 && void closeTab(tab) },
            },
            h(
              "button",
              {
                type: "button",
                class: "tab-link",
                role: "tab",
                testid: "tab",
                data: { id: tab.id },
                "aria-selected": String(tab === active),
                title: tab.pane?.path() ?? "Graph view",
                on: { click: () => select(tab) },
              },
              h("span", { class: "tab-title", text: title(tab) }),
            ),
            h("button", {
              type: "button",
              class: "icon-button",
              testid: "tab-close",
              data: { id: tab.id },
              "aria-label": `Close ${title(tab)}`,
              text: "×",
              on: { click: () => void closeTab(tab) },
            }),
          ),
        ),
      ),
      vault ? toolButton("add-note", "New note (⌘N)", "＋", () => newNote("")) : "",
      h(
        "div",
        { class: "right-toggles" },
        h("button", {
          type: "button",
          class: `changes-toggle${kept.sideOpen ? " active" : ""}`,
          testid: "toggle-side",
          "aria-pressed": String(kept.sideOpen),
          text: "Links",
          title: "Backlinks, outline and tags",
          on: {
            click: () => {
              kept.sideOpen = !kept.sideOpen;
              keep();
              drawTabs();
            },
          },
        }),
      ),
    );
    side.element.hidden = !kept.sideOpen || !vault;
  }

  function drawStage(): void {
    const element = active?.pane?.element ?? active?.graph?.element ?? (vault ? emptyStage() : welcome());
    if (stage.firstElementChild !== element) stage.replaceChildren(element);
  }

  function emptyStage(): HTMLElement {
    const hint = (keys: string, text: string): HTMLElement => h("p", {}, h("kbd", { text: keys }), ` ${text}`);
    return h("div", { class: "empty", testid: "no-note" }, hint("⌘O", "Go to a note"), hint("⌘N", "New note"), hint("⌘P", "All commands"));
  }

  function welcome(): HTMLElement {
    const button = (testid: string, text: string, run: () => void): HTMLElement =>
      h("button", { type: "button", class: "button", testid, text, on: { click: run } });
    return h(
      "div",
      { class: "empty", testid: "welcome" },
      h("p", { text: "A vault is a folder with your notes, as plain Markdown files." }),
      h(
        "div",
        { class: "empty-actions" },
        button("welcome-create", "Create vault…", createVault),
        button("welcome-open", "Open folder as vault…", () => void openVault()),
        button("welcome-import", "Import from Obsidian…", importVaults),
      ),
    );
  }

  function drawVault(): void {
    vaultButton.replaceChildren(h("span", { class: "vault-name", text: vault?.name ?? "No vault" }), h("span", { "aria-hidden": "true", text: "▾" }));
    vaultButton.title = vault?.path ?? "";
    sidebar.classList.toggle("no-vault", !vault);
  }

  /** Shows what the vault and the chosen tab are now. */
  function draw(): void {
    drawTabs();
    drawStage();
    tree.show(overview?.entries ?? [], active?.pane?.path() ?? null);
    side.showTags(overview?.notes ?? []);
    active?.graph?.show(overview?.notes ?? [], null);
    outline();
    void backlinks();
  }

  let outlineTimer = 0;
  function outline(): void {
    window.clearTimeout(outlineTimer);
    side.showOutline(active?.pane?.text() ?? null);
  }

  async function backlinks(): Promise<void> {
    const pane = active?.pane;
    if (!pane || !vault) {
      side.showBacklinks(null);
      return;
    }
    const found = await api.listBacklinks(vault.id, pane.path()).catch(() => []);
    if (active?.pane === pane) side.showBacklinks(found);
  }

  // ---------- the vault ----------

  function keepVault(): void {
    if (!vault || restoring) return;
    const value: Kept = { tabs: tabs.flatMap((tab) => tab.pane?.path() ?? []), active: active?.pane?.path() ?? null, expanded };
    localStorage.setItem(`carson-notes.vault:${vault.id}`, JSON.stringify(value));
  }

  let reading: Promise<void> | null = null;
  let again = false;
  /** Reads what changed in the vault, here or by others. */
  function refresh(): Promise<void> {
    if (reading) {
      again = true;
      return reading;
    }
    reading = (async () => {
      do {
        again = false;
        await readVault();
      } while (again);
    })().finally(() => (reading = null));
    return reading;
  }

  async function readVault(): Promise<void> {
    const own = vault;
    if (!own) return;
    let next: Overview | null;
    try {
      next = await api.readVault(own.id, overview?.version ?? null);
    } catch (thrown) {
      if (vault === own) tell(errorMessage(thrown));
      return;
    }
    if (vault !== own || !next) return;
    const before = new Map((overview?.entries ?? []).map((entry) => [entry.path, entry.modified]));
    const changed = new Set(next.entries.filter((entry) => before.get(entry.path) !== entry.modified).map((entry) => entry.path));
    const paths = new Set(next.entries.map((entry) => entry.path));
    for (const path of before.keys()) if (!paths.has(path)) changed.add(path);
    overview = next;
    resolve = createResolver(next.entries.filter((entry) => !entry.folder).map((entry) => entry.path));
    images = new Map();
    for (const { pane } of tabs) {
      if (!pane) continue;
      // Its own text is in the editor already; other notes can be shown in it.
      if ([...changed].some((path) => path !== pane.path())) pane.relink();
      void pane.refresh();
    }
    if (waiting) openAgain(waiting, paths);
    else draw();
    if (!search.element.hidden) search.refresh();
  }

  /** Makes notes again that are gone, as something was typed in them that was never saved. */
  function bringBack(lost: string[]): Promise<boolean> {
    return attempt(async () => {
      const own = vault!.id;
      for (const path of lost) {
        await api.createNote(own, path, draftOf(own, path)!);
        forgetDrafts(own, path);
      }
      if (vault?.id !== own) return;
      await refresh();
      for (const path of lost) addTab(path);
      draw();
      keepVault();
      tell(`Gone meanwhile, and made again with what you had typed: ${lost.join(", ")}`);
    });
  }

  function openAgain(before: Kept, paths: Set<string>): void {
    waiting = null;
    const open = new Set(tabs.map((tab) => tab.pane?.path()));
    for (const path of before.tabs) if (paths.has(path) && !open.has(path)) addTab(path);
    restoring = false;
    const lost = before.tabs.filter((path) => !paths.has(path) && draftOf(vault!.id, path) !== null);
    if (lost.length) void bringBack(lost);
    // Whoever has begun to write meanwhile goes on.
    const last = active ? null : (tabs.find((tab) => tab.pane?.path() === before.active) ?? tabs[0]);
    if (last) select(last);
    else {
      draw();
      keepVault();
    }
  }

  /** Nothing typed may get lost. False when a note could not be saved. */
  async function flushAll(): Promise<boolean> {
    const saved = await Promise.all(tabs.map((tab) => tab.pane?.flush() ?? true));
    const failed = tabs.find((_, index) => !saved[index]);
    if (failed) {
      select(failed);
      tell("This note is not saved yet. Decide what to keep first.");
    }
    return !failed;
  }

  async function chooseVault(next: Vault | null): Promise<void> {
    if (!(await flushAll())) return;
    restoring = true;
    for (const tab of tabs) dispose(tab);
    tabs = [];
    active = null;
    vault = next;
    overview = null;
    images = new Map();
    kept.vault = next?.id ?? null;
    keep();
    search.clear();
    const state = next ? remembered<Kept>(`carson-notes.vault:${next.id}`, { tabs: [], active: null, expanded: [] }) : null;
    waiting = state;
    expanded = state?.expanded ?? [];
    tree.setExpanded(expanded);
    drawVault();
    draw();
    restoring = next !== null;
    await refresh();
  }

  async function added(next: Vault | null): Promise<void> {
    if (!next) return;
    vaults = await api.listVaults();
    await chooseVault(vaults.find((item) => item.id === next.id) ?? next);
  }

  function createVault(): void {
    const name = h("input", { type: "text", testid: "vault-name", autocomplete: "off", spellcheck: "false" });
    const elsewhere = h("input", { type: "checkbox", testid: "vault-elsewhere" });
    openDialog(root, {
      title: "Create vault",
      body: h(
        "div",
        { class: "dialog-body" },
        field("Name", name),
        h("label", { class: "check" }, elsewhere, "Choose where to put it"),
        h("p", { class: "changes-note", text: "Otherwise it goes to “Carson Notes” in your home folder." }),
      ),
      submitLabel: "Create",
      async onSubmit() {
        const made = await api.createVault(name.value, elsewhere.checked);
        if (!made) return "No folder was chosen.";
        await added(made);
        return null;
      },
    });
  }

  const openVault = (): Promise<boolean> => attempt(async () => added(await api.openVault()));

  function importVaults(): void {
    openImport(root, api, (imported) => {
      const first = imported.find((item) => item.vault)?.vault ?? null;
      const skipped = imported.flatMap((item) => item.skipped.map((path) => `${item.name}/${path}`));
      void added(first).then(() => {
        if (skipped.length) tell(`These lead to other places and were not copied: ${skipped.join(", ")}`);
      });
    });
  }

  function vaultMenu(anchor: HTMLElement): void {
    const items: MenuItem[] = vaults.map((item) => ({
      label: item.id === vault?.id ? `✓ ${item.name}` : item.name,
      testid: "choose-vault",
      run: () => void (item.id !== vault?.id && chooseVault(item)),
    }));
    items.push(
      { label: "Create vault…", testid: "create-vault", run: createVault },
      { label: "Open folder as vault…", testid: "open-vault", run: () => void openVault() },
      { label: "Import from Obsidian…", testid: "import-obsidian", run: importVaults },
    );
    if (vault) items.push({ label: `Take “${vault.name}” off the list…`, testid: "remove-vault", run: removeVault });
    openMenu(root, anchor, items);
  }

  function removeVault(): void {
    const own = vault;
    if (!own) return;
    openDialog(root, {
      title: `Take “${own.name}” off the list?`,
      body: h("p", { class: "dialog-body", text: `The notes stay where they are: ${own.path}` }),
      submitLabel: "Take off the list",
      async onSubmit() {
        if (!(await flushAll())) return "A note is not saved yet.";
        await api.removeVault(own.id);
        localStorage.removeItem(`carson-notes.vault:${own.id}`);
        vaults = await api.listVaults();
        await chooseVault(vaults[0] ?? null);
        return null;
      },
    });
  }

  // ---------- tabs ----------

  const links: Links = {
    resolve: (source, target, wiki) => resolve(source, target, wiki),
    open: (source, link, wiki) => void openLink(source, link.target, link.anchor, wiki),
    openUrl: (url) => void attempt(() => api.openUrl(url)),
    openTag: searchTag,
    readNote: async (path) => {
      const open = tabs.find((tab) => tab.pane?.path() === path)?.pane;
      return open?.text() || (await api.readNote(vault!.id, path)).text;
    },
    readImage(path) {
      let image = images.get(path);
      if (!image) {
        image = api.readAttachment(vault!.id, path).then((bytes) => dataUrl(bytes, path));
        images.set(path, image);
      }
      return image;
    },
  };

  function addTab(path: string): Tab {
    const pane = createNotePane({
      api,
      vault: vault!.id,
      path,
      mode: kept.mode,
      links,
      suggestions: {
        files() {
          const aliases = new Map(overview?.notes.map((note) => [note.path, note.aliases]));
          return (overview?.entries ?? []).filter((entry) => !entry.folder).map(({ path: file }) => ({ path: file, aliases: aliases.get(file) ?? [] }));
        },
        tags: () => [...new Set(overview?.notes.flatMap((note) => note.tags))].sort(),
        resolve: links.resolve,
        readNote: links.readNote,
      },
      onMode(mode) {
        kept.mode = mode;
        keep();
      },
      onText() {
        if (active !== tab) return;
        window.clearTimeout(outlineTimer);
        outlineTimer = window.setTimeout(outline, OUTLINE_MS);
      },
      onSaved: () => void refresh(),
    });
    const tab: Tab = { id: nextId, pane, graph: null };
    nextId += 1;
    tabs.push(tab);
    return tab;
  }

  /** Those that were opened again are read once they are looked at. */
  const started = new WeakSet<NotePane>();

  function select(tab: Tab): void {
    active = tab;
    draw();
    keepVault();
    const { pane } = tab;
    if (!pane) return;
    tree.reveal(pane.path());
    if (started.has(pane)) {
      pane.focus();
      return;
    }
    started.add(pane);
    void pane.start().then(() => {
      if (active !== tab) return;
      pane.focus();
      outline();
    });
  }

  function dispose(tab: Tab): void {
    tab.pane?.dispose();
    tab.graph?.dispose();
  }

  function removeTab(tab: Tab): void {
    const index = tabs.indexOf(tab);
    if (index < 0) return;
    dispose(tab);
    tabs.splice(index, 1);
    if (active !== tab) {
      drawTabs();
      keepVault();
      return;
    }
    active = null;
    const next = tabs[Math.min(index, tabs.length - 1)];
    if (next) select(next);
    else {
      draw();
      keepVault();
    }
  }

  async function closeTab(tab: Tab): Promise<void> {
    if (await (tab.pane?.flush() ?? true)) {
      removeTab(tab);
      return;
    }
    select(tab);
    openDialog(root, {
      title: "Close without saving?",
      body: h("p", { class: "dialog-body", text: "This note could not be saved. What you typed last would be lost." }),
      submitLabel: "Close without saving",
      async onSubmit() {
        removeTab(tab);
        return null;
      },
    });
  }

  async function openNote(path: string, place?: number | string): Promise<void> {
    const tab = tabs.find((item) => item.pane?.path() === path) ?? addTab(path);
    select(tab);
    if (place !== undefined) tab.pane!.reveal(place);
  }

  async function openFile(path: string): Promise<void> {
    if (isNote(path)) await openNote(path);
    else await attempt(() => api.revealEntry(vault!.id, path));
  }

  function openGraph(): void {
    let tab = tabs.find((item) => item.graph);
    if (!tab) {
      tab = { id: nextId, pane: null, graph: createGraph((path) => void openNote(path)) };
      nextId += 1;
      tabs.push(tab);
    }
    select(tab);
  }

  async function openLink(source: string, target: string, anchor: string, wiki: boolean): Promise<void> {
    const path = resolve(source, target, wiki);
    if (path !== null) {
      if (isNote(path)) await openNote(path, anchor || undefined);
      else await openFile(path);
      return;
    }
    if (OTHER_FILE.test(target)) {
      tell(`“${target}” was not found.`);
      return;
    }
    const name = isNote(target) ? target : `${target}.md`;
    const parts = wiki || name.startsWith("/") ? [] : parentOf(source).split("/").filter(Boolean);
    for (const part of name.split("/")) {
      if (part === "..") parts.pop();
      else if (part && part !== ".") parts.push(part);
    }
    await makeNote(parts.join("/"), "");
  }

  // ---------- making, moving and deleting ----------

  function makeNote(path: string, text: string): Promise<boolean> {
    return attempt(async () => {
      await api.createNote(vault!.id, path, text);
      await refresh();
      await openNote(path);
    });
  }

  function askName(title: string, label: string, value: string, submitLabel: string, onName: (name: string) => Promise<void>): void {
    const input = h("input", { type: "text", testid: "entry-name", value, autocomplete: "off", spellcheck: "false" });
    openDialog(root, {
      title,
      body: h("div", { class: "dialog-body" }, field(label, input)),
      submitLabel,
      async onSubmit() {
        const name = input.value.trim();
        if (!name) return "Enter a name.";
        await onName(name);
        return null;
      },
    });
    input.select();
  }

  const newNote = (folder: string): void => {
    if (!vault) return;
    askName("New note", folder ? `Name, in ${folder}` : "Name", "", "Create", async (name) => {
      const path = inFolder(folder, isNote(name) ? name : `${name}.md`);
      await api.createNote(vault!.id, path, "");
      await refresh();
      await openNote(path);
    });
  };

  const newFolder = (folder: string): void => {
    if (!vault) return;
    askName("New folder", folder ? `Name, in ${folder}` : "Name", "", "Create", async (name) => {
      await api.createFolder(vault!.id, inFolder(folder, name));
      if (folder && !expanded.includes(folder)) tree.setExpanded((expanded = [...expanded, folder]));
      await refresh();
    });
  };

  /** Moves or renames. The links to it are changed too, so everything has to be saved before. */
  async function moveEntry(from: string, to: string): Promise<void> {
    if (!vault || from === to) return;
    if (!(await flushAll())) throw "A note is not saved yet.";
    const { failed } = await api.moveEntry(vault.id, from, to);
    const moved = (path: string): string => (path === from ? to : path.startsWith(`${from}/`) ? to + path.slice(from.length) : path);
    for (const { pane } of tabs) if (pane && moved(pane.path()) !== pane.path()) pane.move(moved(pane.path()));
    expanded = expanded.map(moved);
    tree.setExpanded(expanded);
    keepVault();
    await refresh();
    if (failed.length) tell(`Links in these notes could not be changed: ${failed.join(", ")}`);
  }

  const move = (from: string, to: string): Promise<boolean> => attempt(() => moveEntry(from, to));

  function rename(path: string): void {
    const note = isNote(path);
    askName("Rename", "Name", titleOf(path), "Rename", async (name) => {
      if (name.includes("/")) throw "A name cannot contain /.";
      const ending = note && !isNote(name) ? path.slice(-3) : "";
      await moveEntry(path, inFolder(parentOf(path), name + ending));
    });
  }

  function remove(entry: { path: string; folder: boolean }): void {
    const { path } = entry;
    openDialog(root, {
      title: `Move “${titleOf(path)}” to the Trash?`,
      body: h("p", { class: "dialog-body", text: entry.folder ? "Everything in the folder goes with it." : "Links to it stay in the other notes." }),
      submitLabel: "Move to Trash",
      async onSubmit() {
        const own = tabs.filter((tab) => tab.pane && (tab.pane.path() === path || tab.pane.path().startsWith(`${path}/`)));
        // What was typed last goes to the Trash as well.
        const saved = await Promise.all(own.map((tab) => tab.pane!.flush()));
        if (saved.includes(false)) return "A note is not saved yet. Decide what to keep first.";
        await api.deleteEntry(vault!.id, path);
        forgetDrafts(vault!.id, path);
        for (const tab of own) removeTab(tab);
        await refresh();
        return null;
      },
    });
  }

  function treeMenu(entry: Entry | null, anchor: HTMLElement, point: { x: number; y: number }): void {
    if (!vault) return;
    const items: MenuItem[] = [];
    if (!entry || entry.folder) {
      const folder = entry?.path ?? "";
      items.push(
        { label: "New note…", testid: "menu-new-note", run: () => newNote(folder) },
        { label: "New folder…", testid: "menu-new-folder", run: () => newFolder(folder) },
      );
    }
    if (entry) {
      items.push(
        { label: "Rename…", testid: "menu-rename", run: () => rename(entry.path) },
        { label: "Show in Finder", testid: "menu-reveal", run: () => void attempt(() => api.revealEntry(vault!.id, entry.path)) },
        { label: "Move to Trash…", testid: "menu-delete", run: () => remove(entry) },
      );
    }
    openMenu(root, anchor, items, point);
  }

  // ---------- daily notes and templates ----------

  function openDaily(): Promise<boolean> {
    return attempt(async () => {
      if (!vault) return;
      const habits = await api.readHabits(vault.id);
      const now = new Date();
      const path = `${inFolder(habits.daily_folder, formatDate(habits.daily_format, now))}.md`;
      const known = overview?.entries.find((entry) => fold(entry.path) === fold(path));
      if (known) {
        await openNote(known.path);
        return;
      }
      const template = habits.daily_template ? resolve("", habits.daily_template, true) : null;
      const text = template ? fillTemplate(await links.readNote(template), titleOf(path), now) : "";
      await api.createNote(vault.id, path, text);
      await refresh();
      await openNote(path);
    });
  }

  function insertTemplate(): Promise<boolean> {
    return attempt(async () => {
      const pane = active?.pane;
      if (!vault || !pane) return;
      const habits = await api.readHabits(vault.id);
      const folder = habits.template_folder;
      const templates = (overview?.notes ?? []).filter((note) => fold(note.path).startsWith(`${fold(folder)}/`));
      if (!templates.length) {
        tell(`There are no templates yet. Put notes into the folder “${folder}” to use them as templates.`);
        return;
      }
      openFinder(root, {
        title: "Insert template",
        placeholder: "Name of the template",
        query: "",
        delay: 0,
        search: async (query) => ({
          sections: [
            {
              title: null,
              items: bestMatches(templates, plain(query), (note) => plain(titleOf(note.path)), MAX_FOUND).map(({ path }) => ({
                text: titleOf(path),
                detail: parentOf(path),
                open: () => void attempt(async () => pane.insert(fillTemplate(await links.readNote(path), titleOf(pane.path()), new Date(), habits))),
              })),
            },
          ],
        }),
      });
    });
  }

  // ---------- finding by name, and commands ----------

  function goTo(): void {
    if (!vault) return;
    const modified = new Map(overview?.entries.map((entry) => [entry.path, entry.modified]));
    const notes = [...(overview?.notes ?? [])].sort((a, b) => modified.get(b.path)! - modified.get(a.path)!);
    const names = notes.flatMap((note) => [titleOf(note.path), ...note.aliases].map((name) => ({ name, path: note.path })));
    openFinder(root, {
      title: "Go to note",
      placeholder: "Name of a note, or of a new one",
      query: "",
      delay: 0,
      async search(query) {
        const text = query.trim();
        const found = text ? bestMatches(names, plain(text), ({ name }) => plain(name), MAX_FOUND) : names.slice(0, MAX_FOUND);
        const exact = names.some(({ name }) => fold(name) === fold(text));
        const make = { text: `Make “${text}”`, detail: "New note", open: () => void makeNote(isNote(text) ? text : `${text}.md`, "") };
        return {
          sections: [
            {
              title: null,
              items: found.map(({ name, path }) => ({
                text: name,
                detail: name === titleOf(path) ? parentOf(path) : path,
                open: () => void openNote(path),
              })),
            },
            { title: null, items: text && !exact ? [make] : [] },
          ],
        };
      },
    });
  }

  function commands(): Array<{ label: string; keys: string; run(): void }> {
    const pane = active?.pane;
    const inVault = [
      { label: "Go to note", keys: "⌘O", run: goTo },
      { label: "New note", keys: "⌘N", run: () => newNote("") },
      { label: "New folder", keys: "", run: () => newFolder("") },
      { label: "Search in all notes", keys: "⇧⌘F", run: () => showLeft("search") },
      { label: "Open today's note", keys: "", run: () => void openDaily() },
      { label: "Open graph view", keys: "", run: openGraph },
      { label: "Take this vault off the list", keys: "", run: removeVault },
    ];
    const inNote = pane
      ? [
          ...(Object.keys(MODES) as Mode[])
            .filter((mode) => mode !== pane.mode())
            .map((mode) => ({ label: `Show as ${MODES[mode]}`, keys: mode === "reading" || pane.mode() === "reading" ? "⌘E" : "", run: () => pane.setMode(mode) })),
          { label: "Insert template", keys: "", run: () => void insertTemplate() },
          { label: "Rename this note", keys: "", run: () => rename(pane.path()) },
          { label: "Show this note in Finder", keys: "", run: () => void attempt(() => api.revealEntry(vault!.id, pane.path())) },
          { label: "Move this note to the Trash", keys: "", run: () => remove({ path: pane.path(), folder: false }) },
        ]
      : [];
    return [
      ...inNote,
      ...(vault ? inVault : []),
      ...vaults.filter((item) => item.id !== vault?.id).map((item) => ({ label: `Switch to vault ${item.name}`, keys: "", run: () => void chooseVault(item) })),
      { label: "Create vault", keys: "", run: createVault },
      { label: "Open folder as vault", keys: "", run: () => void openVault() },
      { label: "Import from Obsidian", keys: "", run: importVaults },
      { label: "Settings and AI access", keys: "", run: () => openSettings(root, api) },
    ];
  }

  function openCommands(): void {
    const all = commands();
    openFinder(root, {
      title: "Commands",
      placeholder: "What to do",
      query: "",
      delay: 0,
      search: async (query) => ({
        sections: [
          {
            title: null,
            items: bestMatches(all, query.trim(), (command) => command.label, MAX_FOUND).map(({ label, keys, run }) => ({ text: label, detail: keys, open: run })),
          },
        ],
      }),
    });
  }

  // ---------- keys, and changes by others ----------

  document.addEventListener(
    "keydown",
    (event) => {
      if (!event.metaKey || event.ctrlKey || event.altKey || root.querySelector(".overlay")) return;
      const key = `${event.shiftKey ? "shift+" : ""}${event.key.toLowerCase()}`;
      const pane = active?.pane;
      const actions: Record<string, (() => void) | null> = {
        o: goTo,
        p: openCommands,
        n: () => newNote(""),
        e: pane ? () => pane.setMode(pane.mode() === "reading" ? "live" : "reading") : null,
        // Without a tab the menu may have it, which hides the window.
        w: active ? () => void closeTab(active!) : null,
        "shift+f": () => showLeft("search"),
      };
      const run = Object.hasOwn(actions, key) ? actions[key] : null;
      if (!run) return;
      event.preventDefault();
      event.stopPropagation();
      run();
    },
    true,
  );
  // The menu of the web view offers to reload the page.
  root.addEventListener("contextmenu", (event) => {
    if (!(event.target as Element).closest(".cm-content, input, .note-reading")) event.preventDefault();
  });
  window.addEventListener("focus", () => void refresh());
  window.addEventListener("blur", () => tabs.forEach((tab) => void tab.pane?.flush()));
  window.setInterval(() => {
    if (!document.hidden) void refresh();
  }, POLL_MS);

  showLeft("files");
  drawVault();
  draw();
  void attempt(async () => {
    vaults = await api.listVaults();
    await chooseVault(vaults.find((item) => item.id === kept.vault) ?? vaults[0] ?? null);
  });
}
