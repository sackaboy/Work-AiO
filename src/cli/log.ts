import { errorMessage } from "../api";
import { findByFocusKey, focusKey, h } from "../dom";
import { formatDateTime, formatDay, formatRelative, formatTime } from "../format";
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

/**
 * Commits of the current branch, and next to them what the open one changed. `onOpen` shows a
 * file of a commit in a tab.
 */
export function createLogView(api: CliApi, onOpen: (file: CommitFile, commit: Commit) => void): LogView {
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

  /** The last click on a file. */
  let pressed: CommitFile | null = null;

  const list = h("div", { class: "side-list log-list", testid: "log-list" });
  const head = h("div", { class: "log-head" });
  const files = h("div", { class: "side-list log-files" });
  const diffView = h("div", { class: "diff", testid: "log-diff" });
  const detailsView = h("section", { class: "log-details", "aria-label": "Commit", testid: "log-details" }, head, files);
  const element = h(
    "div",
    { class: "commit-view log-view", testid: "log-view", hidden: true },
    h("div", { class: "log-split" }, list, detailsView),
  );

  const note = (text: string): HTMLElement => h("p", { class: "changes-note", testid: "log-note", text });

  function fileRow(file: CommitFile, commit: Commit): HTMLElement {
    const slash = file.path.lastIndexOf("/") + 1;
    const { letter, label } = STATUS[file.status];
    const active = file.path === selected;
    const row = h(
      "div",
      { class: "space-row" },
      h(
        "button",
        {
          type: "button",
          class: `change${active ? " active" : ""}`,
          testid: "log-file",
          data: { id: file.path },
          "aria-expanded": String(active),
          title: `${file.old_path ? `${file.old_path} → ` : ""}${file.path}\nDouble-click to see the whole file in a tab`,
          on: {
            // Counted here rather than with "dblclick": the first click draws the files again, and
            // can put another one under the pointer.
            click: (event) => {
              if (event.detail < 2) {
                pressed = file;
                void selectFile(file.path);
              } else if (event.detail === 2) openInTab(pressed ?? file, commit);
            },
          },
        },
        h("span", { class: `change-status ${file.status}`, "aria-label": label, text: letter }),
        h("span", { class: "change-name", text: file.path.slice(slash) }),
        h("span", { class: "change-folder", text: file.path.slice(0, slash) }),
      ),
      h(
        "div",
        { class: "space-actions" },
        h("button", {
          type: "button",
          class: "icon-button",
          testid: "log-file-open",
          data: { id: file.path },
          "aria-label": `Show ${file.path} in a tab`,
          title: "Show the whole file in a tab",
          text: "⤢",
          on: { click: () => openInTab(file, commit) },
        }),
      ),
    );
    return h("div", { class: `log-file${active ? " active" : ""}` }, row, active ? diffView : null);
  }

  /** The tab shows more than there is room for here. */
  function openInTab(file: CommitFile, commit: Commit): void {
    closeFile();
    renderDetails();
    onOpen(file, commit);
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

  const peopleOf = (commit: Commit): Person[] => [{ name: commit.author, avatar: commit.avatar }, ...commit.co_authors];

  function commitRow(commit: Commit, day: string): HTMLElement {
    const active = commit.id === opened;
    const others = commit.co_authors.map((person) => person.name).join(", ");
    return h(
      "button",
      {
        type: "button",
        class: `change git-row pull log-commit${active ? " active" : ""}`,
        testid: "log-commit",
        data: { id: commit.id },
        "aria-expanded": String(active),
        title: `${commit.subject}\n${formatDateTime(commit.date)}${others ? `\nCo-authored by ${others}` : ""}`,
        on: { click: () => void openCommit(commit.id) },
      },
      h("span", { class: "avatars" }, ...peopleOf(commit).slice(0, MAX_AVATARS).map(avatar)),
      h(
        "span",
        { class: "agent-text" },
        h("span", { class: "agent-title", text: commit.subject }),
        h("span", { class: "agent-project", text: `${commit.author} · ${commit.short} · ${day === "Today" ? formatRelative(commit.date) : formatTime(commit.date)}` }),
        markRow(commit),
      ),
    );
  }

  /** The commits, with a heading wherever another day begins. */
  function commitRows(): HTMLElement[] {
    let day = "";
    return (log?.commits ?? []).flatMap((commit) => {
      const next = formatDay(commit.date);
      const heading = next !== day;
      day = next;
      return heading ? [h("h2", { testid: "log-day", text: next }), commitRow(commit, next)] : [commitRow(commit, next)];
    });
  }

  function render(): void {
    const focused = focusKey(document.activeElement);
    const text = error ?? (!log ? "Reading commits…" : log.commits.length ? null : "No commits yet.");
    list.replaceChildren(
      text ? note(text) : "",
      ...commitRows(),
      log?.more
        ? h("button", { type: "button", class: "button small log-more", testid: "log-more", text: "Load more", on: { click: loadMore } })
        : "",
    );
    renderDetails();
    if (document.activeElement === document.body) findByFocusKey(element, focused)?.focus({ preventScroll: true });
  }

  /** What the open commit is about, its files, and the difference below the chosen one. */
  function renderDetails(): void {
    const focused = focusKey(document.activeElement);
    const commit = log?.commits.find((item) => item.id === opened);
    detailsView.hidden = !commit;
    diffView.hidden = selected === null;
    if (!commit) {
      head.replaceChildren();
      files.replaceChildren(diffView);
      return;
    }
    // Known from the list, so there is something to read at once.
    const message = details?.message ?? commit.subject;
    const end = message.indexOf("\n");
    const subject = end < 0 ? message : message.slice(0, end);
    head.replaceChildren(
      h(
        "div",
        { class: "log-title" },
        h("p", { class: "log-message", testid: "log-message" }, h("strong", { text: subject }), message.slice(subject.length)),
        h("button", {
          type: "button",
          class: "icon-button",
          testid: "log-close",
          "aria-label": "Close the commit",
          title: "Close",
          text: "×",
          on: {
            click: () => {
              closeCommit();
              render();
            },
          },
        }),
      ),
      h("p", { class: "log-facts", testid: "log-facts", title: commit.id, text: `${commit.short} · ${formatDateTime(commit.date)}` }),
      h("div", { class: "log-people" }, ...peopleOf(commit).map(personRow)),
      h("h2", { testid: "log-files-title", text: details ? `Files ${details.total}` : "Files" }),
    );
    const hidden = details ? details.total - details.files.length : 0;
    files.replaceChildren(
      ...(detailsError ? [note(detailsError)] : !details ? [h("p", { class: "changes-note", text: "Reading the commit…" })] : []),
      ...(details?.files ?? []).map((file) => fileRow(file, commit)),
      hidden > 0 ? h("p", { class: "changes-note", text: `and ${hidden} more files` }) : "",
      selected === null ? diffView : "",
    );
    if (document.activeElement === document.body) findByFocusKey(element, focused)?.focus({ preventScroll: true });
  }

  function renderDiff(): void {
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
    files.scrollTop = 0;
    render();
    // The list gets shorter to make room for the commit.
    findByFocusKey(list, `log-commit:${id}`)?.scrollIntoView?.({ block: "nearest" });
    const mine = detailsTurn;
    try {
      const next = await api.readCommit(target, id);
      if (mine !== detailsTurn) return;
      details = next;
    } catch (thrown) {
      if (mine !== detailsTurn) return;
      detailsError = errorMessage(thrown);
    }
    renderDetails();
  }

  const rowOf = (path: string): HTMLElement | null => findByFocusKey(files, `log-file:${path}`);

  async function selectFile(path: string): Promise<void> {
    const again = path === selected;
    const top = rowOf(path)?.getBoundingClientRect().top ?? 0;
    closeFile();
    if (!again) selected = path;
    renderDetails();
    // The file stays under the pointer, also when a long difference above it goes away.
    // Its row can stick to the top; what is around it tells where it really is.
    files.scrollTop += (rowOf(path)?.closest(".log-file")?.getBoundingClientRect().top ?? top) - top;
    if (again || !target || !opened) return;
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
