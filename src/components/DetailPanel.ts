import type { Ctx } from "../context";
import { h } from "../dom";
import { formatDateTime } from "../format";
import { MIN_WIDTH, applyWidth, currentWidth, saveWidth } from "../panelWidth";
import { renderRichText } from "../richText";

const KEY_STEP = 24;

/** Drag the edge (or use the left/right arrow keys) to change the panel width. */
function resizer(): HTMLElement {
  const handle = h("div", {
    class: "resizer",
    role: "separator",
    tabindex: "0",
    "aria-orientation": "vertical",
    "aria-label": "Resize ticket details",
    "aria-valuemin": String(MIN_WIDTH),
    "aria-valuenow": String(currentWidth()),
    testid: "detail-resizer",
  });
  const setWidth = (width: number) => {
    handle.setAttribute("aria-valuenow", String(applyWidth(width)));
  };
  let drag: { x: number; width: number } | null = null;
  const end = () => {
    if (!drag) return;
    drag = null;
    handle.classList.remove("dragging");
    saveWidth(currentWidth());
  };
  handle.addEventListener("pointerdown", (event) => {
    drag = { x: event.clientX, width: currentWidth() };
    handle.classList.add("dragging");
    handle.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  });
  handle.addEventListener("pointermove", (event) => {
    if (drag) setWidth(drag.width + (drag.x - event.clientX));
  });
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
  handle.addEventListener("keydown", (event) => {
    const delta = event.key === "ArrowLeft" ? KEY_STEP : event.key === "ArrowRight" ? -KEY_STEP : 0;
    if (!delta) return;
    event.preventDefault();
    setWidth(currentWidth() + delta);
    saveWidth(currentWidth());
  });
  return handle;
}

/** Read-only quick view of one ticket. HTML in Jira text is rebuilt from a safe allow-list. */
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
      h(
        "div",
        { testid: "detail-description" },
        description
          ? renderRichText(description, ctx.actions.openLink)
          : h("p", { class: "muted", text: "No description." }),
      ),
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
                renderRichText(comment.body, ctx.actions.openLink),
              ),
            ),
          )
        : h("p", { class: "muted", text: "No comments could be loaded." }),
    );
  }

  return h(
    "aside",
    { class: "detail-panel", role: "complementary", "aria-label": "Ticket details", testid: "detail-panel" },
    resizer(),
    h(
      "div",
      { class: "detail-head" },
      h("strong", { text: detail.key }),
      h("button", {
        type: "button",
        class: "button small",
        testid: "detail-open-browser",
        text: "Open in browser",
        disabled: !ctx.state.webUrls.jira,
        title: ctx.state.webUrls.jira ? "" : "Set the Jira web URL in Settings to enable this",
        on: { click: () => ctx.actions.openInJira(detail.key) },
      }),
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
