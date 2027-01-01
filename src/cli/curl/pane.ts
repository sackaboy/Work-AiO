import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { basicSetup } from "codemirror";

import { errorMessage } from "../../api";
import { folderOptions } from "../../bookmarkDialogs";
import { field, openDialog } from "../../dialog";
import { h } from "../../dom";
import type { Folder } from "../../types";
import { newSession } from "../database/api";
import { look } from "../editor";
import { findInFile } from "../searchPanel";
import type { TerminalPane } from "../terminal";
import { codeColors } from "../theme";
import type { Answer, CodeSource, CurlApi, CurlField, CurlRequest, PreparedRequest } from "./api";
import { formatJson } from "./json";

export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const ENVIRONMENT_KEY = "carson-cli.curl-environment";
/** Never chosen by itself for the next request. The same names as `rank` in `config.rs`; a module can follow. */
export const isProduction = (environment: string): boolean => /live|pro?d|real/i.test(environment.split(" · ")[0]);

export const emptyRequest = (): CurlRequest => ({
  method: "GET",
  url: "http://localhost:8080/",
  variables: {},
  params: [],
  headers: [],
  body: "",
  environments: [],
  environment: null,
});

/** The names in `/orders/{id}`, but not those of settings, as in `${orders.url}`. */
export const variablesOf = (url: string): string[] => [
  ...new Set(Array.from(url.matchAll(/(?<!\$)\{([^{}]+)\}/g), (found) => found[1])),
];

/** The address with everything filled in, and what is still missing for that. */
export function finalUrl({ url, variables, params }: CurlRequest): { url: string; missing: string[] } {
  const missing: string[] = [];
  const address = url.trim();
  // Before the path a variable can be a whole address, as in `{baseUrl}/orders`.
  const server = /^([^/?#]*:\/\/)?[^/?#]*/.exec(address)![0].length;
  let text = address.replace(/\$?\{([^{}]+)\}/g, (all: string, name: string, at: number) => {
    const value = all.startsWith("$") ? "" : (variables[name] ?? "");
    if (!value) missing.push(name);
    if (!value) return all;
    return at < server ? value : encodeURIComponent(value);
  });
  if (text && !/^[a-z][a-z\d+.-]*:\/\//i.test(text)) text = `http://${text}`;
  const query = params
    .filter(({ enabled, name }) => enabled && name.trim())
    .map(({ name, value }) => `${encodeURIComponent(name.trim())}=${encodeURIComponent(value)}`)
    .join("&");
  if (query) {
    const [, address, fragment] = /^([^#]*)(.*)$/s.exec(text)!;
    text = `${address}${address.includes("?") ? "&" : "?"}${query}${fragment}`;
  }
  return { url: text, missing };
}

/** Points the address to another environment, with the headers that its settings say. */
export function moveTo(request: CurlRequest, name: string): void {
  const next = request.environments.find((item) => item.name === name);
  if (!next) return;
  const now = request.environments.find((item) => item.name === request.environment);
  let rest = now && request.url.startsWith(now.url) ? request.url.slice(now.url.length) : null;
  if (now?.path && next.path && rest?.startsWith(now.path)) rest = next.path + rest.slice(now.path.length);
  request.url =
    rest !== null && /^($|[/?#])/.test(rest)
      ? next.url + rest
      : // The user changed the start of the address, so only its server is known.
        request.url.replace(/^([a-z]+:\/\/)?[^/?#]*/i, () => next.url);
  for (const { name: header, value, enabled } of next.headers ?? []) {
    const own = request.headers.find((item) => item.name === header);
    const old = now?.headers?.find((item) => item.name === header);
    // What the user typed stays.
    if (!own || (now && !old) || own.value !== (old?.value ?? "")) continue;
    if (!old || own.enabled === old.enabled) own.enabled = enabled;
    own.value = value;
  }
  request.environment = name;
}

/** `OrderController.cancel()` */
export const codeName = (source: CodeSource): string => `${source.class ? `${source.class}.` : ""}${source.function}()`;

/** Folders with the names of those they are in: `Shop / Orders`. */
export function withPaths(folders: Folder[]): Folder[] {
  const pathOf = (folder: Folder): string => {
    const parent = folders.find((item) => item.id === folder.parent_id);
    return parent ? `${pathOf(parent)} / ${folder.name}` : folder.name;
  };
  return folders
    .map((folder) => ({ ...folder, name: pathOf(folder) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const sizeOf = (bytes: number): string => (bytes < 1000 ? `${bytes} B` : `${(bytes / 1000).toFixed(1)} KB`);

export interface CurlPane extends TerminalPane {
  /** The code was run again: takes its request, unless the user changed the one that is here. */
  offer(prepared: PreparedRequest): void;
  rename(name: string): void;
}

/** A tab to write an HTTP request, to send it and to read the answer. */
export function createCurlPane(
  api: CurlApi,
  host: HTMLElement,
  /** `sent` is for one from the history, which stays as it was sent. */
  start: PreparedRequest & { id: number | null; sent?: boolean },
  onTitle: (title: string) => void,
  onSaved: (id: number) => void,
  /** The history has changed, or could not be kept. */
  onSent: (problem: string | null) => void,
  openCode: (source: CodeSource) => void,
): CurlPane {
  let { id, name, notes } = start;
  let request = structuredClone(start.request);
  /** As it was made or saved. */
  let kept = "";
  /** What runs now. */
  let running: string | null = null;
  let section: "params" | "headers" | "body" = "params";
  let answer: Answer | null = null;
  let answerPart: "body" | "headers" = "body";
  let failure: string | null = null;

  const button = (testid: string, title: string, text: string, click: () => void): HTMLButtonElement =>
    h("button", { type: "button", class: "button small", testid, title, text, on: { click } });
  const method = h(
    "select",
    { testid: "curl-method", "aria-label": "Method", on: { change: () => edit({ method: method.value }) } },
    ...METHODS.map((value) => h("option", { value, text: value })),
  );
  const url = h("input", {
    type: "text",
    class: "curl-url",
    testid: "curl-url",
    "aria-label": "Address",
    placeholder: "http://localhost:8080/path",
    autocomplete: "off",
    spellcheck: "false",
    on: {
      input: () => {
        edit({ url: url.value });
        if (section === "params") renderSection();
      },
    },
  });
  const environment = h("select", {
    testid: "curl-environment",
    "aria-label": "Environment",
    title: "Environment, from the settings of the project",
    on: { change: () => changeEnvironment() },
  });
  const send = button("curl-send", "Send (⌘↵)", "Send", () => void run());
  send.classList.add("primary");
  const stop = button("curl-stop", "Stop waiting for the answer", "Cancel", () => {
    if (running) void api.stopRequest(running).catch(() => {});
  });
  const saveButton = button("curl-save", "Save (⌘S)", "Save", () => void save());
  const address = h("div", { class: "curl-address", testid: "curl-final" });
  const code = h("button", {
    type: "button",
    class: "curl-source",
    testid: "curl-source",
    on: { click: () => request.source && openCode(request.source) },
  });
  const remarks = h("div", { class: "curl-notes", testid: "curl-notes" });
  const sections = h("div", { class: "curl-tabs", role: "tablist" });
  const fields = h("div", { class: "curl-fields", testid: "curl-fields" });
  const body = h("div", { class: "editor-body", testid: "curl-body" });
  const status = h("span", { class: "curl-status", role: "status", testid: "curl-status" });
  const answerTabs = h("div", { class: "curl-tabs", role: "tablist" });
  const answerBody = h("div", { class: "editor-body", testid: "curl-answer" });
  const element = h(
    "div",
    { class: "db-pane curl-pane", testid: "curl" },
    h("div", { class: "db-toolbar" }, method, url, environment, send, stop, saveButton),
    address,
    code,
    remarks,
    sections,
    h("div", { class: "curl-section" }, fields, body),
    h("div", { class: "curl-answer-bar" }, answerTabs, status),
    answerBody,
  );

  const json = new Compartment();
  const editor = (parent: HTMLElement, label: string, more: Extension): EditorView =>
    new EditorView({
      parent,
      state: EditorState.create({
        extensions: [
          findInFile(),
          basicSetup,
          look,
          codeColors,
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": label }),
          json.of([]),
          more,
        ],
      }),
    });
  const setText = (view: EditorView, text: string): void =>
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  const bodyView = editor(
    body,
    "Body of the request",
    EditorView.updateListener.of((change) => {
      if (change.docChanged) edit({ body: change.state.doc.toString() });
    }),
  );
  const answerView = editor(answerBody, "Answer", EditorState.readOnly.of(true));

  const isEdited = (): boolean => JSON.stringify(request) !== kept;

  /** Shows what follows from the request, but leaves alone where the user types. */
  function update(): void {
    onTitle(isEdited() ? `${name} ●` : name);
    const { url: full, missing } = finalUrl(request);
    address.textContent = missing.length ? `${full} · fill in ${missing.join(", ")}` : full;
    address.classList.toggle("missing", missing.length > 0);
    send.hidden = running !== null;
    stop.hidden = running === null;
    const count = (items: CurlField[]): number => items.filter((item) => item.enabled && item.name).length;
    const labels = {
      params: ["Params", variablesOf(request.url).length + count(request.params)],
      headers: ["Headers", count(request.headers)],
      body: ["Body", request.body ? 1 : 0],
    } as const;
    sections.replaceChildren(
      ...Object.entries(labels).map(([key, [label, items]]) =>
        tab(`curl-show-${key}`, items && key !== "body" ? `${label} (${items})` : label, section === key, () => {
          section = key as typeof section;
          renderSection();
          update();
        }),
      ),
    );
  }

  function edit(change: Partial<CurlRequest>): void {
    Object.assign(request, change);
    update();
  }

  const tab = (testid: string, text: string, active: boolean, click: () => void): HTMLElement =>
    h("button", {
      type: "button",
      class: `curl-tab${active ? " active" : ""}`,
      role: "tab",
      testid,
      "aria-selected": String(active),
      text,
      on: { click },
    });

  const input = (testid: string, label: string, value: string, change: (value: string) => void): HTMLInputElement => {
    const box = h("input", {
      type: "text",
      testid,
      value,
      "aria-label": label,
      placeholder: label,
      autocomplete: "off",
      spellcheck: "false",
      on: { input: () => (change(box.value), update()) },
    });
    return box;
  };

  function fieldRow(items: CurlField[], item: CurlField): HTMLElement {
    const enabled = h("input", {
      type: "checkbox",
      testid: "curl-field-enabled",
      checked: item.enabled,
      "aria-label": `Send ${item.name}`,
      on: { change: () => ((item.enabled = enabled.checked), update()) },
    });
    return h(
      "div",
      { class: "curl-field" },
      enabled,
      input("curl-field-name", "Name", item.name, (value) => (item.name = value)),
      input("curl-field-value", "Value", item.value, (value) => {
        item.value = value;
        // Whoever fills it in wants it to be sent.
        if (value) item.enabled = enabled.checked = true;
      }),
      h("button", {
        type: "button",
        class: "icon-button",
        testid: "curl-field-remove",
        "aria-label": `Remove ${item.name}`,
        text: "×",
        on: {
          click: () => {
            items.splice(items.indexOf(item), 1);
            renderSection();
            update();
          },
        },
      }),
    );
  }

  function renderSection(): void {
    fields.hidden = section === "body";
    body.hidden = section !== "body";
    if (section === "body") return;
    const items = request[section];
    const variables = section === "params" ? variablesOf(request.url) : [];
    fields.replaceChildren(
      ...variables.map((variable) =>
        h(
          "div",
          { class: "curl-field" },
          h("span", { title: "Part of the address", text: "/" }),
          h("span", { class: "curl-variable", text: `{${variable}}` }),
          input("curl-variable", `Value of ${variable}`, request.variables[variable] ?? "", (value) => {
            request.variables[variable] = value;
          }),
        ),
      ),
      ...items.map((item) => fieldRow(items, item)),
      button("curl-field-add", "", section === "params" ? "＋ Parameter" : "＋ Header", () => {
        items.push({ name: "", value: "", enabled: true });
        renderSection();
        update();
        Array.from(fields.querySelectorAll<HTMLElement>('[data-testid="curl-field-name"]')).at(-1)?.focus();
      }),
    );
  }

  function showAnswer(): void {
    status.classList.toggle("error", failure !== null || (answer?.status ?? 0) >= 400);
    status.classList.toggle("good", answer !== null && answer.status < 400);
    status.textContent =
      failure ??
      (running
        ? "Waiting for the answer…"
        : answer
          ? [`${answer.status} ${answer.reason}`.trim(), `${answer.ms} ms`, sizeOf(answer.size)].join(" · ") +
            (answer.truncated ? " · only the start is shown" : "")
          : "Not sent yet");
    answerTabs.replaceChildren(
      ...(answer
        ? (["body", "headers"] as const).map((part) =>
            tab(`curl-answer-${part}`, part === "body" ? "Body" : `Headers (${answer!.headers.length})`, answerPart === part, () => {
              answerPart = part;
              showAnswer();
            }),
          )
        : []),
    );
    const text = !answer
      ? ""
      : answerPart === "headers"
        ? answer.headers.map(([key, value]) => `${key}: ${value}`).join("\n")
        : answer.binary
          ? "This answer is not text."
          : (formatJson(answer.body) ?? answer.body);
    setText(answerView, text);
  }

  /** Shows all of a request, such as another one. */
  function render(): void {
    method.value = request.method;
    url.value = request.url;
    environment.hidden = !request.environments.length;
    environment.replaceChildren(
      // Nothing is chosen when there is only production.
      request.environment === null ? h("option", { value: "", text: "Choose…", disabled: true }) : "",
      ...request.environments.map((item) => h("option", { value: item.name, title: item.url, text: item.name })),
    );
    environment.value = request.environment ?? "";
    const { source } = request;
    code.hidden = !source;
    code.textContent = source ? `ƒ ${codeName(source)}` : "";
    code.title = source ? `Go to ${codeName(source)} in ${source.path}` : "";
    remarks.hidden = !notes.length;
    remarks.replaceChildren(...notes.map((text) => h("p", { text })));
    setText(bodyView, request.body);
    renderSection();
    update();
  }

  /** Begins with a request from the code or from the list. */
  function take(next: PreparedRequest): void {
    ({ name, notes } = next);
    request = structuredClone(next.request);
    // As the editor has them, or it would look as if the user had changed something.
    request.body = request.body.replace(/\r\n?/g, "\n");
    if (id === null && !start.sent) {
      const wanted = localStorage.getItem(ENVIRONMENT_KEY);
      if (wanted !== null) moveTo(request, wanted);
    }
    section = request.body
      ? "body"
      : !request.params.length && !variablesOf(request.url).length && request.headers.length
        ? "headers"
        : "params";
    // What has to be filled in comes first.
    if (finalUrl(request).missing.length) section = "params";
    kept = JSON.stringify(request);
    render();
  }

  function changeEnvironment(): void {
    // Looking at another environment is no change that has to be saved.
    const edited = isEdited();
    moveTo(request, environment.value);
    if (!isProduction(environment.value)) localStorage.setItem(ENVIRONMENT_KEY, environment.value);
    if (!edited) kept = JSON.stringify(request);
    url.value = request.url;
    renderSection();
    update();
  }

  function fail(text: string): void {
    failure = text;
    answer = null;
    showAnswer();
  }

  async function run(): Promise<void> {
    if (running) return;
    const { url: full, missing } = finalUrl(request);
    if (missing.length) {
      section = "params";
      renderSection();
      update();
      fail(`Fill in ${missing.join(", ")} first.`);
      const empty = Array.from(fields.querySelectorAll<HTMLInputElement>('[data-testid="curl-variable"]'));
      empty.find((box) => !box.value)?.focus();
      return;
    }
    if (!URL.canParse(full)) return fail("This is not an address.");
    const mine = newSession();
    let problem: string | null = null;
    running = mine;
    failure = null;
    answer = null;
    showAnswer();
    update();
    try {
      const got = await api.sendRequest(mine, {
        method: request.method,
        // Spaces and letters such as `ế` are written as a server expects them.
        url: new URL(full).href,
        headers: request.headers
          .filter((item) => item.enabled && item.name.trim())
          .map((item) => [item.name.trim(), item.value.trim()]),
        body: request.body,
      }, { name, sent_at: new Date().toISOString(), request: structuredClone(request) });
      problem = got.history_problem ?? null;
      if (running !== mine) return;
      answer = got;
    } catch (thrown) {
      if (running !== mine) return;
      failure = errorMessage(thrown);
    } finally {
      onSent(problem);
    }
    running = null;
    showAnswer();
    update();
  }

  async function save(): Promise<void> {
    const copy = structuredClone(request);
    const done = (saved: number): void => {
      id = saved;
      kept = JSON.stringify(copy);
      onSaved(saved);
      update();
    };
    try {
      const { folders, requests } = await api.listCurl();
      const now = id === null ? undefined : requests.find((item) => item.id === id);
      // Its name and its folder may have been changed in the list.
      if (now) return done(await api.saveCurlRequest({ ...now, request: copy }));
      const title = h("input", { type: "text", testid: "curl-name", value: name, autocomplete: "off" });
      const folder = h(
        "select",
        { testid: "curl-folder" },
        h("option", { value: "", text: "No folder" }),
        ...folderOptions({ folders: withPaths(folders), bookmarks: [] }),
      );
      const inner = h("input", { type: "text", testid: "curl-new-folder", autocomplete: "off" });
      openDialog(host, {
        title: "Save request",
        body: h(
          "div",
          { class: "dialog-body db-form" },
          field("Name", title),
          field("Folder", folder),
          field("New folder in it (optional)", inner),
        ),
        submitLabel: "Save",
        onSubmit: async () => {
          if (!title.value.trim()) return "Name is required";
          let place = folder.value ? Number(folder.value) : null;
          if (inner.value.trim()) {
            place = await api.saveCurlFolder({ id: null, parent_id: place, name: inner.value });
          }
          const saved = { id: null, folder_id: place, name: title.value.trim(), request: copy };
          const created = await api.saveCurlRequest(saved);
          name = saved.name;
          done(created);
          return null;
        },
      });
    } catch (thrown) {
      fail(errorMessage(thrown));
    }
  }

  // Before the editor, which adds a line with Cmd+Enter.
  element.addEventListener(
    "keydown",
    (event) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key === "Enter") void run();
      else if (event.key === "s") void save();
      else return;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
  url.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) void run();
  });

  return {
    element,
    async start() {
      take(start);
      showAnswer();
      // Without colours it can still be read.
      const support = await LanguageDescription.matchLanguageName(languages, "json")
        ?.load()
        .catch(() => null);
      if (!support) return;
      for (const view of [bodyView, answerView]) view.dispatch({ effects: json.reconfigure(support) });
    },
    focus() {
      // Coming back to the window must not take the cursor out of the body.
      if (element.contains(document.activeElement)) return;
      const empty = Array.from(fields.querySelectorAll<HTMLInputElement>('[data-testid="curl-variable"]'));
      (empty.find((box) => !box.value) ?? url).focus();
    },
    isBusy: async () => isEdited(),
    state: () => "idle",
    offer(prepared) {
      if (isEdited()) return;
      const before = kept;
      take(prepared);
      if (kept === before) return;
      // The answer belongs to what was sent before.
      if (running) void api.stopRequest(running).catch(() => {});
      running = null;
      failure = null;
      answer = null;
      showAnswer();
      update();
    },
    rename(next) {
      name = next;
      update();
    },
    dispose() {
      if (running) void api.stopRequest(running).catch(() => {});
      running = null;
      bodyView.destroy();
      answerView.destroy();
      element.remove();
    },
  };
}
