import { errorMessage } from "../api";
import { findByFocusKey, focusKey, h } from "../dom";
import type { Changes, ChangedFile, CliApi, GitAction, Target } from "./api";
import { fileKey, STATUS } from "./changes";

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

/** A path that ends with a slash is a repository of its own, which cannot be committed here. */
const committable = (file: ChangedFile): boolean => !file.path.endsWith("/");

/** Choose files, describe them, commit. `run` resolves to whether it worked. */
export function createCommitView(api: CliApi, run: (action: GitAction) => Promise<boolean>): CommitView {
  let target: Target | null = null;
  let changes: Changes | null = null;
  let error: string | null = null;
  let state = { branch: null as string | null, merging: false, busy: false };
  let turn = 0;
  const drafts = new Map<string, Draft>();

  const list = h("div", { class: "side-list", testid: "commit-files" });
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
    const selected = chosen();
    const words = { summary: mine.summary.trim(), description: mine.description.trim() };
    // Files beyond the listed ones have no names here.
    const except = isRestIn() ? files().filter((file) => !selected.includes(file)) : [];
    const done = await run(
      except.length
        ? { type: "commit_all_but", except: except.map((file) => file.path), ...words }
        : { type: "commit", paths: isRestIn() ? null : selected.map((file) => file.path), ...words },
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

  function fileRow(file: ChangedFile): HTMLElement {
    const key = fileKey(file);
    const slash = file.path.replace(/\/$/, "").lastIndexOf("/") + 1;
    const { letter, label } = STATUS[file.status];
    const box = h("input", {
      type: "checkbox",
      testid: "commit-file",
      data: { id: key },
      disabled: state.merging || !committable(file),
      on: {
        change: () => {
          if (!draft().excluded.delete(file.path)) draft().excluded.add(file.path);
          renderForm();
        },
      },
    });
    box.checked = chosen().includes(file);
    return h(
      "label",
      { class: "change commit-file", title: file.old_path ? `${file.old_path} → ${file.path}` : file.path },
      box,
      h("span", { class: `change-status ${file.status}`, "aria-label": label, text: letter }),
      h("span", { class: "change-name", text: file.path.slice(slash) }),
      h("span", { class: "change-folder", text: file.path.slice(0, slash) }),
    );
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
    let failure: string | null = null;
    try {
      next = await api.listChanges(current);
    } catch (thrown) {
      failure = errorMessage(thrown);
    }
    if (mine !== turn) return;
    // Drawing again for nothing could swallow a click that is under way.
    const same = failure === error && JSON.stringify(next) === JSON.stringify(changes);
    changes = next;
    error = failure;
    if (!same) render();
  }

  render();
  return {
    element,
    show(next) {
      if (JSON.stringify(next) === JSON.stringify(target)) return;
      target = next;
      turn += 1;
      changes = null;
      error = null;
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
