import { errorMessage } from "../../api";
import { h } from "../../dom";
import type { Target } from "../api";
import type { SidePanel } from "../panel";
import { sameTarget } from "../spaces";
import type { PluginPanel, PluginsApi } from "./api";

export interface PagePanel extends SidePanel {
  dispose(): void;
}

interface FrameKey extends Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "repeat"> {
  keyboard: string;
  key: unknown;
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string") throw new Error(`${name} must be a text`);
  return value;
}

/**
 * A panel whose page comes from a plugin. The page is in a frame without any rights: it cannot
 * reach this window or the commands of the app. It asks for things with messages
 * `{ id, method, params }` and gets `{ id, result }` or `{ id, error }`; see docs/plugins.md.
 */
export function createPluginPanel(
  api: PluginsApi,
  plugin: string,
  { id, title }: PluginPanel,
  nameOf: (target: Target) => string,
  /** Runs a command of the plugin in a tab. */
  open: (target: Target, command: string, input: string) => void,
): PagePanel {
  let target: Target | null = null;
  let frame: HTMLIFrameElement | null = null;
  let disposed = false;
  const note = h("p", { class: "changes-note", role: "alert", hidden: true });
  const element = h(
    "section",
    { class: "side-view", "aria-label": title, testid: "plugin-panel", data: { id: plugin }, hidden: true },
    h("div", { class: "changes-heading" }, h("span", { text: title })),
    note,
  );

  const project = (): { name: string } | null => (target ? { name: nameOf(target) } : null);
  // The frame has no origin that could be named here. When it goes to another page, it is dropped.
  const post = (message: object): void => frame?.contentWindow?.postMessage(message, "*");

  async function answer(method: unknown, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "project":
        return project();
      case "get":
        return api.getPluginData(plugin, text(params.key, "key"));
      case "set":
        return api.setPluginData(plugin, text(params.key, "key"), params.value === null ? null : text(params.value, "value"));
      case "run":
        if (!target) throw new Error("choose a project first");
        return api.runPluginTask(plugin, text(params.command, "command"), target, text(params.input ?? "", "input"));
      case "open":
        if (!target) throw new Error("choose a project first");
        return open(target, text(params.command, "command"), text(params.input ?? "", "input"));
      default:
        throw new Error(`there is no method ${String(method)}`);
    }
  }

  /** Keys that the frame got (FRAME_SCRIPT in page.rs), for the shortcuts of the window. */
  function pressed({ keyboard, key, metaKey, ctrlKey, altKey, shiftKey, repeat }: FrameKey): void {
    // The page can send this too, but then only while the user is in it.
    if (document.activeElement !== frame || (keyboard !== "keydown" && keyboard !== "keyup")) return;
    window.dispatchEvent(new KeyboardEvent(keyboard, { key: String(key), metaKey, ctrlKey, altKey, shiftKey, repeat }));
  }

  function onMessage(event: MessageEvent): void {
    // Other panels send messages too.
    if (!frame || event.source !== frame.contentWindow) return;
    if (typeof (event.data as { keyboard?: unknown } | null)?.keyboard === "string") return pressed(event.data as FrameKey);
    const { id: call, method, params } = (event.data ?? {}) as { id?: unknown; method?: unknown; params?: Record<string, unknown> };
    if (typeof call !== "number" && typeof call !== "string") return;
    answer(method, params ?? {}).then(
      (result) => post({ id: call, result: result ?? null }),
      (thrown) => post({ id: call, error: errorMessage(thrown) }),
    );
  }
  window.addEventListener("message", onMessage);

  async function load(): Promise<void> {
    if (frame) return;
    let loads = 0;
    const page = h("iframe", {
      class: "plugin-frame",
      title,
      sandbox: "allow-scripts",
      referrerpolicy: "no-referrer",
      on: {
        load() {
          if ((loads += 1) < 2 || frame !== page) return;
          // What is there now may not be of the plugin, and must not get its answers.
          frame = null;
          page.remove();
          note.textContent = "This panel left its page. Open it again to start anew.";
          note.hidden = false;
        },
      },
    });
    frame = page;
    try {
      const address = await api.openPluginPanel(plugin, id);
      if (disposed) return;
      frame.src = address;
      note.hidden = true;
      element.append(frame);
    } catch (thrown) {
      // Tried again when it is opened the next time.
      frame = null;
      note.textContent = errorMessage(thrown);
      note.hidden = false;
    }
  }

  return {
    element,
    show(next) {
      if (next === target || (next && target && sameTarget(next, target))) return;
      target = next;
      post({ event: "project", project: project() });
    },
    setOpen(open) {
      element.hidden = !open;
      if (open) void load();
    },
    refresh: async () => {},
    dispose() {
      disposed = true;
      window.removeEventListener("message", onMessage);
      element.remove();
    },
  };
}
