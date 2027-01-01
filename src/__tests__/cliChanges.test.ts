// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Branches, ChangedFile, Changes, CliApi, FileDiff, Target } from "../cli/api";
import { createCliApp } from "../cli/app";
import { createGitPanel } from "../cli/git";
import { h } from "../dom";
import { all, byId, click, flush, maybe } from "./helpers";

const ONE: Target = { spaceId: 1, project: null };
const TWO: Target = { spaceId: 2, project: "api" };

const file = (path: string, overrides: Partial<ChangedFile> = {}): ChangedFile => ({
  path,
  old_path: null,
  status: "modified",
  staged: false,
  unstaged: true,
  ...overrides,
});
const changes = (...files: ChangedFile[]): Changes => ({ repository: true, branch: "main", files, total: files.length });
const added = (text: string): FileDiff => ({
  binary: false,
  truncated: false,
  lines: [
    { kind: "hunk", number: null, text: "start()" },
    { kind: "removed", number: 4, text: "old" },
    { kind: "added", number: 4, text },
  ],
});

const branches = (overrides: Partial<Branches> = {}): Branches => ({
  repository: true,
  current: "main",
  default: "main",
  branches: [],
  has_remote: false,
  published: false,
  ahead: 0,
  behind: 0,
  merging: false,
  changed: 0,
  ...overrides,
});

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

function start(overrides: Partial<CliApi>) {
  const api = {
    listBranches: vi.fn(async () => branches()),
    listChanges: vi.fn(async () => changes()),
    readDiff: vi.fn(async () => added("new")),
    ...overrides,
  } as unknown as CliApi;
  const onBranch = vi.fn();
  const panel = createGitPanel(api, h("div"), () => {}, onBranch);
  document.body.append(panel.element);
  panel.setOpen(true);
  return { api, panel, onBranch, root: panel.element };
}

describe("Changes", () => {
  it("lists changed files with their state", async () => {
    const { panel, root } = start({
      listChanges: async () => ({
        ...changes(
          file("src/đường dẫn/App.ts", { staged: true }),
          file("new.ts", { status: "renamed", old_path: "old.ts", staged: true, unstaged: false }),
          file("notes.md", { status: "untracked" }),
        ),
        total: 603,
      }),
    });
    panel.show(ONE);
    await flush();

    expect(all(root, "change").map((row) => Array.from(row.children, (cell) => cell.textContent))).toEqual([
      ["M", "App.ts", "src/đường dẫn/", "partly staged"],
      ["R", "new.ts", "", "staged"],
      ["U", "notes.md", "", ""],
    ]);
    expect(all(root, "change")[1].title).toContain("old.ts → new.ts");
    expect(byId(root, "commit-count").textContent).toBe("All 603 files");
    expect(root.textContent).toContain("600 more files");
  });

  it("tells apart no project, no repository, no changes and an error", async () => {
    let answer: () => Promise<Changes> = async () => changes();
    let repository = false;
    const { panel, root } = start({ listChanges: () => answer(), listBranches: async () => branches({ repository }) });
    const note = () => byId(root, byId(root, "git-list").hidden ? "commit-note" : "git-note").textContent;
    expect(note()).toBe("Choose a project to see its changes.");

    panel.show(ONE);
    await flush();
    expect(note()).toContain("not a git repository");

    repository = true;
    await panel.refresh();
    expect(note()).toBe("No uncommitted changes.");

    answer = () => Promise.reject("fatal: bad index");
    await panel.refresh();
    expect(note()).toBe("fatal: bad index");

    answer = async () => changes();
    await panel.refresh();
    expect(note()).toBe("No uncommitted changes.");
  });

  it("shows a file's difference as text and hides it on a second click", async () => {
    const { api, panel, root } = start({
      listChanges: async () => changes(file("a.html")),
      readDiff: vi.fn(async () => added("<img src=x onerror=alert(1)>")),
    });
    panel.show(ONE);
    await flush();

    click(byId(root, "change"));
    await flush();

    expect(api.readDiff).toHaveBeenCalledWith(ONE, "a.html", "modified");
    const lines = Array.from(root.querySelectorAll(".diff-line"), (line) => [line.className, line.textContent]);
    expect(lines).toEqual([
      ["diff-line hunk", "⋯ start()"],
      ["diff-line removed", "4-old"],
      ["diff-line added", "4+<img src=x onerror=alert(1)>"],
    ]);
    expect(root.querySelector("img")).toBeNull();

    click(byId(root, "change"));
    expect(byId(root, "diff").hidden).toBe(true);
  });

  it("follows edits and closes the difference once the file is committed", async () => {
    let files = [file("a.ts"), file("b.ts")];
    let text = "first";
    const { panel, root } = start({ listChanges: async () => changes(...files), readDiff: async () => added(text) });
    panel.show(ONE);
    await flush();
    click(byId(root, "change"));
    await flush();
    const row = byId(root, "change");

    text = "second";
    await panel.refresh();
    expect(byId(root, "diff").textContent).toContain("second");
    // The list is the same, so it was not drawn again.
    expect(byId(root, "change")).toBe(row);

    files = [file("b.ts")];
    await panel.refresh();
    expect(byId(root, "diff").hidden).toBe(true);
    expect(all(root, "change")).toHaveLength(1);
  });

  it("drops a late answer about another project", async () => {
    let answerOne: (value: Changes) => void = () => {};
    const { panel, root } = start({
      listChanges: (target) =>
        target.spaceId === 1
          ? new Promise((resolve) => {
              answerOne = resolve;
            })
          : Promise.resolve(changes(file("two.ts"))),
    });
    panel.show(ONE);
    panel.show(TWO);
    await flush();
    answerOne(changes(file("one.ts")));
    await flush();

    expect(byId(root, "change").textContent).toContain("two.ts");
  });

  it("refreshes every few seconds only while it is open, one request at a time", async () => {
    vi.useFakeTimers();
    let answer: (value: Changes) => void = () => {};
    const listChanges = vi.fn(
      () =>
        new Promise<Changes>((resolve) => {
          answer = resolve;
        }),
    );
    const { panel } = start({ listChanges });
    panel.show(ONE);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(listChanges).toHaveBeenCalledTimes(1);

    answer(changes());
    await vi.advanceTimersByTimeAsync(3000);
    expect(listChanges).toHaveBeenCalledTimes(2);

    answer(changes());
    panel.setOpen(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(listChanges).toHaveBeenCalledTimes(2);
  });
});

describe("Changes in the window", () => {
  const space = (branch: string) => ({
    id: 1,
    kind: "project" as const,
    missing: false,
    name: "one",
    path: "~/one",
    branch,
    pinned: false,
    projects: [],
  });

  async function open(names: { list: string; changes: string }) {
    const root = h("div");
    document.body.append(root);
    const api = {
      listTools: async () => ["shell"],
      listSpaces: vi.fn(async () => [space(names.list)]),
      listBranches: async () => branches(),
      listChanges: async () => ({ ...changes(file("a.ts")), branch: names.changes }),
    } as unknown as CliApi;
    await createCliApp(root, api, () => ({
      element: h("div"),
      start: async () => {},
      focus: () => {},
      isBusy: async () => false,
      state: () => "idle",
      dispose: () => {},
    })).ready;
    await flush();
    return { root, api };
  }

  it("can be hidden, and stays hidden the next time", async () => {
    const { root } = await open({ list: "main", changes: "main" });
    expect(byId(root, "git").hidden).toBe(false);
    expect(maybe(root, "change")).not.toBeNull();

    click(byId(root, "toggle-git"));
    expect(byId(root, "git").hidden).toBe(true);

    const again = await open({ list: "main", changes: "main" });
    expect(byId(again.root, "git").hidden).toBe(true);
  });

  it("updates the branch on the left after a switch in the terminal", async () => {
    const names = { list: "main", changes: "main" };
    const { root, api } = await open(names);
    expect(api.listSpaces).toHaveBeenCalledTimes(1);

    names.list = names.changes = "fix";
    click(byId(root, "toggle-git"));
    click(byId(root, "toggle-git"));
    await flush();

    expect(byId(root, "project").textContent).toContain("fix");
  });
});
