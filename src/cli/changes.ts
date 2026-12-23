import { errorMessage } from "../api";
import { findByFocusKey, focusKey, h } from "../dom";
import type { ChangedFile, Changes, CliApi, FileDiff, FileStatus, Target } from "./api";
import type { SidePanel } from "./panel";

const REFRESH_MS = 3000;

export const STATUS: Record<FileStatus, { letter: string; label: string }> = {
  modified: { letter: "M", label: "Modified" },
  added: { letter: "A", label: "Added" },
  deleted: { letter: "D", label: "Deleted" },
  renamed: { letter: "R", label: "Renamed" },
  untracked: { letter: "U", label: "Untracked" },
  conflicted: { letter: "!", label: "Conflict" },
};

/** The same path can be listed twice: deleted in the index and untracked on disk. */
export const fileKey = (file: ChangedFile): string => `${file.status}:${file.path}`;

function stageLabel(file: ChangedFile): string {
  if (!file.staged) return "";
  return file.unstaged ? "partly staged" : "staged";
}

/** Uncommitted changes of the current project. It only reads; it never changes the repository. */
export function createChangesPanel(
  api: CliApi,
  onBranch: (branch: string | null) => void,
  onOpen: (file: ChangedFile) => void = () => {},
): SidePanel {
  let target: Target | null = null;
  let open = false;
  let changes: Changes | null = null;
  let error: string | null = null;
  let selected: string | null = null;
  let diff: FileDiff | null = null;
  /** Raised to drop the answer to a question that is no longer asked. */
  let turn = 0;
  let loading = false;

  const heading = h("div", { class: "changes-heading" });
  const list = h("ul", { class: "changes-list" });
  const diffView = h("div", { class: "diff", testid: "diff" });
  const element = h("section", { class: "side-view", "aria-label": "Changes", testid: "changes" }, heading, list, diffView);

  function fileRow(file: ChangedFile): HTMLElement {
    const slash = file.path.replace(/\/$/, "").lastIndexOf("/") + 1;
    const { letter, label } = STATUS[file.status];
    const active = fileKey(file) === selected;
    return h(
      "li",
      {},
      h(
        "button",
        {
          type: "button",
          class: `change${active ? " active" : ""}`,
          testid: "change",
          data: { id: fileKey(file) },
          "aria-expanded": String(active),
          title: `${file.old_path ? `${file.old_path} → ` : ""}${file.path}\nDouble-click to open the file`,
          on: {
            // Counted here rather than with "dblclick": the first click draws the list again.
            click: (event) => {
              if (event.detail < 2) select(file);
              else if (event.detail === 2) onOpen(file);
            },
          },
        },
        h("span", { class: `change-status ${file.status}`, "aria-label": label, text: letter }),
        h("span", { class: "change-name", text: file.path.slice(slash) }),
        h("span", { class: "change-folder", text: file.path.slice(0, slash) }),
        h("span", { class: "change-stage", text: stageLabel(file) }),
      ),
    );
  }

  function note(): string | null {
    if (error) return error;
    if (!target) return "Choose a project to see its changes.";
    if (!changes) return "Reading changes…";
    if (!changes.repository) return "This folder is not a git repository.";
    return changes.files.length ? null : "No uncommitted changes.";
  }

  function renderList(): void {
    const focused = focusKey(document.activeElement);
    const files = changes?.files ?? [];
    const hidden = (changes?.total ?? 0) - files.length;
    heading.replaceChildren(
      h("span", { text: "Changes" }),
      h("span", { class: "changes-count", testid: "changes-count", text: changes?.total ? String(changes.total) : "" }),
    );
    const text = note();
    list.replaceChildren(
      text ? h("li", { class: "changes-note", testid: "changes-note", text }) : "",
      ...(error ? [] : files.map(fileRow)),
      hidden > 0 && !error ? h("li", { class: "changes-note", text: `and ${hidden} more files` }) : "",
    );
    findByFocusKey(list, focused)?.focus();
  }

  function renderDiff(): void {
    diffView.hidden = selected === null;
    if (!diff) {
      diffView.replaceChildren();
      return;
    }
    const lines = diff.lines.map((line) =>
      h(
        "div",
        { class: `diff-line ${line.kind}` },
        h("span", { class: "diff-number", text: String(line.number ?? "") }),
        h("span", { class: "diff-sign", text: line.kind === "added" ? "+" : line.kind === "removed" ? "-" : "" }),
        h("span", { class: "diff-text", text: line.kind === "hunk" ? `⋯ ${line.text}` : line.text }),
      ),
    );
    const text = diff.binary
      ? "Binary file."
      : diff.truncated
        ? "The rest is too long to show."
        : lines.length
          ? null
          : "No difference in the text from the last commit.";
    diffView.replaceChildren(...lines, text ? h("p", { class: "changes-note", testid: "diff-note", text }) : "");
  }

  function select(file: ChangedFile): void {
    selected = fileKey(file) === selected ? null : fileKey(file);
    diff = null;
    diffView.scrollTop = 0;
    renderList();
    renderDiff();
    void load();
  }

  async function load(): Promise<void> {
    const current = target;
    if (!open || !current) return;
    const mine = (turn += 1);
    loading = true;
    try {
      const next = await api.listChanges(current);
      if (mine !== turn) return;
      const file = next.files.find((item) => fileKey(item) === selected);
      const nextDiff = file ? await api.readDiff(current, file.path, file.status) : null;
      if (mine !== turn) return;
      // Only what is different is drawn again: that keeps the scroll position and any click under way.
      const stale = error !== null || JSON.stringify(next) !== JSON.stringify(changes) || (selected !== null && !file);
      const staleDiff = JSON.stringify(nextDiff) !== JSON.stringify(diff);
      changes = next;
      error = null;
      diff = nextDiff;
      if (!file) selected = null;
      if (stale) renderList();
      if (stale || staleDiff) renderDiff();
      onBranch(next.branch);
    } catch (thrown) {
      if (mine !== turn) return;
      error = errorMessage(thrown);
      renderList();
    } finally {
      if (mine === turn) loading = false;
    }
  }

  // Skips a turn while git is still busy, so slow repositories do not pile up work.
  async function refresh(): Promise<void> {
    if (!loading) await load();
  }

  window.setInterval(() => {
    if (!document.hidden) void refresh();
  }, REFRESH_MS);

  renderList();
  renderDiff();

  return {
    element,
    show(next) {
      if (JSON.stringify(next) === JSON.stringify(target)) return;
      target = next;
      turn += 1;
      loading = false;
      changes = null;
      error = null;
      selected = null;
      diff = null;
      renderList();
      renderDiff();
      void load();
    },
    setOpen(next) {
      open = next;
      element.hidden = !next;
      void refresh();
    },
    refresh,
  };
}
