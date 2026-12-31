import { errorMessage } from "../api";
import { openConfirmDialog, openNameDialog } from "../bookmarkDialogs";
import { findByFocusKey, focusKey, h } from "../dom";
import { type AgentView, renderAgents } from "./agents";
import type { Chat, CliApi, Commit, CommitFile, Entry, Place, Project, Space, SpaceKind, Target, Tool } from "./api";
import { moveBookmarks, openBookmarks } from "./bookmarks";
import type { CurlPane } from "./curl/pane";
import { createCurlPlugin, SAMPLES } from "./curl/plugin";
import { type DbSource, tableLabel } from "./database/api";
import { type ConsolePane, createConsolePane } from "./database/consoleTab";
import { createDataPane, type DataPane } from "./database/dataTab";
import { createDatabasePanel, renderSource } from "./database/panel";
import { usagesIn } from "./declarations";
import { createDiffPane } from "./diffTab";
import { autoSaves, type CodeMenu, createFilePane, type FilePane, keptDrafts, type MarginEvents, moveDrafts } from "./editor";
import { createFilesPanel, isWithin, parentOf } from "./files";
import { createGitPanel } from "./git";
import { createChatHistory } from "./history";
import { openImportDialog } from "./importChats";
import type { PlaceInFile } from "./links";
import { type MenuItem, openMenu } from "./menu";
import type { SymbolAt, SymbolGoal } from "./navigation";
import type { SidePanel } from "./panel";
import { createHistory, type Visit } from "./places";
import type { Plugin, SourceAnswer } from "./plugins/api";
import { asksName, fits, type NewEntry, newEntry } from "./plugins/create";
import { createInstalled, isChecked, setChecked, type StartCommand } from "./plugins/installed";
import { applyLook, chooseLook, chosenLook, onLook } from "./plugins/look";
import { createRegistry } from "./plugins/registry";
import { openSettings } from "./plugins/settings";
import { reorder } from "./reorder";
import { createResizer } from "./resize";
import { openEverywhere, openSymbolList, openTextSearch } from "./search";
import { firstTarget, keyOf, renderSpaces, sameTarget } from "./spaces";
import { cleanTitle, renderTabs, type TabKind, TOOLS, type TabView, tabTitle, toolIcon } from "./tabs";
import { createTerminalPane, type PaneState, type TerminalPane } from "./terminal";

interface Tab extends TabView {
  pane: TerminalPane & Partial<Pick<FilePane, "refresh" | "reload" | "move" | "reveal" | "text" | "refreshPlugins" | "showProblems" | "autoSave" | "reformat" | "refreshStyle" | "refreshAuthors" | "position" | "viewMenu"> & Pick<DataPane, "view"> & Pick<ConsolePane, "disconnected"> & Pick<CurlPane, "offer" | "rename">>;
  /** The file in the editor. */
  path: string | null;
  /** The file whose changes it shows. */
  diff?: string;
  /** The chat of an agent: the one it went on with, or the one it is in as far as that is known. */
  chat?: string;
  /** What an agent did when it was last asked for its chat. */
  asked?: PaneState;
  /** The plugin whose command it runs, or that found its code. */
  plugin?: string;
  /** What that plugin calls the code of a library in it. */
  library?: string;
  /** The table or the console of a database, or the request of CarsonCurl. */
  place?: string;
  /** The connection to that database. */
  source?: DbSource;
  /** Makes what the tab shows anew, for a connection that was changed. */
  open?: OpenPlace;
  /** It begins when it is shown, and not before: that would connect, or start an agent. */
  asleep?: boolean;
}

/** What a button at the top right shows. */
interface RightView {
  id: string;
  label: string;
  panel: SidePanel;
}

/** The tabs of one project. */
interface Group {
  target: Target;
  tabs: Tab[];
  active: number | null;
}

/** An agent as it is kept for the next start of the app. */
interface KeptAgent extends Target {
  tool: Tool;
  chat?: string;
  title: string | null;
}

/** A tab, which can be opened again when it was a file. */
type Stop = Pick<Tab, "id" | "path"> & { target: Target | null };

type OpenPlace = (source: DbSource) => { title: string; pane: Tab["pane"] };

/** What the row of tabs shows. */
type View = Pick<Group, "tabs" | "active">;

const RIGHT_KEY = "carson-cli.changes";
const AGENTS_KEY = "carson-cli.agents";
const AGENTS_REFRESH_MS = 1000;
const AGENTS_KEEP_MS = 5000;
const FILE_REFRESH_MS = 3000;
const AUTO_SAVE_MS = 5000;
/** Two taps of Shift within this time open the search. */
const DOUBLE_TAP_MS = 400;
/** How long a compiler may take for a name when the search in the project has a good guess. */
const EXACT_MS = 2000;

const isAgent = (tab: TabView): boolean => !["shell", "file", "diff", "history", "table", "console", "curl", "task"].includes(tab.tool);

/** A file, or its changes. */
const isCode = ({ tool }: TabView): boolean => tool === "file" || tool === "diff";

function targetOf(key: string): Target {
  const slash = key.indexOf("/");
  return { spaceId: Number(key.slice(0, slash)), project: key.slice(slash + 1) || null };
}

function findProject(spaces: Space[], target: Target | null): Project | null {
  const space = spaces.find((item) => item.id === target?.spaceId);
  if (!space || !target) return null;
  return target.project === null ? space : (space.projects.find((item) => item.name === target.project) ?? null);
}

export function createCliApp(
  root: HTMLElement,
  api: CliApi,
  createPane: typeof createTerminalPane = createTerminalPane,
  createFile: typeof createFilePane = createFilePane,
): { ready: Promise<void> } {
  let spaces: Space[] = [];
  let selected: Target | null = null;
  let error: string | null = null;
  const collapsed = new Set<number>();
  /** By project. Terminals keep running while another tab or project is shown. */
  const groups = new Map<string, Group>();
  /** Tabs of databases and requests that come first in every project, until they are unpinned or closed. */
  let pinnedTabs: Tab[] = [];
  /** Stands in while no project is chosen: pinned tabs are shown then too. */
  const noProject: View = { tabs: [], active: null };
  let tools: Tool[] = ["shell"];
  let lastTab = 0;
  let side: "spaces" | "agents" = "spaces";
  let agents: AgentView[] = [];
  /** The agents of the last time are back. Before that, they must not be overwritten. */
  let restored = false;
  /** What Paste in Files copies. */
  let copied: Place | null = null;
  /** Counts the right clicks in Files. */
  let lastFileMenu = 0;
  /** The pinned projects can be dragged. */
  let arranging = false;
  /** Something is being dragged; drawing the window again would take it out of the user's hand. */
  let dragging = false;
  /** The tab that was scrolled to last, and how far the tabs were scrolled then. */
  let shownTab: number | null = null;
  let shownAt = 0;
  const visits = createHistory<Stop>((a, b) => a.id === b.id || (a.path !== null && a.path === b.path && sameTarget(a.target, b.target)));
  /** Going back is not a visit of its own. */
  let stepping = false;

  // Stays in the page while the list below is drawn again: replacing it would break typing with an input method.
  const search = h("input", {
    type: "search",
    class: "space-search",
    testid: "space-search",
    placeholder: "Search projects",
    "aria-label": "Search projects",
    autocomplete: "off",
    spellcheck: "false",
    on: { input: () => renderSidebar() },
  });
  const addSpace = h("button", {
    type: "button",
    class: "icon-button",
    testid: "add-space",
    "aria-label": "Add space",
    text: "＋",
    on: { click: () => addMenu(addSpace) },
  });
  const sideTabs = h("div", { class: "side-tabs", role: "tablist" });
  const searchRow = h("div", { class: "search-row" }, search, addSpace);
  const sideList = h("div", { class: "spaces" });
  const sidebar = h(
    "aside",
    { class: "sidebar" },
    h("div", { class: "window-buttons", "data-tauri-drag-region": true }),
    sideTabs,
    searchRow,
    sideList,
  );
  const tabBar = h("div", { class: "titlebar", "data-tauri-drag-region": true });
  const header = h("header", { class: "panel-header" });
  const noticeText = h("span", { role: "alert", testid: "notice" });
  const notice = h(
    "div",
    { class: "notice closable", hidden: true },
    noticeText,
    h("button", {
      type: "button",
      class: "icon-button",
      testid: "close-notice",
      title: "Close",
      "aria-label": "Close this message",
      text: "×",
      on: {
        click() {
          error = null;
          render();
          currentTab()?.pane.focus();
        },
      },
    }),
  );
  // Terminals live here and are never re-rendered: moving one in the page would redraw it.
  const stage = h("div", { class: "stage" });
  const emptyTop = h("div", { class: "empty-top" });
  // Like the terminals, not drawn again each time: that would lose the place in a long list.
  const pastChats = createChatHistory(api, openChat, importChats, chatMenu);
  const empty = h("div", { class: "empty", testid: "empty" }, emptyTop, pastChats.element);
  const host = h("div");
  const files = createFilesPanel(api, (path) => openFile(path), fileMenu);
  const git = createGitPanel(
    api,
    host,
    () => {
      void reload();
      void files.refresh();
      void currentTab()?.pane.refresh?.();
      for (const tab of allTabs()) tab.pane.refreshAuthors?.();
    },
    (branch) => {
      // Switched in a terminal; the list on the left still shows the old one.
      if (branch !== findProject(spaces, selected)?.branch) void reload();
    },
    openDiff,
  );
  const databases = createDatabasePanel(api, host, {
    openTable,
    openConsole,
    unlessChanged: unlessDatabaseChanged,
    renew: renewDatabaseTabs,
    close: (ids) => removeTabs(databaseTabs(ids)),
    disconnected(id) {
      for (const tab of databaseTabs([id])) tab.pane.disconnected?.();
    },
  });
  const curl = createCurlPlugin(api, {
    element: host,
    selected: () => selected,
    select,
    isListed: (target) => findProject(spaces, target) !== null,
    currentPath: () => currentTab()?.path ?? null,
    openText: (target, path) => fileTab(target, path)?.pane.text?.() ?? null,
    openFile,
    tabs: (target) => (target ? tabsIn(groups.get(keyOf(target)) ?? noProject) : allTabs()),
    addTab: (target, create) => addTab(target, "curl", null, create),
    selectTab,
    showPanel() {
      // Whoever closed the right side wants the room.
      if (rightView) showRight("curl");
    },
    report(message) {
      error = message;
      if (message !== null) render();
    },
  });
  const builtIn = [curl];
  const plugins = createRegistry(builtIn);
  const installed = createInstalled(api, {
    open: openCommand,
    showProblems(target, path, problems, complete) {
      fileTab(target, path)?.pane.showProblems?.(problems, complete);
    },
    isSaved: async (target, path) => !(await fileTab(target, path)?.pane.isBusy()),
    report(message) {
      error = message;
      render();
    },
    nameOf: (target) => findProject(spaces, target)?.name ?? target.project ?? "",
    addPanel: (element) => right.append(element),
  });
  const coreViews: RightView[] = [
    { id: "files", label: "Files", panel: files },
    { id: "git", label: "Git", panel: git },
    { id: "databases", label: "DB", panel: databases },
  ];
  /** Without those of plugins that are off. */
  const rightViews = (): RightView[] => {
    const added = installed.views();
    return [...added.filter(({ first }) => first), ...coreViews, ...plugins.enabled(), ...added.filter(({ first }) => !first)];
  };
  const right = h(
    "aside",
    { class: "changes", "aria-label": "Project", hidden: true },
    ...[...coreViews, ...builtIn].map(({ panel }) => panel.element),
  );
  /** Nothing when the right side is closed. */
  let rightView: string | null = null;
  const work = h("div", { class: "work" }, h("div", { class: "panel" }, header, stage, empty), right);
  sidebar.append(
    createResizer({
      label: "Resize Spaces",
      testid: "resize-spaces",
      panel: sidebar,
      edge: "right",
      variable: "--spaces-width",
      min: 180,
      max: 520,
    }),
  );
  right.append(
    createResizer({
      label: "Resize the right side",
      testid: "resize-changes",
      panel: right,
      edge: "left",
      variable: "--changes-width",
      min: 240,
      max: 1200,
    }),
  );
  root.replaceChildren(sidebar, h("main", { class: "main" }, tabBar, notice, work), host);

  function showRight(next: string | null): void {
    // It can be the one of a plugin that is off by now.
    rightView = next === null || rightViews().some(({ id }) => id === next) ? next : "git";
    right.hidden = rightView === null;
    for (const { id, panel } of [...coreViews, ...builtIn, ...installed.views()]) panel.setOpen(id === rightView);
  }

  async function loadPlugins(): Promise<void> {
    let list: Plugin[];
    try {
      list = await api.listPlugins();
    } catch {
      // They stay as they were, which is on at the start. Settings says what is wrong.
      return;
    }
    plugins.update(list);
    installed.update(list);
    await applyLook(api, list);
  }

  /** Shows the window with the plugins as they are now. */
  async function refreshPlugins(): Promise<void> {
    await loadPlugins();
    for (const tab of allTabs()) tab.pane.refreshPlugins?.(installed.isOn);
    showRight(rightView);
    render();
  }

  /** The tabs that a plugin has, whether it came with the app or was installed. */
  const tabsOf = (id: string): Tab[] => allTabs().filter((tab) => tab.tool === id || tab.plugin === id);

  async function turnPlugin(id: string, enabled: boolean): Promise<void> {
    await api.setPluginEnabled(id, enabled);
    if (!enabled) removeTabs(tabsOf(id));
    await refreshPlugins();
  }

  async function removePlugin(id: string): Promise<void> {
    await api.removePlugin(id);
    removeTabs(tabsOf(id));
    await refreshPlugins();
  }

  async function installPlugin(token: string): Promise<void> {
    await api.installPlugin(token);
    await refreshPlugins();
  }

  function showSettings(): void {
    const project = findProject(spaces, selected);
    openSettings(host, {
      list: api.listPlugins,
      unsaved: unsavedOf,
      turn: turnPlugin,
      prepare: api.preparePlugin,
      install: installPlugin,
      remove: removePlugin,
      look: chosenLook,
      async choose(look) {
        chooseLook(look);
        await refreshPlugins();
      },
      styled() {
        for (const tab of allTabs()) tab.pane.refreshStyle?.();
      },
      checks: () =>
        project && installed.hasChecks()
          ? { project: project.name, on: isChecked(project.path), turn: (on) => setChecked(project.path, on) }
          : null,
    });
  }

  /** Runs the command of a plugin in a tab of its own. */
  function openCommand(target: Target, plugin: string, title: string, start: StartCommand): void {
    error = null;
    const tab = addTab(target, "task", null, () => createPane(api, target, "shell", () => {}, undefined, start, openPlaces));
    Object.assign(tab, { plugin, title });
    render();
  }

  async function unsavedOf(id: string): Promise<string[]> {
    const tabs = tabsOf(id);
    const busy = await Promise.all(tabs.map((tab) => tab.pane.isBusy()));
    return tabs.filter((_, index) => busy[index]).map((tab) => tabTitle(tab).replace(/ ●$/, ""));
  }

  const currentGroup = (): Group | undefined => (selected ? groups.get(keyOf(selected)) : undefined);
  const currentTab = (): Tab | undefined => {
    const view = currentGroup() ?? noProject;
    return tabsIn(view).find((tab) => tab.id === view.active);
  };
  const tabsIn = ({ tabs }: View): Tab[] => [...pinnedTabs, ...tabs];
  const allTabs = (): Tab[] => [...pinnedTabs, ...Array.from(groups.values()).flatMap(({ tabs }) => tabs)];
  /** Where the user is now. */
  function visit(): Visit<Stop> | null {
    const tab = currentTab();
    return tab ? { place: { id: tab.id, path: tab.path, target: selected }, ...(tab.pane.position?.() ?? { line: 1, column: 1 }) } : null;
  }

  /** Before something else is shown, so that Cmd+[ leads back. */
  function remember(): void {
    if (!stepping) visits.leave(visit());
  }

  /** Back to where the user was, or forward again. */
  function step(by: -1 | 1): void {
    stepping = true;
    visits.step(by, visit(), ({ place: { id, path, target }, line, column }) => {
      if (target && !findProject(spaces, target)) return false;
      if (findTab(id)) selectTab(id);
      else if (path !== null && target) {
        select(target);
        openFile(path);
      } else return false;
      if (currentTab()?.pane.position) currentTab()!.pane.reveal?.(line, column);
      return true;
    });
    stepping = false;
  }

  const margin: MarginEvents = {
    canStop: (path) => installed.canStop(path),
    menu(items, anchor, point) {
      if (!host.hasChildNodes()) openMenu(host, anchor, items, point);
    },
    listBookmarks: showBookmarks,
  };

  function showBookmarks(): void {
    if (selected && !host.hasChildNodes()) openBookmarks(host, selected, openFile);
  }

  const databaseTabs = (ids: number[]): Tab[] =>
    allTabs().filter((tab) => tab.source !== undefined && ids.includes(tab.source.connection.id));

  const fileTab = (target: Target, path: string): Tab | undefined =>
    groups.get(keyOf(target))?.tabs.find((tab) => tab.path === path);

  /** A pinned tab has no group. */
  function findTab(id: number): { group: Group | null; tab: Tab } | null {
    const pinned = pinnedTabs.find((tab) => tab.id === id);
    if (pinned) return { group: null, tab: pinned };
    for (const group of groups.values()) {
      const tab = group.tabs.find((item) => item.id === id);
      if (tab) return { group, tab };
    }
    return null;
  }

  /** Agents that have not ended, in all projects. */
  const agentTabs = (): Array<{ target: Target; tab: Tab }> =>
    Array.from(groups.values()).flatMap(({ target, tabs }) =>
      tabs.filter((tab) => isAgent(tab) && tab.pane.state() !== "ended").map((tab) => ({ target, tab })),
    );

  function viewAgents(): AgentView[] {
    const active = currentTab();
    return agentTabs().map(({ target, tab }) => ({
      id: tab.id,
      tool: tab.tool,
      title: tabTitle(tab),
      project: findProject(spaces, target)?.name ?? target.project ?? "",
      state: tab.asleep ? "interrupted" : tab.pane.state() === "working" ? "working" : "idle",
      active: tab === active,
    }));
  }

  /** Agents end with the app, also when it crashes. This is what it takes to go on with them. */
  async function keepAgents(): Promise<void> {
    if (!restored) return;
    await Promise.all(
      agentTabs().map(async ({ tab }) => {
        const state = tab.pane.state();
        // One that only waits stays in its chat.
        if (tab.asleep || (state !== "working" && state === tab.asked)) return;
        tab.asked = state;
        tab.chat = (await tab.pane.chat?.().catch(() => null)) ?? tab.chat;
      }),
    );
    const kept = agentTabs().map(({ target, tab }) => ({ ...target, tool: tab.tool, chat: tab.chat, title: tab.title }));
    const text = JSON.stringify(kept);
    if (text !== localStorage.getItem(AGENTS_KEY)) localStorage.setItem(AGENTS_KEY, text);
  }

  function restoreAgents(): void {
    restored = true;
    const kept = JSON.parse(localStorage.getItem(AGENTS_KEY) ?? "[]") as KeptAgent[];
    for (const { spaceId, project, tool, chat, title } of kept) {
      const target = { spaceId, project };
      if (findProject(spaces, target)) addProgram(tool, target, chat, true).title = title;
    }
  }

  function sideTab(name: typeof side, label: string, count = 0): HTMLElement {
    return h(
      "button",
      {
        type: "button",
        class: `side-tab${side === name ? " active" : ""}`,
        role: "tab",
        testid: `side-${name}`,
        "aria-selected": String(side === name),
        on: {
          click: () => {
            side = name;
            renderSidebar();
          },
        },
      },
      label,
      count ? h("span", { class: "side-count", testid: "agents-count", text: String(count) }) : null,
    );
  }

  /** For a list whose items can be dragged. `moved` gets their new order. */
  const drag =
    (axis: "x" | "y", moved: (order: string[]) => void) =>
    (press: PointerEvent, item: HTMLElement): void =>
      reorder(press, item, {
        axis,
        start: () => (dragging = true),
        end(order) {
          dragging = false;
          if (order) moved(order);
          render();
        },
      });

  function renderSidebar(): void {
    if (dragging) return;
    const focused = focusKey(document.activeElement);
    agents = viewAgents();
    sideTabs.replaceChildren(sideTab("spaces", "Spaces"), sideTab("agents", "Agents", agents.length));
    searchRow.hidden = side !== "spaces";
    sideList.replaceChildren(
      ...(side === "agents"
        ? renderAgents({ agents, select: selectTab, close: (id) => void closeTab(id) })
        : renderSpaces({
            spaces,
            selected,
            collapsed,
            open: new Set(Array.from(groups).flatMap(([key, { tabs }]) => (tabs.length ? key : []))),
            query: search.value.trim(),
            select,
            toggle(space) {
              if (!collapsed.delete(space.id)) collapsed.add(space.id);
              renderSidebar();
            },
            pin: (target, pinned) => void pin(target, pinned),
            menu: (target, anchor, point) =>
              openMenu(host, anchor, [...toolItems(target), ...installed.menu("project", target)], point),
            edit: editMenu,
            arranging,
            arrange() {
              arranging = !arranging;
              renderSidebar();
            },
            drag: drag("y", (order) => void orderPins(order.map(targetOf))),
          })),
    );
    if (!document.activeElement || document.activeElement === document.body) findByFocusKey(sidebar, focused)?.focus();
  }

  function render(): void {
    if (dragging) return;
    const focused = focusKey(document.activeElement);
    const tab = currentTab();
    const wakes = tab?.asleep;
    if (tab) tab.asleep = false;
    renderSidebar();

    const project = findProject(spaces, selected);
    const group = currentGroup();
    const view = group ?? noProject;
    const scrolled = tabBar.querySelector(".tab-list")?.scrollLeft ?? 0;
    tabBar.replaceChildren(
      ...(group || pinnedTabs.length
        ? renderTabs({
            tabs: tabsIn(view),
            active: view.active,
            select: selectTab,
            close: (id) => void closeTab(id),
            add: newTabMenu,
            menu: tabMenu,
            drag: drag("x", (order) => {
              // A tab that was opened meanwhile is not among them and stays at the end.
              const place = new Map(order.map((id, index) => [Number(id), index]));
              // Apart from each other, so that pinned tabs stay in front.
              for (const tabs of [pinnedTabs, view.tabs]) {
                tabs.sort((a, b) => (place.get(a.id) ?? order.length) - (place.get(b.id) ?? order.length));
              }
            }),
          })
        : []),
      h(
        "div",
        { class: "right-toggles" },
        ...rightViews().map(({ id, label }) =>
          h("button", {
            type: "button",
            class: `changes-toggle${rightView === id ? " active" : ""}`,
            testid: `toggle-${id}`,
            "aria-pressed": String(rightView === id),
            text: label,
            on: {
              click: () => {
                showRight(rightView === id ? null : id);
                localStorage.setItem(RIGHT_KEY, rightView ?? "closed");
                render();
              },
            },
          }),
        ),
        h("button", {
          type: "button",
          class: "icon-button",
          testid: "open-settings",
          title: "Settings",
          "aria-label": "Settings",
          text: "⚙",
          on: { click: showSettings },
        }),
      ),
    );
    const tabList = tabBar.querySelector(".tab-list");
    if (tabList) {
      tabList.scrollLeft = scrolled;
      // Not once the user looks at the others. Until then its title may still make it longer.
      if (view.active !== shownTab || scrolled === shownAt) {
        tabList.querySelector(".active")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        shownAt = tabList.scrollLeft;
      }
      shownTab = view.active;
    }
    for (const { panel } of rightViews()) panel.show(selected);
    files.follow(tab?.path ?? null);
    findByFocusKey(root, focused)?.focus({ preventScroll: true });
    header.replaceChildren(
      h("strong", { testid: "project-name", text: project?.name ?? "Carson CLI" }),
      project
        ? h("span", {
            testid: "project-path",
            text: project.branch ? `${project.path} · ${project.branch}` : project.path,
          })
        : "",
      tab?.source ? renderSource(tab.source) : "",
    );
    notice.hidden = error === null;
    noticeText.textContent = error;
    empty.hidden = tab !== undefined;
    const choices = group ? toolItems(group.target) : spaces.length ? [] : addItems();
    pastChats.element.hidden = !group;
    pastChats.show(group && !tab ? group.target : null);
    emptyTop.replaceChildren(
      h("p", {
        text: group
          ? "Choose what to open in this project."
          : spaces.length
            ? "Choose a project on the left."
            : "Add a project to start.",
      }),
      h(
        "div",
        { class: "empty-actions" },
        ...choices.map((item) =>
          h(
            "button",
            { type: "button", class: "button", testid: `empty-${item.testid}`, on: { click: item.run } },
            item.icon,
            item.label,
          ),
        ),
      ),
    );
    for (const item of allTabs()) item.pane.element.hidden = item !== tab;
    if (wakes) void tab?.pane.start();
  }

  async function reload(): Promise<void> {
    try {
      const next = await api.listSpaces();
      // Drawing again for nothing could swallow a click that is under way.
      if (restored && JSON.stringify(next) === JSON.stringify(spaces)) return;
      spaces = next;
      if (!restored) restoreAgents();
    } catch (thrown) {
      error = errorMessage(thrown);
    }
    render();
  }

  function select(target: Target): void {
    remember();
    selected = target;
    error = null;
    // Nothing is started here: the user chooses what to open.
    if (!groups.has(keyOf(target))) groups.set(keyOf(target), { target, tabs: [], active: null });
    render();
    currentTab()?.pane.focus();
  }

  /** Adds a tab, and shows it unless it is `asleep`. `create` gets the function that names the tab. */
  function addTab(
    target: Target,
    tool: TabKind,
    path: string | null,
    create: (setTitle: (title: string | null) => void) => Tab["pane"],
    asleep = false,
  ): Tab {
    if (!asleep) {
      remember();
      selected = target;
    }
    const group = groups.get(keyOf(target)) ?? { target, tabs: [], active: null };
    groups.set(keyOf(target), group);
    const pane = create((title) => {
      if (title === tab.title) return;
      tab.title = title;
      render();
    });
    const tab: Tab = { id: (lastTab += 1), tool, title: null, path, pane, asleep };
    group.tabs.push(tab);
    if (!asleep) group.active = tab.id;
    stage.append(pane.element);
    render();
    if (!asleep) void pane.start();
    return tab;
  }

  /** `chat` is the id of an earlier chat to go on with. */
  function addProgram(tool: Tool, target: Target, chat?: string, asleep?: boolean): Tab {
    const create = (setTitle: (title: string | null) => void): Tab["pane"] =>
      // A shell reports its folder, which the header already shows.
      createPane(api, target, tool, (title) => setTitle(tool === "shell" ? null : cleanTitle(title)), chat, undefined, openPlaces);
    const tab = addTab(target, tool, null, create, asleep);
    tab.chat = chat;
    return tab;
  }

  function openTab(tool: Tool, target: Target, chat?: Chat): void {
    const tab = addProgram(tool, target, chat?.id);
    if (!chat) return;
    tab.title = cleanTitle(chat.title);
    render();
  }

  function openChat(target: Target, chat: Chat): void {
    // Two programs in one chat would mix up its messages.
    const open = groups.get(keyOf(target))?.tabs.find((tab) => tab.chat === chat.id);
    if (open) selectTab(open.id);
    else openTab(chat.tool, target, chat);
  }

  function refreshChats(): void {
    void pastChats.refresh();
    void currentTab()?.pane.refresh?.();
  }

  function importChats(target: Target): void {
    openImportDialog(host, api, target, refreshChats);
  }

  function chatMenu(target: Target, chat: Chat, anchor: HTMLElement, point: { x: number; y: number }): void {
    // Codex keeps the list of its chats in a database of its own.
    if (chat.tool !== "claude") return;
    openMenu(
      host,
      anchor,
      [{ label: "Delete chat…", testid: "chat-delete", run: () => deleteChat(target, chat) }],
      point,
    );
  }

  function deleteChat(target: Target, chat: Chat): void {
    // Claude Code would write the rest of the chat into a new file.
    const open = Array.from(groups.values()).some(({ tabs }) => tabs.some((tab) => tab.chat === chat.id));
    error = open ? `“${chat.title}” is open in a tab. Close the tab to delete the chat.` : null;
    render();
    if (open) return;
    openConfirmDialog(host, {
      title: "Delete chat?",
      message: `Move “${chat.title}” to the Trash? If it was imported, the original stays where it is. Make sure that Claude Code does not have this chat open.`,
      confirmLabel: "Move to Trash",
      confirm: async () => {
        await api.deleteChat(target, chat.id);
        refreshChats();
      },
    });
  }

  function openHistory(target: Target): void {
    const open = groups.get(keyOf(target))?.tabs.find((tab) => tab.tool === "history");
    if (open) return selectTab(open.id);
    addTab(target, "history", null, () => {
      const history = createChatHistory(api, openChat, importChats, chatMenu);
      const element = h("div", { class: "history-pane" }, history.element);
      return {
        element,
        start: async () => history.show(target),
        refresh: history.refresh,
        focus: () => {},
        isBusy: async () => false,
        state: () => "idle",
        dispose: () => element.remove(),
      };
    });
  }

  function openFile(path: string, line?: number, column?: number): void {
    const target = selected;
    // A path that ends with a slash is a repository of its own.
    if (!target || path.endsWith("/")) return;
    error = null;
    remember();
    const open = currentGroup()?.tabs.find((tab) => tab.path === path);
    if (open) selectTab(open.id);
    else {
      const tab = addTab(target, "file", path, (setTitle) =>
        createFile(
          api,
          target,
          path,
          setTitle,
          () => {
            void git.refresh();
            const project = findProject(spaces, target);
            if (tab.path && project && isChecked(project.path)) void installed.check(target, tab.path);
          },
          // The file may have been renamed since.
          (goal, symbol) => void goTo(goal, currentTab()?.path ?? path, symbol),
          (menu) => codeMenu(target, menu),
          (file) => [plugins.editor(target, file), installed.editor(target, file, (problems, complete, text) => tab.pane.showProblems?.(problems, complete, text))],
          false,
          margin,
        ),
      );
    }
    if (line) currentTab()?.pane.reveal?.(line, column);
  }

  /** Opens what a word in a terminal names, or lets the user choose when that is in several places. */
  function openPlaces(name: string, places: PlaceInFile[]): void {
    if (host.hasChildNodes()) return;
    const [only, ...others] = places;
    if (!others.length) return openFile(only.path, only.line, only.column);
    const definitions = places.map(({ path, line = 1, column = 1 }) => ({ path, line, column, text: name }));
    openSymbolList(host, name, { definitions, certain: false, implementations: [], usages: [], total: 0 }, ["definitions"], openFile);
  }

  /** Shows in a tab what is different in a file since the last commit, or what `commit` changed in it. */
  function openDiff(file: CommitFile, commit?: Commit): void {
    const target = selected;
    // A path that ends with a slash is a repository of its own.
    if (!target || file.path.endsWith("/")) return;
    error = null;
    const diff = commit ? `${commit.id}:${file.path}` : file.path;
    const open = currentGroup()?.tabs.find((tab) => tab.diff === diff);
    if (open) return selectTab(open.id);
    const tab = addTab(target, "diff", null, () => createDiffPane(api, target, file, () => openFile(file.path), commit?.id));
    Object.assign(tab, { diff, title: `${commit?.short ?? "Changes"}: ${file.path.slice(file.path.lastIndexOf("/") + 1)}` });
    render();
  }

  /** Opens something of a database in a tab, unless it is open already. */
  function openPlace(kind: "table" | "console", place: string, source: DbSource, open: OpenPlace): Tab | null {
    const target = selected;
    if (!target) return null;
    error = null;
    const found = tabsIn(currentGroup() ?? noProject).find((tab) => tab.place === place);
    if (found) {
      selectTab(found.id);
      return found;
    }
    const { title, pane } = open(source);
    const tab = addTab(target, kind, null, () => pane);
    Object.assign(tab, { place, title, open, source });
    render();
    tab.pane.focus();
    return null;
  }

  function openTable(source: DbSource, schema: string, table: string, view: "rows" | "ddl"): void {
    const found = openPlace("table", JSON.stringify([source.connection.id, schema, table]), source, (current) => ({
      title: `${tableLabel(table)} · ${current.connection.environment}`,
      pane: createDataPane(api, host, current, schema, table, view, (other) => openTable(current, schema, other, "rows")),
    }));
    found?.pane.view?.(view);
  }

  function openConsole(source: DbSource): void {
    openPlace("console", `console:${source.connection.id}`, source, (current) => ({
      title: `${current.group.name} · ${current.connection.environment}`,
      pane: createConsolePane(api, host, current),
    }));
  }

  async function unlessDatabaseChanged(
    ids: number[],
    action: string,
    consolesOnly: boolean,
    work: () => void,
  ): Promise<void> {
    const tabs = databaseTabs(ids).filter((tab) => !consolesOnly || tab.tool === "console");
    if (!tabs.length) return work();
    const busy = await Promise.all(tabs.map((tab) => tab.pane.isBusy()));
    const names = tabs.filter((_, index) => busy[index]).map((tab) => tab.title);
    if (!names.length) return work();
    openConfirmDialog(host, {
      title: "Discard changes?",
      message: `${action} discards changes that are not saved in: ${names.join(", ")}.`,
      confirmLabel: "Discard changes",
      // Once this dialog is gone, as the work may open another one.
      confirm: async () => void window.setTimeout(work),
    });
  }

  /** The tabs keep their place, also when they are pinned, but show and use the connection as it is now. */
  function renewDatabaseTabs(sources: DbSource[]): void {
    for (const source of sources) {
      for (const tab of databaseTabs([source.connection.id])) {
        const { title, pane } = tab.open!(source);
        tab.pane.dispose();
        Object.assign(tab, { title, pane, source, asleep: true });
        pane.element.hidden = true;
        stage.append(pane.element);
      }
    }
    render();
  }

  /** Open files that are `path` or, when it is a folder, somewhere in it. */
  const filesIn = (target: Target, path: string): Tab[] =>
    (groups.get(keyOf(target))?.tabs ?? []).filter((tab) => tab.path !== null && isWithin(tab.path, path));

  async function unsavedIn(target: Target, path: string): Promise<string> {
    const tabs = filesIn(target, path);
    const busy = await Promise.all(tabs.map((tab) => tab.pane.isBusy()));
    return tabs.filter((_, index) => busy[index]).map((tab) => tab.path).join(", ");
  }

  /** A right click in Files, on a file or folder or next to them. */
  async function fileMenu(entry: Entry | null, folder: string, anchor: HTMLElement, point: { x: number; y: number }): Promise<void> {
    const target = selected;
    if (!target) return;
    const turn = (lastFileMenu += 1);
    const isFile = entry !== null && !entry.folder;
    const finding = isFile ? null : installed.newItems(target, folder);
    const offered = finding ? await finding : [];
    // Something else was clicked while the plugins were asked.
    if (turn !== lastFileMenu || target !== selected) return;
    const attempt = (work: () => Promise<void>) => async (): Promise<void> => {
      error = null;
      try {
        await work();
      } catch (thrown) {
        error = errorMessage(thrown);
      }
      render();
    };
    const at: Place = { ...target, path: folder };
    const usual: MenuItem[] = [
      { label: "New File…", testid: "file-new", run: () => askEntry(at, "file", (name) => ({ name, folder: false })) },
      { label: "New Folder…", testid: "folder-new", run: () => askEntry(at, "folder", (name) => ({ name, folder: true })) },
    ];
    const own = offered.map(({ item, icon }): MenuItem => ({
      label: item.title,
      icon,
      testid: "plugin-new",
      disabled: !fits(item, folder),
      run: asksName(item)
        ? () => askEntry(at, item.title, (name) => newEntry(item, folder, name))
        : attempt(() => addEntry(at, newEntry(item, folder, ""))),
    }));
    const created = isFile ? [] : own.length ? own : usual;
    if (!entry) return openMenu(host, anchor, created, point);
    const place: Place = { ...target, path: entry.path };
    const source = copied;
    openMenu(
      host,
      anchor,
      [
        ...created,
        { label: "Copy", testid: "file-copy", separated: created.length > 0, run: () => (copied = place) },
        ...(source
          ? [
              {
                label: `Paste “${source.path.slice(source.path.lastIndexOf("/") + 1)}”`,
                testid: "file-paste",
                run: attempt(() => pasteEntry(source, target, folder)),
              },
            ]
          : []),
        { label: "Rename…", testid: "file-rename", run: () => renameEntry(place) },
        { label: "Delete…", testid: "file-delete", run: attempt(() => deleteEntry(place, entry.folder)) },
        { label: "Reload from Disk", testid: "file-reload", run: attempt(() => reloadEntry(place)) },
        { label: "Reveal in Finder", testid: "file-reveal", run: attempt(() => api.revealEntry(place)) },
        ...(entry.folder ? [] : installed.menu("file", target, entry)),
      ],
      point,
    );
  }

  async function pasteEntry(source: Place, target: Target, folder: string): Promise<void> {
    try {
      const path = await api.copyEntry(source, target, folder);
      if (sameTarget(selected, target)) files.reveal(path);
    } finally {
      // Also when only a part was copied.
      void files.refresh();
      void git.refresh();
    }
  }

  /** `at` is the folder it is created in. */
  async function addEntry(at: Place, { name, folder, more }: NewEntry): Promise<void> {
    const path = await (more ? api.createEntry(at, name, folder, more) : api.createEntry(at, name, folder));
    void git.refresh();
    if (!sameTarget(selected, at)) return;
    files.reveal(path);
    // Once the dialog is gone that asked for the name, as it gives the focus back.
    if (!folder) window.setTimeout(() => openFile(path));
  }

  function askEntry(at: Place, what: string, make: (name: string) => NewEntry): void {
    openNameDialog(host, {
      title: `New ${what} in ${at.path ? `“${at.path.slice(at.path.lastIndexOf("/") + 1)}”` : "the project"}`,
      label: "Name",
      name: "",
      submitLabel: "Create",
      submit: async (name) => addEntry(at, make(name)),
    });
  }

  function renameEntry(place: Place): void {
    const { path } = place;
    openNameDialog(host, {
      title: "Rename",
      label: "Name",
      name: path.slice(path.lastIndexOf("/") + 1),
      submitLabel: "Rename",
      submit: async (name) => {
        const next = await api.renameEntry(place, name);
        moveDrafts(place, path, next);
        moveBookmarks(place, path, next);
        for (const tab of filesIn(place, path)) {
          tab.path = next + tab.path!.slice(path.length);
          tab.pane.move?.(tab.path);
        }
        render();
        if (sameTarget(selected, place)) files.reveal(next);
        void git.refresh();
      },
    });
  }

  async function deleteEntry(place: Place, folder: boolean): Promise<void> {
    const unsaved = await unsavedIn(place, place.path);
    openConfirmDialog(host, {
      title: folder ? "Delete folder?" : "Delete file?",
      message:
        `Move ${place.path}${folder ? " and everything in it" : ""} to the Trash?` +
        (unsaved ? ` Edits that are not saved are lost: ${unsaved}.` : ""),
      confirmLabel: "Move to Trash",
      confirm: async () => {
        await api.deleteEntry(place);
        removeTabs(filesIn(place, place.path));
        moveBookmarks(place, place.path, null);
        void files.refresh();
        void git.refresh();
      },
    });
  }

  async function reloadEntry(place: Place): Promise<void> {
    const reloadAll = async (): Promise<void> => {
      await Promise.all([
        files.refresh(),
        git.refresh(),
        ...filesIn(place, place.path).map((tab) => tab.pane.reload?.()),
      ]);
    };
    const unsaved = await unsavedIn(place, place.path);
    if (!unsaved) return reloadAll();
    openConfirmDialog(host, {
      title: "Discard changes?",
      message: `Edits that are not saved: ${unsaved}. Reloading from disk discards them.`,
      confirmLabel: "Discard changes",
      confirm: reloadAll,
    });
  }

  /** Offers selected code to the agents that are open in the project, and to plugins. */
  function codeMenu(target: Target, { reference, line, anchor, point, edit }: CodeMenu): boolean {
    const running = (groups.get(keyOf(target))?.tabs ?? []).filter(
      (tab) => isAgent(tab) && !tab.asleep && tab.pane.state() !== "ended",
    );
    const path = currentTab()?.path;
    const more = path ? [...installed.menu("code", target, { path, line }), ...installed.checkMenu(target, path)] : [];
    if (!running.length && !more.length) return false;
    const send = running.map((tab) => ({
      label: `Send to ${TOOLS[tab.tool].label}${tab.title ? ` · ${tab.title}` : ""}`,
      icon: toolIcon(tab.tool),
      testid: "send-code",
      run() {
        // A file name may hold control characters, and a terminal would obey them.
        const text = reference().replace(/\p{Cc}/gu, "");
        selectTab(tab.id);
        // Spaces around it, so it does not stick to what is already typed.
        tab.pane.paste?.(` ${text} `);
      },
    }));
    openMenu(host, anchor, [...send, ...more, ...formatMenu(currentTab()), ...edit], point);
    return true;
  }

  const formatMenu = (tab: Tab | null | undefined): MenuItem[] =>
    tab?.path ? [{ label: "Reformat file (⌥⌘L)", testid: "reformat-file", run: () => void tab.pane.reformat?.() }] : [];

  /** From a name in an open file to where it is declared, implemented or used. */
  async function goTo(goal: SymbolGoal, path: string, symbol: SymbolAt): Promise<void> {
    const target = selected;
    if (!target) return;
    const { name, line, column, qualifier, declared, isWord } = symbol;
    const isDeclaration = declared?.line === line && declared.column === column;
    if (goal === "definition" && declared && !isDeclaration) return openFile(path, declared.line, declared.column);
    // Only while the user still looks at the same file.
    const isGone = (): boolean => target !== selected || currentTab()?.path !== path || host.hasChildNodes();
    const text = currentTab()?.pane.text?.() ?? null;
    const findSource = () => installed.findSource(target, path, { name, line, column, qualifier, path, text, key: null });
    const isQuick = goal === "definition" && !declared && installed.isQuickSource(path);
    if (goal !== "implementations" && declared?.scope && text !== null) {
      const usages = usagesIn(text, path, name, declared);
      return openSymbolList(host, name, { definitions: [], certain: true, implementations: [], usages, total: usages.length }, ["usages"], openFile);
    }
    // Nobody but a compiler knows what `var` stands for.
    if (isWord && !isQuick) return;
    try {
      const quick = isQuick ? findSource() : null;
      const search = isWord ? null : api.findSymbol(target, { name, path, line, qualifier });
      search?.catch(() => {});
      // A compiler knows it, and the search guesses. So it is only waited for less when the guess is a good one.
      const known = quick?.catch(() => null);
      const exact = known && (await Promise.race([known, search?.then(({ certain }) => (certain ? new Promise<null>((resolve) => setTimeout(resolve, EXACT_MS, null)) : known), () => known) ?? known]));
      if (exact && isGone()) return;
      const isExactlyHere = !!exact && "path" in exact && exact.path === path && exact.line === line && exact.column === column;
      if (exact && !isExactlyHere) return "path" in exact ? openFile(exact.path, exact.line, exact.column) : openLibrary(target, exact);
      if (!search) return;
      const result = await search;
      if (isGone()) return;
      const [first] = result.definitions;
      const isHere = isDeclaration || isExactlyHere || result.definitions.some((hit) => hit.path === path && hit.line === line);
      if (goal === "definition" && !isHere && !(first && result.certain)) {
        let failure: string | null = null;
        const source = await (quick ?? findSource()).catch((thrown) => {
          failure = errorMessage(thrown);
          return null;
        });
        if (isGone()) return;
        if (source) return "path" in source ? openFile(source.path, source.line, source.column) : openLibrary(target, source);
        if (failure !== null) {
          error = failure;
          render();
          // What was found in the project can still be what is meant.
          if (!first && !result.implementations.length && !result.usages.length) return;
        }
      }
      if (goal === "implementations" && result.implementations.length) {
        const [only, ...others] = result.implementations;
        if (others.length) openSymbolList(host, name, result, ["implementations"], openFile);
        else openFile(only.path, only.line, only.column);
      } else if (goal === "definition" && first && !isHere) {
        if (result.certain) openFile(first.path, first.line, first.column);
        else openSymbolList(host, name, result, ["definitions", "implementations"], openFile);
      } else {
        // Already at the declaration, or it is in a library: show where the name leads.
        openSymbolList(host, name, result, goal === "usages" ? ["usages"] : ["implementations", "usages"], openFile);
      }
    } catch (thrown) {
      error = errorMessage(thrown);
      render();
    }
  }

  /** Shows code that a plugin found outside of the project. */
  function openLibrary(target: Target, { plugin, title, key, line, text }: SourceAnswer & { plugin: string }): void {
    error = null;
    remember();
    const open = currentGroup()?.tabs.find((tab) => tab.plugin === plugin && tab.library === key);
    if (open) selectTab(open.id);
    else {
      const source = { ...api, readFile: async () => ({ text, version: key }) };
      const tab = addTab(target, "file", null, (setTitle) =>
        createFile(source, target, title, setTitle, () => {}, (_goal, symbol) => void goOn(tab, title, symbol), undefined, undefined, true, margin),
      );
      Object.assign(tab, { plugin, library: key });
    }
    currentTab()?.pane.reveal?.(line);
  }

  /** From a name in the code of a library to where that leads. */
  async function goOn(tab: Tab, title: string, { name, line, column, qualifier, declared }: SymbolAt): Promise<void> {
    const target = selected;
    if (!target) return;
    if (declared) {
      remember();
      return tab.pane.reveal?.(declared.line, declared.column);
    }
    try {
      const source = await installed.findSource(target, title, { name, line, column, qualifier, path: null, text: null, key: tab.library ?? null });
      if (target !== selected || currentTab() !== tab) return;
      if (source) return "path" in source ? openFile(source.path, source.line, source.column) : openLibrary(target, source);
      error = `No code was found for ${name}.`;
    } catch (thrown) {
      error = errorMessage(thrown);
    }
    render();
  }

  function searchText(): void {
    if (!selected || host.hasChildNodes()) return;
    const text = window.getSelection()?.toString().trim() ?? "";
    openTextSearch(host, api, selected, text.includes("\n") ? "" : text, openFile);
  }

  function searchEverywhere(): void {
    if (!selected || host.hasChildNodes()) return;
    const recent = (currentGroup()?.tabs ?? []).flatMap((tab) => tab.path ?? []);
    openEverywhere(host, api, selected, recent, openFile);
  }

  function selectTab(id: number): void {
    remember();
    if (pinnedTabs.some((tab) => tab.id === id)) {
      // It belongs to every project, so this one stays.
      (currentGroup() ?? noProject).active = id;
    } else {
      const group = findTab(id)?.group;
      if (!group) return;
      selected = group.target;
      group.active = id;
    }
    render();
    currentTab()?.pane.focus();
    void currentTab()?.pane.refresh?.();
  }

  /** When the tab that a view shows is about to go, `next` is shown, or else its neighbour. */
  function giveWay(view: View, gone: Tab[], next?: Tab): void {
    const tabs = tabsIn(view);
    const index = tabs.findIndex((tab) => tab.id === view.active);
    if (index < 0 || !gone.includes(tabs[index])) return;
    const stays = (tab: Tab): boolean => !gone.includes(tab);
    const neighbour = tabs.slice(index).find(stays) ?? tabs.slice(0, index).reverse().find(stays);
    view.active = (next ?? neighbour)?.id ?? null;
  }

  function removeTabs(tabs: Tab[], next?: Tab): void {
    // It may be gone already, such as when it is closed twice.
    const gone = tabs.filter((tab) => findTab(tab.id));
    if (!gone.length) return;
    const stays = (tab: Tab): boolean => !gone.includes(tab);
    // A pinned tab can be on screen in several projects.
    for (const view of [...groups.values(), noProject]) giveWay(view, gone, next);
    for (const group of groups.values()) group.tabs = group.tabs.filter(stays);
    pinnedTabs = pinnedTabs.filter(stays);
    for (const tab of gone) tab.pane.dispose();
    render();
    currentTab()?.pane.focus();
  }

  function pinTab(group: Group, tab: Tab): void {
    group.tabs = group.tabs.filter((item) => item !== tab);
    tab.home = group.target;
    pinnedTabs.push(tab);
    render();
  }

  /** Puts a tab back into its project, or into this one when that was removed. */
  function unpinTab(tab: Tab): void {
    const home = (tab.home && groups.get(keyOf(tab.home))) ?? currentGroup();
    if (!home) return removeTabs([tab]);
    for (const view of [...groups.values(), noProject]) if (view !== home) giveWay(view, [tab]);
    pinnedTabs = pinnedTabs.filter((item) => item !== tab);
    delete tab.home;
    home.tabs.unshift(tab);
    render();
    currentTab()?.pane.focus();
  }

  /** Closes open files, never terminals or agents. `keep` stays open. */
  async function closeFiles(group: Group, keep?: Tab): Promise<void> {
    const files = group.tabs.filter((tab) => isCode(tab) && tab !== keep);
    const unsaved = (await Promise.all(files.map(async (tab) => ((await tab.pane.isBusy()) ? tab : [])))).flat();
    const close = async (): Promise<void> => removeTabs(files, keep);
    if (!unsaved.length) return close();
    openConfirmDialog(host, {
      title: "Discard changes?",
      message: `Edits that are not saved: ${unsaved.map((tab) => tab.path).join(", ")}. Closing the tabs discards them.`,
      confirmLabel: "Discard changes",
      confirm: close,
    });
  }

  async function closeTab(id: number): Promise<void> {
    const found = findTab(id);
    if (!found) return;
    const { tab } = found;
    if (tab === currentTab()) remember();
    const target = found.group?.target ?? tab.home!;
    const close = async (): Promise<void> => removeTabs([tab]);
    // When in doubt, ask: closing cannot be undone.
    if (!(await tab.pane.isBusy().catch(() => true))) return close();
    const project = findProject(spaces, target)?.name ?? target.project ?? "this project";
    const { label } = TOOLS[tab.tool];
    if (tab.tool === "file") {
      openConfirmDialog(host, {
        title: "Discard changes?",
        message: `${tab.path} has edits that are not saved. Closing the tab discards them.`,
        confirmLabel: "Discard changes",
        confirm: close,
      });
      return;
    }
    if (tab.tool === "shell" || tab.tool === "task") {
      openConfirmDialog(host, {
        title: "Close terminal?",
        message: `A command is still running in this terminal of ${project}. Closing the tab stops it.`,
        confirmLabel: "Stop and close",
        confirm: close,
      });
      return;
    }
    if (tab.tool === "curl") {
      const name = tab.place === SAMPLES ? "The list of sample variables" : `The request ${tab.title?.replace(/ ●$/, "")}`;
      openConfirmDialog(host, {
        title: "Discard changes?",
        message: `${name} has changes that are not saved. Closing the tab discards them.`,
        confirmLabel: "Discard changes",
        confirm: close,
      });
      return;
    }
    if (tab.place) {
      const isTable = tab.tool === "table";
      openConfirmDialog(host, {
        title: isTable ? "Discard changes?" : "Close console?",
        message: isTable
          ? `Changes to ${tab.title} are not submitted. Closing the tab discards them.`
          : `${tab.title} still runs a statement, or has changes that wait for Commit. Closing the tab stops it and rolls them back.`,
        confirmLabel: isTable ? "Discard changes" : "Close and roll back",
        confirm: close,
      });
      return;
    }
    const name = tab.title ? ` “${tab.title}”` : "";
    openConfirmDialog(host, {
      title: `End ${label} session?`,
      message: `${label}${name} is still ${tab.pane.state() === "working" ? "working" : "open"} in ${project}. Closing the tab ends the session.`,
      confirmLabel: "End session",
      confirm: close,
    });
  }

  async function pin(target: Target, pinned: boolean): Promise<void> {
    try {
      await api.pinProject(target, pinned);
    } catch (thrown) {
      error = errorMessage(thrown);
      render();
    }
    await reload();
  }

  async function orderPins(order: Target[]): Promise<void> {
    // Shown at once, not only when it is saved.
    order.forEach((target, index) => {
      const project = findProject(spaces, target);
      if (project) project.pin_order = index;
    });
    try {
      await api.reorderPins(order);
    } catch (thrown) {
      error = errorMessage(thrown);
      render();
    }
    await reload();
  }

  async function add(kind: SpaceKind): Promise<void> {
    try {
      const id = await api.addSpace(kind);
      if (id === null) return;
      error = null;
      collapsed.delete(id);
      await reload();
      const target = firstTarget(spaces.filter((space) => space.id === id));
      if (target) select(target);
    } catch (thrown) {
      error = errorMessage(thrown);
      render();
    }
  }

  const toolItems = (target: Target): MenuItem[] =>
    tools.map((tool) => ({
      label: TOOLS[tool].label,
      icon: toolIcon(tool),
      testid: `new-${tool}`,
      run: () => openTab(tool, target),
    }));

  function newTabMenu(anchor: HTMLElement): void {
    const target = selected;
    if (!target) return;
    const { label } = TOOLS.history;
    openMenu(host, anchor, [
      ...toolItems(target),
      ...installed.menu("project", target),
      { label, icon: toolIcon("history"), testid: "open-history", run: () => openHistory(target) },
    ]);
  }

  function tabMenu(id: number, anchor: HTMLElement, point: { x: number; y: number }): void {
    const found = findTab(id);
    if (!found) return;
    const { tab } = found;
    const items: MenuItem[] = [];
    if (!found.group) items.push({ label: "Unpin tab", testid: "unpin-tab", run: () => unpinTab(tab) });
    else if (tab.place) {
      const { group } = found;
      items.push({ label: "Pin tab in all projects", testid: "pin-tab", run: () => pinTab(group, tab) });
    }
    const group = currentGroup();
    const files = group?.tabs.filter(isCode).length ?? 0;
    if (group && files) {
      items.push({ label: "Close all code tabs", testid: "close-files", run: () => void closeFiles(group) });
    }
    if (group && isCode(tab) && files > 1) {
      items.push({ label: "Close other code tabs", testid: "close-other-files", run: () => void closeFiles(group, tab) });
    }
    if (found.group && tab.path) {
      const { target } = found.group;
      const format = formatMenu(tab).map((item) => ({ ...item, run: () => (selectTab(tab.id), item.run()) }));
      const view = (tab.pane.viewMenu?.() ?? []).filter(({ testid }) => testid === "annotate").map((item) => ({ ...item, run: () => (selectTab(tab.id), item.run()) }));
      items.push(...format, ...view, ...installed.menu("tab", target, { path: tab.path }), ...installed.checkMenu(target, tab.path));
    }
    if (items.length) openMenu(host, anchor, items, point);
  }

  const addItems = (): MenuItem[] => [
    { label: "Add project…", testid: "add-project", run: () => void add("project") },
    { label: "Open folder of projects…", testid: "add-folder", run: () => void add("folder") },
  ];

  function addMenu(anchor: HTMLElement): void {
    openMenu(host, anchor, addItems());
  }

  function editMenu(space: Space, anchor: HTMLElement): void {
    openMenu(host, anchor, [
      { label: "Rename…", testid: "space-rename", run: () => rename(space) },
      { label: "Remove from list…", testid: "space-remove", run: () => remove(space) },
    ]);
  }

  function rename(space: Space): void {
    openNameDialog(host, {
      title: "Rename space",
      label: "Name",
      name: space.name,
      submitLabel: "Rename",
      submit: async (name) => {
        await api.renameSpace(space.id, name);
        await reload();
      },
    });
  }

  function remove(space: Space): void {
    openConfirmDialog(host, {
      title: "Remove space",
      message: `Remove “${space.name}” from the list? Its tabs are closed: running sessions end and unsaved edits are lost. The files on disk are kept.`,
      confirmLabel: "Remove",
      confirm: async () => {
        await api.removeSpace(space.id);
        for (const [key, group] of groups) {
          if (!key.startsWith(`${space.id}/`)) continue;
          for (const tab of group.tabs) tab.pane.dispose();
          groups.delete(key);
        }
        if (selected?.spaceId === space.id) selected = null;
        await reload();
      },
    });
  }

  // The system menu offers Reload, which would end every terminal. It stays where it helps with text.
  root.addEventListener("contextmenu", (event) => {
    if (!(event.target as Element).closest("input, textarea, .terminal-pane, .editor-body")) event.preventDefault();
  });

  // Cmd+W closes the tab. Handled here, it never reaches the system menu, which would close the window.
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key.toLowerCase() !== "w" || !event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      const tab = currentTab();
      if (tab && !event.repeat && !host.hasChildNodes()) void closeTab(tab.id);
    },
    true,
  );

  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key.toLowerCase() !== "f" || !event.metaKey || !event.shiftKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      event.stopPropagation();
      searchText();
    },
    true,
  );

  // Cmd+[ and Cmd+] go back and forward. By the place of the key too: some keyboards have other letters there.
  window.addEventListener(
    "keydown",
    (event) => {
      if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const by = event.key === "[" || event.code === "BracketLeft" ? -1 : event.key === "]" || event.code === "BracketRight" ? 1 : null;
      if (by === null) return;
      event.preventDefault();
      event.stopPropagation();
      if (!host.hasChildNodes()) step(by);
    },
    true,
  );

  // Escape ends arranging, but it belongs to a terminal or an editor that has the focus, and to a drag.
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape" || !arranging || dragging || side !== "spaces") return;
      if (host.hasChildNodes() || stage.contains(document.activeElement)) return;
      event.preventDefault();
      arranging = false;
      renderSidebar();
    },
    true,
  );

  // Shift twice, with nothing in between: Shift also starts capital letters and selections.
  let tapped = -Infinity;
  let alone = false;
  window.addEventListener(
    "keydown",
    (event) => {
      alone = event.key === "Shift" && !event.metaKey && !event.ctrlKey && !event.altKey && (alone || !event.repeat);
      if (!alone) tapped = -Infinity;
    },
    true,
  );
  window.addEventListener("mousedown", () => (alone = false), true);
  window.addEventListener(
    "keyup",
    (event) => {
      if (event.key !== "Shift" || !alone) return;
      alone = false;
      const now = event.timeStamp;
      if (now - tapped < DOUBLE_TAP_MS) {
        tapped = -Infinity;
        searchEverywhere();
      } else tapped = now;
    },
    true,
  );

  // Agents start and stop working without telling, so look at them regularly.
  window.setInterval(() => {
    const next = viewAgents();
    if (JSON.stringify(next) === JSON.stringify(agents)) return;
    // The list of projects shows only how many there are.
    if (side === "agents" || next.length !== agents.length) renderSidebar();
    else agents = next;
  }, AGENTS_REFRESH_MS);
  window.setInterval(() => void keepAgents(), AGENTS_KEEP_MS);

  // An agent may be writing to the file on screen.
  window.setInterval(() => {
    const tab = currentTab();
    // Not the past chats: that reads many megabytes.
    if (!document.hidden && (tab?.path || tab?.diff)) void tab.pane.refresh?.();
  }, FILE_REFRESH_MS);

  window.setInterval(() => {
    // Not while a dialog is open: it may ask whether to discard these edits.
    if (!autoSaves() || host.hasChildNodes()) return;
    for (const tab of allTabs()) void tab.pane.autoSave?.();
  }, AUTO_SAVE_MS);

  // Branches and folders may have changed while another app was in front.
  window.addEventListener("focus", () => {
    void reload();
    refreshChats();
    void rightViews().find(({ id }) => id === rightView)?.panel.refresh();
    const typing = document.activeElement instanceof HTMLInputElement;
    if (!host.hasChildNodes() && !typing) currentTab()?.pane.focus();
  });

  onLook(render);

  async function boot(): Promise<void> {
    await loadPlugins();
    const stored = localStorage.getItem(RIGHT_KEY) ?? "git";
    showRight(stored === "closed" ? null : stored);
    render();
    // Not awaited: reading the shell profile may take a second.
    void api
      .listTools()
      .then((found) => {
        tools = found;
        render();
      })
      .catch(() => {});
    await reload();
    const target = firstTarget(spaces);
    if (target && !sameTarget(selected, target)) select(target);
    const drafts = keptDrafts(spaces.map((space) => space.id));
    if (drafts.length) {
      error = `Edits that were not saved are kept. Open the file again to go on: ${drafts.join(", ")}`;
      render();
    }
  }

  return { ready: boot() };
}
