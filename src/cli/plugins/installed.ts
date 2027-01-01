import type { Extension, Text } from "@codemirror/state";

import { errorMessage } from "../../api";
import { h } from "../../dom";
import type { CliApi, Target, TerminalEvents, TerminalSize } from "../api";
import { parentOf } from "../files";
import type { MenuItem } from "../menu";
import type { SidePanel } from "../panel";
import type { FoundProblem, Manifest, NewItem, Plugin, PluginCommand, PluginMenu, PluginPanel, PlaceAnswer, PluginService, Problem, SourceAnswer, SourceQuestion } from "./api";
import { keyOf } from "../spaces";
import { matchesFile } from "./look";
import { createPluginPanel, type PagePanel } from "./panel";
import { fileService, type Suggestions } from "./service";

const CHECKS_KEY = "carson-cli.checks";
const KIND_ICONS: Record<PluginCommand["kind"], string> = { run: "▶", debug: "◉", task: "⚙" };

/** Starts a command in a terminal of that size. Resolves to the id of the terminal. */
export type StartCommand = (size: TerminalSize, events: TerminalEvents) => Promise<number>;

export interface InstalledHost {
  /** Opens a tab for a command of a plugin. */
  open(target: Target, plugin: string, title: string, start: StartCommand): void;
  /** `complete` tells whether all checks could run. */
  showProblems(target: Target, path: string, problems: FoundProblem[], complete: boolean): void;
  /** Whether the open file is on disk as it is on screen. */
  isSaved(target: Target, path: string): Promise<boolean>;
  report(message: string): void;
  nameOf(target: Target): string;
  /** Puts a new panel to the others. */
  addPanel(element: HTMLElement): void;
}

export interface Installed {
  update(plugins: Plugin[]): void;
  views(): Array<{ id: string; label: string; first: boolean; panel: SidePanel }>;
  /** What plugins add to a menu. `place` is the file and the line that it is for. */
  menu(where: PluginMenu["in"], target: Target, place?: { path: string; line?: number }): MenuItem[];
  /** To check a file now; nothing when no plugin does that. */
  checkMenu(target: Target, path: string): MenuItem[];
  check(target: Target, path: string): Promise<void>;
  hasChecks(): boolean;
  /** Code of a library that a name in this file leads to, or null when no plugin knows it. */
  findSource(target: Target, file: string, question: SourceQuestion): Promise<(SourceAnswer & { plugin: string }) | PlaceAnswer | null>;
  /** Whether that is answered at once, by a program that runs already. */
  isQuickSource(file: string): boolean;
  /** What services add to a file while it is edited. `show` gets the problems of `text`. */
  editor(target: Target, path: () => string, show: (problems: FoundProblem[], isComplete: boolean, text: Text) => void): Extension;
  /** Whether the debugger of a plugin can stop in a file. */
  canStop(path: string): boolean;
  /**
   * What stands in for New File and New Folder in `folder`: nothing when its project is not one of a plugin.
   * Null when no plugin has such a thing, which is known without looking.
   */
  newItems(target: Target, folder: string): Promise<OfferedItem[]> | null;
  isOn(plugin: string): boolean;
}

export interface OfferedItem {
  item: NewItem;
  icon?: HTMLElement;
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
  const panels = new Map<string, { version: string; label: string; first: boolean; panel: PagePanel }>();
  /** What is checked in each project now, with what waits for it. */
  const queues = new Map<string, Promise<void>>();
  /** The last check of each file. */
  const turns = new Map<string, number>();
  let lastTurn = 0;

  const checksOf = (path: string) =>
    plugins.flatMap(({ id, manifest }) =>
      manifest.checks.filter(({ files }) => matchesFile(files, path)).map((check) => ({ plugin: id, check: check.id })),
    );

  /** The first plugin whose service gives this for a file. */
  const serviceOf = (path: string, gift: PluginService["gives"][number]): string | undefined =>
    plugins.find(({ manifest: { service } }) => service && service.gives.includes(gift) && matchesFile(service.files, path))?.id;

  /** What a service could not do. It is asked with each key, and says the same each time. */
  let said = "";

  async function ask<T>(gift: PluginService["gives"][number], target: Target, path: string, question: object): Promise<(T & { plugin: string }) | null> {
    const plugin = serviceOf(path, gift);
    if (!plugin) return null;
    try {
      const answer = (await api.askPluginService(plugin, target, { do: gift, path, ...question })) as T | null;
      said = "";
      return answer && { ...answer, plugin };
    } catch (thrown) {
      const message = errorMessage(thrown);
      if (message !== said && plugins.some(({ id }) => id === plugin)) host.report(message);
      said = message;
      return null;
    }
  }

  function checkedSource(answer: Partial<SourceAnswer>, plugin: string, name: string): SourceAnswer & { plugin: string } {
    const { title, key, line, text } = answer;
    if (typeof title !== "string" || typeof key !== "string" || typeof line !== "number" || typeof text !== "string") {
      throw new Error(`${name} gave an answer that cannot be shown.`);
    }
    return { plugin, title, key, line, text };
  }

  function openCommand(plugin: string, command: string, target: Target, place: { path?: string; line?: number; input?: string } = {}): void {
    const found = plugins.find(({ id }) => id === plugin)?.manifest.commands.find(({ id }) => id === command);
    if (!found) throw new Error(`${plugin} has no command ${command}`);
    host.open(target, plugin, found.title, (size, events) => api.openPluginCommand(plugin, command, target, place, size, events));
  }

  /**
   * One after the other in a project: two builds at once would write to the same files. What
   * was saved again before its turn is only checked once.
   */
  async function check(target: Target, path: string): Promise<void> {
    if (!checksOf(path).length) return;
    const key = JSON.stringify([target, path]);
    const turn = (lastTurn += 1);
    turns.set(key, turn);
    const project = keyOf(target);
    const mine = (queues.get(project) ?? Promise.resolve()).then(() => (turns.get(key) === turn ? runChecks(target, path) : undefined));
    queues.set(project, mine);
    await mine;
    if (turns.get(key) === turn) turns.delete(key);
    if (queues.get(project) === mine) queues.delete(project);
  }

  async function runChecks(target: Target, path: string): Promise<void> {
    const problems: FoundProblem[] = [];
    const failures: string[] = [];
    let ran = 0;
    const isOn = (plugin: string): boolean => plugins.some(({ id }) => id === plugin);
    for (const { plugin, check: id } of checksOf(path)) {
      // It can have been turned off since, also while it ran.
      if (!isOn(plugin)) continue;
      try {
        const found = await api.runPluginCheck(plugin, id, target, path);
        if (!isOn(plugin)) continue;
        ran += 1;
        problems.push(...found.map((problem) => ({ ...problem, plugin })));
      } catch (thrown) {
        if (isOn(plugin)) failures.push(errorMessage(thrown));
      }
    }
    // When none ran, nothing is known about the file: what was marked before stays.
    if (ran) host.showProblems(target, path, problems, !failures.length);
    if (failures.length) host.report(failures.join("\n"));
  }

  async function findNewItems(target: Target, folder: string): Promise<OfferedItem[]> {
    const places = [folder];
    while (places[0]) places.unshift(parentOf(places[0]));
    // A folder that cannot be read tells nothing.
    const lists = await Promise.all(places.map((place) => api.listDirectory(target, place).catch(() => null)));
    const files = lists.flatMap((list) => list?.entries ?? []).filter((entry) => !entry.folder);
    const found = plugins.map(async ({ id, manifest: { new: created } }) => {
      if (!created || !files.some(({ name }) => matchesFile(created.projects, name))) return [];
      const icons = await api.readPluginNewIcons(id).catch(() => []);
      return created.items.map((item, index) => {
        const src = icons[index];
        return { item, icon: src ? h("img", { class: "file-picture", src, alt: "" }) : undefined };
      });
    });
    return (await Promise.all(found)).flat();
  }

  async function checkNow(target: Target, path: string): Promise<void> {
    if (await host.isSaved(target, path)) return check(target, path);
    host.report(`Save ${path} first: checks read the file from disk.`);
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
        const panel = createPluginPanel(api, plugin, item, host.nameOf, (target, command, input) => openCommand(plugin, command, target, { input }));
        panels.set(id, { version, label: item.title, first: item.first, panel });
        host.addPanel(panel.element);
      }
    },
    views: () => Array.from(panels, ([id, { label, first, panel }]) => ({ id, label, first, panel })),
    menu: (where, target, place) =>
      plugins.flatMap(({ id, manifest }) =>
        manifest.menus
          .filter((menu) => menu.in === where && (!place || matchesFile(menu.files, place.path)))
          .flatMap((menu) => manifest.commands.filter((command) => command.id === menu.command))
          .map(({ id: command, title, kind }) => ({
            label: title,
            icon: h("span", { class: "tool-icon", "aria-hidden": "true", text: KIND_ICONS[kind] }),
            testid: "plugin-command",
            run: () => openCommand(id, command, target, place),
          })),
      ),
    checkMenu: (target, path) =>
      checksOf(path).length ? [{ label: "Check file", testid: "check-file", run: () => void checkNow(target, path) }] : [],
    check,
    async findSource(target, file, question) {
      const service = serviceOf(file, "source");
      if (service) {
        // A plugin that does not know `places` only tells what is not in the project.
        const answer = (await api.askPluginService(service, target, { do: "source", places: true, ...question })) as Partial<SourceAnswer & PlaceAnswer> | null;
        if (typeof answer?.path === "string" && typeof answer.line === "number") return { path: answer.path, line: answer.line, column: answer.column ?? 1 };
        if (answer) return checkedSource(answer, service, service);
      }
      const { column: _column, ...asked } = question;
      for (const { id, manifest } of plugins) {
        for (const { command, files } of manifest.sources) {
          if (!matchesFile(files, file)) continue;
          const { code, output, error } = await api.runPluginTask(id, command, target, JSON.stringify(asked));
          if (code !== 0) throw new Error(error.trim() || `${manifest.name} was stopped.`);
          if (!output.trim()) continue;
          return checkedSource(JSON.parse(output) as Partial<SourceAnswer>, id, manifest.name);
        }
      }
      return null;
    },
    isQuickSource: (file) => serviceOf(file, "source") !== undefined,
    editor(target, path, show) {
      let checker = "";
      return fileService({
        async problems(text) {
          const found = await ask<{ problems: Problem[]; again?: number }>("problems", target, path(), { text });
          checker = found?.plugin ?? "";
          return found;
        },
        completions: (text, offset) => ask<Suggestions>("completions", target, path(), { text, offset }),
        show: (problems, text, isComplete) => show(problems.map((problem) => ({ ...problem, plugin: checker })), isComplete, text),
      });
    },
    canStop: (path) => plugins.some(({ manifest: { breakpoints } }) => !!breakpoints?.length && matchesFile(breakpoints, path)),
    newItems: (target, folder) => (plugins.some(({ manifest }) => manifest.new) ? findNewItems(target, folder) : null),
    isOn: (plugin) => plugins.some(({ id }) => id === plugin),
    hasChecks: () => plugins.some(({ manifest }) => manifest.checks.length > 0),
  };
}
