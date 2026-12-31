import { errorMessage } from "../../api";
import { field, openDialog } from "../../dialog";
import { h } from "../../dom";
import { setShowsAuthors, showsAuthors } from "../blame";
import { createCodeStylePage } from "../codeStyleSettings";
import { autoSaves, setAutoSaves } from "../editor";
import type { Manifest, Plugin, Preview } from "./api";
import type { LookChoice } from "./look";
import { SUGGESTED } from "./suggested";

export interface SettingsEvents {
  list(): Promise<Plugin[]>;
  /** The names of tabs that would be closed with the plugin although something is going on in them. */
  unsaved(id: string): Promise<string[]>;
  turn(id: string, enabled: boolean): Promise<void>;
  prepare(source: string): Promise<Preview>;
  install(token: string): Promise<void>;
  remove(id: string): Promise<void>;
  look(): LookChoice;
  choose(look: LookChoice): Promise<void>;
  /** The code style, or what the editor shows, was changed. */
  styled(): void;
  /** For the project on screen, if plugins check files. */
  checks(): { project: string; on: boolean; turn(on: boolean): void } | null;
}

const button = (testid: string, text: string, click: () => void): HTMLButtonElement =>
  h("button", { type: "button", class: "button small", testid, text, on: { click } });

/** As it would be typed; what has spaces in it is put between quotes. */
const lineOf = (run: string[]): string => run.map((part) => (/^[^\s"'\\]+$/.test(part) ? part : JSON.stringify(part))).join(" ");

function contentsOf({ themes, icons, commands, checks, sources, service, breakpoints, new: created, panels }: Manifest): string {
  const count = (number: number, name: string): string[] => (number ? [`${number} ${name}${number > 1 ? "s" : ""}`] : []);
  return [
    ...count(themes.length, "theme"),
    ...(Object.keys(icons).length ? ["icons"] : []),
    ...count(commands.length, "command"),
    ...count(checks.length, "check"),
    ...(sources.length || service?.gives.includes("source") ? ["code of libraries"] : []),
    ...(service?.gives.includes("problems") ? ["errors while typing"] : []),
    ...(service?.gives.includes("completions") ? ["suggestions"] : []),
    ...(breakpoints?.length ? ["breakpoints"] : []),
    ...(created ? ["new files"] : []),
    ...count(panels.length, "panel"),
  ].join(", ");
}

/** Buttons that show one of these pages at a time, the first one at the start. */
function pageButtons(style: string, label: string, pages: Array<{ id: string; label: string; page: HTMLElement }>): HTMLElement {
  const buttons = pages.map(({ id, label }) =>
    h("button", { type: "button", class: "side-tab", role: "tab", testid: `settings-${id}`, text: label, on: { click: () => show(id) } }),
  );
  function show(chosen: string): void {
    pages.forEach(({ id, page }, index) => {
      page.hidden = id !== chosen;
      buttons[index].classList.toggle("active", id === chosen);
      buttons[index].setAttribute("aria-selected", String(id === chosen));
    });
  }
  show(pages[0].id);
  return h("div", { class: style, role: "tablist", "aria-label": label }, ...buttons);
}

const hint = (testid: string, text: string): HTMLElement => h("p", { class: "changes-note", testid, text });

/** The settings of Carson CLI: its plugins, and what the user chose of them. */
export function openSettings(host: HTMLElement, events: SettingsEvents): void {
  const list = h("ul", {}, h("li", { class: "plugin", text: "…" }));
  const source = h("input", {
    type: "text",
    testid: "plugin-source",
    placeholder: "github.com/owner/repo or github.com/owner/repo@v1.2.0",
    "aria-label": "Plugin to install",
    autocomplete: "off",
    spellcheck: "false",
    on: {
      keydown: (event) => {
        if (event.key !== "Enter") return;
        // It would close the dialog.
        event.preventDefault();
        void prepare(source.value);
      },
    },
  });
  const get = button("plugin-get", "Get…", () => void prepare(source.value));
  const offer = h("div", { class: "plugin-offer", testid: "plugin-offer", role: "status", hidden: true });
  const suggestions = h("ul", {});
  const marketplace = h("div", { role: "tabpanel" }, suggestions, h("div", { class: "plugin-source" }, source, get));
  const installed = h("div", { role: "tabpanel" }, list);
  const tabs = pageButtons("side-tabs", "Plugins", [
    { id: "installed", label: "Installed", page: installed },
    { id: "marketplace", label: "Marketplace", page: marketplace },
  ]);
  const plugins = h("div", { role: "tabpanel" }, tabs, installed, marketplace, offer);
  const appearance = h("div", { class: "plugin-choices", role: "tabpanel" });
  const checking = h("div", { class: "plugin-choices", role: "tabpanel" });
  const editor = h(
    "div",
    { class: "plugin-choices", role: "tabpanel" },
    h(
      "label",
      { class: "check" },
      h("input", {
        type: "checkbox",
        testid: "auto-save",
        checked: autoSaves(),
        on: { change: (event) => setAutoSaves((event.currentTarget as HTMLInputElement).checked) },
      }),
      "Save open files with changes every 5 seconds",
    ),
    h("p", { class: "changes-note", text: "A file that another program changed too is not saved by itself: you choose what to keep." }),
    h(
      "label",
      { class: "check" },
      h("input", {
        type: "checkbox",
        testid: "show-authors",
        checked: showsAuthors(),
        on: {
          change: (event) => {
            setShowsAuthors((event.currentTarget as HTMLInputElement).checked);
            events.styled();
          },
        },
      }),
      "Show who wrote each function and class, from git",
    ),
  );
  const codeStyle = createCodeStylePage(events.styled);
  openDialog(host, {
    title: "Settings",
    body: h(
      "div",
      { class: "dialog-body plugins" },
      pageButtons("settings-menu", "Settings", [
        { id: "plugins", label: "Plugins", page: plugins },
        { id: "appearance", label: "Appearance", page: appearance },
        { id: "editor", label: "Editor", page: editor },
        { id: "code-style", label: "Code Style", page: codeStyle },
        { id: "checks", label: "Checks", page: checking },
      ]),
      h("div", { class: "settings-pages" }, plugins, appearance, editor, codeStyle, checking),
    ),
    submitLabel: "Done",
    noCancel: true,
    onSubmit: async () => null,
  });
  void draw();

  async function draw(): Promise<void> {
    try {
      const plugins = await events.list();
      list.replaceChildren(...plugins.map((plugin) => pluginRow(plugin, events, { prepare, changed, turned: drawChoices })));
      drawSuggestions(plugins);
      drawChoicesOf(plugins);
    } catch (thrown) {
      drawSuggestions([]);
      list.replaceChildren(h("li", { class: "plugin dialog-error", role: "alert", text: errorMessage(thrown) }));
    }
  }

  /** The button that was pressed is gone, and tabs behind the dialog may have taken the focus. */
  async function changed(): Promise<void> {
    tabs.querySelector<HTMLElement>(".active")!.focus();
    await draw();
  }

  function drawSuggestions(plugins: Plugin[]): void {
    suggestions.replaceChildren(
      ...SUGGESTED.map(({ id, name, description }) =>
        h(
          "li",
          { class: "plugin plugin-row", testid: "suggestion", data: { id } },
          h("span", { class: "driver-text" }, h("strong", { text: name }), description, h("span", { class: "plugin-origin", text: id })),
          plugins.some((plugin) => plugin.id === id)
            ? h("span", { class: "suggestion-state", text: "Installed" })
            : button("suggestion-get", "Get…", () => void prepare(id)),
        ),
      ),
    );
  }

  async function drawChoices(): Promise<void> {
    drawChoicesOf(await events.list());
  }

  function drawChoicesOf(plugins: Plugin[]): void {
    const on = plugins.flatMap(({ id, name, enabled, manifest }) => (enabled && manifest ? { id, name, manifest } : []));
    const look = events.look();
    const select = (
      testid: string,
      options: Array<{ value: string; text: string }>,
      chosen: string,
      change: (value: string) => Partial<LookChoice>,
    ): HTMLSelectElement => {
      const element = h(
        "select",
        { testid, on: { change: () => void events.choose({ ...events.look(), ...change(element.value) }) } },
        h("option", { value: "", text: "Work-AiO" }),
        ...options.map(({ value, text }) => h("option", { value, text })),
      );
      element.value = options.some(({ value }) => value === chosen) ? chosen : "";
      return element;
    };
    const themes = on.flatMap(({ id, name, manifest }) =>
      manifest.themes.map((theme) => ({ value: JSON.stringify({ plugin: id, name: theme.name }), text: `${theme.name} · ${name}` })),
    );
    const icons = on.filter(({ manifest }) => Object.keys(manifest.icons).length).map(({ id, name }) => ({ value: id, text: name }));
    const checks = events.checks();
    appearance.replaceChildren(
      ...(themes.length
        ? [
            field(
              "Theme",
              select("look-theme", themes, look.theme ? JSON.stringify({ plugin: look.theme.plugin, name: look.theme.name }) : "", (value) => ({
                theme: value ? (JSON.parse(value) as LookChoice["theme"]) : null,
              })),
            ),
          ]
        : []),
      ...(icons.length ? [field("File icons", select("look-icons", icons, look.icons ?? "", (value) => ({ icons: value || null })))] : []),
      ...(themes.length || icons.length
        ? []
        : [hint("appearance-empty", "Themes and file icons come with plugins. There are some in Plugins → Marketplace.")]),
    );
    checking.replaceChildren(
      ...(checks
        ? [
            h(
              "label",
              { class: "check" },
              h("input", {
                type: "checkbox",
                testid: "check-on-save",
                checked: checks.on,
                on: { change: (event) => checks.turn((event.currentTarget as HTMLInputElement).checked) },
              }),
              `Check files of ${checks.project} when they are saved`,
            ),
            h("p", { class: "changes-note", text: "A check can run code of the project, such as its build. Turn it on for projects that you trust." }),
          ]
        : [hint("checks-empty", "Files can be checked when they are saved. That needs an open project, and a plugin that has checks.")]),
    );
  }

  /** Downloads a plugin and shows what it is. Nothing is installed before the user says so. */
  async function prepare(from: string): Promise<void> {
    if (!from.trim() || get.disabled) return;
    get.disabled = true;
    offer.hidden = false;
    offer.replaceChildren(h("p", { text: `Getting ${from.trim()}…` }));
    try {
      const preview = await events.prepare(from);
      offer.replaceChildren(...offerOf(preview));
    } catch (thrown) {
      offer.replaceChildren(h("p", { class: "dialog-error", testid: "plugin-error", role: "alert", text: errorMessage(thrown) }));
    }
    get.disabled = false;
    // It is below the list, which can be longer than the window.
    offer.scrollIntoView?.({ block: "nearest" });
  }

  function offerOf({ token, id, version, commit, manifest, replaces, commands_changed }: Preview): HTMLElement[] {
    const programs = [...manifest.commands, ...manifest.checks, ...(manifest.service ? [manifest.service] : [])];
    const close = (): void => {
      offer.hidden = true;
      offer.replaceChildren();
    };
    const install = button("plugin-install", "Install", () => {
      install.disabled = true;
      events.install(token).then(
        () => {
          close();
          source.value = "";
          void changed();
        },
        (thrown) => offer.replaceChildren(h("p", { class: "dialog-error", testid: "plugin-error", role: "alert", text: errorMessage(thrown) })),
      );
    });
    install.classList.add("primary");
    return [
      h("strong", { text: manifest.name }),
      h("span", { class: "plugin-origin", text: `${id}@${version} · commit ${commit.slice(0, 10)}` }),
      ...(manifest.description ? [h("span", { text: manifest.description })] : []),
      h("span", { text: `Adds: ${contentsOf(manifest) || "nothing"}.` }),
      ...(replaces ? [h("span", { text: `Replaces ${replaces}.` })] : []),
      ...(commands_changed ? [h("span", { class: "dialog-error", testid: "plugin-changed", text: "It starts other programs than before." })] : []),
      ...(programs.length
        ? [
            h("span", { text: `It can start ${programs.length > 1 ? `these ${programs.length} programs` : "this program"}, with all that you may do on this Mac:` }),
            h(
              "ul",
              { class: "plugin-programs", testid: "plugin-programs" },
              ...programs.map(({ title, run }) => h("li", {}, h("span", { text: title }), h("code", { text: lineOf(run) }))),
            ),
          ]
        : [h("span", { text: "It starts no programs." })]),
      ...(manifest.checks.length ? [h("span", { text: "Its checks also run on saving, in projects where you turned that on." })] : []),
      ...(manifest.service ? [h("span", { text: `“${manifest.service.title}” starts when you open one of its files (${manifest.service.files.join(", ")}), and ends when it is not used.` })] : []),
      ...(manifest.panels.length && manifest.commands.length
        ? [h("span", { text: "Its panels can start its commands without asking, and choose what these read." })]
        : []),
      h("div", { class: "plugin-actions" }, install, button("plugin-cancel", "Cancel", close)),
    ];
  }
}

function pluginRow(
  { id, name, description, enabled, version, problem }: Plugin,
  events: SettingsEvents,
  { prepare, changed, turned }: { prepare(source: string): Promise<void>; changed(): Promise<void>; turned(): Promise<void> },
): HTMLElement {
  const toggle = h("input", {
    type: "checkbox",
    testid: "plugin-toggle",
    data: { id },
    "aria-label": name,
    checked: enabled,
    on: { change: () => void change() },
  });
  const note = h("div", { class: "plugin-note", role: "alert", testid: "plugin-note", hidden: true });

  function say(...content: Array<string | HTMLElement>): void {
    note.replaceChildren(...content);
    note.hidden = !content.length;
  }

  async function turn(next: boolean): Promise<void> {
    toggle.disabled = true;
    say();
    try {
      await events.turn(id, next);
      enabled = next;
      await turned();
    } catch (thrown) {
      say(errorMessage(thrown));
    }
    toggle.checked = enabled;
    toggle.disabled = false;
    // Closing tabs gave the focus to the one that is left.
    toggle.focus();
  }

  const lost = (unsaved: string[]): string => `These tabs still run, or have changes that are not saved: ${unsaved.join(", ")}.`;

  async function change(): Promise<void> {
    const next = toggle.checked;
    toggle.disabled = true;
    const unsaved = next ? [] : await events.unsaved(id);
    if (!unsaved.length) return turn(next);
    toggle.checked = enabled;
    toggle.disabled = false;
    say(
      `Turning it off closes its tabs. ${lost(unsaved)}`,
      button("plugin-off", "Close them and turn off", () => void turn(false)),
    );
  }

  async function askToRemove(): Promise<void> {
    const unsaved = await events.unsaved(id);
    say(
      `Remove ${name}, with what its panels saved? ${unsaved.length ? lost(unsaved) : ""}`,
      button("plugin-remove-now", "Remove", () => {
        events.remove(id).then(changed, (thrown) => say(errorMessage(thrown)));
      }),
    );
  }

  return h(
    "li",
    { class: "plugin", testid: "plugin", data: { id } },
    h(
      "label",
      { class: "plugin-row" },
      h(
        "span",
        { class: "driver-text" },
        h("strong", { text: name }),
        description,
        version ? h("span", { class: "plugin-origin", text: `${id}@${version}` }) : null,
        problem ? h("span", { class: "dialog-error", testid: "plugin-problem", text: problem }) : null,
      ),
      toggle,
    ),
    version
      ? h(
          "div",
          { class: "plugin-actions" },
          button("plugin-update", "Update…", () => void prepare(id)),
          button("plugin-remove", "Remove…", () => void askToRemove()),
        )
      : null,
    note,
  );
}
