// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChangedFile, CliApi, Target } from "../cli/api";
import { createGitPanel } from "../cli/git";
import { h } from "../dom";
import { all, byId, click, flush, maybe, type } from "./helpers";

const ONE: Target = { spaceId: 1, project: null };
const TWO: Target = { spaceId: 2, project: null };

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});

const file = (path: string, status: ChangedFile["status"] = "modified"): ChangedFile => ({
  path,
  old_path: null,
  status,
  staged: false,
  unstaged: true,
});

async function start(overrides: Partial<CliApi> = {}) {
  const git = { files: [file("src/a.ts"), file("b.md", "untracked"), file("gone.ts", "deleted")], total: 3, merging: false };
  const api = {
    listBranches: async () => ({
      repository: true,
      current: "main",
      default: "main",
      branches: [],
      has_remote: false,
      published: false,
      ahead: 0,
      behind: 0,
      merging: git.merging,
      changed: git.total,
    }),
    listChanges: vi.fn(async () => ({ repository: true, branch: "main", files: git.files, total: git.total })),
    runGit: vi.fn(async () => {}),
    ...overrides,
  };
  const onChanged = vi.fn();
  const onOpen = vi.fn();
  const host = h("div");
  const panel = createGitPanel(api as unknown as CliApi, host, onChanged, () => {}, onOpen);
  const root = panel.element;
  document.body.append(root, host);
  panel.setOpen(true);
  panel.show(ONE);
  await flush();
  const button = () => byId<HTMLButtonElement>(root, "commit");
  const summary = () => byId<HTMLInputElement>(root, "commit-summary");
  const tick = (index: number) => click(all(root, "commit-file")[index]);
  return { git, api, panel, root, host, onChanged, onOpen, button, summary, tick };
}

describe("Commit", () => {
  it("is what the Git panel starts with", async () => {
    const { root } = await start();
    const tabs = Array.from(root.querySelectorAll(".git-tab"), (tab) => [tab.textContent, tab.getAttribute("aria-selected")]);
    expect(tabs).toEqual([["Changes 3", "true"], ["History", "false"], ["Branches", "false"], ["Pull Requests", "false"]]);
    expect(byId(root, "commit-view").hidden).toBe(false);
    expect(byId(root, "git-list").hidden).toBe(true);
  });

  it("opens a tab when the difference is under the second click", async () => {
    const { root, onOpen, git } = await start({ readDiff: async () => ({ binary: false, truncated: false, lines: [] }) });
    const press = (id: string, detail: number, clientY: number) =>
      all(root, id).at(-1)!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail, clientX: 9, clientY }));
    press("change", 1, 300);
    // Somewhere else: a click in the difference like any other.
    press("diff", 1, 200);
    press("diff", 2, 300);
    expect(onOpen).not.toHaveBeenCalled();
    press("change", 1, 300);
    press("change", 1, 300);
    press("diff", 2, 301);
    expect(onOpen.mock.calls).toEqual([[git.files[2]]]);
    expect(byId(root, "diff").hidden).toBe(true);
  });

  it("takes every file unless it is unticked, and needs a summary", async () => {
    const { api, root, button, summary, tick, onChanged } = await start();
    expect(byId(root, "git-commit").textContent).toBe("Changes 3");
    expect(button().textContent).toBe("Commit to main");
    expect(button().disabled).toBe(true);

    tick(1);
    expect(byId(root, "commit-count").textContent).toBe("2 of 3 files");
    type(summary(), "  Sửa lỗi ");
    type(byId<HTMLTextAreaElement>(root, "commit-description"), "Vì sao");
    click(button());
    await flush();

    expect(api.runGit).toHaveBeenCalledWith(
      ONE,
      { type: "commit", paths: ["src/a.ts", "gone.ts"], summary: "Sửa lỗi", description: "Vì sao" },
      "automatic",
    );
    expect(summary().value).toBe("");
    expect(onChanged).toHaveBeenCalled();
  });

  it("ticks and unticks everything at once", async () => {
    const { root, button, summary } = await start();
    type(summary(), "x");
    click(byId(root, "commit-all"));
    expect(byId(root, "commit-count").textContent).toBe("0 of 3 files");
    expect(button().disabled).toBe(true);
    click(byId(root, "commit-all"));
    expect(button().disabled).toBe(false);
  });

  it("keeps the message when the commit fails, and shows why", async () => {
    const { root, button, summary } = await start({ runGit: vi.fn(() => Promise.reject("lint failed")) });
    type(summary(), "Sửa lỗi");
    click(button());
    await flush();
    expect(byId(root, "git-message").textContent).toContain("lint failed");
    expect(summary().value).toBe("Sửa lỗi");
  });

  it("keeps message and choice while files change or another project is shown", async () => {
    const { git, panel, root, summary, tick } = await start();
    const field = summary();
    type(field, "đang gõ");
    tick(0);
    git.files = [...git.files, file("new.ts", "untracked")];
    git.total = 4;
    await panel.refresh();
    await flush();
    expect(summary()).toBe(field);
    expect(byId(root, "commit-count").textContent).toBe("3 of 4 files");

    panel.show(TWO);
    await flush();
    expect(summary().value).toBe("");
    panel.show(ONE);
    await flush();
    expect(summary().value).toBe("đang gõ");
    expect(byId(root, "commit-count").textContent).toBe("3 of 4 files");
  });

  it("says that all files are meant when not all are listed", async () => {
    const { git, api, panel, root, button, summary } = await start();
    git.total = 603;
    await panel.refresh();
    await flush();
    expect(byId(root, "commit-count").textContent).toBe("All 603 files");
    type(summary(), "x");
    click(button());
    await flush();
    expect(api.runGit).toHaveBeenCalledWith(ONE, expect.objectContaining({ paths: null }), "automatic");
  });

  it("asks whether files that are not listed go in too", async () => {
    const { git, api, panel, root, button, summary, tick } = await start();
    git.total = 603;
    await panel.refresh();
    await flush();
    tick(1);
    expect(byId(root, "commit-count").textContent).toBe("602 of 603 files");
    type(summary(), "x");
    click(button());
    await flush();
    expect(api.runGit).toHaveBeenLastCalledWith(
      ONE,
      { type: "commit_all_but", except: ["b.md"], summary: "x", description: "" },
      "automatic",
    );

    click(byId(root, "commit-rest"));
    expect(byId(root, "commit-count").textContent).toBe("2 of 603 files");
    type(summary(), "y");
    click(button());
    await flush();
    expect(api.runGit).toHaveBeenLastCalledWith(ONE, expect.objectContaining({ type: "commit", paths: ["src/a.ts", "gone.ts"] }), "automatic");

    click(byId(root, "commit-all"));
    expect(byId(root, "commit-count").textContent).toBe("All 603 files");
    click(byId(root, "commit-all"));
    expect(byId(root, "commit-count").textContent).toBe("0 of 603 files");
    expect(button().disabled).toBe(true);
  });

  it("leaves out an unticked file also when its status changes", async () => {
    const { git, panel, root, tick } = await start();
    tick(0);
    git.files = [file("src/a.ts", "deleted"), ...git.files.slice(1)];
    await panel.refresh();
    await flush();
    expect(all<HTMLInputElement>(root, "commit-file").map((box) => box.checked)).toEqual([false, true, true]);
  });

  it("finishes a merge as a whole", async () => {
    const { git, panel, root, button, summary } = await start();
    git.merging = true;
    // What the merge brought is staged; the others were changed before it and stay as they are.
    git.files[0].staged = true;
    await panel.refresh();
    await flush();
    expect(button().textContent).toBe("Commit merge");
    expect(summary().value).toBe("Merge into main");
    const boxes = all<HTMLInputElement>(root, "commit-file");
    expect(boxes.map((box) => box.checked)).toEqual([true, false, false]);
    expect(boxes.every((box) => box.disabled)).toBe(true);
    expect(button().disabled).toBe(false);
  });

  it("commits with Cmd+Enter and leaves nested repositories out", async () => {
    const { git, api, panel, root, summary } = await start();
    git.files = [file("a.ts"), file("vendor/", "untracked")];
    git.total = 2;
    await panel.refresh();
    await flush();
    expect(byId(root, "commit-count").textContent).toBe("1 of 1 files");
    type(summary(), "x");
    summary().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true }));
    await flush();
    expect(api.runGit).toHaveBeenCalledWith(ONE, expect.objectContaining({ paths: ["a.ts"] }), "automatic");
    expect(maybe(root, "commit-note")).toBeNull();
  });
});

describe("A right click on a file", () => {
  const written = vi.fn(async (_text: string) => {});
  beforeEach(() => {
    written.mockClear();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: written } });
  });
  // An open menu would hear the keys of the next test.
  afterEach(() => void document.dispatchEvent(new MouseEvent("mousedown")));

  async function open(changed: ChangedFile, more: object = {}) {
    const listChanges = vi.fn(async () => ({ repository: true, root: "/work/app", branch: "main", files: [changed], total: 1 }));
    const started = await start({ listChanges, ...more });
    const press = () => all(started.root, "change")[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    press();
    return { ...started, press };
  }
  const labels = (host: HTMLElement) => all(host, "menu").flatMap((menu) => Array.from(menu.querySelectorAll("button"), (item) => item.textContent));

  it("offers what GitHub Desktop does", async () => {
    const { host } = await open(file("src/cli/a b.test.xml", "untracked"));
    expect(labels(host)).toEqual([
      "Discard Changes…",
      "Ignore File (Add to .gitignore)",
      "Ignore Folder (Add to .gitignore)",
      "src/cli/",
      "src/",
      "Ignore All .xml Files (Add to .gitignore)",
      "Copy File Path",
      "Copy Relative File Path",
    ]);
  });

  it("asks before it discards", async () => {
    const { api, host, press } = await open(file("src/a.ts"));
    click(byId(host, "discard"));
    expect(byId(host, "confirm-message").textContent).toContain("moved to the Trash");
    expect(api.runGit).not.toHaveBeenCalled();
    // Not over a dialog.
    press();
    expect(maybe(host, "menu")).toBeNull();
    click(byId(host, "confirm-ok"));
    await flush();
    expect(api.runGit).toHaveBeenCalledExactlyOnceWith(ONE, { type: "discard", path: "src/a.ts", status: "modified" }, "automatic");
  });

  it("cannot discard a conflict or a repository of its own", async () => {
    const conflict = await open(file("a.ts", "conflicted"));
    expect(byId<HTMLButtonElement>(conflict.host, "discard").disabled).toBe(true);
    document.body.innerHTML = "";
    const inner = await open(file("libs/inner/", "untracked"));
    expect(byId<HTMLButtonElement>(inner.host, "discard").disabled).toBe(true);
    expect(labels(inner.host).slice(1, 4)).toEqual(["Ignore Folder (Add to .gitignore)", "libs/inner/", "libs/"]);
  });

  it("ignores a new file, its folder and its kind at once", async () => {
    const { api, host, press } = await open(file("src/cli/a.xml", "untracked"));
    click(byId(host, "ignore-file"));
    await flush();
    press();
    click(byId(host, "ignore-folder"));
    expect(document.activeElement!.textContent).toBe("src/cli/");
    click(all(host, "ignore-this-folder")[1]);
    await flush();
    press();
    click(byId(host, "ignore-extension"));
    await flush();
    expect(vi.mocked(api.runGit).mock.calls.map((call: unknown[]) => call[1])).toEqual([
      { type: "ignore_path", path: "src/cli/a.xml" },
      { type: "ignore_path", path: "src/" },
      { type: "ignore_extension", extension: "xml" },
    ]);
  });

  it("says that git goes on with a file that it tracks", async () => {
    const { api, host } = await open(file(".env"));
    // A name that starts with a dot is no extension, and there is no folder.
    expect(maybe(host, "ignore-extension")).toBeNull();
    expect(maybe(host, "ignore-folder")).toBeNull();
    click(byId(host, "ignore-file"));
    expect(api.runGit).not.toHaveBeenCalled();
    expect(byId(host, "confirm-message").textContent).toContain("already tracks .env");
    click(byId(host, "confirm-ok"));
    await flush();
    expect(api.runGit).toHaveBeenCalledOnce();
  });

  it("copies the path", async () => {
    const { host, press } = await open(file("src/a.ts"));
    click(byId(host, "copy-path"));
    press();
    click(byId(host, "copy-relative-path"));
    expect(written.mock.calls).toEqual([["/work/app/src/a.ts"], ["src/a.ts"]]);
  });

  it("goes into the folders and back with the arrow keys", async () => {
    const { host } = await open(file("src/cli/a.xml", "untracked"));
    const press = (key: string) => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      return document.activeElement!.textContent;
    };
    press("ArrowDown");
    expect(press("ArrowDown")).toContain("Ignore Folder");
    expect(press("ArrowRight")).toBe("src/cli/");
    expect(press("ArrowUp")).toBe("src/");
    expect(press("ArrowLeft")).toContain("Ignore Folder");
    expect(press("ArrowDown")).toContain("Ignore All .xml");
    press("Escape");
    expect(maybe(host, "menu")).toBeNull();
  });
});
