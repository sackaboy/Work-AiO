import { h } from "../dom";
import type { Target, Tool } from "./api";
import { fileIcon } from "./plugins/look";

/**
 * What a tab holds: a program, a file in the editor, its changes, the list of past chats, something of a
 * database, an HTTP request, or a command of a plugin.
 */
export type TabKind = Tool | "file" | "diff" | "history" | "table" | "console" | "curl" | "task";

export const TOOLS: Record<TabKind, { label: string; icon: string; color: string }> = {
  shell: { label: "Terminal", icon: "❯", color: "#8be36b" },
  claude: { label: "Claude Code", icon: "✻", color: "#e08a63" },
  claudeask: { label: "Claude Code (asks first)", icon: "✻", color: "#e08a63" },
  codex: { label: "Codex", icon: "◎", color: "#8fc7d4" },
  gemini: { label: "Gemini", icon: "✦", color: "#7aa7ff" },
  opencode: { label: "OpenCode", icon: "▣", color: "#c9a0e8" },
  file: { label: "File", icon: "≡", color: "#8fb0f0" },
  diff: { label: "Changes", icon: "±", color: "#8be36b" },
  history: { label: "AI Chat History", icon: "↺", color: "#b9bdcb" },
  table: { label: "Table", icon: "▦", color: "#8fc7d4" },
  console: { label: "Console", icon: "⌗", color: "#e0c58a" },
  curl: { label: "CarsonCurl", icon: "⇄", color: "#ff9f6b" },
  task: { label: "Command", icon: "▶", color: "#8be36b" },
};

export interface TabView {
  id: number;
  tool: TabKind;
  title: string | null;
  /** The file in the editor. */
  path?: string | null;
  /** Set when it is pinned and shown in every project: the one it goes back to. */
  home?: Target;
}

export interface TabsProps {
  tabs: TabView[];
  active: number | null;
  select(id: number): void;
  close(id: number): void;
  add(anchor: HTMLElement): void;
  menu(id: number, anchor: HTMLElement, point: { x: number; y: number }): void;
  /** The mouse button went down on a tab, which may be the start of a drag. */
  drag(press: PointerEvent, item: HTMLElement): void;
}

export const tabTitle = (tab: TabView): string => tab.title ?? TOOLS[tab.tool].label;

export function toolIcon(tool: TabKind): HTMLElement {
  const { icon, color } = TOOLS[tool];
  return h("span", { class: "tool-icon", "aria-hidden": "true", style: `color: ${color}`, text: icon });
}

/**
 * What a program calls its window, without the leading symbols: agents animate
 * those, and drawing the tabs again for each frame would get in the way.
 */
export function cleanTitle(title: string): string | null {
  return title.replace(/^[^\p{L}\p{N}~/]+/u, "").trim() || null;
}

/** The tab on which the wheel of the mouse went down. The tabs can be drawn again before it comes up. */
let pressed: number | null = null;

export function renderTabs(props: TabsProps): HTMLElement[] {
  return [
    h(
      "div",
      {
        class: "tab-list",
        role: "tablist",
        "data-tauri-drag-region": true,
        on: {
          // A mouse has only a wheel that turns up and down.
          wheel: (event) => {
            if (!event.deltaX) (event.currentTarget as HTMLElement).scrollLeft += event.deltaY;
          },
        },
      },
      ...props.tabs.map((tab) => {
        const active = tab.id === props.active;
        const title = tabTitle(tab);
        return h(
          "div",
          {
            class: `tab${active ? " active" : ""}`,
            role: "presentation",
            data: { id: tab.id },
            on: {
              pointerdown: (event) => props.drag(event, event.currentTarget as HTMLElement),
              // The wheel closes it, as in a browser. Without this the page would begin to scroll by itself.
              mousedown: (event) => {
                if (event.button !== 1) return;
                event.preventDefault();
                pressed = tab.id;
              },
              mouseup: (event) => {
                if (event.button === 1 && pressed === tab.id) props.close(tab.id);
              },
              contextmenu: (event) => {
                event.preventDefault();
                props.menu(tab.id, event.currentTarget as HTMLElement, { x: event.clientX, y: event.clientY });
              },
            },
          },
          h(
            "button",
            {
              type: "button",
              class: "tab-link",
              role: "tab",
              testid: "tab",
              data: { id: tab.id },
              "aria-selected": String(active),
              title,
              on: { click: () => props.select(tab.id) },
            },
            (tab.path && fileIcon(tab.path)) || toolIcon(tab.tool),
            h("span", { class: "tab-title", text: title }),
            tab.home ? h("span", { class: "tab-pin", testid: "tab-pin", title: "Pinned in all projects", text: "📌" }) : null,
          ),
          h("button", {
            type: "button",
            class: "icon-button",
            testid: "tab-close",
            data: { id: tab.id },
            "aria-label": `Close ${title}`,
            text: "×",
            on: { click: () => props.close(tab.id) },
          }),
        );
      }),
    ),
    h("button", {
      type: "button",
      class: "icon-button",
      testid: "add-tab",
      "aria-label": "New tab",
      text: "＋",
      on: { click: (event) => props.add(event.currentTarget as HTMLElement) },
    }),
  ];
}
