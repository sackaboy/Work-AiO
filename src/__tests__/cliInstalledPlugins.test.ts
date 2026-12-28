// @vitest-environment jsdom
import { diagnosticCount } from "@codemirror/lint";
import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CliApi, Space, Target } from "../cli/api";
import { createCliApp } from "../cli/app";
import type { Manifest, Plugin, Preview, Problem } from "../cli/plugins/api";
import type { StartCommand } from "../cli/plugins/installed";
import type { createTerminalPane } from "../cli/terminal";
import { all, byId, click, draftKept, flush, maybe, type } from "./helpers";

let root: HTMLElement;

beforeEach(() => {
  localStorage.clear();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.body.innerHTML = '<div id="cli"></div>';
  root = document.querySelector<HTMLElement>("#cli")!;
});

const ID = "github.com/carson/go";
const TARGET: Target = { spaceId: 1, project: null };
const space = { id: 1, kind: "project", missing: false, name: "one", path: "~/one", branch: "main", pinned: false, projects: [] } as Space;
const manifest: Manifest = {
  name: "Go",
  description: "For Go",
  themes: [{ name: "Night", ui: { bg: "#010203", file: "#0a0b0c" }, editor: { keyword: "#040506" }, terminal: { background: "#070809" } }],
  icons: { "*.go": "go.svg", "go.mod": "mod.svg" },
  commands: [
    { id: "build", title: "Go: Build", kind: "task", run: ["go", "build", "./..."] },
    { id: "run", title: "Go: Run", kind: "run", run: ["go", "run", "${file}"] },
  ],
  menus: [
    { in: "project", command: "build", files: [] },
    { in: "file", command: "run", files: ["*.go"] },
    { in: "tab", command: "run", files: ["*.go"] },
  ],
  checks: [{ id: "vet", title: "Go vet", run: ["go", "vet", "my file"], files: ["*.go"] }],
  sources: [],
  panels: [{ id: "main", title: "Go panel", first: false }],
};
const goPlugin = (more: Partial<Plugin> = {}): Plugin => ({
  id: ID,
  name: "Go",
  description: "For Go",
  enabled: true,
  version: "v1.0.0",
  problem: null,
  manifest,
  ...more,
});

async function openApp(plugins: Plugin[] = [goPlugin()]) {
  const files = ["main.go", "go.mod", "a.txt"];
  let version = 1;
  const api = {
    listSpaces: async () => [space],
    listTools: async () => ["shell"],
    listChats: async () => ({ chats: [], problem: null }),
    listChanges: async () => ({ repository: true, branch: "main", files: [], total: 0 }),
    listDirectory: async () => ({ entries: files.map((name) => ({ name, path: name, folder: false })), total: 3 }),
    readFile: async () => ({ text: "package main\n\nfunc main() {}\n", version: String(version) }),
    writeFile: vi.fn(async () => String((version += 1))),
    listPlugins: vi.fn(async () => structuredClone(plugins)),
    setPluginEnabled: vi.fn(async (id: string, enabled: boolean) => {
      plugins.find((plugin) => plugin.id === id)!.enabled = enabled;
    }),
    preparePlugin: vi.fn(
      async (_source: string): Promise<Preview> => ({
        token: "t1",
        id: ID,
        version: "v1.0.0",
        commit: "0123456789abcdef",
        manifest,
        replaces: null,
        commands_changed: false,
      }),
    ),
    installPlugin: vi.fn(async (_token: string) => void plugins.push(goPlugin())),
    removePlugin: vi.fn(async (id: string) => {
      plugins.splice(plugins.findIndex((plugin) => plugin.id === id), 1);
    }),
    findSymbol: vi.fn(async () => ({ definitions: [], certain: false, implementations: [], usages: [], total: 0 })),
    openPluginCommand: vi.fn(async (..._args: unknown[]) => 7),
    runPluginCheck: vi.fn(async (..._args: unknown[]): Promise<Problem[]> => []),
    readPluginIcons: vi.fn(async () => ({ "*.go": "data:go", "go.mod": "data:mod" })),
    openPluginPanel: vi.fn(async () => "plugin://localhost/t/index.html"),
    runPluginTask: vi.fn(async (..._args: unknown[]) => ({ code: 0, output: "ok", error: "" })),
    getPluginData: vi.fn(async () => "kept"),
    setPluginData: vi.fn(async () => {}),
  };
  const panes: Array<{ dispose: ReturnType<typeof vi.fn> }> = [];
  const createPane = ((_api: CliApi, _target: Target, _tool: string, _title: unknown, _chat: unknown, start?: StartCommand) => {
    const pane = {
      element: document.createElement("div"),
      start: async () => void (await start?.({ rows: 24, cols: 80 }, { output() {}, exit() {} })),
      focus() {},
      isBusy: async () => true,
      state: () => "idle" as const,
      dispose: vi.fn(),
    };
    panes.push(pane);
    return pane;
  }) as unknown as typeof createTerminalPane;
  localStorage.setItem("carson-cli.changes", "files");
  await createCliApp(root, api as unknown as CliApi, createPane).ready;
  await flush();
  return { api, panes, plugins };
}

const row = (name: string): HTMLElement => all(root, "tree-file").find((item) => item.dataset.id === name)!;
const rightClick = (element: HTMLElement): void => void element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
const titles = (): string[] => all(root, "tab").map((tab) => tab.querySelector(".tab-title")!.textContent!);
const commands = (): string[] => all(root, "plugin-command").map((item) => item.textContent!);

async function openSettings(): Promise<void> {
  click(byId(root, "open-settings"));
  await flush();
}

async function closeDialog(): Promise<void> {
  byId(root, "dialog").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await flush();
}

async function openFile(name: string): Promise<EditorView> {
  row(name).dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
  await flush();
  return EditorView.findFromDOM(root.querySelector<HTMLElement>(".editor-pane:not([hidden])")!)!;
}

describe("Installing a plugin", () => {
  it("shows what it can start before anything is installed", async () => {
    const { api } = await openApp([]);
    await openSettings();
    type(byId(root, "plugin-source"), ID);
    byId(root, "plugin-source").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await flush();
    expect(api.preparePlugin).toHaveBeenCalledWith(ID);
    expect(api.installPlugin).not.toHaveBeenCalled();
    const offer = byId(root, "plugin-offer").textContent!;
    expect(offer).toContain(`${ID}@v1.0.0 · commit 0123456789`);
    expect(offer).toContain("Adds: 1 theme, icons, 2 commands, 1 check, 1 panel.");
    expect(byId(root, "plugin-programs").textContent).toContain('go vet "my file"');

    click(byId(root, "plugin-install"));
    await flush();
    expect(api.installPlugin).toHaveBeenCalledWith("t1");
    expect(byId(root, "plugin-offer").hidden).toBe(true);
    expect(all(root, "plugin").map((item) => item.dataset.id)).toEqual([ID]);
    expect(maybe(root, `toggle-panel:${ID}:main`)).not.toBeNull();
  });

  it("says why it cannot be had", async () => {
    const { api } = await openApp([]);
    api.preparePlugin.mockRejectedValueOnce("there is no plugin.json");
    await openSettings();
    type(byId(root, "plugin-source"), ID);
    click(byId(root, "plugin-get"));
    await flush();
    expect(byId(root, "plugin-error").textContent).toBe("there is no plugin.json");
    expect(maybe(root, "plugin-install")).toBeNull();
  });

  it("takes everything of it away when it is removed", async () => {
    const { api, panes } = await openApp();
    rightClick(row("main.go"));
    click(byId(root, "plugin-command"));
    await flush();
    expect(titles()).toEqual(["Go: Run"]);
    await openSettings();
    click(byId(root, "plugin-remove"));
    await flush();
    expect(api.removePlugin).not.toHaveBeenCalled();
    expect(byId(root, "plugin-note").textContent).toContain("Go: Run");
    click(byId(root, "plugin-remove-now"));
    await flush();
    expect(api.removePlugin).toHaveBeenCalledWith(ID);
    expect(panes[0].dispose).toHaveBeenCalled();
    expect(titles()).toEqual([]);
    expect(maybe(root, `toggle-panel:${ID}:main`)).toBeNull();
    expect(maybe(root, "plugin-panel")).toBeNull();
    // Not in what is behind the dialog.
    expect(document.activeElement).toBe(byId(root, "settings-installed"));
  });

  it("lists one that is broken, which then adds nothing", async () => {
    await openApp([goPlugin({ manifest: null, problem: "plugin.json: \"api\" must be 1" })]);
    await openSettings();
    expect(byId(root, "plugin-problem").textContent).toContain("must be 1");
    await closeDialog();
    rightClick(row("main.go"));
    expect(commands()).toEqual([]);
  });
});

describe("Settings", () => {
  const shown = (testid: string): boolean => byId(root, testid).closest("[hidden]") === null;
  const suggestion = (id: string): HTMLElement => all(root, "suggestion").find((item) => item.dataset.id === id)!;
  const JAVA = "github.com/work-aio/aio-plugins-java";

  it("has a menu, and tells what a page needs that has nothing to choose", async () => {
    await openApp([]);
    await openSettings();
    expect(["settings-installed", "appearance-empty", "checks-empty"].map(shown)).toEqual([true, false, false]);
    click(byId(root, "settings-appearance"));
    expect(["settings-installed", "appearance-empty", "checks-empty"].map(shown)).toEqual([false, true, false]);
    click(byId(root, "settings-checks"));
    expect(["settings-installed", "appearance-empty", "checks-empty"].map(shown)).toEqual([false, false, true]);
    expect(byId(root, "settings-checks").getAttribute("aria-selected")).toBe("true");
  });

  it("shows installed plugins first, and those to install in a tab of their own", async () => {
    await openApp();
    await openSettings();
    expect(["plugin", "plugin-source"].map(shown)).toEqual([true, false]);
    click(byId(root, "settings-marketplace"));
    expect(["plugin", "plugin-source"].map(shown)).toEqual([false, true]);
    expect(all(root, "suggestion").map((item) => item.dataset.id)).toEqual([
      "github.com/work-aio/aio-plugins-theme",
      JAVA,
      "github.com/work-aio/aio-plugins-java-maven",
      "github.com/work-aio/aio-plugins-go",
    ]);
  });

  it("installs a suggested plugin only after it showed what that can start", async () => {
    const { api, plugins } = await openApp([]);
    api.installPlugin.mockImplementationOnce(async () => void plugins.push(goPlugin({ id: JAVA })));
    await openSettings();
    click(byId(root, "settings-marketplace"));
    click(byId(suggestion(JAVA), "suggestion-get"));
    await flush();
    expect(api.preparePlugin).toHaveBeenCalledWith(JAVA);
    expect(api.installPlugin).not.toHaveBeenCalled();
    expect(shown("plugin-programs")).toBe(true);
    click(byId(root, "plugin-install"));
    await flush();
    expect(maybe(suggestion(JAVA), "suggestion-get")).toBeNull();
    expect(suggestion(JAVA).textContent).toContain("Installed");
    expect(all(root, "suggestion-get")).toHaveLength(3);
  });

  it("still suggests plugins when the installed ones cannot be read", async () => {
    const { api } = await openApp([]);
    api.listPlugins.mockRejectedValueOnce("the disk is broken");
    await openSettings();
    expect(all(root, "suggestion-get")).toHaveLength(4);
  });
});

describe("Themes and icons", () => {
  it("are used when they are chosen, and gone with their plugin", async () => {
    const { api } = await openApp();
    const color = (name: string): string => document.documentElement.style.getPropertyValue(name);
    expect(color("--bg")).toBe("");
    expect(root.querySelector(".file-picture")).toBeNull();

    await openSettings();
    const theme = byId<HTMLSelectElement>(root, "look-theme");
    theme.value = theme.options[1].value;
    theme.dispatchEvent(new Event("change"));
    await flush();
    const icons = byId<HTMLSelectElement>(root, "look-icons");
    icons.value = ID;
    icons.dispatchEvent(new Event("change"));
    await flush();
    expect([color("--bg"), color("--file"), color("--code-keyword")]).toEqual(["#010203", "#0a0b0c", "#040506"]);
    const pictures = (): Array<string | null> =>
      ["main.go", "go.mod", "a.txt"].map((name) => row(name).querySelector("img")?.getAttribute("src") ?? null);
    expect(pictures()).toEqual(["data:go", "data:mod", null]);

    byId<HTMLInputElement>(root, "plugin-toggle").click();
    await flush();
    expect(api.setPluginEnabled).toHaveBeenCalledWith(ID, false);
    expect([color("--bg"), color("--file"), color("--code-keyword")]).toEqual(["", "", ""]);
    expect(pictures()).toEqual([null, null, null]);

    // The choice is still there when the plugin comes back.
    byId<HTMLInputElement>(root, "plugin-toggle").click();
    await flush();
    expect(color("--bg")).toBe("#010203");
    byId<HTMLInputElement>(root, "plugin-toggle").click();
    await flush();
  });
});

describe("Icons that are chosen quickly", () => {
  it("are those of the last choice", async () => {
    const { api } = await openApp();
    let read = (_icons: Record<string, string>): void => {};
    api.readPluginIcons.mockImplementationOnce(() => new Promise((resolve) => (read = resolve as typeof read)));
    await openSettings();
    const icons = byId<HTMLSelectElement>(root, "look-icons");
    for (const value of [ID, ""]) {
      icons.value = value;
      icons.dispatchEvent(new Event("change"));
      await flush();
    }
    read({ "*.go": "data:late" });
    await flush();
    expect(root.querySelector(".file-picture")).toBeNull();
  });
});

describe("Commands", () => {
  it("are in the menus of the files that they are for, and run in a tab", async () => {
    const { api } = await openApp();
    rightClick(row("a.txt"));
    expect(commands()).toEqual([]);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    rightClick(row("main.go"));
    expect(commands()).toEqual(["▶Go: Run"]);
    click(byId(root, "plugin-command"));
    await flush();
    expect(titles()).toEqual(["Go: Run"]);
    const [plugin, command, target, place, size] = api.openPluginCommand.mock.calls[0];
    expect([plugin, command, target, size]).toEqual([ID, "run", TARGET, { rows: 24, cols: 80 }]);
    expect(place).toMatchObject({ path: "main.go" });
    // It is no agent.
    expect(maybe(root, "agents-count")).toBeNull();

    click(byId(root, "add-tab"));
    expect(commands()).toEqual(["⚙Go: Build"]);
    click(byId(root, "plugin-command"));
    await flush();
    expect(api.openPluginCommand.mock.calls[1].slice(0, 4)).toEqual([ID, "build", TARGET, {}]);
  });
});

describe("Checks", () => {
  const save = async (view: EditorView): Promise<void> => {
    view.dispatch({ changes: { from: 0, insert: "// a\n" } });
    click(byId(view.dom.closest<HTMLElement>(".editor-pane")!, "editor-save"));
    await flush();
  };

  it("mark problems in the code when the user asks for it", async () => {
    const { api } = await openApp();
    const view = await openFile("main.go");
    api.runPluginCheck.mockResolvedValueOnce([
      { line: 3, column: 6, severity: "error", message: "main is wrong" },
      { line: 99, column: null, severity: "warning", message: "past the end" },
      { line: 1, column: 0, severity: "info", message: "counts from 0" },
    ]);
    rightClick(all(root, "tab")[0].parentElement!);
    click(byId(root, "check-file"));
    await flush();
    expect(api.runPluginCheck).toHaveBeenCalledWith(ID, "vet", TARGET, "main.go");
    expect(diagnosticCount(view.state)).toBe(3);
    expect(byId(root, "editor-status").textContent).toBe("3 problems");

    rightClick(all(root, "tab")[0].parentElement!);
    click(byId(root, "check-file"));
    await flush();
    expect(diagnosticCount(view.state)).toBe(0);
    expect(byId(root, "editor-status").textContent).toBe("No problems");
  });

  it("run on saving only in projects where that was turned on", async () => {
    const { api } = await openApp();
    const view = await openFile("main.go");
    await save(view);
    expect(api.writeFile).toHaveBeenCalledTimes(1);
    expect(api.runPluginCheck).not.toHaveBeenCalled();

    await openSettings();
    const onSave = byId<HTMLInputElement>(root, "check-on-save");
    expect(onSave.checked).toBe(false);
    onSave.click();
    await closeDialog();
    await save(view);
    expect(api.runPluginCheck).toHaveBeenCalledTimes(1);

    // Another kind of file is not for this check.
    await save(await openFile("a.txt"));
    expect(api.writeFile).toHaveBeenCalledTimes(3);
    expect(api.runPluginCheck).toHaveBeenCalledTimes(1);
  });

  const checkFile = async (): Promise<void> => {
    rightClick(all(root, "tab")[0].parentElement!);
    click(byId(root, "check-file"));
    await flush();
  };
  const problem: Problem = { line: 3, column: 6, severity: "error", message: "main is wrong" };

  it("take their marks away when the plugin is turned off", async () => {
    const { api } = await openApp();
    const view = await openFile("main.go");
    api.runPluginCheck.mockResolvedValueOnce([problem]);
    await checkFile();
    expect(diagnosticCount(view.state)).toBe(1);
    await openSettings();
    byId<HTMLInputElement>(root, "plugin-toggle").click();
    await flush();
    expect(diagnosticCount(view.state)).toBe(0);
    expect(byId(root, "editor-status").textContent).toBe("");
  });

  it("ask to save first, as they read the file from disk", async () => {
    const { api } = await openApp();
    const view = await openFile("main.go");
    view.dispatch({ changes: { from: 0, insert: "// a\n" } });
    await checkFile();
    expect(api.runPluginCheck).not.toHaveBeenCalled();
    expect(byId(root, "notice").textContent).toContain("Save main.go first");
    await draftKept();
  });

  it("run one at a time, and once for what was saved several times", async () => {
    const { api } = await openApp();
    const view = await openFile("main.go");
    localStorage.setItem("carson-cli.checks", JSON.stringify([space.path]));
    const waiting: Array<(problems: Problem[]) => void> = [];
    api.runPluginCheck.mockImplementation(() => new Promise((resolve) => waiting.push(resolve)));
    for (let time = 0; time < 3; time += 1) await save(view);
    expect(api.runPluginCheck).toHaveBeenCalledTimes(1);
    waiting[0]([]);
    await flush();
    expect(api.runPluginCheck).toHaveBeenCalledTimes(2);
    waiting[1]([problem]);
    await flush();
    expect(api.runPluginCheck).toHaveBeenCalledTimes(2);
    expect(diagnosticCount(view.state)).toBe(1);
  });

  it("say when they could not run, and keep what was marked", async () => {
    const { api } = await openApp();
    const view = await openFile("main.go");
    api.runPluginCheck.mockResolvedValueOnce([problem]);
    await checkFile();
    api.runPluginCheck.mockRejectedValueOnce("Go vet: go could not be started");
    rightClick(all(root, "tab")[0].parentElement!);
    click(byId(root, "check-file"));
    await flush();
    expect(byId(root, "notice").textContent).toContain("could not be started");
    expect(diagnosticCount(view.state)).toBe(1);
    expect(byId(root, "editor-status").textContent).toBe("1 problem");
  });
});

describe("Code of libraries", () => {
  const sources = [{ command: "build", files: ["*.go"] }];
  const found = { title: "fmt/print.go", key: "fmt.Println", line: 2, text: "package fmt\nfunc Println() {}\n" };
  const shown = (): string => root.querySelector(".editor-pane:not([hidden]) .cm-content")!.textContent!;
  const goTo = async (view: EditorView, position: number): Promise<void> => {
    view.dispatch({ selection: { anchor: position } });
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "b", code: "KeyB", ctrlKey: true, bubbles: true }));
    await flush();
  };

  it("is asked from a plugin when the project has no such name, and can only be read", async () => {
    const { api } = await openApp([goPlugin({ manifest: { ...manifest, sources } })]);
    const view = await openFile("main.go");
    api.runPluginTask.mockResolvedValueOnce({ code: 0, output: JSON.stringify(found), error: "" });
    await goTo(view, 20);
    const [plugin, command, target, input] = api.runPluginTask.mock.calls[0];
    expect([plugin, command, target]).toEqual([ID, "build", TARGET]);
    expect(JSON.parse(input as string)).toEqual({ name: "main", line: 3, qualifier: null, path: "main.go", key: null, text: view.state.sliceDoc() });
    expect(titles()).toEqual(["main.go", "print.go"]);
    expect(shown()).toContain("Println");
    const library = EditorView.findFromDOM(root.querySelector<HTMLElement>(".editor-pane:not([hidden])")!)!;
    expect(library.state.readOnly).toBe(true);
    expect(library.state.doc.lineAt(library.state.selection.main.head).number).toBe(2);
    expect(root.querySelector<HTMLElement>(".editor-pane:not([hidden]) [data-testid=editor-save]")!.hidden).toBe(true);

    // On from there, to what is open already.
    api.runPluginTask.mockResolvedValueOnce({ code: 0, output: JSON.stringify({ ...found, line: 1 }), error: "" });
    await goTo(library, 18);
    expect(JSON.parse(api.runPluginTask.mock.calls[1][3] as string)).toMatchObject({ name: "Println", path: null, key: "fmt.Println", text: null });
    expect(titles()).toEqual(["main.go", "print.go"]);
    expect(library.state.doc.lineAt(library.state.selection.main.head).number).toBe(1);

    await openSettings();
    byId<HTMLInputElement>(root, "plugin-toggle").click();
    await flush();
    expect(titles()).toEqual(["main.go"]);
  });

  it("is not asked for what the project has, and its failure is told", async () => {
    const { api } = await openApp([goPlugin({ manifest: { ...manifest, sources } })]);
    const view = await openFile("main.go");
    const hit = { path: "go.mod", line: 1, column: 1, text: "main" };
    api.findSymbol.mockResolvedValueOnce({ definitions: [hit], certain: true, implementations: [], usages: [], total: 0 } as never);
    await goTo(view, 20);
    expect(api.runPluginTask).not.toHaveBeenCalled();
    expect(titles()).toEqual(["main.go", "go.mod"]);

    click(all(root, "tab")[0]);
    api.runPluginTask.mockResolvedValueOnce({ code: 1, output: "", error: "There is no Java." });
    await goTo(view, 20);
    expect(byId(root, "notice").textContent).toContain("There is no Java.");
  });
});

describe("Panels", () => {
  it("have their button behind the others, or before them", async () => {
    const first = { id: "first", title: "Go first", first: true };
    await openApp([goPlugin({ manifest: { ...manifest, panels: [...manifest.panels, first] } })]);
    const buttons = Array.from(root.querySelectorAll(".changes-toggle"), (button) => button.textContent);
    expect(buttons).toEqual(["Go first", "Files", "Git", "DB", "Curl", "Go panel"]);
  });

  it("can open a command of their plugin in a tab", async () => {
    const { api } = await openApp();
    click(byId(root, `toggle-panel:${ID}:main`));
    await flush();
    const from = byId(root, "plugin-panel").querySelector("iframe")!.contentWindow!;
    const answers: unknown[] = [];
    vi.spyOn(from, "postMessage").mockImplementation((message: unknown) => void answers.push(message));
    const ask = async (data: unknown): Promise<void> => {
      window.dispatchEvent(new MessageEvent("message", { data, source: from }));
      await flush();
    };
    await ask({ id: 1, method: "open", params: { command: "build", input: "core\tinstall" } });
    expect(titles()).toEqual(["Go: Build"]);
    expect(api.openPluginCommand.mock.calls[0].slice(0, 4)).toEqual([ID, "build", TARGET, { input: "core\tinstall" }]);
    await ask({ id: 2, method: "open", params: { command: "rm" } });
    expect(titles()).toEqual(["Go: Build"]);
    expect(answers).toContainEqual({ id: 1, result: null });
    expect(answers).toContainEqual({ id: 2, error: `${ID} has no command rm` });
  });

  it("are in a frame without rights, and get only what they may ask for", async () => {
    const { api } = await openApp();
    expect(api.openPluginPanel).not.toHaveBeenCalled();
    click(byId(root, `toggle-panel:${ID}:main`));
    await flush();
    const frame = byId(root, "plugin-panel").querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.src).toBe("plugin://localhost/t/index.html");

    const answers: unknown[] = [];
    const from = frame.contentWindow!;
    vi.spyOn(from, "postMessage").mockImplementation((message: unknown) => void answers.push(message));
    const ask = async (data: unknown, source: Window = from): Promise<unknown> => {
      answers.length = 0;
      window.dispatchEvent(new MessageEvent("message", { data, source }));
      await flush();
      return answers[0];
    };
    expect(await ask({ id: 1, method: "project" })).toEqual({ id: 1, result: { name: "one" } });
    expect(await ask({ id: 2, method: "get", params: { key: "k" } })).toEqual({ id: 2, result: "kept" });
    expect(api.getPluginData).toHaveBeenCalledWith(ID, "k");
    await ask({ id: 3, method: "set", params: { key: "k", value: "v" } });
    expect(api.setPluginData).toHaveBeenCalledWith(ID, "k", "v");
    expect(await ask({ id: 4, method: "run", params: { command: "build", input: "x" } })).toEqual({
      id: 4,
      result: { code: 0, output: "ok", error: "" },
    });
    expect(api.runPluginTask).toHaveBeenCalledWith(ID, "build", TARGET, "x");

    expect(await ask({ id: 5, method: "readFile", params: { path: "a.txt" } })).toEqual({ id: 5, error: "there is no method readFile" });
    expect(await ask({ id: 6, method: "get", params: { key: 1 } })).toEqual({ id: 6, error: "key must be a text" });
    // From elsewhere, or no question at all.
    expect(await ask({ id: 7, method: "project" }, window)).toBeUndefined();
    expect(await ask("hello")).toBeUndefined();

    // Shortcuts, but only while the user is in the panel.
    const keys = vi.fn();
    window.addEventListener("keydown", (event) => event.key === "w" && event.metaKey && keys(), true);
    const press = { keyboard: "keydown", key: "w", metaKey: true };
    await ask(press);
    expect(keys).not.toHaveBeenCalled();
    vi.spyOn(document, "activeElement", "get").mockReturnValue(frame);
    await ask(press);
    vi.restoreAllMocks();
    expect(keys).toHaveBeenCalledTimes(1);

    // Another page in the frame gets no answers.
    frame.dispatchEvent(new Event("load"));
    frame.dispatchEvent(new Event("load"));
    expect(frame.isConnected).toBe(false);
    expect(byId(root, "plugin-panel").textContent).toContain("left its page");
  });
});
