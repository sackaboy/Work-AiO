import { errorMessage } from "../api";
import { openConfirmDialog, openNameDialog } from "../bookmarkDialogs";
import { findByFocusKey, focusKey, h } from "../dom";
import type { CliApi, Project, Space, SpaceKind, Target } from "./api";
import { openMenu } from "./menu";
import { renderSpaces, sameTarget } from "./spaces";
import { createTerminalPane, type TerminalPane } from "./terminal";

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
  createPane: (api: CliApi, target: Target) => TerminalPane = createTerminalPane,
): { ready: Promise<void> } {
  let spaces: Space[] = [];
  let selected: Target | null = null;
  let error: string | null = null;
  const collapsed = new Set<number>();
  /** Terminals keep running while another project is shown. */
  const panes = new Map<string, TerminalPane>();

  const sidebar = h("aside", { class: "sidebar" });
  const header = h("header", { class: "titlebar", "data-tauri-drag-region": true });
  const notice = h("div", { class: "notice", role: "alert", testid: "notice", hidden: true });
  // Terminals live here and are never re-rendered: moving one in the page would redraw it.
  const stage = h("div", { class: "stage" });
  const empty = h("div", { class: "empty", testid: "empty" });
  const host = h("div");
  root.replaceChildren(sidebar, h("main", { class: "main" }, header, notice, stage, empty), host);

  const currentPane = (): TerminalPane | undefined => (selected ? panes.get(keyOf(selected)) : undefined);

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
    findByFocusKey(sidebar, focused)?.focus();

    const project = findProject(spaces, selected);
    header.replaceChildren(
      h("strong", { testid: "project-name", "data-tauri-drag-region": true, text: project?.name ?? "Carson CLI" }),
      project
        ? h("span", {
            testid: "project-path",
            "data-tauri-drag-region": true,
            text: project.branch ? `${project.path} · ${project.branch}` : project.path,
          })
        : "",
    );
    notice.hidden = error === null;
    notice.textContent = error;
    empty.hidden = selected !== null;
    empty.replaceChildren(
      h("p", {
        text: spaces.length ? "Choose a project to open a terminal in it." : "Add a project to open a terminal in it.",
      }),
      spaces.length
        ? ""
        : h(
            "div",
            { class: "empty-actions" },
            ...addItems().map((item) =>
              h("button", { type: "button", class: "button", testid: `empty-${item.testid}`, text: item.label, on: { click: item.run } }),
            ),
          ),
    );
    for (const [key, pane] of panes) pane.element.hidden = !selected || key !== keyOf(selected);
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
    let pane = panes.get(keyOf(target));
    if (pane) {
      render();
      pane.focus();
      return;
    }
    pane = createPane(api, target);
    panes.set(keyOf(target), pane);
    stage.append(pane.element);
    render();
    void pane.start();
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

  const addItems = () => [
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
        for (const [key, pane] of panes) {
          if (!key.startsWith(`${space.id}/`)) continue;
          pane.dispose();
          panes.delete(key);
        }
        if (selected?.spaceId === space.id) selected = null;
        await reload();
      },
    });
  }

  // Branches and folders may have changed while another app was in front.
  window.addEventListener("focus", () => {
    void reload();
    if (!host.hasChildNodes()) currentPane()?.focus();
  });

  async function boot(): Promise<void> {
    render();
    await reload();
    const target = firstTarget(spaces);
    if (target && !sameTarget(selected, target)) select(target);
  }

  return { ready: boot() };
}
