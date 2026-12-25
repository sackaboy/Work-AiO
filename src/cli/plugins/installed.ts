import { errorMessage } from "../../api";
import { h } from "../../dom";
import type { CliApi, Target, TerminalEvents, TerminalSize } from "../api";
import type { MenuItem } from "../menu";
import type { SidePanel } from "../panel";
import type { Manifest, Plugin, PluginCommand, PluginMenu, PluginPanel, Problem } from "./api";
import { matchesFile } from "./look";
import { createPluginPanel, type PagePanel } from "./panel";

const CHECKS_KEY = "carson-cli.checks";
const KIND_ICONS: Record<PluginCommand["kind"], string> = { run: "▶", debug: "◉", task: "⚙" };

/** Starts a command in a terminal of that size. Resolves to the id of the terminal. */
export type StartCommand = (size: TerminalSize, events: TerminalEvents) => Promise<number>;

export interface InstalledHost {
  /** Opens a tab for a command of a plugin. */
  open(target: Target, plugin: string, title: string, start: StartCommand): void;
  showProblems(target: Target, path: string, problems: Problem[]): void;
  report(message: string): void;
  nameOf(target: Target): string;
  /** Puts a new panel to the others. */
  addPanel(element: HTMLElement): void;
}

export interface Installed {
  update(plugins: Plugin[]): void;
  views(): Array<{ id: string; label: string; panel: SidePanel }>;
  /** What plugins add to a menu. `place` is the file and the line that it is for. */
  menu(where: PluginMenu["in"], target: Target, place?: { path: string; line?: number }): MenuItem[];
  /** To check a file now; nothing when no plugin does that. */
  checkMenu(target: Target, path: string): MenuItem[];
  check(target: Target, path: string): Promise<void>;
  hasChecks(): boolean;
}

/** Projects, by their path, whose files are checked when they are saved. */
const checkedProjects = (): string[] => JSON.parse(localStorage.getItem(CHECKS_KEY) ?? "[]") as string[];

/** Off until the user turns it on: a check can run code of the project, such as its build. */
export const isChecked = (projectPath: string): boolean => checkedProjects().includes(projectPath);

export function setChecked(projectPath: string, on: boolean): void {
  const others = checkedProjects().filter((path) => path !== projectPath);
  localStorage.setItem(CHECKS_KEY, JSON.stringify(on ? [...others, projectPath] : others));
}

/** What the installed plugins that are on add to the window. */
export function createInstalled(api: CliApi, host: InstalledHost): Installed {
  let plugins: Array<{ id: string; manifest: Manifest }> = [];
  const panels = new Map<string, { version: string; label: string; panel: PagePanel }>();
  /** The last check of each file. */
  const turns = new Map<string, number>();
  let lastTurn = 0;

  const checksOf = (path: string) =>
    plugins.flatMap(({ id, manifest }) =>
      manifest.checks.filter(({ files }) => matchesFile(files, path)).map((check) => ({ plugin: id, check: check.id })),
    );

  async function check(target: Target, path: string): Promise<void> {
    const checks = checksOf(path);
    if (!checks.length) return;
    const key = JSON.stringify([target, path]);
    const turn = (lastTurn += 1);
    turns.set(key, turn);
    const results = await Promise.allSettled(checks.map((item) => api.runPluginCheck(item.plugin, item.check, target, path)));
    // It was saved again meanwhile.
    if (turns.get(key) !== turn) return;
    turns.delete(key);
    // Without those that were turned off meanwhile.
    const kept = results.filter((_, index) => plugins.some(({ id }) => id === checks[index].plugin));
    host.showProblems(
      target,
      path,
      kept.flatMap((result) => (result.status === "fulfilled" ? result.value : [])),
    );
    const failures = kept.flatMap((result) => (result.status === "rejected" ? errorMessage(result.reason) : []));
    if (failures.length) host.report(failures.join("\n"));
  }

  return {
    update(list) {
      plugins = list.flatMap(({ id, enabled, manifest }) => (enabled && manifest ? { id, manifest } : []));
      const wanted = new Map<string, { plugin: string; version: string; item: PluginPanel }>(
        list.flatMap(({ id, enabled, manifest, version }) =>
          enabled && manifest
            ? manifest.panels.map((item) => [`panel:${id}:${item.id}`, { plugin: id, version: version ?? "", item }] as const)
            : [],
        ),
      );
      for (const [id, { version, panel }] of panels) {
        if (wanted.get(id)?.version === version) continue;
        panel.dispose();
        panels.delete(id);
      }
      for (const [id, { plugin, version, item }] of wanted) {
        if (panels.has(id)) continue;
        const panel = createPluginPanel(api, plugin, item, host.nameOf);
        panels.set(id, { version, label: item.title, panel });
        host.addPanel(panel.element);
      }
    },
    views: () => Array.from(panels, ([id, { label, panel }]) => ({ id, label, panel })),
    menu: (where, target, place) =>
      plugins.flatMap(({ id, manifest }) =>
        manifest.menus
          .filter((menu) => menu.in === where && (!place || matchesFile(menu.files, place.path)))
          .flatMap((menu) => manifest.commands.filter((command) => command.id === menu.command))
          .map(({ id: command, title, kind }) => ({
            label: title,
            icon: h("span", { class: "tool-icon", "aria-hidden": "true", text: KIND_ICONS[kind] }),
            testid: "plugin-command",
            run: () =>
              host.open(target, id, title, (size, events) => api.openPluginCommand(id, command, target, place ?? {}, size, events)),
          })),
      ),
    checkMenu: (target, path) =>
      checksOf(path).length ? [{ label: "Check file", testid: "check-file", run: () => void check(target, path) }] : [],
    check,
    hasChecks: () => plugins.some(({ manifest }) => manifest.checks.length > 0),
  };
}
