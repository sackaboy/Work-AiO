// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CliApi, FileVersions, Target } from "../cli/api";
import { createDiffPane } from "../cli/diffTab";
import { byId } from "./helpers";

const TARGET: Target = { spaceId: 1, project: null };
const lines = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, index) => `line ${from + index}`);
const text = (...parts: Array<string | string[]>): string => `${parts.flat().join("\n")}\n`;

beforeEach(() => {
  document.body.innerHTML = "";
});

async function open(before: string | null, after: string | null, old_path: string | null = null) {
  const disk: FileVersions = { before, after };
  const readVersions = vi.fn(async () => ({ ...disk }));
  const onOpen = vi.fn();
  const pane = createDiffPane({ readVersions } as unknown as CliApi, TARGET, { path: "src/A.txt", old_path }, onOpen);
  document.body.append(pane.element);
  await pane.start();
  const textOf = (selector: string) => Array.from(pane.element.querySelectorAll(selector), (item) => item.textContent);
  return {
    disk,
    readVersions,
    onOpen,
    pane,
    root: pane.element,
    added: () => textOf(".cm-line.cm-changedLine, .cm-line.cm-insertedLine"),
    removed: () => textOf(".cm-deletedChunk .cm-deletedLine"),
  };
}

describe("Changes in a tab", () => {
  it("shows the file with added and removed lines, and folds the rest away", async () => {
    const { root, added, removed } = await open(text(lines(1, 40), "old", lines(42, 80)), text(lines(1, 40), "new", "more", lines(42, 80)));
    expect(added()).toEqual(["new", "more"]);
    expect(removed()).toEqual(["old"]);
    expect(root.textContent).toContain("line 40");
    expect(root.textContent).not.toContain("line 20");
    expect(root.querySelectorAll(".cm-collapsedLines")).toHaveLength(2);
  });

  it("shows a new file as added and a deleted one as removed", async () => {
    const created = await open(null, "a\nb");
    expect(created.added()).toEqual(["a", "b"]);
    expect(created.removed().join("")).toBe("");

    const deleted = await open("a\nb", null);
    expect(deleted.removed()).toEqual(["a", "b"]);
    expect(byId(deleted.root, "diff-open").hidden).toBe(true);
  });

  it("follows the file, also where lines were folded away", async () => {
    const before = text(lines(1, 80));
    const { disk, pane, root, added } = await open(before, text("first", lines(1, 80)));
    expect(added()).toEqual(["first"]);

    disk.after = text("first", lines(1, 39), "changed", lines(41, 80));
    await pane.refresh();
    expect(added()).toEqual(["first", "changed"]);

    const content = root.querySelector(".cm-content")!.firstChild;
    await pane.refresh();
    expect(root.querySelector(".cm-content")!.firstChild).toBe(content);

    // Committed.
    disk.before = disk.after;
    await pane.refresh();
    expect(added()).toEqual([]);
    expect(byId(root, "diff-status").textContent).toBe("No changes since the last commit");
  });

  it("opens the file, names where it was, and cannot be edited", async () => {
    const { root, readVersions, onOpen, pane } = await open("a", "b", "src/Old.txt");
    expect(readVersions).toHaveBeenCalledWith(TARGET, "src/A.txt", "src/Old.txt");
    expect(root.querySelector(".editor-path")!.textContent).toBe("src/Old.txt → src/A.txt");
    byId(root, "diff-open").click();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(await pane.isBusy()).toBe(false);
    expect(root.querySelector(".cm-content")!.getAttribute("aria-readonly")).toBe("true");
  });

  it("says why it cannot be shown, until it can", async () => {
    const { pane, readVersions, root } = await open("a", "b");
    readVersions.mockRejectedValueOnce("this is not a text file");
    await pane.refresh();
    expect(byId(root, "diff-status").textContent).toBe("this is not a text file");
    await pane.refresh();
    expect(byId(root, "diff-status").textContent).toBe("");
  });

  it("shows a file of a commit, which is read only once", async () => {
    const readCommitVersions = vi.fn(async () => ({ before: "old", after: "new" }));
    const file = { path: "src/A.txt", old_path: null };
    const pane = createDiffPane({ readCommitVersions } as unknown as CliApi, TARGET, file, vi.fn(), "abc");
    document.body.append(pane.element);
    await pane.start();
    await pane.refresh();
    expect(readCommitVersions).toHaveBeenCalledOnce();
    expect(readCommitVersions).toHaveBeenCalledWith(TARGET, "abc", "src/A.txt");
    expect(pane.element.querySelector(".cm-insertedLine, .cm-changedLine")!.textContent).toBe("new");
    expect(byId(pane.element, "diff-status").textContent).toBe("");
  });
});
