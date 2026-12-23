import { errorMessage } from "../api";
import { openConfirmDialog, openNameDialog } from "../bookmarkDialogs";
import { findByFocusKey, focusKey, h } from "../dom";
import { type AgentView, renderAgents } from "./agents";
import type { CliApi, Project, Space, SpaceKind, Target, Tool } from "./api";
import { createChangesPanel } from "./changes";
import { type MenuItem, openMenu } from "./menu";
import { createResizer } from "./resize";
import { firstTarget, renderSpaces, sameTarget } from "./spaces";
import { cleanTitle, renderTabs, TOOLS, type TabView, tabTitle, toolIcon } from "./tabs";
import { createTerminalPane, type TerminalPane } from "./terminal";

interface Tab extends TabView {
  pane: TerminalPane;
}

/** The tabs of one project. */
interface Group {
  target: Target;
  tabs: Tab[];
  active: number | null;
}

const CHANGES_KEY = "carson-cli.changes";
const AGENTS_REFRESH_MS = 1000;

const keyOf = (target: Target): string => `${target.spaceId}/${target.project ?? ""}`;

function findProject(spaces: Space[], target: Target | null): Project | null {
  const space = spaces.find((item) => item.id === target?.spaceId);
  if (!space || !target) return null;
  return target.project === null ? space : (space.projects.find((item) => item.name === target.project) ?? null);
}

export function createCliApp(
  root: HTMLElement,
  api: CliApi,
  createPane: typeof createTerminalPane = createTerminalPane,
): { ready: Promise<void> } {
  let spaces: Space[] = [];
  let selected: Target | null = null;
  let error: string | null = null;
  const collapsed = new Set<number>();
  /** By project. Terminals keep running while another tab or project is shown. */
  const groups = new Map<string, Group>();
  let tools: Tool[] = ["shell"];
  let lastTab = 0;
  let side: "spaces" | "agents" = "spaces";
  let agents: AgentView[] = [];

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
  const notice = h("div", { class: "notice", role: "alert", testid: "notice", hidden: true });
  // Terminals live here and are never re-rendered: moving one in the page would redraw it.
  const stage = h("div", { class: "stage" });
  const empty = h("div", { class: "empty", testid: "empty" });
  const host = h("div");
  const changes = createChangesPanel(api, (branch) => {
    // Switched in a terminal; the list on the left still shows the old one.
    if (branch !== findProject(spaces, selected)?.branch) void reload();
  });
  let changesOpen = localStorage.getItem(CHANGES_KEY) !== "closed";
  changes.setOpen(changesOpen);
  const work = h("div", { class: "work" }, h("div", { class: "panel" }, header, stage, empty), changes.element);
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
  changes.element.append(
    createResizer({
      label: "Resize Changes",
      testid: "resize-changes",
      panel: changes.element,
      edge: "left",
      variable: "--changes-width",
      min: 240,
      max: 1200,
    }),
  );
  root.replaceChildren(sidebar, h("main", { class: "main" }, tabBar, notice, work), host);

  function toggleChanges(): void {
    changesOpen = !changesOpen;
    localStorage.setItem(CHANGES_KEY, changesOpen ? "open" : "closed");
    changes.setOpen(changesOpen);
    render();
  }

  const currentGroup = (): Group | undefined => (selected ? groups.get(keyOf(selected)) : undefined);
  const currentTab = (): Tab | undefined => {
    const group = currentGroup();
    return group?.tabs.find((tab) => tab.id === group.active);
  };

  function findTab(id: number): { group: Group; tab: Tab } | null {
    for (const group of groups.values()) {
      const tab = group.tabs.find((item) => item.id === id);
      if (tab) return { group, tab };
    }
    return null;
  }

  /** Agents that are still running, in all projects. */
  function runningAgents(): AgentView[] {
    const active = currentTab();
    return Array.from(groups.values()).flatMap(({ target, tabs }) =>
      tabs
        .filter((tab) => tab.tool !== "shell" && tab.pane.state() !== "ended")
        .map((tab) => ({
          id: tab.id,
          tool: tab.tool,
          title: tabTitle(tab),
          project: findProject(spaces, target)?.name ?? target.project ?? "",
          working: tab.pane.state() === "working",
          active: tab === active,
        })),
    );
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

  function renderSidebar(): void {
    const focused = focusKey(document.activeElement);
    agents = runningAgents();
    sideTabs.replaceChildren(sideTab("spaces", "Spaces"), sideTab("agents", "Agents", agents.length));
    searchRow.hidden = side !== "spaces";
    sideList.replaceChildren(
      ...(side === "agents"
        ? renderAgents({ agents, select: selectTab, close: (id) => void closeTab(id) })
        : renderSpaces({
            spaces,
            selected,
            collapsed,
            query: search.value.trim(),
            select,
            toggle(space) {
              if (!collapsed.delete(space.id)) collapsed.add(space.id);
              renderSidebar();
            },
            pin: (target, pinned) => void pin(target, pinned),
            menu: (target, anchor, point) => openMenu(host, anchor, toolItems(target), point),
            edit: editMenu,
          })),
    );
    if (!document.activeElement || document.activeElement === document.body) findByFocusKey(sidebar, focused)?.focus();
  }

  function render(): void {
    const focused = focusKey(document.activeElement);
    renderSidebar();

    const project = findProject(spaces, selected);
    const group = currentGroup();
    const tab = currentTab();
    tabBar.replaceChildren(
      ...(group
        ? renderTabs({ tabs: group.tabs, active: group.active, select: selectTab, close: (id) => void closeTab(id), add: tabMenu })
        : []),
      h("button", {
        type: "button",
        class: `changes-toggle${changesOpen ? " active" : ""}`,
        testid: "toggle-changes",
        "aria-pressed": String(changesOpen),
        text: "Changes",
        on: { click: toggleChanges },
      }),
    );
    changes.show(selected);
    findByFocusKey(root, focused)?.focus();
    header.replaceChildren(
      h("strong", { testid: "project-name", text: project?.name ?? "Carson CLI" }),
      project
        ? h("span", {
            testid: "project-path",
            text: project.branch ? `${project.path} · ${project.branch}` : project.path,
          })
        : "",
    );
    notice.hidden = error === null;
    notice.textContent = error;
    empty.hidden = tab !== undefined;
    const choices = group ? toolItems(group.target) : spaces.length ? [] : addItems();
    empty.replaceChildren(
      h("p", {
        text: group
          ? "No open tabs in this project."
          : spaces.length
            ? "Choose a project to open a terminal in it."
            : "Add a project to open a terminal in it.",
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
    for (const other of groups.values()) for (const item of other.tabs) item.pane.element.hidden = item !== tab;
  }

  async function reload(): Promise<void> {
    try {
      const next = await api.listSpaces();
      // Drawing again for nothing could swallow a click that is under way.
      if (JSON.stringify(next) === JSON.stringify(spaces)) return;
      spaces = next;
    } catch (thrown) {
      error = errorMessage(thrown);
    }
    render();
  }

  function select(target: Target): void {
    selected = target;
    error = null;
    if (groups.has(keyOf(target))) {
      render();
      currentTab()?.pane.focus();
      return;
    }
    openTab("shell", target);
  }

  function openTab(tool: Tool, target: Target): void {
    selected = target;
    const group = groups.get(keyOf(target)) ?? { target, tabs: [], active: null };
    groups.set(keyOf(target), group);
    const id = (lastTab += 1);
    const pane = createPane(api, target, tool, (title) => {
      // A shell reports its folder, which the header already shows.
      const next = tool === "shell" ? null : cleanTitle(title);
      if (next === tab.title) return;
      tab.title = next;
      render();
    });
    const tab: Tab = { id, tool, title: null, pane };
    group.tabs.push(tab);
    group.active = id;
    stage.append(pane.element);
    render();
    void pane.start();
  }

  function selectTab(id: number): void {
    const group = findTab(id)?.group;
    if (!group) return;
    selected = group.target;
    group.active = id;
    render();
    currentTab()?.pane.focus();
  }

  async function closeTab(id: number): Promise<void> {
    const found = findTab(id);
    if (!found) return;
    const { group, tab } = found;
    const close = async (): Promise<void> => {
      const index = group.tabs.indexOf(tab);
      if (index < 0) return;
      group.tabs.splice(index, 1);
      tab.pane.dispose();
      if (group.active === id) group.active = (group.tabs[index] ?? group.tabs[index - 1])?.id ?? null;
      render();
      currentTab()?.pane.focus();
    };
    // When in doubt, ask: closing cannot be undone.
    if (!(await tab.pane.isBusy().catch(() => true))) return close();
    const project = findProject(spaces, group.target)?.name ?? group.target.project ?? "this project";
    const { label } = TOOLS[tab.tool];
    if (tab.tool === "shell") {
      openConfirmDialog(host, {
        title: "Close terminal?",
        message: `A command is still running in this terminal of ${project}. Closing the tab stops it.`,
        confirmLabel: "Stop and close",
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

  function tabMenu(anchor: HTMLElement): void {
    if (selected) openMenu(host, anchor, toolItems(selected));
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
      message: `Remove “${space.name}” from the list? Its terminals are closed. The files on disk are kept.`,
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
    if (!(event.target as Element).closest("input, textarea, .terminal-pane")) event.preventDefault();
  });

  // Agents start and stop working without telling, so look at them regularly.
  window.setInterval(() => {
    if (JSON.stringify(runningAgents()) !== JSON.stringify(agents)) renderSidebar();
  }, AGENTS_REFRESH_MS);

  // Branches and folders may have changed while another app was in front.
  window.addEventListener("focus", () => {
    void reload();
    void changes.refresh();
    if (!host.hasChildNodes() && document.activeElement !== search) currentTab()?.pane.focus();
  });

  async function boot(): Promise<void> {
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
  }

  return { ready: boot() };
}
