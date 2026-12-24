import { errorMessage } from "../api";
import { findByFocusKey, focusKey, h } from "../dom";
import { formatDateTime, formatRelative } from "../format";
import type { Chat, Chats, CliApi, Target } from "./api";
import { TOOLS, toolIcon } from "./tabs";

export interface ChatHistory {
  element: HTMLElement;
  /** Shows the chats of a project, or nothing. */
  show(target: Target | null): void;
  refresh(): Promise<void>;
}

/** The past chats of a project. `open` goes on with one of them, `add` brings in others, and `menu` is a right click. */
export function createChatHistory(
  api: CliApi,
  open: (target: Target, chat: Chat) => void,
  add: (target: Target) => void,
  menu: (target: Target, chat: Chat, anchor: HTMLElement, point: { x: number; y: number }) => void,
): ChatHistory {
  const note = h("p", { class: "space-note", role: "status", testid: "chats-note" });
  const list = h("ul");
  const element = h(
    "section",
    { class: "chat-history", testid: "chat-history", "aria-label": TOOLS.history.label },
    h(
      "div",
      { class: "chat-heading" },
      h("h2", { class: "list-heading", text: TOOLS.history.label }),
      h("button", {
        type: "button",
        class: "button small",
        testid: "import-chats",
        text: "Import chats…",
        on: { click: () => target && add(target) },
      }),
    ),
    note,
    list,
  );
  let target: Target | null = null;
  let drawn = "";

  function draw(rows: HTMLElement[], text: string): void {
    note.textContent = text;
    note.hidden = !text;
    const focused = focusKey(document.activeElement);
    list.replaceChildren(...rows);
    findByFocusKey(list, focused)?.focus();
  }

  async function refresh(): Promise<void> {
    const asked = target;
    if (!asked) return;
    let found: Chats;
    try {
      found = await api.listChats(asked);
    } catch (thrown) {
      found = { chats: [], problem: errorMessage(thrown) };
    }
    // Another project was chosen meanwhile.
    if (asked !== target) return;
    const { chats, problem } = found;
    const times = chats.map((chat) => formatRelative(chat.updated));
    // Drawing again for nothing could swallow a click that is under way.
    const next = JSON.stringify([chats, times, problem]);
    if (next === drawn) return;
    drawn = next;
    const rows = chats.map((chat, index) =>
      h(
        "li",
        {},
        h(
          "button",
          {
            type: "button",
            class: "chat-link",
            testid: "chat",
            data: { id: chat.id },
            title: `${chat.title}\n${TOOLS[chat.tool].label} · ${formatDateTime(chat.updated)}`,
            on: {
              click: () => open(asked, chat),
              contextmenu: (event) => {
                event.preventDefault();
                menu(asked, chat, event.currentTarget as HTMLElement, { x: event.clientX, y: event.clientY });
              },
            },
          },
          toolIcon(chat.tool),
          h("span", { class: "chat-title", text: chat.title }),
          h("span", { class: "chat-time", text: times[index] }),
        ),
      ),
    );
    draw(rows, problem ?? (rows.length ? "" : "No chats with Claude Code or Codex in this project yet."));
  }

  return {
    element,
    show(next) {
      if (next?.spaceId === target?.spaceId && next?.project === target?.project) return;
      target = next;
      drawn = "";
      draw([], "Loading chats…");
      void refresh();
    },
    refresh,
  };
}
