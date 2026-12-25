import type { ITheme } from "@xterm/xterm";

import { h } from "../../dom";
import { terminalTheme } from "../theme";
import type { Plugin, PluginsApi, PluginTheme } from "./api";

const LOOK_KEY = "carson-cli.look";

/** What the user chose. It stays while the plugin is off, and counts again when it is back. */
export interface LookChoice {
  theme: { plugin: string; name: string } | null;
  /** The plugin whose icons files have. */
  icons: string | null;
}

let theme: PluginTheme | null = null;
let icons: Record<string, string> = {};
const listeners = new Set<() => void>();
/** The last call of `applyLook`. */
let lastTurn = 0;

/** Calls back when colours or icons change, until the function that it returns is called. */
export function onLook(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const terminalColors = (): ITheme => ({ ...terminalTheme, ...theme?.terminal });

export function chosenLook(): LookChoice {
  return { theme: null, icons: null, ...(JSON.parse(localStorage.getItem(LOOK_KEY) ?? "{}") as Partial<LookChoice>) };
}

export const chooseLook = (choice: LookChoice): void => localStorage.setItem(LOOK_KEY, JSON.stringify(choice));

const propertiesOf = (of: PluginTheme | null): Array<[name: string, color: string]> => [
  ...Object.entries(of?.ui ?? {}).map(([name, color]): [string, string] => [`--${name}`, color]),
  // Used by `codeColors`.
  ...Object.entries(of?.editor ?? {}).map(([name, color]): [string, string] => [`--code-${name}`, color]),
];

/** Shows what was chosen, as far as its plugin is on. */
export async function applyLook(api: PluginsApi, plugins: Plugin[]): Promise<void> {
  const turn = (lastTurn += 1);
  const choice = chosenLook();
  const manifestOf = (id: string | undefined | null) => plugins.find((plugin) => plugin.id === id && plugin.enabled)?.manifest;
  const nextTheme = manifestOf(choice.theme?.plugin)?.themes.find(({ name }) => name === choice.theme?.name) ?? null;
  const hasIcons = choice.icons !== null && manifestOf(choice.icons);
  // Without them files have the usual icon.
  const nextIcons = hasIcons ? await api.readPluginIcons(choice.icons!).catch(() => ({})) : {};
  // Something else was chosen while the icons were read.
  if (turn !== lastTurn) return;
  if (JSON.stringify([nextTheme, nextIcons]) === JSON.stringify([theme, icons])) return;
  const { style } = document.documentElement;
  for (const [name] of propertiesOf(theme)) style.removeProperty(name);
  for (const [name, color] of propertiesOf(nextTheme)) style.setProperty(name, color);
  theme = nextTheme;
  icons = nextIcons;
  for (const listener of listeners) listener();
}

const matches = (pattern: string, name: string): boolean =>
  pattern.startsWith("*") ? name.endsWith(pattern.slice(1)) : name === pattern;

/** Whether a file is meant by a list of names and endings. An empty list means all files. */
export function matchesFile(patterns: string[], path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return !patterns.length || patterns.some((pattern) => matches(pattern, name));
}

/** The icon that a plugin has for a file, or null. The longest name that fits is meant. */
export function fileIcon(path: string): HTMLElement | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const found = Object.keys(icons)
    .filter((pattern) => matches(pattern, name))
    .sort((a, b) => Number(a.startsWith("*")) - Number(b.startsWith("*")) || b.length - a.length);
  return found.length ? h("img", { class: "file-picture", src: icons[found[0]], alt: "", draggable: "false" }) : null;
}
