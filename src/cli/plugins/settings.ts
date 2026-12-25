import { errorMessage } from "../../api";
import { openDialog } from "../../dialog";
import { h } from "../../dom";
import type { Plugin } from "./api";

export interface SettingsEvents {
  list(): Promise<Plugin[]>;
  /** The names of tabs whose changes would be lost without the plugin. */
  unsaved(id: string): Promise<string[]>;
  turn(id: string, enabled: boolean): Promise<void>;
}

/** The settings of Carson CLI: for now, which plugins are on. */
export function openSettings(host: HTMLElement, events: SettingsEvents): void {
  const list = h("ul", {}, h("li", { class: "plugin", text: "…" }));
  openDialog(host, {
    title: "Settings",
    body: h("div", { class: "dialog-body plugins" }, h("h3", { text: "Plugins" }), list),
    submitLabel: "Done",
    noCancel: true,
    onSubmit: async () => null,
  });
  events.list().then(
    (plugins) => list.replaceChildren(...plugins.map((plugin) => pluginRow(plugin, events))),
    (thrown) => list.replaceChildren(h("li", { class: "plugin dialog-error", role: "alert", text: errorMessage(thrown) })),
  );
}

function pluginRow({ id, name, description, enabled }: Plugin, events: SettingsEvents): HTMLElement {
  const toggle = h("input", {
    type: "checkbox",
    testid: "plugin-toggle",
    data: { id },
    "aria-label": name,
    checked: enabled,
    on: { change: () => void change() },
  });
  const note = h("div", { class: "plugin-note", role: "alert", testid: "plugin-note", hidden: true });

  function say(...content: Array<string | HTMLElement>): void {
    note.replaceChildren(...content);
    note.hidden = !content.length;
  }

  async function turn(next: boolean): Promise<void> {
    toggle.disabled = true;
    say();
    try {
      await events.turn(id, next);
      enabled = next;
    } catch (thrown) {
      say(errorMessage(thrown));
    }
    toggle.checked = enabled;
    toggle.disabled = false;
    // Closing tabs gave the focus to the one that is left.
    toggle.focus();
  }

  async function change(): Promise<void> {
    const next = toggle.checked;
    toggle.disabled = true;
    const unsaved = next ? [] : await events.unsaved(id);
    if (!unsaved.length) return turn(next);
    toggle.checked = enabled;
    toggle.disabled = false;
    say(
      `Turning it off closes its tabs. These have changes that are not saved: ${unsaved.join(", ")}.`,
      h("button", {
        type: "button",
        class: "button small",
        testid: "plugin-off",
        text: "Discard changes and turn off",
        on: { click: () => void turn(false) },
      }),
    );
  }

  return h(
    "li",
    { class: "plugin", testid: "plugin", data: { id } },
    h("label", { class: "plugin-row" }, h("span", { class: "driver-text" }, h("strong", { text: name }), description), toggle),
    note,
  );
}
