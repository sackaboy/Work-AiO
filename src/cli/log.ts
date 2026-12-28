import { errorMessage } from "../api";
import { findByFocusKey, focusKey, h } from "../dom";
import { formatDateTime, formatRelative } from "../format";
import type { CliApi, Commit, CommitDetails, CommitFile, CommitLog, FileDiff, Person, Target } from "./api";
import { avatar } from "./avatar";
import { STATUS } from "./changes";
import { diffRows } from "./diff";

/** How many commits are read at first, and with every "Load more". */
const STEP = 100;
/** Pictures in front of a commit; all names are there once it is open. */
const MAX_AVATARS = 3;

export interface LogView {
  element: HTMLElement;
  show(target: Target | null): void;
  load(): Promise<void>;
}

/** Commits of the current branch, and what each of them changed. */
export function createLogView(api: CliApi): LogView {
  let target: Target | null = null;
  let log: CommitLog | null = null;
  let error: string | null = null;
  let limit = STEP;
  /** Id of the commit that is open. */
  let opened: string | null = null;
  let details: CommitDetails | null = null;
  let detailsError: string | null = null;
  /** Path of the file whose difference is shown. */
  let selected: string | null = null;
  let diff: FileDiff | null = null;
  let diffError: string | null = null;
  /** Raised to drop the answer to a question that is no longer asked. */
  let turn = 0;
  let detailsTurn = 0;
  let diffTurn = 0;
  let loading = false;

  const list = h("div", { class: "side-list log-list" });
  const diffView = h("div", { class: "diff", testid: "log-diff" });
  const element = h("div", { class: "commit-view", testid: "log-view", hidden: true }, list, diffView);

  const note = (text: string): HTMLElement => h("p", { class: "changes-note", testid: "log-note", text });

  function fileRow(file: CommitFile): HTMLElement {
    const slash = file.path.lastIndexOf("/") + 1;
    const { letter, label } = STATUS[file.status];
    const active = file.path === selected;
    return h(
      "button",
      {
        type: "button",
        class: `change${active ? " active" : ""}`,
        testid: "log-file",
        data: { id: file.path },
        "aria-expanded": String(active),
        title: `${file.old_path ? `${file.old_path} → ` : ""}${file.path}`,
        on: { click: () => void selectFile(file.path) },
      },
      h("span", { class: `change-status ${file.status}`, "aria-label": label, text: letter }),
      h("span", { class: "change-name", text: file.path.slice(slash) }),
      h("span", { class: "change-folder", text: file.path.slice(0, slash) }),
    );
  }

  function detailRows(): HTMLElement[] {
    if (detailsError) return [note(detailsError)];
    if (!details) return [h("p", { class: "changes-note", text: "Reading the commit…" })];
    const hidden = details.total - details.files.length;
    return [
      h("p", { class: "log-message", testid: "log-message", text: details.message }),
      ...details.files.map(fileRow),
      ...(hidden > 0 ? [h("p", { class: "changes-note", text: `and ${hidden} more files` })] : []),
    ];
  }

  function personRow(person: Person, index: number): HTMLElement {
    return h(
      "div",
      { class: "log-person", testid: "log-person" },
      avatar(person),
      h("span", { class: "change-name", text: person.name }),
      h("span", { class: "log-role", text: index ? "Co-author" : "Author" }),
    );
  }

  function markRow(commit: Commit): HTMLElement | null {
    if (!commit.unpushed && !commit.tags.length) return null;
    const mark = (kind: string, text: string, title: string): HTMLElement =>
      h("span", { class: `git-chip ${kind}`, testid: "log-mark", title, text });
    return h(
      "span",
      { class: "log-marks" },
      commit.unpushed ? mark("unpushed", "↑ Not pushed", "Only on this computer") : null,
      ...commit.tags.map((tag) => mark("tag", tag, `Tag ${tag}`)),
    );
  }

  function commitRow(commit: Commit): HTMLElement[] {
    const active = commit.id === opened;
    const people: Person[] = [{ name: commit.author, avatar: commit.avatar }, ...commit.co_authors];
    const others = commit.co_authors.map((person) => person.name).join(", ");
    const row = h(
      "button",
      {
        type: "button",
        class: `change git-row pull${active ? " active" : ""}`,
        testid: "log-commit",
        data: { id: commit.id },
        "aria-expanded": String(active),
        title: `${commit.subject}\n${formatDateTime(commit.date)}${others ? `\nCo-authored by ${others}` : ""}`,
        on: { click: () => void openCommit(commit.id) },
      },
      h("span", { class: "avatars" }, ...people.slice(0, MAX_AVATARS).map(avatar)),
      h(
        "span",
        { class: "agent-text" },
        h("span", { class: "agent-title", text: commit.subject }),
        h("span", { class: "agent-project", text: `${commit.author} · ${commit.short} · ${formatRelative(commit.date)}` }),
        markRow(commit),
      ),
    );
    return active ? [row, h("div", { class: "log-details" }, ...people.map(personRow), ...detailRows())] : [row];
  }

  function render(): void {
    const focused = focusKey(document.activeElement);
    const text = error ?? (!log ? "Reading commits…" : log.commits.length ? null : "No commits yet.");
    list.replaceChildren(
      text ? note(text) : "",
      ...(log?.commits ?? []).flatMap(commitRow),
      log?.more
        ? h("button", { type: "button", class: "button small log-more", testid: "log-more", text: "Load more", on: { click: loadMore } })
        : "",
    );
    if (document.activeElement === document.body) findByFocusKey(list, focused)?.focus({ preventScroll: true });
  }

  function renderDiff(): void {
    diffView.hidden = selected === null;
    if (diffError) diffView.replaceChildren(h("p", { class: "changes-note", text: diffError }));
    else diffView.replaceChildren(...(diff ? diffRows(diff, "No difference in the text.") : []));
  }

  function closeFile(): void {
    diffTurn += 1;
    selected = null;
    diff = null;
    diffError = null;
    renderDiff();
  }

  function closeCommit(): void {
    detailsTurn += 1;
    opened = null;
    details = null;
    detailsError = null;
    closeFile();
  }

  async function openCommit(id: string): Promise<void> {
    const again = id === opened;
    closeCommit();
    if (again || !target) {
      render();
      return;
    }
    opened = id;
    render();
    const mine = detailsTurn;
    try {
      const next = await api.readCommit(target, id);
      if (mine !== detailsTurn) return;
      details = next;
    } catch (thrown) {
      if (mine !== detailsTurn) return;
      detailsError = errorMessage(thrown);
    }
    render();
  }

  async function selectFile(path: string): Promise<void> {
    const again = path === selected;
    closeFile();
    if (again || !target || !opened) {
      render();
      return;
    }
    selected = path;
    diffView.scrollTop = 0;
    render();
    renderDiff();
    const mine = diffTurn;
    try {
      const next = await api.readCommitDiff(target, opened, path);
      if (mine !== diffTurn) return;
      diff = next;
    } catch (thrown) {
      if (mine !== diffTurn) return;
      diffError = errorMessage(thrown);
    }
    renderDiff();
  }

  function loadMore(): void {
    limit += STEP;
    loading = false;
    void load();
  }

  async function load(): Promise<void> {
    // Skips a turn while git is still busy, so slow repositories do not pile up work.
    if (!target || loading) return;
    const mine = (turn += 1);
    loading = true;
    try {
      const next = await api.listCommits(target, limit);
      if (mine !== turn) return;
      // Drawing again for nothing could swallow a click that is under way.
      const same = error === null && JSON.stringify(next) === JSON.stringify(log);
      log = next;
      error = null;
      if (opened && !next.commits.some((commit) => commit.id === opened)) closeCommit();
      if (!same) render();
    } catch (thrown) {
      if (mine !== turn) return;
      error = errorMessage(thrown);
      render();
    } finally {
      if (mine === turn) loading = false;
    }
  }

  render();
  renderDiff();

  return {
    element,
    show(next) {
      target = next;
      turn += 1;
      loading = false;
      log = null;
      error = null;
      limit = STEP;
      closeCommit();
      render();
    },
    load,
  };
}
