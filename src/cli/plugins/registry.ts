import type { Extension } from "@codemirror/state";

import type { Target } from "../api";
import type { SidePanel } from "../panel";
import type { Plugin } from "./api";

/** What a plugin that comes with the app adds to the window. */
export interface BuiltInPlugin {
  /** Also the kind of its tabs, which are closed when it is turned off. */
  id: string;
  /** On the button that shows its panel. */
  label: string;
  panel: SidePanel;
  /** What it adds to an open file. `path` changes when the file is renamed. */
  editor(target: Target, path: () => string): Extension;
}

export interface Registry {
  /** Takes over what is on and off. A plugin that is not in the list is on. */
  update(plugins: Plugin[]): void;
  enabled(): BuiltInPlugin[];
  editor(target: Target, path: () => string): Extension;
}

export function createRegistry(plugins: BuiltInPlugin[]): Registry {
  let off = new Set<string>();
  const enabled = (): BuiltInPlugin[] => plugins.filter(({ id }) => !off.has(id));
  return {
    update(list) {
      off = new Set(list.filter((plugin) => !plugin.enabled).map(({ id }) => id));
    },
    enabled,
    editor: (target, path) => enabled().map((plugin) => plugin.editor(target, path)),
  };
}
