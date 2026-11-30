import type { Ctx } from "../context";
import { h } from "../dom";
import { formatDateTime } from "../format";

/** Read-only quick view of one ticket. Every value is rendered as plain text. */
export function renderDetailPanel(ctx: Ctx): HTMLElement | null {
  const detail = ctx.state.detail;
  if (!detail) return null;

  let body: HTMLElement;
  if (detail.phase === "loading") {
    body = h("p", { class: "muted", text: "Loading details…" });
  } else if (detail.phase === "error" || !detail.data) {
    body = h("p", { class: "banner error", role: "alert", text: detail.error ?? "Could not load this ticket." });
  } else {
    const { ticket, description, comments } = detail.data;
    body = h(
      "div",
      { class: "detail-body" },
      h("h3", { text: ticket.summary }),
      h(
        "dl",
        { class: "meta" },
        h("dt", { text: "Status" }),
        h("dd", { text: ticket.status }),
        h("dt", { text: "Assignee" }),
        h("dd", { text: ticket.assignee ?? "Unassigned" }),
        h("dt", { text: "Reporter" }),
        h("dd", { text: ticket.reporter ?? "Unknown" }),
        h("dt", { text: "Updated" }),
        h("dd", { text: formatDateTime(ticket.updated_utc) }),
      ),
      h("h4", { text: "Description" }),
      h("p", {
        class: "pre",
        testid: "detail-description",
        text: description ?? "No description.",
      }),
      h("h4", { text: `Comments (${comments.length})` }),
      comments.length
        ? h(
            "ul",
            { class: "comments" },
            ...comments.map((comment) =>
              h(
                "li",
                {},
                h("div", { class: "comment-head", text: `${comment.author} · ${formatDateTime(comment.created_utc)}` }),
                h("p", { class: "pre", text: comment.body }),
              ),
            ),
          )
        : h("p", { class: "muted", text: "No comments could be loaded." }),
    );
  }

  return h(
    "aside",
    { class: "detail-panel", role: "complementary", "aria-label": "Ticket details", testid: "detail-panel" },
    h(
      "div",
      { class: "detail-head" },
      h("strong", { text: detail.key }),
      h("button", {
        type: "button",
        class: "icon-button",
        testid: "detail-close",
        "aria-label": "Close details",
        text: "✕",
        on: { click: () => ctx.actions.selectTicket(null) },
      }),
    ),
    body,
  );
}
