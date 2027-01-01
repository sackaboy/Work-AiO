// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Branches, CliApi, Commit, CommitDetails, CommitLog, FileDiff } from "../cli/api";
import { createGitPanel } from "../cli/git";
import { h } from "../dom";
import { all, byId, click, flush, maybe } from "./helpers";

const REPOSITORY: Branches = {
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
};
const commit = (id: string): Commit => ({
  id,
  short: id.slice(0, 7),
  author: "alex",
  date: "2026-12-20T03:00:00+00:00",
  subject: `Subject of ${id}`,
  avatar: null,
  co_authors: [],
  tags: [],
  unpushed: false,
});
const DETAILS: CommitDetails = {
  message: "Subject\n\nWhy it was done",
  files: [
    { path: "src/a.ts", old_path: null, status: "modified" },
    { path: "b.ts", old_path: "old.ts", status: "renamed" },
  ],
  total: 2,
};
const DIFF: FileDiff = { binary: false, truncated: false, lines: [{ kind: "added", number: 3, text: "let a;" }] };

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});
afterEach(() => vi.useRealTimers());

async function start(initial: CommitLog = { commits: [commit("aaaaaaaa1"), commit("bbbbbbbb2")], more: false }) {
  const git = { log: initial };
  const api = {
    listBranches: vi.fn(async () => structuredClone(REPOSITORY)),
    listCommits: vi.fn(async (): Promise<CommitLog> => structuredClone(git.log)),
    readCommit: vi.fn(async () => structuredClone(DETAILS)),
    readCommitDiff: vi.fn(async () => structuredClone(DIFF)),
  };
  const onOpen = vi.fn();
  const panel = createGitPanel(api as unknown as CliApi, h("div"), vi.fn(), vi.fn(), onOpen);
  const root = h("div", {}, panel.element);
  document.body.append(root);
  panel.setOpen(true);
  panel.show({ spaceId: 1, project: null });
  await flush();
  click(byId(root, "git-history"));
  await flush();
  return { git, api, onOpen, panel, root };
}

const subjects = (root: HTMLElement) => all(root, "log-commit").map((row) => row.querySelector(".agent-title")!.textContent);
const note = (root: HTMLElement) => byId(root, "log-note").textContent;
async function press(element: HTMLElement): Promise<void> {
  click(element);
  await flush();
}
/** The panel looks again on its own. */
async function wait(): Promise<void> {
  vi.advanceTimersByTime(3000);
  await flush();
}

describe("Git history", () => {
  it("lists commits only while History is open", async () => {
    const { root, api } = await start();
    expect(subjects(root)).toEqual(["Subject of aaaaaaaa1", "Subject of bbbbbbbb2"]);
    expect(all(root, "log-commit")[0].textContent).toContain("alex · aaaaaaa");
    expect(byId(root, "git-history").getAttribute("aria-selected")).toBe("true");
    expect(byId(root, "git-list").hidden).toBe(true);
    expect(maybe(root, "log-more")).toBeNull();
    await press(byId(root, "git-branches"));
    expect(byId(root, "log-view").hidden).toBe(true);
    api.listCommits.mockClear();
    await wait();
    expect(api.listCommits).not.toHaveBeenCalled();
  });

  it("shows the message and files of a commit, and the difference of a file", async () => {
    const { root, api } = await start();
    await press(all(root, "log-commit")[0]);
    expect(api.readCommit).toHaveBeenCalledWith({ spaceId: 1, project: null }, "aaaaaaaa1");
    expect(byId(root, "log-message").textContent).toBe("Subject\n\nWhy it was done");
    expect(all(root, "log-file").map((row) => row.textContent)).toEqual(["Ma.tssrc/", "Rb.ts"]);
    expect(byId(root, "log-diff").hidden).toBe(true);

    await press(all(root, "log-file")[0]);
    expect(api.readCommitDiff).toHaveBeenCalledWith({ spaceId: 1, project: null }, "aaaaaaaa1", "src/a.ts");
    expect(byId(root, "log-diff").textContent).toContain("let a;");
    await press(all(root, "log-file")[0]);
    expect(byId(root, "log-diff").hidden).toBe(true);

    await press(all(root, "log-file")[0]);
    await press(all(root, "log-commit")[0]);
    expect(maybe(root, "log-message")).toBeNull();
    expect(byId(root, "log-diff").hidden).toBe(true);
  });

  it("shows the open commit apart from the list, and closes it", async () => {
    const { root } = await start();
    expect(byId(root, "log-details").hidden).toBe(true);
    await press(all(root, "log-commit")[1]);
    const details = byId(root, "log-details");
    expect(details.hidden).toBe(false);
    expect(byId(root, "log-list").contains(details)).toBe(false);
    expect(subjects(root)).toHaveLength(2);
    expect(all(root, "log-commit")[1].getAttribute("aria-expanded")).toBe("true");
    expect(details.querySelector("strong")!.textContent).toBe("Subject");
    expect(byId(root, "log-facts").textContent).toContain("bbbbbbb · ");
    expect(byId(root, "log-files-title").textContent).toBe("Files 2");

    await press(byId(root, "log-close"));
    expect(details.hidden).toBe(true);
    expect(all(root, "log-commit")[1].getAttribute("aria-expanded")).toBe("false");
  });

  it("shows the subject while the rest is read", async () => {
    const { root, api } = await start();
    api.readCommit.mockReturnValueOnce(new Promise(() => {}));
    await press(all(root, "log-commit")[0]);
    expect(byId(root, "log-message").textContent).toBe("Subject of aaaaaaaa1");
    expect(byId(root, "log-details").textContent).toContain("Reading the commit…");
  });

  it("puts the difference right below its file", async () => {
    const { root } = await start();
    await press(all(root, "log-commit")[0]);
    const above = () => byId(root, "log-diff").previousElementSibling!.textContent;
    await press(all(root, "log-file")[0]);
    expect(above()).toContain("a.ts");
    await press(all(root, "log-file")[1]);
    expect(above()).toContain("b.ts");
    expect(all(root, "log-file").map((row) => row.getAttribute("aria-expanded"))).toEqual(["false", "true"]);
  });

  it("opens a file in a tab with a double click or its button", async () => {
    const { root, onOpen } = await start();
    await press(all(root, "log-commit")[0]);
    const clickAs = (index: number, detail: number) =>
      all(root, "log-file")[index].dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
    clickAs(0, 1);
    // The files moved, so that the second click meets another one.
    clickAs(1, 2);
    await flush();
    expect(onOpen).toHaveBeenLastCalledWith(DETAILS.files[0], commit("aaaaaaaa1"));
    expect(byId(root, "log-diff").hidden).toBe(true);

    await press(all(root, "log-file-open")[1]);
    expect(onOpen).toHaveBeenLastCalledWith(DETAILS.files[1], commit("aaaaaaaa1"));
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it("starts every day with a heading", async () => {
    const at = (id: string, daysAgo: number): Commit => {
      const date = new Date();
      date.setHours(12, 0, 0, 0);
      date.setDate(date.getDate() - daysAgo);
      return { ...commit(id), date: date.toISOString() };
    };
    const { root } = await start({ commits: [at("a1", 0), at("b2", 0), at("c3", 1), at("d4", 40)], more: false });
    const days = all(root, "log-day").map((day) => day.textContent);
    expect(days.slice(0, 2)).toEqual(["Today", "Yesterday"]);
    expect(days).toHaveLength(3);
    expect(days[2]).toMatch(/\d{4}/);
    // The heading already says which day it was.
    expect(all(root, "log-commit")[3].textContent).toMatch(/12:00/);
    expect(all(root, "log-commit")[3].textContent).not.toContain(days[2]!.slice(-4));
    expect(all(root, "log-day")[1].nextElementSibling).toBe(all(root, "log-commit")[2]);
  });

  it("marks tags and commits that are not pushed", async () => {
    const { root, git } = await start({
      commits: [{ ...commit("aaaaaaaa1"), unpushed: true }, { ...commit("bbbbbbbb2"), tags: ["v1", "v1.0"] }, commit("cccccccc3")],
      more: false,
    });
    const marks = () => all(root, "log-commit").map((row) => all(row, "log-mark").map((mark) => mark.textContent));
    expect(marks()).toEqual([["↑ Not pushed"], ["v1", "v1.0"], []]);
    git.log.commits[0].unpushed = false;
    await wait();
    expect(marks()).toEqual([[], ["v1", "v1.0"], []]);
  });

  it("shows who wrote a commit, with letters where there is no picture", async () => {
    const written = {
      ...commit("aaaaaaaa1"),
      author: "Lê Văn Đạt",
      avatar: "https://example.test/author",
      co_authors: [
        { name: "Claude Opus 5.6", avatar: "https://example.test/unknown" },
        { name: "42", avatar: null },
      ],
    };
    const { root } = await start({ commits: [written], more: false });
    const row = () => all(root, "log-commit")[0];
    const image = (index: number) => all(row(), "avatar")[index].querySelector("img");
    expect(all(row(), "avatar").map((item) => item.textContent)).toEqual(["LĐ", "CO", "?"]);
    expect(row().title).toContain("Co-authored by Claude Opus 5.6, 42");
    expect(image(0)!.hidden).toBe(true);
    image(0)!.dispatchEvent(new Event("load"));
    expect(image(0)!.hidden).toBe(false);
    // What GitHub sends for an address it does not know is larger than asked for.
    Object.defineProperty(image(1), "naturalWidth", { value: 420 });
    image(1)!.dispatchEvent(new Event("load"));
    expect(image(1)).toBeNull();
    expect(image(2)).toBeNull();

    await press(row());
    expect(image(0)!.hidden).toBe(false);
    expect(image(1)).toBeNull();
    expect(all(root, "log-person").map((item) => item.textContent)).toEqual([
      "LĐLê Văn ĐạtAuthor",
      "COClaude Opus 5.6Co-author",
      "?42Co-author",
    ]);
    image(0)!.dispatchEvent(new Event("error"));
    expect(image(0)).toBeNull();
  });

  it("reads more commits on demand", async () => {
    const { root, git, api } = await start({ commits: [commit("aaaaaaaa1")], more: true });
    expect(api.listCommits).toHaveBeenLastCalledWith({ spaceId: 1, project: null }, 100);
    git.log = { commits: [commit("aaaaaaaa1"), commit("bbbbbbbb2")], more: false };
    await press(byId(root, "log-more"));
    expect(api.listCommits).toHaveBeenLastCalledWith({ spaceId: 1, project: null }, 200);
    expect(subjects(root)).toHaveLength(2);
    expect(maybe(root, "log-more")).toBeNull();
  });

  it("follows new commits, keeps what is open, and draws nothing again without need", async () => {
    const { root, git } = await start();
    await press(all(root, "log-commit")[1]);
    const row = all(root, "log-commit")[1];
    await wait();
    expect(all(root, "log-commit")[1]).toBe(row);

    git.log = { commits: [commit("cccccccc3"), ...git.log.commits], more: false };
    await wait();
    expect(subjects(root)).toHaveLength(3);
    expect(byId(root, "log-message").textContent).toContain("Why it was done");

    // The open commit may not exist on another branch.
    git.log = { commits: [commit("cccccccc3")], more: false };
    await wait();
    expect(maybe(root, "log-message")).toBeNull();
  });

  it("drops answers for a commit or project that is no longer shown", async () => {
    const { root, api, panel } = await start();
    let answer!: (details: CommitDetails) => void;
    api.readCommit.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await press(all(root, "log-commit")[0]);
    await press(all(root, "log-commit")[1]);
    answer({ message: "late", files: [], total: 0 });
    await flush();
    expect(byId(root, "log-message").textContent).toContain("Why it was done");

    let list!: (log: CommitLog) => void;
    api.listCommits.mockReturnValueOnce(new Promise((resolve) => (list = resolve)));
    await wait();
    api.listCommits.mockResolvedValue({ commits: [commit("dddddddd4")], more: false });
    panel.show({ spaceId: 2, project: null });
    await flush();
    list({ commits: [commit("eeeeeeee5")], more: false });
    await flush();
    expect(subjects(root)).toEqual(["Subject of dddddddd4"]);
    expect(maybe(root, "log-message")).toBeNull();
  });

  it("says when there are no commits, and what went wrong", async () => {
    const { root, api } = await start({ commits: [], more: false });
    expect(note(root)).toBe("No commits yet.");
    api.listCommits.mockRejectedValueOnce("git failed");
    await wait();
    expect(note(root)).toBe("git failed");
    api.listCommits.mockResolvedValue({ commits: [commit("aaaaaaaa1")], more: false });
    await wait();
    expect(maybe(root, "log-note")).toBeNull();

    api.readCommit.mockRejectedValueOnce("bad object");
    await press(all(root, "log-commit")[0]);
    expect(note(root)).toBe("bad object");
    await press(all(root, "log-commit")[0]);
    await press(all(root, "log-commit")[0]);
    api.readCommitDiff.mockRejectedValueOnce("no difference");
    await press(all(root, "log-file")[0]);
    expect(byId(root, "log-diff").textContent).toBe("no difference");
  });
});
