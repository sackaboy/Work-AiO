import { errorMessage } from "../api";
import { openConfirmDialog } from "../bookmarkDialogs";
import { findByFocusKey, focusKey, h } from "../dom";
import type { Changes, ChangedFile, CliApi, FileDiff, GitAction, Target } from "./api";
import { fileKey, stageLabel, STATUS } from "./changes";
import { diffRows } from "./diff";
import { openMenu } from "./menu";

export interface CommitView {
  element: HTMLElement;
  show(target: Target | null): void;
  /** What the Git panel knows: where the commit goes and whether something runs. */
  setState(state: { branch: string | null; merging: boolean; busy: boolean }): void;
  load(): Promise<void>;
}

/** What was typed and unticked in one project, kept while another one is shown. */
interface Draft {
  summary: string;
  description: string;
  /** By path, as the status of a file can change meanwhile. */
  excluded: Set<string>;
  /** Files beyond the listed ones stay out. */
  withoutRest: boolean;
}

const DOUBLE_CLICK_MS = 500;

/** A path that ends with a slash is a repository of its own, which cannot be committed here. */
const committable = (file: ChangedFile): boolean => !file.path.endsWith("/");

/** `src/cli/` and `src/` for `src/cli/a.ts`. */
const foldersOf = (path: string): string[] =>
  Array.from(path.matchAll(/\//g), ({ index }) => path.slice(0, index + 1)).reverse();

/** Uncommitted changes: look at them, choose files, describe them, commit. `run` resolves to whether it worked. */
export function createCommitView(
  api: CliApi,
  host: HTMLElement,
  run: (action: GitAction, label: string) => Promise<boolean>,
  onBranch: (branch: string | null) => void,
  onOpen: (file: ChangedFile) => void,
): CommitView {
  let target: Target | null = null;
  let changes: Changes | null = null;
  let error: string | null = null;
  let state = { branch: null as string | null, merging: false, busy: false };
  let turn = 0;
  /** The file whose difference is shown. */
  let selected: string | null = null;
  let diff: FileDiff | null = null;
  const drafts = new Map<string, Draft>();

  const list = h("div", { class: "side-list", testid: "commit-files" });
  /** The last click on a file. */
  let pressed: { file: ChangedFile; event: MouseEvent } | null = null;
  const diffView = h("div", { class: "diff", testid: "diff", on: { click: onDiffClick } });
  const all = h("input", { type: "checkbox", testid: "commit-all", on: { change: () => chooseAll() } });
  const count = h("span", { testid: "commit-count" });
  const summary = h("input", {
    type: "text",
    class: "space-search",
    testid: "commit-summary",
    placeholder: "Summary (required)",
    "aria-label": "Summary",
    autocomplete: "off",
    on: { input: () => typed(), keydown: onKey },
  });
  const description = h("textarea", {
    class: "space-search commit-description",
    testid: "commit-description",
    placeholder: "Description",
    "aria-label": "Description",
    rows: "3",
    on: { input: () => typed(), keydown: onKey },
  });
  const button = h("button", {
    type: "button",
    class: "button primary commit-button",
    testid: "commit",
    on: { click: () => void commit() },
  });
  const element = h(
    "div",
    { class: "commit-view", testid: "commit-view" },
    h("label", { class: "commit-heading" }, all, count),
    list,
    diffView,
    h("div", { class: "commit-form" }, summary, description, button),
  );

  function draft(): Draft {
    const key = JSON.stringify(target);
    const found = drafts.get(key) ?? { summary: "", description: "", excluded: new Set<string>(), withoutRest: false };
    drafts.set(key, found);
    return found;
  }

  const files = (): ChangedFile[] => (changes?.files ?? []).filter(committable);
  /** A merge is committed as a whole, and with nothing else. What it brought is staged. */
  const chosen = (): ChangedFile[] => files().filter((file) => (state.merging ? file.staged : !draft().excluded.has(file.path)));
  /** How many files there are that are not listed. */
  const rest = (): number => (changes ? changes.total - changes.files.length : 0);
  const isRestIn = (): boolean => rest() > 0 && !state.merging && !draft().withoutRest;
  const isAll = (): boolean => chosen().length === files().length && (rest() === 0 || isRestIn());

  function typed(): void {
    draft().summary = summary.value;
    draft().description = description.value;
    renderForm();
  }

  function onKey(event: KeyboardEvent): void {
    if (event.key !== "Enter" || !event.metaKey || event.isComposing) return;
    event.preventDefault();
    void commit();
  }

  function chooseAll(): void {
    const mine = draft();
    const none = isAll();
    mine.withoutRest = none;
    mine.excluded.clear();
    if (none) for (const file of files()) mine.excluded.add(file.path);
    render();
  }

  async function commit(): Promise<void> {
    if (button.disabled || !changes) return;
    const current = target;
    const mine = draft();
    const wanted = chosen();
    const words = { summary: mine.summary.trim(), description: mine.description.trim() };
    // Files beyond the listed ones have no names here.
    const except = isRestIn() ? files().filter((file) => !wanted.includes(file)) : [];
    const done = await run(
      except.length
        ? { type: "commit_all_but", except: except.map((file) => file.path), ...words }
        : { type: "commit", paths: isRestIn() ? null : wanted.map((file) => file.path), ...words },
      "Committing…",
    );
    if (!done) return;
    mine.summary = "";
    mine.description = "";
    if (current === target) {
      summary.value = "";
      description.value = "";
    }
    await load();
  }

  function discard(file: ChangedFile): void {
    const { path, status, old_path } = file;
    openConfirmDialog(host, {
      title: "Discard changes?",
      message:
        status === "deleted"
          ? `${path} comes back as it is in the last commit.`
          : status === "untracked" || status === "added"
            ? `${path} is new, so it is moved to the Trash.`
            : `${old_path ?? path} goes back to how it is in the last commit. What is there now is moved to the Trash.`,
      confirmLabel: "Discard changes",
      confirm: async () => {
        if (state.busy) throw "Git is still busy. Try again in a moment.";
        void run({ type: "discard", path, status }, "Discarding…");
      },
    });
  }

  function ignore(file: ChangedFile, action: GitAction): void {
    const go = async (): Promise<void> => void run(action, "Ignoring…");
    if (file.status === "untracked") return void go();
    openConfirmDialog(host, {
      title: "Ignore anyway?",
      message: `Git already tracks ${file.path}, so its changes are still listed. A line in .gitignore only keeps out files that git does not know yet.`,
      confirmLabel: "Add to .gitignore",
      confirm: go,
    });
  }

  function fileMenu(file: ChangedFile, event: MouseEvent): void {
    event.preventDefault();
    if (host.hasChildNodes()) return;
    const { path, status } = file;
    const name = path.slice(path.lastIndexOf("/") + 1);
    const extension = /^.+\.([^.]+)$/.exec(name)?.[1];
    const folders = foldersOf(path);
    const root = changes?.root;
    const copy = (text: string) => () => void navigator.clipboard.writeText(text.replace(/\/$/, ""));
    openMenu(
      host,
      event.currentTarget as HTMLElement,
      [
        {
          label: "Discard Changes…",
          testid: "discard",
          disabled: state.busy || state.merging || status === "conflicted" || !committable(file),
          run: () => discard(file),
        },
        ...(name && name !== ".gitignore"
          ? [
              {
                label: "Ignore File (Add to .gitignore)",
                testid: "ignore-file",
                separated: true,
                disabled: state.busy,
                run: () => ignore(file, { type: "ignore_path", path }),
              },
            ]
          : []),
        ...(folders.length
          ? [
              {
                label: "Ignore Folder (Add to .gitignore)",
                testid: "ignore-folder",
                separated: !name || name === ".gitignore",
                disabled: state.busy,
                items: folders.map((folder) => ({
                  label: folder,
                  testid: "ignore-this-folder",
                  run: () => ignore(file, { type: "ignore_path", path: folder }),
                })),
              },
            ]
          : []),
        ...(extension
          ? [
              {
                label: `Ignore All .${extension} Files (Add to .gitignore)`,
                testid: "ignore-extension",
                disabled: state.busy,
                run: () => ignore(file, { type: "ignore_extension", extension }),
              },
            ]
          : []),
        ...(root ? [{ label: "Copy File Path", testid: "copy-path", separated: true, run: copy(`${root}/${path}`) }] : []),
        { label: "Copy Relative File Path", testid: "copy-relative-path", separated: !root, run: copy(path) },
      ],
      { x: event.clientX, y: event.clientY },
    );
  }

  function fileRow(file: ChangedFile): HTMLElement {
    const key = fileKey(file);
    const slash = file.path.replace(/\/$/, "").lastIndexOf("/") + 1;
    const { letter, label } = STATUS[file.status];
    const box = h("input", {
      type: "checkbox",
      testid: "commit-file",
      data: { id: key },
      "aria-label": `Commit ${file.path}`,
      disabled: state.merging || !committable(file),
      on: {
        change: () => {
          if (!draft().excluded.delete(file.path)) draft().excluded.add(file.path);
          renderForm();
        },
      },
    });
    box.checked = chosen().includes(file);
    const active = key === selected;
    return h(
      "div",
      { class: `change commit-file${active ? " active" : ""}`, on: { contextmenu: (event) => fileMenu(file, event) } },
      box,
      h(
        "button",
        {
          type: "button",
          class: "commit-open",
          testid: "change",
          data: { id: key },
          "aria-expanded": String(active),
          title: `${file.old_path ? `${file.old_path} → ` : ""}${file.path}\nDouble-click to see the changes in a tab`,
          on: {
            // Counted here rather than with "dblclick": the first click draws the list again.
            click: (event) => {
              if (event.detail < 2) {
                pressed = { file, event };
                select(active ? null : key);
              } else if (event.detail === 2) openInTab(file);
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

  /** The tab shows more than there is room for here. */
  function openInTab(file: ChangedFile): void {
    select(null);
    onOpen(file);
  }

  /** The first click on a file far down puts the difference under the pointer, which then gets the second one. */
  function onDiffClick(event: MouseEvent): void {
    const first = pressed;
    pressed = null;
    if (!first || event.timeStamp - first.event.timeStamp > DOUBLE_CLICK_MS) return;
    if (Math.hypot(event.clientX - first.event.clientX, event.clientY - first.event.clientY) < 5) openInTab(first.file);
  }

  function select(key: string | null): void {
    selected = key;
    diff = null;
    diffView.scrollTop = 0;
    render();
    renderDiff();
    if (key) void load();
  }

  function renderDiff(): void {
    diffView.hidden = selected === null;
    diffView.replaceChildren(...(diff ? diffRows(diff, "No difference in the text from the last commit.") : []));
  }

  function restRow(): HTMLElement {
    const box = h("input", {
      type: "checkbox",
      testid: "commit-rest",
      disabled: state.merging,
      on: {
        change: () => {
          draft().withoutRest = !box.checked;
          renderForm();
        },
      },
    });
    box.checked = isRestIn();
    return h("label", { class: "change commit-file" }, box, h("span", { class: "change-name", text: `${rest()} more files` }));
  }

  function renderForm(): void {
    const total = files().length + rest();
    const number = chosen().length + (isRestIn() ? rest() : 0);
    all.checked = total > 0 && number === total;
    all.indeterminate = number > 0 && number < total;
    all.disabled = state.merging || total === 0;
    count.textContent = rest() > 0 && number === total ? `All ${total} files` : `${number} of ${total} files`;
    button.textContent = state.merging ? "Commit merge" : `Commit to ${state.branch ?? "this commit"}`;
    // Finishing a merge needs no file: both sides may already say the same.
    button.disabled = state.busy || summary.value.trim() === "" || (number === 0 && !state.merging);
  }

  function render(): void {
    const focused = focusKey(document.activeElement);
    const note = error ?? (!changes ? "Reading changes…" : changes.files.length ? null : "No uncommitted changes.");
    list.replaceChildren(
      ...(note ? [h("p", { class: "changes-note", testid: "commit-note", text: note })] : []),
      ...(changes?.files ?? []).map(fileRow),
      rest() > 0 ? restRow() : "",
    );
    renderForm();
    if (document.activeElement === document.body) findByFocusKey(list, focused)?.focus();
  }

  async function load(): Promise<void> {
    const current = target;
    if (!current) return;
    const mine = (turn += 1);
    let next: Changes | null = changes;
    let nextDiff: FileDiff | null = null;
    let failure: string | null = null;
    try {
      next = await api.listChanges(current);
      const file = next.files.find((item) => fileKey(item) === selected);
      if (file && mine === turn) nextDiff = await api.readDiff(current, file.path, file.status);
    } catch (thrown) {
      failure = errorMessage(thrown);
    }
    if (mine !== turn) return;
    // Drawing again for nothing could swallow a click that is under way.
    const same = failure === error && JSON.stringify(next) === JSON.stringify(changes);
    const sameDiff = JSON.stringify(nextDiff) === JSON.stringify(diff);
    changes = next;
    error = failure;
    diff = nextDiff;
    // It was committed, or has another status by now.
    const gone = selected !== null && !next?.files.some((file) => fileKey(file) === selected);
    if (gone) selected = null;
    if (!same || gone) render();
    if (!sameDiff || gone) renderDiff();
    if (next && !failure) onBranch(next.branch);
  }

  render();
  renderDiff();
  return {
    element,
    show(next) {
      if (JSON.stringify(next) === JSON.stringify(target)) return;
      target = next;
      turn += 1;
      changes = null;
      error = null;
      selected = null;
      diff = null;
      renderDiff();
      summary.value = draft().summary;
      description.value = draft().description;
      render();
    },
    setState(next) {
      const redraw = next.merging !== state.merging;
      state = next;
      // Git's own words for a merge, unless something was typed.
      if (redraw && next.merging && !summary.value) {
        summary.value = `Merge into ${next.branch ?? "this commit"}`;
        draft().summary = summary.value;
      }
      if (redraw) render();
      else renderForm();
    },
    load,
  };
}
