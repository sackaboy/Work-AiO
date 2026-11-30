import type { Ctx, Sort, State } from "../context";
import { h } from "../dom";
import { formatDateTime } from "../format";
import type { Ticket } from "../types";

export function visibleTickets(state: State): Ticket[] {
  const needle = state.search.trim().toLowerCase();
  const filtered = state.tickets.filter((ticket) => {
    if (state.statusFilter && ticket.status !== state.statusFilter) return false;
    if (!needle) return true;
    return [ticket.key, ticket.summary, ticket.assignee ?? ""].some((text) =>
      text.toLowerCase().includes(needle),
    );
  });
  const sorted = [...filtered];
  if (state.sort === "key") {
    sorted.sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
  } else if (state.sort === "status") {
    sorted.sort((a, b) => a.status.localeCompare(b.status) || a.key.localeCompare(b.key));
  } else {
    sorted.sort((a, b) => (b.updated_utc ?? "").localeCompare(a.updated_utc ?? ""));
  }
  return sorted;
}

function toolbar(ctx: Ctx): HTMLElement {
  const { state, actions } = ctx;
  const statuses = [...new Set(state.tickets.map((ticket) => ticket.status))].sort();
  const statusSelect = h(
    "select",
    {
      testid: "status-filter",
      "aria-label": "Filter by status",
      on: { change: (event) => actions.setStatusFilter((event.target as HTMLSelectElement).value) },
    },
    h("option", { value: "", text: "All statuses" }),
    ...statuses.map((status) => h("option", { value: status, text: status })),
  );
  statusSelect.value = state.statusFilter;
  const sortSelect = h(
    "select",
    {
      testid: "sort",
      "aria-label": "Sort tickets",
      on: { change: (event) => actions.setSort((event.target as HTMLSelectElement).value as Sort) },
    },
    h("option", { value: "updated", text: "Sort: Updated" }),
    h("option", { value: "key", text: "Sort: Key" }),
    h("option", { value: "status", text: "Sort: Status" }),
  );
  sortSelect.value = state.sort;

  return h(
    "div",
    { class: "toolbar" },
    h("input", {
      type: "search",
      testid: "search",
      value: state.search,
      placeholder: "Search loaded tickets…",
      "aria-label": "Search loaded tickets",
      on: { input: (event) => actions.setSearch((event.target as HTMLInputElement).value) },
    }),
    statusSelect,
    sortSelect,
    state.view.kind === "assigned"
      ? h(
          "div",
          { class: "segmented", role: "group", "aria-label": "Ticket scope" },
          h("button", {
            type: "button",
            testid: "filter-open",
            "aria-pressed": String(state.openOnly),
            text: "Open",
            on: { click: () => actions.setOpenOnly(true) },
          }),
          h("button", {
            type: "button",
            testid: "filter-all",
            "aria-pressed": String(!state.openOnly),
            text: "All",
            on: { click: () => actions.setOpenOnly(false) },
          }),
        )
      : null,
  );
}

function row(ctx: Ctx, ticket: Ticket): HTMLElement {
  const { state, actions } = ctx;
  const selected = state.detail?.key === ticket.key;
  const stop = (action: () => void) => (event: Event) => {
    event.stopPropagation();
    action();
  };
  const canOpen = Boolean(state.webUrls.jira);
  return h(
    "tr",
    {
      class: selected ? "selected" : "",
      testid: "ticket-row",
      data: { key: ticket.key },
      on: { click: () => actions.selectTicket(ticket.key) },
    },
    h(
      "td",
      { class: "key" },
      h("button", {
        type: "button",
        class: "link-button",
        testid: "ticket-select",
        data: { id: ticket.key },
        text: ticket.key,
        "aria-label": `Open details for ${ticket.key}`,
        on: { click: stop(() => actions.selectTicket(ticket.key)) },
      }),
    ),
    h("td", { class: "summary" }, h("span", { testid: "ticket-summary", text: ticket.summary })),
    h("td", {}, h("span", { class: "status-chip", text: ticket.status })),
    h("td", { text: ticket.priority ?? "" }),
    h("td", { text: ticket.assignee ?? "Unassigned" }),
    h("td", { class: "nowrap", text: formatDateTime(ticket.updated_utc) }),
    h(
      "td",
      { class: "actions" },
      h("button", {
        type: "button",
        class: "button small",
        testid: "ticket-bookmark",
        data: { id: ticket.key },
        text: "Bookmark",
        "aria-label": `Bookmark ${ticket.key}`,
        on: {
          click: stop(() =>
            actions.addBookmark({
              kind: "jira_issue",
              target: ticket.key,
              title: `${ticket.key}: ${ticket.summary}`,
            }),
          ),
        },
      }),
      h("button", {
        type: "button",
        class: "button small",
        testid: "ticket-open-jira",
        data: { id: ticket.key },
        text: "Open in Jira",
        disabled: !canOpen,
        title: canOpen ? "" : "Set the Jira web URL in Settings to enable this",
        on: { click: stop(() => actions.openInJira(ticket.key)) },
      }),
    ),
  );
}

function emptyMessage(state: State): string {
  switch (state.view.kind) {
    case "created":
      return "You have not created any tickets.";
    case "jql":
      return "This query returned no tickets.";
    default:
      return state.openOnly
        ? "No open tickets are assigned to you."
        : "No tickets are assigned to you.";
  }
}

export function renderTickets(ctx: Ctx): HTMLElement {
  const { state, actions } = ctx;
  const visible = visibleTickets(state);
  const loading = state.ticketsPhase === "loading";

  let content: HTMLElement | null;
  if (loading && state.tickets.length === 0) {
    content = h(
      "div",
      { class: "skeleton", "aria-busy": "true", "aria-label": "Loading tickets" },
      ...Array.from({ length: 5 }, () => h("div", { class: "skeleton-row" })),
    );
  } else if (state.tickets.length === 0) {
    content =
      state.ticketsPhase === "ready"
        ? h("p", { class: "empty-note", testid: "empty", text: emptyMessage(state) })
        : null;
  } else if (visible.length === 0) {
    content = h("p", {
      class: "empty-note",
      testid: "local-empty",
      text: `No match among the ${state.tickets.length} loaded tickets.`,
    });
  } else {
    content = h(
      "div",
      { class: "table-wrap" },
      h(
        "table",
        { class: "tickets" },
        h(
          "thead",
          {},
          h(
            "tr",
            {},
            ...["Key", "Summary", "Status", "Priority", "Assignee", "Updated", ""].map((label) =>
              h("th", { scope: "col", text: label }),
            ),
          ),
        ),
        h("tbody", {}, ...visible.map((ticket) => row(ctx, ticket))),
      ),
    );
  }

  return h(
    "section",
    { class: "tickets-section" },
    toolbar(ctx),
    h("p", {
      class: "muted small",
      testid: "search-scope",
      text: "Search and filters apply to the tickets loaded so far. Use a JQL bookmark to search the server.",
    }),
    content,
    state.nextStart !== null
      ? h("button", {
          type: "button",
          class: "button",
          testid: "load-more",
          disabled: state.loadingMore,
          text: state.loadingMore ? "Loading…" : "Load more",
          on: { click: () => actions.loadMore() },
        })
      : null,
  );
}
