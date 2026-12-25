import { type Api, errorMessage } from "../api";
import { findByFocusKey, focusKey, h } from "../dom";
import { isHttpUrl } from "../format";
import { localParts, localToUtcIso, startOfToday, utcIsoToLocalParts, utcOffsetLabel } from "../time";
import type { ConnectionKind, EventKind, OpenTarget, SettingsView } from "../types";

export interface SettingsDeps {
  api: Api;
  /** Called after anything that changes what the rest of the app should show. */
  onChanged: () => void;
  /** The "open in" choice is cheap to apply; this avoids a full re-read of connections. */
  onOpenTargetChanged: (target: OpenTarget) => void;
  now?: () => Date;
}

const EVENT_TYPES: Array<{ kind: EventKind; label: string; hint: string }> = [
  { kind: "new_assignment", label: "New assignment", hint: "A ticket is assigned to you, judged by the time of the assignment." },
  { kind: "delegated_ticket_progress", label: "Delegated ticket progress", hint: "Status changes on tickets you created for someone else." },
  { kind: "new_comment", label: "Comments", hint: "Other people comment on your tickets." },
  { kind: "confluence_mention", label: "Wiki mentions", hint: "A wiki page that mentions you changes." },
];

interface Message {
  text: string;
  tone: "ok" | "error";
}

interface ConnectionForm {
  kind: ConnectionKind;
  label: string;
  username: string;
  endpoint: string;
  token: string;
  webUrl: string;
  configured: boolean;
  /** Whom the saved token belongs to. */
  tokenOf: string;
  message: Message | null;
}

interface NotificationForm {
  date: string;
  time: string;
  interval: string;
  types: Set<EventKind>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function createSettingsView(deps: SettingsDeps): { element: HTMLElement; load: () => Promise<void> } {
  const { api } = deps;
  const now = deps.now ?? (() => new Date());
  const element = h("section", { class: "settings", testid: "settings-view" });

  let saved: SettingsView | null = null;
  let form: NotificationForm = { date: "", time: "", interval: "5", types: new Set() };
  const connections: Record<ConnectionKind, ConnectionForm> = {
    jira: blankConnection("jira", "Jira"),
    confluence: blankConnection("confluence", "Confluence"),
  };
  let runAtLogin = false;
  let openTarget: OpenTarget = "app";
  let loadError: string | null = null;
  let formError: string | null = null;
  let historyNote: string | null = null;
  let systemMessage: Message | null = null;

  function blankConnection(kind: ConnectionKind, label: string): ConnectionForm {
    return { kind, label, username: "", endpoint: "", token: "", webUrl: "", configured: false, tokenOf: "", message: null };
  }

  function formFromSaved(settings: SettingsView): NotificationForm {
    const parts = utcIsoToLocalParts(settings.notifications.assignment_since_utc) ?? localParts(now());
    return {
      date: parts.date,
      time: parts.time,
      interval: String(Math.max(1, Math.round(settings.notifications.poll_interval_seconds / 60))),
      types: new Set(settings.notifications.enabled_types),
    };
  }

  async function load(): Promise<void> {
    loadError = null;
    const [settings, urls, autostart, target] = await Promise.all([
      api.getSettings().catch((error) => {
        loadError = errorMessage(error);
        return null;
      }),
      api.getWebUrls().catch(() => ({ jira: null, confluence: null })),
      api.getRunAtLogin().catch(() => false),
      api.getOpenTarget().catch(() => "app" as OpenTarget),
    ]);
    if (settings) {
      saved = settings;
      form = formFromSaved(settings);
      for (const kind of ["jira", "confluence"] as const) {
        const view = settings.connections.find((connection) => connection.kind === kind);
        connections[kind] = {
          ...connections[kind],
          username: view?.username ?? "",
          endpoint: view?.endpoint ?? "",
          token: "",
          webUrl: urls[kind] ?? "",
          configured: Boolean(view?.configured),
          tokenOf: view?.username ?? "",
          message: null,
        };
      }
    }
    runAtLogin = autostart;
    openTarget = target;
    draw();
  }

  // ---------- connections ----------

  function validateConnection(connection: ConnectionForm, requireToken: boolean): string | null {
    if (!connection.username.trim()) return "Enter your username.";
    if (!isHttpUrl(connection.endpoint)) return "The endpoint must be an http(s) URL.";
    const isSaved = connection.configured && connection.username.trim() === connection.tokenOf;
    if (requireToken && !connection.token.trim() && !isSaved) return "Enter a token to save this connection.";
    return null;
  }

  async function saveConnection(connection: ConnectionForm): Promise<void> {
    const problem = validateConnection(connection, true);
    if (problem) return say(connection, problem, "error");
    try {
      const result = await api.saveConnection(
        { kind: connection.kind, endpoint: connection.endpoint.trim(), username: connection.username.trim() },
        connection.token,
      );
      connection.token = ""; // the token never comes back into the page
      connection.configured = result.configured;
      connection.tokenOf = connection.username.trim();
      say(connection, "Connection saved. Token saved on this Mac.", "ok");
      deps.onChanged();
    } catch (error) {
      say(connection, errorMessage(error), "error");
    }
  }

  async function testConnection(connection: ConnectionForm): Promise<void> {
    const problem = validateConnection(connection, false);
    if (problem) return say(connection, problem, "error");
    say(connection, "Testing…", "ok");
    try {
      await api.testConnection(
        { kind: connection.kind, endpoint: connection.endpoint.trim(), username: connection.username.trim() },
        connection.token,
      );
      say(connection, "Connected. The server answered and read-only tools are available.", "ok");
    } catch (error) {
      // Nothing saved is touched: a failed test only reports.
      say(connection, errorMessage(error), "error");
    }
  }

  async function saveWebUrl(connection: ConnectionForm): Promise<void> {
    if (!isHttpUrl(connection.webUrl)) {
      return say(connection, "The link URL must be an http(s) URL.", "error");
    }
    try {
      await api.setWebUrl(connection.kind, connection.webUrl.trim());
      say(connection, "Link URL saved.", "ok");
      deps.onChanged();
    } catch (error) {
      say(connection, errorMessage(error), "error");
    }
  }

  function say(connection: ConnectionForm, text: string, tone: Message["tone"]): void {
    connection.message = { text, tone };
    draw();
  }

  // ---------- notification settings ----------

  function previewText(): string {
    const iso = localToUtcIso(form.date, form.time);
    if (!iso) return "Choose a start date and time.";
    const future = new Date(iso) > now();
    const when = `${form.date} ${form.time} (${utcOffsetLabel(new Date(iso))})`;
    return future
      ? `Assignments from ${when} will be monitored. Scheduled: nothing is sent before then.`
      : `Assignments from ${when} will be monitored.`;
  }

  async function saveSettings(): Promise<void> {
    formError = null;
    historyNote = null;
    const iso = localToUtcIso(form.date, form.time);
    if (!iso) {
      formError = "Choose a valid start date and time.";
      return draw();
    }
    const minutes = Number(form.interval);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) {
      formError = "The check interval must be a whole number between 1 and 60 minutes.";
      return draw();
    }
    try {
      saved = await api.saveSettings({
        assignment_since: iso,
        poll_interval_seconds: minutes * 60,
        enabled_types: EVENT_TYPES.map((type) => type.kind).filter((kind) => form.types.has(kind)),
      });
      form = formFromSaved(saved);
    } catch (error) {
      formError = errorMessage(error);
      return draw();
    }
    deps.onChanged();
    if (new Date(iso) <= now()) {
      historyNote = "Looking up assignment history…";
      draw();
      historyNote = await lookUpHistory(iso);
    }
    draw();
  }

  /** Runs a sync so a start time in the past is applied right away, then reports honestly. */
  async function lookUpHistory(iso: string): Promise<string> {
    try {
      let summary = await api.refreshNow();
      if (summary.skipped) {
        // A sync was already running; wait for the next completed one.
        const before = (await api.getStatus()).last_sync?.finished_at;
        for (let attempt = 0; attempt < 15; attempt += 1) {
          await sleep(1000);
          const status = await api.getStatus();
          if (status.last_sync && status.last_sync.finished_at !== before) {
            summary = status.last_sync;
            break;
          }
        }
      }
      if (summary.skipped) return "The lookup is still running. What it finds is added to Activity.";
      const limitation = summary.sources.find((source) => source.message?.includes("Historical assignments unavailable"));
      if (limitation?.message) return `${limitation.message}. Past assignments were not scanned.`;
      const failure = summary.sources.find((source) => source.health === "failed");
      if (failure) return `Could not look up history: ${failure.message ?? "source failed"}`;
      const count = summary.new_events;
      const since = utcIsoToLocalParts(iso);
      return `Done: ${count} new event${count === 1 ? "" : "s"} added to Activity${since ? ` since ${since.date} ${since.time}` : ""}.`;
    } catch (error) {
      return `Could not look up history: ${errorMessage(error)}`;
    }
  }

  function cancel(): void {
    if (saved) form = formFromSaved(saved);
    formError = null;
    historyNote = null;
    draw();
  }

  // ---------- system ----------

  async function toggleRunAtLogin(enabled: boolean): Promise<void> {
    try {
      await api.setRunAtLogin(enabled);
      runAtLogin = enabled;
      systemMessage = { text: enabled ? "Work-AiO will start when you log in." : "Run at login is off.", tone: "ok" };
    } catch (error) {
      runAtLogin = !enabled;
      systemMessage = { text: errorMessage(error), tone: "error" };
    }
    draw();
  }

  async function chooseOpenTarget(target: OpenTarget): Promise<void> {
    const previous = openTarget;
    openTarget = target;
    try {
      await api.setOpenTarget(target);
      systemMessage = { text: target === "app" ? "Tickets open in Work-AiO." : "Tickets and wiki pages open in the browser.", tone: "ok" };
      deps.onOpenTargetChanged(target);
    } catch (error) {
      openTarget = previous;
      systemMessage = { text: errorMessage(error), tone: "error" };
    }
    draw();
  }

  async function systemAction(action: () => Promise<void>, success: string): Promise<void> {
    try {
      await action();
      systemMessage = { text: success, tone: "ok" };
    } catch (error) {
      systemMessage = { text: errorMessage(error), tone: "error" };
    }
    draw();
  }

  // ---------- rendering ----------

  function textField(
    testid: string,
    label: string,
    value: string,
    onInput: (value: string) => void,
    options: { type?: string; autocomplete?: string; placeholder?: string } = {},
  ): HTMLElement {
    return h(
      "label",
      { class: "field" },
      h("span", { class: "field-label", text: label }),
      h("input", {
        type: options.type ?? "text",
        testid,
        value,
        autocomplete: options.autocomplete ?? "off",
        placeholder: options.placeholder,
        on: { input: (event) => onInput((event.target as HTMLInputElement).value) },
      }),
    );
  }

  function connectionCard(connection: ConnectionForm): HTMLElement {
    const kind = connection.kind;
    return h(
      "div",
      { class: "subcard" },
      h("h3", { text: connection.label }),
      textField(`${kind}-username`, "Username", connection.username, (value) => (connection.username = value)),
      textField(`${kind}-endpoint`, "MCP endpoint", connection.endpoint, (value) => (connection.endpoint = value), {
        placeholder: "https://…",
      }),
      textField(`${kind}-token`, connection.configured ? "New token (leave empty to keep)" : "Token", connection.token, (value) => (connection.token = value), {
        type: "password",
        autocomplete: "new-password",
      }),
      h(
        "div",
        { class: "row-actions" },
        h("button", { type: "button", class: "button primary", testid: `${kind}-save`, text: "Save connection", on: { click: () => void saveConnection(connection) } }),
        h("button", { type: "button", class: "button", testid: `${kind}-test`, text: "Test connection", on: { click: () => void testConnection(connection) } }),
      ),
      h("div", { class: "field-row" },
        textField(`${kind}-web-url`, "Link URL (for “Open in …”)", connection.webUrl, (value) => (connection.webUrl = value), {
          placeholder: "https://jira.example.com",
        }),
        h("button", { type: "button", class: "button", testid: `${kind}-web-save`, text: "Save link", on: { click: () => void saveWebUrl(connection) } }),
      ),
      h("p", {
        class: `status-line ${connection.message?.tone ?? ""}`,
        role: "status",
        testid: `${kind}-status`,
        text: connection.message?.text ?? (connection.configured ? "Token saved." : "Not connected."),
      }),
    );
  }

  function notificationsCard(): HTMLElement {
    const preview = h("p", { class: "muted", testid: "cutoff-preview", text: previewText() });
    const update = (): void => {
      preview.textContent = previewText();
    };
    return h(
      "div",
      { class: "card" },
      h("h2", { text: "Notifications" }),
      h("p", { class: "muted small", text: "Notify about new assignments from" }),
      h(
        "div",
        { class: "cutoff-row" },
        h("input", {
          type: "date",
          testid: "since-date",
          "aria-label": "Start date",
          value: form.date,
          on: { input: (event) => { form.date = (event.target as HTMLInputElement).value; update(); } },
        }),
        h("input", {
          type: "time",
          testid: "since-time",
          "aria-label": "Start time",
          value: form.time,
          on: { input: (event) => { form.time = (event.target as HTMLInputElement).value; update(); } },
        }),
        h("span", {
          class: "muted small",
          testid: "tz-label",
          text: `${utcOffsetLabel(now())} · ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
        }),
      ),
      h(
        "div",
        { class: "row-actions" },
        h("button", { type: "button", class: "button small", testid: "cutoff-now", text: "Now", on: { click: () => { const parts = localParts(now()); form.date = parts.date; form.time = parts.time; draw(); } } }),
        h("button", { type: "button", class: "button small", testid: "cutoff-today", text: "Start of today", on: { click: () => { const parts = startOfToday(now()); form.date = parts.date; form.time = parts.time; draw(); } } }),
        h("button", { type: "button", class: "button small", testid: "cutoff-custom", text: "Custom", on: { click: () => element.querySelector<HTMLElement>('[data-testid="since-date"]')?.focus() } }),
      ),
      preview,
      historyNote ? h("p", { class: "banner warning note", role: "status", testid: "history-note", text: historyNote }) : null,
      h("h3", { text: "Notify me about" }),
      h(
        "ul",
        { class: "toggle-list" },
        ...EVENT_TYPES.map((type) =>
          h(
            "li",
            {},
            h(
              "label",
              { class: "toggle" },
              h("input", {
                type: "checkbox",
                testid: `type-${type.kind}`,
                checked: form.types.has(type.kind),
                on: {
                  change: (event) => {
                    if ((event.target as HTMLInputElement).checked) form.types.add(type.kind);
                    else form.types.delete(type.kind);
                  },
                },
              }),
              h("span", {}, h("strong", { text: type.label }), h("span", { class: "muted small", text: ` ${type.hint}` })),
            ),
          ),
        ),
      ),
      h("h3", { text: "Sync" }),
      h(
        "div",
        { class: "field-row" },
        textField("interval", "Check every (minutes, 1–60)", form.interval, (value) => (form.interval = value), { type: "number" }),
      ),
      formError ? h("p", { class: "status-line error", role: "alert", testid: "settings-error", text: formError }) : null,
      h(
        "div",
        { class: "row-actions" },
        h("button", { type: "button", class: "button primary", testid: "settings-save", text: "Save settings", on: { click: () => void saveSettings() } }),
        h("button", { type: "button", class: "button", testid: "settings-cancel", text: "Cancel", on: { click: () => cancel() } }),
      ),
      saved?.assignment_status === "scheduled"
        ? h("p", { class: "muted small", text: "The saved start time is in the future (scheduled)." })
        : null,
    );
  }

  function systemCard(): HTMLElement {
    return h(
      "div",
      { class: "card" },
      h("h2", { text: "System" }),
      h(
        "label",
        { class: "toggle" },
        h("input", {
          type: "checkbox",
          testid: "run-at-login",
          checked: runAtLogin,
          on: { change: (event) => void toggleRunAtLogin((event.target as HTMLInputElement).checked) },
        }),
        h("span", {}, h("strong", { text: "Run at login" }), h("span", { class: "muted small", text: " Off unless you turn it on." })),
      ),
      h(
        "div",
        { class: "row-actions" },
        h("button", { type: "button", class: "button", testid: "test-notification", text: "Send test notification", on: { click: () => void systemAction(() => api.sendTestNotification(), "Test notification sent.") } }),
        h("button", { type: "button", class: "button", testid: "open-notification-settings", text: "Open notification settings", on: { click: () => void systemAction(() => api.openNotificationSettings(), "Opened System Settings.") } }),
      ),
      h(
        "fieldset",
        { class: "open-target" },
        h("legend", { text: "Open tickets and wiki pages from notifications and Activity in" }),
        ...(["app", "browser"] as const).map((target) =>
          h(
            "label",
            { class: "toggle" },
            h("input", {
              type: "radio",
              name: "open-target",
              testid: `open-target-${target}`,
              checked: openTarget === target,
              on: { change: () => void chooseOpenTarget(target) },
            }),
            h("span", { text: target === "app" ? "Work-AiO (wiki pages show in Activity)" : "Browser" }),
          ),
        ),
      ),
      systemMessage
        ? h("p", { class: `status-line ${systemMessage.tone}`, role: "status", testid: "system-message", text: systemMessage.text })
        : null,
    );
  }

  function draw(): void {
    const key = focusKey(document.activeElement);
    element.replaceChildren(
      loadError
        ? h("p", { class: "banner error", role: "alert", text: loadError })
        : "",
      h("div", { class: "card" }, h("h2", { text: "Connections" }), connectionCard(connections.jira), connectionCard(connections.confluence)),
      notificationsCard(),
      systemCard(),
    );
    findByFocusKey(element, key)?.focus();
  }

  draw();
  return { element, load };
}
