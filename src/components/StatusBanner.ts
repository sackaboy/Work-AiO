import type { Ctx } from "../context";
import { h } from "../dom";

export function renderErrorBanner(ctx: Ctx, message: string): HTMLElement {
  return h(
    "div",
    { class: "banner error", role: "alert", testid: "error-banner" },
    h("span", { class: "banner-text", text: message }),
    h("button", {
      type: "button",
      class: "button small",
      testid: "retry",
      text: "Retry",
      on: { click: () => ctx.actions.retry() },
    }),
  );
}

export function renderSetupPrompt(ctx: Ctx): HTMLElement {
  return h(
    "div",
    { class: "empty-state", testid: "setup-prompt" },
    h("h2", { text: "Connect Jira to see your tickets" }),
    h("p", {
      class: "muted",
      text: "Add your Jira connection and a token in Settings. Tickets are read-only and are never changed from this app.",
    }),
    h("button", {
      type: "button",
      class: "button primary",
      testid: "open-settings",
      text: "Open Settings",
      on: { click: () => ctx.actions.navigate({ kind: "settings" }) },
    }),
  );
}

/** One line per source that is running with a limitation or failing. */
export function renderSyncNotes(ctx: Ctx): HTMLElement | null {
  const issues = (ctx.state.appStatus?.last_sync?.sources ?? []).filter(
    (source) => source.health !== "available" && source.message,
  );
  if (issues.length === 0) return null;
  return h(
    "ul",
    { class: "banner warning", testid: "sync-notes" },
    ...issues.map((source) => h("li", { text: source.message ?? "" })),
  );
}
