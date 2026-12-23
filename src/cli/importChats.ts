import { errorMessage } from "../api";
import { openDialog } from "../dialog";
import { h } from "../dom";
import { formatRelative } from "../format";
import type { Chat, CliApi, Target } from "./api";
import { plain } from "./spaces";
import { toolIcon } from "./tabs";

interface Row {
  chat: Chat;
  box: HTMLInputElement;
  element: HTMLElement;
}

/** Lets the user choose chats that took place elsewhere, and copies them into the project. */
export function openImportDialog(host: HTMLElement, api: CliApi, target: Target, imported: () => void): void {
  let rows: Row[] = [];
  const search = h("input", {
    type: "search",
    class: "space-search",
    testid: "import-search",
    placeholder: "Search titles and folders",
    "aria-label": "Search chats",
    autocomplete: "off",
    spellcheck: "false",
    on: {
      input: () => filter(),
      // Enter ends a search; it must not import what is chosen so far.
      keydown: (event) => {
        if (event.key === "Enter") event.preventDefault();
      },
    },
  });
  const note = h("p", { class: "space-note", role: "status", testid: "import-note", text: "Loading chats…" });
  const list = h("ul");
  const chosen = (): Row[] => rows.filter(({ box }) => box.checked);

  const submit = openDialog(host, {
    title: "Import chats",
    body: h("div", { class: "dialog-body import-chats" }, search, note, list),
    submitLabel: "Import",
    submitTestId: "import-submit",
    async onSubmit() {
      const wanted = chosen();
      const failed = new Map(
        await api.importChats(
          target,
          wanted.map(({ chat }) => chat.id),
        ),
      );
      imported();
      // What is copied is not chosen any more, or trying again would copy it twice.
      for (const { chat, box } of wanted) box.checked = failed.has(chat.id);
      count();
      const reasons = chosen().map(({ chat }) => `“${chat.title}”: ${failed.get(chat.id)}`);
      return reasons.length ? `Could not import ${reasons.join("; ")}` : null;
    },
  });

  function count(): void {
    const { length } = chosen();
    submit.disabled = !length;
    submit.textContent = length ? `Import ${length} ${length === 1 ? "chat" : "chats"}` : "Import";
  }

  /** Hides rows instead of drawing the list again, so chosen chats stay chosen. */
  function filter(): void {
    const query = plain(search.value);
    let found = false;
    for (const { chat, element } of rows) {
      element.hidden = !plain(`${chat.title} ${chat.folder}`).includes(query);
      found ||= !element.hidden;
    }
    note.textContent = rows.length ? "No chat matches." : "No other chats with Claude Code on this computer.";
    note.hidden = found;
  }

  async function load(): Promise<void> {
    let chats: Chat[];
    try {
      chats = await api.listOtherChats(target);
    } catch (thrown) {
      note.textContent = errorMessage(thrown);
      return;
    }
    rows = chats.map((chat) => {
      const box = h("input", { type: "checkbox", testid: "import-chat", data: { id: chat.id }, on: { change: count } });
      const element = h(
        "li",
        {},
        h(
          "label",
          { class: "chat-link", title: `${chat.title}\n${chat.folder}` },
          box,
          toolIcon(chat.tool),
          h(
            "span",
            { class: "agent-text" },
            h("span", { class: "agent-title", text: chat.title }),
            h("span", { class: "agent-project", text: chat.folder }),
          ),
          h("span", { class: "chat-time", text: formatRelative(chat.updated) }),
        ),
      );
      return { chat, box, element };
    });
    list.replaceChildren(...rows.map(({ element }) => element));
    filter();
  }

  count();
  void load();
}
