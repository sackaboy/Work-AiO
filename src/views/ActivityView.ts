import type { Ctx } from "../context";
import { h } from "../dom";
import { formatRelative } from "../format";
import type { EventKind } from "../types";

const KIND_LABELS: Record<EventKind, string> = {
  new_assignment: "New assignment",
  delegated_ticket_progress: "Ticket progress",
  new_comment: "New comment",
  confluence_mention: "Wiki mention",
};

export function renderActivity(ctx: Ctx): HTMLElement {
  const { state, actions } = ctx;
  if (state.activityPhase === "loading" && state.activity.length === 0) {
    return h("p", { class: "muted", text: "Loading activity…" });
  }
  if (state.activity.length === 0) {
    return h("p", {
      class: "empty-note",
      testid: "activity-empty",
      text: "No activity yet. New assignments, comments, progress and mentions appear here.",
    });
  }
  return h(
    "section",
    { class: "activity" },
    h(
      "ul",
      { class: "activity-list" },
      ...state.activity.map((entry) =>
        h(
          "li",
          { class: `activity-row${entry.is_read ? "" : " unread"}`, testid: "activity-row", data: { id: entry.id } },
          h("span", { class: "dot", "aria-label": entry.is_read ? "Read" : "New" }),
          h(
            "div",
            { class: "activity-text" },
            // Wiki pages have no in-app reader, so the title is a link only when it opens the browser.
            state.openTarget === "browser" || entry.event.kind !== "confluence_mention"
              ? h("button", {
                  type: "button",
                  class: "link-button activity-title",
                  testid: "activity-open",
                  data: { id: entry.id },
                  text: entry.event.title,
                  on: { click: () => actions.openActivity(entry) },
                })
              : h("div", { class: "activity-title", text: entry.event.title }),
            h("div", {
              class: "muted small",
              text: `${KIND_LABELS[entry.event.kind]} · ${formatRelative(entry.event.occurred_at)}`,
            }),
          ),
          h("button", {
            type: "button",
            class: "button small",
            testid: "activity-open-browser",
            data: { id: entry.id },
            text: "Open in browser",
            on: { click: () => actions.openActivityInBrowser(entry) },
          }),
        ),
      ),
    ),
    state.activityCursor !== null
      ? h("button", {
          type: "button",
          class: "button",
          testid: "activity-more",
          text: "Load more",
          on: { click: () => actions.loadMoreActivity() },
        })
      : null,
  );
}
