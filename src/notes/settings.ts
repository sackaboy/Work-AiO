import { errorMessage } from "../api";
import { openDialog } from "../dialog";
import { h } from "../dom";
import type { NotesApi } from "./api";

/** Turns on what lets Claude Code and Codex work with the notes. */
export function openSettings(host: HTMLElement, api: NotesApi): void {
  let enabled = false;
  const state = h("p", { class: "access-state", role: "status", testid: "ai-state", text: "…" });
  const button = h("button", { type: "button", class: "button", testid: "ai-toggle", disabled: true, on: { click: () => void toggle() } });
  const result = h("ul", { class: "access-result", testid: "ai-result", role: "status" });
  const body = h(
    "div",
    { class: "dialog-body access" },
    h("h3", { text: "AI access" }),
    h("p", {
      text: "Claude Code and Codex can then list, search, read, create and change the notes of all vaults here. What they read goes to the company behind them. They cannot delete or rename notes.",
    }),
    h("p", {
      class: "changes-note",
      text: "This adds an MCP server and a skill, both called “carson-notes”, to each of them. Turning it off takes both away again. It also works while Work-AiO is closed.",
    }),
    h("div", { class: "access-row" }, state, button),
    result,
  );
  openDialog(host, { title: "Settings of Carson Notes", body, submitLabel: "Done", noCancel: true, onSubmit: async () => null });

  function update(): void {
    state.textContent = enabled ? "On" : "Off";
    state.classList.toggle("on", enabled);
    button.textContent = enabled ? "Turn off" : "Turn on";
    button.disabled = false;
  }

  async function toggle(): Promise<void> {
    button.disabled = true;
    button.textContent = enabled ? "Turning off…" : "Turning on…";
    result.replaceChildren();
    try {
      const access = await api.setAiAccess(!enabled);
      const done = access.enabled ? "is connected; start a new session there" : "is disconnected";
      enabled = access.enabled;
      result.replaceChildren(
        ...access.reports.map(({ agent, error }) => h("li", { class: error ? "error" : "", text: error ? `${agent}: ${error}` : `${agent} ${done}` })),
      );
    } catch (thrown) {
      result.replaceChildren(h("li", { class: "error", text: errorMessage(thrown) }));
      // It may be off although the rest failed.
      enabled = await api.getAiAccess().catch(() => enabled);
    }
    update();
  }

  api.getAiAccess().then(
    (value) => {
      enabled = value;
      update();
    },
    (thrown) => (state.textContent = errorMessage(thrown)),
  );
}
