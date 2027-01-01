import { Channel, invoke } from "@tauri-apps/api/core";

import type { Target, TerminalEvents, TerminalSize } from "../api";

export interface PluginTheme {
  name: string;
  ui: Record<string, string>;
  editor: Record<string, string>;
  terminal: Record<string, string>;
}

export interface PluginCommand {
  id: string;
  title: string;
  kind: "run" | "debug" | "task";
  run: string[];
}

export interface PluginMenu {
  in: "project" | "file" | "code" | "tab";
  command: string;
  /** File names, or endings such as `*.go`. None means all files. */
  files: string[];
}

export interface PluginCheck {
  id: string;
  title: string;
  run: string[];
  files: string[];
}

export interface PluginPanel {
  id: string;
  title: string;
  /** Its button is before those of the app. */
  first: boolean;
}

/** A command that finds code which is not in the project. */
export interface PluginSource {
  command: string;
  files: string[];
}

/** A program that keeps running, and is asked while files are edited. */
export interface PluginService {
  title: string;
  run: string[];
  files: string[];
  gives: Array<"problems" | "completions" | "source">;
}

/** Something that can be created in a folder; see docs/plugins.md. */
export interface NewItem {
  title: string;
  /** Its name in the plugin; the picture comes from `readPluginNewIcons`. */
  icon?: string | null;
  /** Without it, a folder is created. */
  file?: string | null;
  text: string;
  packages: boolean;
}

/** What a command of `sources` reads. */
export interface SourceQuestion {
  name: string;
  line: number;
  /** Only for a service. */
  column?: number;
  /** `service` in `service.create()`. */
  qualifier: string | null;
  /** The file in the project that the name is in, and its text on screen. */
  path: string | null;
  text: string | null;
  /** Or the code of a library, as the command named it. */
  key: string | null;
}

/** What it answers. */
export interface SourceAnswer {
  /** Looks like a path: its end is the name of the tab, and tells the language. */
  title: string;
  /** Names this code when something in it is looked up. */
  key: string;
  line: number;
  text: string;
}

/** Or it answers with a place in the project. */
export interface PlaceAnswer {
  path: string;
  line: number;
  column: number;
}

/** What an installed plugin declares in its `plugin.json`. */
export interface Manifest {
  name: string;
  description: string;
  themes: PluginTheme[];
  icons: Record<string, string>;
  commands: PluginCommand[];
  menus: PluginMenu[];
  checks: PluginCheck[];
  sources: PluginSource[];
  service?: PluginService | null;
  /** The files that its debugger can stop in. */
  breakpoints?: string[];
  /** Stands in for New File and New Folder below a folder with one of the files in `projects`. */
  new?: { projects: string[]; items: NewItem[] } | null;
  panels: PluginPanel[];
}

export interface Plugin {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  /** These are only there for a plugin that was installed. */
  version?: string | null;
  /** Why it adds nothing although it is on. */
  problem?: string | null;
  manifest?: Manifest | null;
}

/** A plugin that was downloaded, but is not installed yet. */
export interface Preview {
  token: string;
  id: string;
  version: string;
  commit: string;
  manifest: Manifest;
  /** The version that is installed now. */
  replaces: string | null;
  /** It starts other programs than that one. */
  commands_changed: boolean;
}

export interface Problem {
  /** From 1, like the column. */
  line: number;
  column: number | null;
  severity: "error" | "warning" | "info";
  message: string;
}

/** A problem with the plugin that found it. */
export interface FoundProblem extends Problem {
  plugin: string;
}

/** What a program did that ran in the background. */
export interface TaskResult {
  /** Null when it was stopped. */
  code: number | null;
  output: string;
  error: string;
}

export interface PluginsApi {
  listPlugins(): Promise<Plugin[]>;
  setPluginEnabled(id: string, enabled: boolean): Promise<void>;
  /** Downloads `github.com/owner/repo` or `github.com/owner/repo@v1.2.0`, to be looked at first. */
  preparePlugin(source: string): Promise<Preview>;
  installPlugin(token: string): Promise<void>;
  removePlugin(id: string): Promise<void>;
  /** Runs a command in a terminal, for a file or with the input of a panel. Resolves to the id of that. */
  openPluginCommand(
    plugin: string,
    command: string,
    target: Target,
    place: { path?: string; line?: number; input?: string },
    size: TerminalSize,
    events: TerminalEvents,
  ): Promise<number>;
  /** Looks at the file as it is on disk. */
  runPluginCheck(plugin: string, check: string, target: Target, path: string): Promise<Problem[]>;
  /** Addresses of pictures, by the files that they are for. */
  readPluginIcons(plugin: string): Promise<Record<string, string>>;
  /** The same for what it can create, in the order of its items. */
  readPluginNewIcons(plugin: string): Promise<Array<string | null>>;
  /** The address of a panel. */
  openPluginPanel(plugin: string, panel: string): Promise<string>;
  runPluginTask(plugin: string, command: string, target: Target, input: string): Promise<TaskResult>;
  /** Asks the service of a plugin. What is asked and answered is between the two; see docs/plugins.md. */
  askPluginService(plugin: string, target: Target, question: object): Promise<unknown>;
  /** The lines of a file where debuggers stop. */
  readBreakpoints(target: Target, path: string): Promise<number[]>;
  setBreakpoints(target: Target, path: string, lines: number[]): Promise<void>;
  getPluginData(plugin: string, key: string): Promise<string | null>;
  /** Null removes it. */
  setPluginData(plugin: string, key: string, value: string | null): Promise<void>;
}

/** What a terminal sends: its output as bytes, and then how it ended. */
export function terminalChannel(events: TerminalEvents): Channel<ArrayBuffer | { exit: number }> {
  return new Channel((message) => {
    if (message instanceof ArrayBuffer) events.output(new Uint8Array(message));
    else events.exit(message.exit);
  });
}

export const tauriPluginsApi: PluginsApi = {
  listPlugins: () => invoke("list_plugins"),
  setPluginEnabled: (id, enabled) => invoke("set_plugin_enabled", { id, enabled }),
  preparePlugin: (source) => invoke("prepare_plugin", { source }),
  installPlugin: (token) => invoke("install_plugin", { token }),
  removePlugin: (id) => invoke("remove_plugin", { id }),
  openPluginCommand: (plugin, command, { spaceId, project }, { path, line, input }, { rows, cols }, events) =>
    invoke("open_plugin_command", { plugin, command, spaceId, project, path, line, input, rows, cols, onEvent: terminalChannel(events) }),
  runPluginCheck: (plugin, check, { spaceId, project }, path) =>
    invoke("run_plugin_check", { plugin, check, spaceId, project, path }),
  readPluginIcons: (plugin) => invoke("read_plugin_icons", { plugin }),
  readPluginNewIcons: (plugin) => invoke("read_plugin_new_icons", { plugin }),
  openPluginPanel: (plugin, panel) => invoke("open_plugin_panel", { plugin, panel }),
  runPluginTask: (plugin, command, { spaceId, project }, input) =>
    invoke("run_plugin_task", { plugin, command, spaceId, project, input }),
  askPluginService: (plugin, { spaceId, project }, question) => invoke("ask_plugin_service", { plugin, spaceId, project, question }),
  readBreakpoints: ({ spaceId, project }, path) => invoke("read_breakpoints", { spaceId, project, path }),
  setBreakpoints: ({ spaceId, project }, path, lines) => invoke("set_breakpoints", { spaceId, project, path, lines }),
  getPluginData: (plugin, key) => invoke("get_plugin_data", { plugin, key }),
  setPluginData: (plugin, key, value) => invoke("set_plugin_data", { plugin, key, value }),
};
