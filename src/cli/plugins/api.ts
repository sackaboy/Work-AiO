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

/** What an installed plugin declares in its `plugin.json`. */
export interface Manifest {
  name: string;
  description: string;
  themes: PluginTheme[];
  icons: Record<string, string>;
  commands: PluginCommand[];
  menus: PluginMenu[];
  checks: PluginCheck[];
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
  /** The address of a panel. */
  openPluginPanel(plugin: string, panel: string): Promise<string>;
  runPluginTask(plugin: string, command: string, target: Target, input: string): Promise<TaskResult>;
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
  openPluginPanel: (plugin, panel) => invoke("open_plugin_panel", { plugin, panel }),
  runPluginTask: (plugin, command, { spaceId, project }, input) =>
    invoke("run_plugin_task", { plugin, command, spaceId, project, input }),
  getPluginData: (plugin, key) => invoke("get_plugin_data", { plugin, key }),
  setPluginData: (plugin, key, value) => invoke("set_plugin_data", { plugin, key, value }),
};
