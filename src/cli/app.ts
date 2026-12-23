import { errorMessage } from "../api";
import { openConfirmDialog, openNameDialog } from "../bookmarkDialogs";
import { findByFocusKey, focusKey, h } from "../dom";
import type { CliApi, Project, Space, SpaceKind, Target, Tool } from "./api";
import { type MenuItem, openMenu } from "./menu";
import { renderSpaces, sameTarget } from "./spaces";
import { cleanTitle, renderTabs, TOOLS, type TabView, tabTitle, toolIcon } from "./tabs";
import { createTerminalPane, type TerminalPane } from "./terminal";

interface Tab extends TabView {
  pane: TerminalPane;
}

/** The tabs of one project. */
interface Group {
  tabs: Tab[];
  active: number | null;
}

const keyOf = (target: Target): string => `${target.spaceId}/${target.project ?? ""}`;

function findProject(spaces: Space[], target: Target | null): Project | null {
  const space = spaces.find((item) => item.id === target?.spaceId);
  if (!space || !target) return null;
  return target.project === null ? space : (space.projects.find((item) => item.name === target.project) ?? null);
}

function firstTarget(spaces: Space[]): Target | null {
  for (const space of spaces) {
    if (space.missing) continue;
    if (space.kind === "project") return { spaceId: space.id, project: null };
    if (space.projects.length) return { spaceId: space.id, project: space.projects[0].name };
  }
  return null;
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

  const sidebar = h("aside", { class: "sidebar" });
  const tabBar = h("div", { class: "titlebar", "data-tauri-drag-region": true });
  const header = h("header", { class: "panel-header" });
  const notice = h("div", { class: "notice", role: "alert", testid: "notice", hidden: true });
  // Terminals live here and are never re-rendered: moving one in the page would redraw it.
  const stage = h("div", { class: "stage" });
  const empty = h("div", { class: "empty", testid: "empty" });
  const host = h("div");
  root.replaceChildren(sidebar, h("main", { class: "main" }, tabBar, notice, h("div", { class: "panel" }, header, stage, empty)), host);

  const currentGroup = (): Group | undefined => (selected ? groups.get(keyOf(selected)) : undefined);
  const currentTab = (): Tab | undefined => {
    const group = currentGroup();
    return group?.tabs.find((tab) => tab.id === group.active);
  };

  function render(): void {
    const focused = focusKey(document.activeElement);
    sidebar.replaceChildren(
      h("div", { class: "window-buttons", "data-tauri-drag-region": true }),
      renderSpaces({
        spaces,
        selected,
        collapsed,
        add: addMenu,
        select,
        toggle(space) {
          if (!collapsed.delete(space.id)) collapsed.add(space.id);
          render();
        },
        edit: editMenu,
      }),
    );

    const project = findProject(spaces, selected);
    const group = currentGroup();
    const tab = currentTab();
    tabBar.replaceChildren(
      ...(group
        ? renderTabs({ tabs: group.tabs, active: group.active, select: selectTab, close: (id) => void closeTab(id), add: tabMenu })
        : []),
    );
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
    const choices = group ? toolItems() : spaces.length ? [] : addItems();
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
    groups.set(keyOf(target), { tabs: [], active: null });
    openTab("shell");
  }

  function openTab(tool: Tool): void {
    const group = currentGroup();
    if (!selected || !group) return;
    const id = (lastTab += 1);
    const pane = createPane(api, selected, tool, (title) => {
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
    const group = currentGroup();
    if (!group) return;
    group.active = id;
    render();
    currentTab()?.pane.focus();
  }

  async function closeTab(id: number): Promise<void> {
    const group = currentGroup();
    const tab = group?.tabs.find((item) => item.id === id);
    if (!group || !tab) return;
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
    openConfirmDialog(host, {
      title: "Close tab",
      message: `“${tabTitle(tab)}” is still running. Closing the tab stops it.`,
      confirmLabel: "Close tab",
      confirm: close,
    });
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

  const toolItems = (): MenuItem[] =>
    tools.map((tool) => ({
      label: TOOLS[tool].label,
      icon: toolIcon(tool),
      testid: `new-${tool}`,
      run: () => openTab(tool),
    }));

  function tabMenu(anchor: HTMLElement): void {
    openMenu(host, anchor, toolItems());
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

  // Branches and folders may have changed while another app was in front.
  window.addEventListener("focus", () => {
    void reload();
    if (!host.hasChildNodes()) currentTab()?.pane.focus();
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
