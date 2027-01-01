// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Branch, Branches, CliApi, PullRequest, Target } from "../cli/api";
import { createGitPanel } from "../cli/git";
import { h } from "../dom";
import { all, byId, click, flush, maybe, type } from "./helpers";

const TARGET: Target = { spaceId: 1, project: null };
const NOW = new Date().toISOString();

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});

const branch = (name: string, remote: string | null = null): Branch => ({ name, remote, updated: NOW });
const state = (overrides: Partial<Branches> = {}): Branches => ({
  repository: true,
  current: "fix/a",
  default: "main",
  branches: [branch("fix/a"), branch("main"), ...["b", "c", "d", "e", "f"].map((name) => branch(name)), branch("theirs", "origin")],
  has_remote: true,
  published: true,
  ahead: 0,
  behind: 0,
  merging: false,
  changed: 0,
  ...overrides,
});
const pull = (number: number, overrides: Partial<PullRequest> = {}): PullRequest => ({
  number,
  title: `Pull ${number}`,
  author: "alex",
  branch: "theirs",
  fork: false,
  draft: false,
  updated: NOW,
  url: `https://git.example.test/${number}`,
  ...overrides,
});

async function start(initial: Partial<Branches> = {}, overrides: Partial<CliApi> = {}) {
  const git = { state: state(initial) };
  const api = {
    listBranches: vi.fn(async () => structuredClone(git.state)),
    runGit: vi.fn(async () => {}),
    listChanges: vi.fn(async () => ({ repository: true, branch: "fix/a", files: [], total: 0 })),
    listPulls: vi.fn(async () => [pull(5), pull(6, { fork: true, draft: true })]),
    openPull: vi.fn(async () => {}),
    ...overrides,
  };
  const host = h("div");
  const onChanged = vi.fn();
  const panel = createGitPanel(api as unknown as CliApi, host, onChanged);
  const root = h("div", {}, panel.element, host);
  document.body.append(root);
  panel.setOpen(true);
  panel.show(TARGET);
  await flush();
  click(byId(root, "git-branches"));
  return { git, api, panel, root, onChanged };
}

const headings = (root: HTMLElement) => Array.from(root.querySelectorAll("h2"), (heading) => heading.textContent);
const names = (root: HTMLElement) => all(root, "branch").map((row) => row.querySelector(".git-name")!.textContent);
const row = (root: HTMLElement, name: string) =>
  all(root, "branch").find((item) => item.querySelector(".git-name")!.textContent === name)!;

describe("Git branches", () => {
  it("groups branches like GitHub Desktop and marks the current one", async () => {
    const { root } = await start();
    expect(headings(root)).toEqual(["Default Branch", "Recent Branches", "Other Branches"]);
    expect(names(root)).toEqual(["main", "fix/a", "b", "c", "d", "e", "f", "theirs"]);
    expect(row(root, "fix/a").getAttribute("aria-current")).toBe("true");
    expect(row(root, "theirs").textContent).toContain("origin");

    type(byId<HTMLInputElement>(root, "branch-filter"), "THE");
    expect(names(root)).toEqual(["theirs"]);
  });

  it("switches at once when nothing is uncommitted, also to a branch of the server", async () => {
    const { api, root, onChanged } = await start();
    click(row(root, "theirs"));
    await flush();
    expect(api.runGit).toHaveBeenCalledWith(TARGET, { type: "switch", name: "theirs", remote: "origin" }, "automatic");
    expect(onChanged).toHaveBeenCalled();

    click(row(root, "fix/a"));
    await flush();
    expect(api.runGit).toHaveBeenCalledTimes(1);
  });

  it("asks first when there are uncommitted changes, and shows why git refused", async () => {
    const { api, root } = await start({ changed: 2 }, { runGit: vi.fn(() => Promise.reject("error: a.txt would be overwritten")) });
    click(row(root, "main"));
    expect(api.runGit).not.toHaveBeenCalled();
    expect(byId(root, "confirm-message").textContent).toContain("2 files with uncommitted changes");

    click(byId(root, "confirm-ok"));
    await flush();
    expect(byId(root, "git-message").textContent).toContain("a.txt would be overwritten");
  });

  it("creates a branch and keeps the dialog open for a wrong name", async () => {
    const runGit = vi.fn().mockRejectedValueOnce("“a b” is not a valid branch name").mockResolvedValue(undefined);
    const { root } = await start({}, { runGit });
    click(byId(root, "new-branch"));
    type(byId<HTMLInputElement>(root, "field-name"), "a b");
    click(byId(root, "dialog-save"));
    await flush();
    expect(byId(root, "dialog-error").textContent).toContain("not a valid branch name");

    type(byId<HTMLInputElement>(root, "field-name"), "a-b");
    click(byId(root, "dialog-save"));
    await flush();
    expect(maybe(root, "dialog")).toBeNull();
    expect(runGit).toHaveBeenLastCalledWith(TARGET, { type: "create", name: "a-b" }, "automatic");
  });

  it("merges a chosen branch only after asking", async () => {
    const { api, root } = await start();
    click(byId(root, "merge-choose"));
    click(row(root, "main"));
    expect(byId(root, "confirm-message").textContent).toBe("Merge main into fix/a.");
    expect(api.runGit).not.toHaveBeenCalled();
    click(byId(root, "confirm-ok"));
    await flush();
    expect(api.runGit).toHaveBeenCalledWith(TARGET, { type: "merge", name: "main", remote: null }, "automatic");
    expect(maybe(root, "merge-choose")).not.toBeNull();
  });

  it("offers to continue or abort a rebase that stopped", async () => {
    const { api, root } = await start({ rebasing: true, current: null });
    expect(byId(root, "git-message").textContent).toContain("A rebase is not finished");
    click(byId(root, "rebase-continue"));
    await flush();
    expect(api.runGit).toHaveBeenCalledWith(TARGET, { type: "continue_rebase" }, "automatic");
    click(byId(root, "rebase-abort"));
    await flush();
    expect(api.runGit).toHaveBeenLastCalledWith(TARGET, { type: "abort_rebase" }, "automatic");
  });

  it("still tells why something failed after another project was shown meanwhile", async () => {
    let fail: (why: string) => void = () => {};
    const { panel, root } = await start({ ahead: 1 }, { runGit: vi.fn(() => new Promise<void>((_, reject) => (fail = reject))) });
    click(byId(root, "git-push"));
    panel.show({ spaceId: 2, project: null });
    fail("rejected by a hook");
    await flush();
    expect(byId(root, "git-message").textContent).not.toContain("rejected");
    panel.show(TARGET);
    await flush();
    expect(byId(root, "git-message").textContent).toContain("rejected by a hook");
  });

  it("offers to abort a merge that stopped", async () => {
    const { api, root } = await start({ merging: true });
    click(byId(root, "merge-abort"));
    await flush();
    expect(api.runGit).toHaveBeenCalledWith(TARGET, { type: "abort_merge" }, "automatic");
  });

  it("offers what fits the state of the branch, one thing at a time", async () => {
    let finish: () => void = () => {};
    const runGit = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const { git, panel, root } = await start({ ahead: 2, behind: 1 }, { runGit });
    const button = (id: string) => byId<HTMLButtonElement>(root, id);
    expect([button("git-pull").textContent, button("git-push").textContent]).toEqual(["Pull ↓1", "Push ↑2"]);

    click(button("git-push"));
    expect(byId(root, "git-message").textContent).toContain("Pushing…");
    expect(button("git-fetch").disabled).toBe(true);
    finish();
    await flush();

    git.state = state({ published: false });
    await panel.refresh();
    expect(button("git-push").textContent).toBe("Publish branch");
    expect(button("git-pull").disabled).toBe(true);
    git.state = state({ has_remote: false, published: false });
    await panel.refresh();
    expect([button("git-fetch").disabled, button("git-push").disabled]).toEqual([true, true]);
  });
});

describe("Pull requests", () => {
  it("are listed, checked out and opened in the browser", async () => {
    const { api, root } = await start();
    expect(api.listPulls).not.toHaveBeenCalled();
    click(byId(root, "git-pulls"));
    await flush();
    expect(all(root, "pull").map((item) => item.querySelector(".agent-project")!.textContent)).toEqual([
      "#5 by alex · theirs",
      "#6 by alex · theirs",
    ]);

    click(all(root, "pull")[1]);
    await flush();
    expect(api.runGit).toHaveBeenCalledWith(
      TARGET,
      { type: "checkout_pull", number: 6, branch: "theirs", fork: true },
      "automatic",
    );
    click(all(root, "pull-open")[0]);
    click(byId(root, "pull-new"));
    await flush();
    expect(vi.mocked(api.openPull).mock.calls.map((call) => call[1])).toEqual([
      { url: "https://git.example.test/5" },
      { branch: "fix/a" },
    ]);
  });

  it("are read again with the chosen account, which is remembered", async () => {
    const listPulls = vi.fn().mockRejectedValueOnce("glab: 401").mockResolvedValue([]);
    const { root } = await start({}, { listPulls });
    click(byId(root, "git-pulls"));
    await flush();
    expect(byId(root, "pulls-note").textContent).toBe("glab: 401");

    const select = byId<HTMLSelectElement>(root, "git-account");
    select.value = "github_desktop";
    select.dispatchEvent(new Event("change"));
    await flush();
    expect(listPulls).toHaveBeenLastCalledWith(TARGET, "github_desktop");
    expect(byId(root, "pulls-note").textContent).toBe("No open pull requests.");

    const again = await start();
    expect(byId<HTMLSelectElement>(again.root, "git-account").value).toBe("github_desktop");
  });

  it("are read when the panel opens later or the answer about the branches comes late", async () => {
    const { api, panel, root } = await start();
    click(byId(root, "git-pulls"));
    await flush();
    panel.setOpen(false);
    panel.show({ spaceId: 2, project: null });
    await flush();
    expect(api.listPulls).toHaveBeenCalledTimes(1);
    panel.setOpen(true);
    await flush();
    expect(api.listPulls).toHaveBeenCalledTimes(2);
    expect(all(root, "pull")).toHaveLength(2);

    panel.show(TARGET);
    click(byId(root, "git-branches"));
    click(byId(root, "git-pulls"));
    await flush();
    await panel.refresh();
    expect(api.listPulls).toHaveBeenCalledTimes(3);
    expect(all(root, "pull")).toHaveLength(2);
  });

  it("do not ask again and again after a failure", async () => {
    const listPulls = vi.fn(() => Promise.reject("glab: 401"));
    const { panel, root } = await start({}, { listPulls });
    click(byId(root, "git-pulls"));
    await flush();
    await panel.refresh();
    await panel.refresh();
    expect(listPulls).toHaveBeenCalledTimes(1);
  });
});

describe("Reading branches", () => {
  it("clears its error with the next answer, but keeps the one of an action", async () => {
    const listBranches = vi.fn(async () => state());
    const runGit = vi.fn(() => Promise.reject("push was refused"));
    const { panel, root } = await start({}, { listBranches, runGit });
    listBranches.mockRejectedValueOnce("index is locked");
    await panel.refresh();
    expect(byId(root, "git-message").textContent).toContain("index is locked");
    await panel.refresh();
    expect(byId(root, "git-message").hidden).toBe(true);

    click(byId(root, "git-fetch"));
    await flush();
    await panel.refresh();
    expect(byId(root, "git-message").textContent).toContain("push was refused");
  });
});
