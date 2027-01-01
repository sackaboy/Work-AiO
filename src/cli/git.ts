import { errorMessage } from "../api";
import { openConfirmDialog, openNameDialog } from "../bookmarkDialogs";
import { findByFocusKey, focusKey, h } from "../dom";
import { formatDateTime, formatRelative } from "../format";
import type { Account, Branch, Branches, CliApi, Commit, CommitFile, GitAction, PullRequest, Target } from "./api";
import { createCommitView } from "./commit";
import { createLogView } from "./log";
import type { SidePanel } from "./panel";

const REFRESH_MS = 3000;
const ACCOUNT_KEY = "carson-cli.account";
const RECENT = 5;
/** More rows would be slow to draw; the filter finds the others. */
const MAX_ROWS = 300;

const ACCOUNTS: Record<Account, string> = {
  automatic: "Automatic",
  github_desktop: "GitHub Desktop",
  glab: "glab",
};

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Changes, branches and pull requests of the current project, and what can be done with them. */
export function createGitPanel(
  api: CliApi,
  host: HTMLElement,
  onChanged: () => void,
  /** The branch that the changes are on, each time they are read. */
  onBranch: (branch: string | null) => void = () => {},
  /** Shows what changed in a file, since the last commit or in one. */
  onOpen: (file: CommitFile, commit?: Commit) => void = () => {},
): SidePanel {
  let target: Target | null = null;
  let open = false;
  let view: "branches" | "pulls" | "commit" | "history" = "commit";
  let data: Branches | null = null;
  let pulls: PullRequest[] | null = null;
  let pullsError: string | null = null;
  let error: string | null = null;
  /** Why the branches could not be read; gone with the next answer. */
  let readError: string | null = null;
  let pullsLoading = false;
  /** What runs right now, such as "Pushing…". */
  let busy: string | null = null;
  /** What went wrong in projects while another one was shown. */
  const failures = new Map<string, string>();
  let merging = false;
  let turn = 0;
  let pullsTurn = 0;
  let loading = false;
  const stored = localStorage.getItem(ACCOUNT_KEY);
  let account: Account = stored !== null && stored in ACCOUNTS ? (stored as Account) : "automatic";

  // These stay in the page: replacing a field would break typing with an input method.
  const filter = h("input", {
    type: "search",
    class: "space-search",
    testid: "branch-filter",
    placeholder: "Filter",
    "aria-label": "Filter branches",
    autocomplete: "off",
    spellcheck: "false",
    on: { input: () => render() },
  });
  const newBranch = h("button", {
    type: "button",
    class: "button small",
    testid: "new-branch",
    text: "New Branch",
    on: { click: createBranch },
  });
  const accountSelect = h(
    "select",
    { testid: "git-account", "aria-label": "Account" },
    ...Object.entries(ACCOUNTS).map(([value, label]) => h("option", { value, text: label })),
  );
  accountSelect.value = account;
  accountSelect.addEventListener("change", () => {
    account = accountSelect.value as Account;
    localStorage.setItem(ACCOUNT_KEY, account);
    if (view === "pulls") void loadPulls();
  });

  const sync = h("div", { class: "git-sync" });
  const message = h("div", { class: "git-message", role: "status", testid: "git-message" });
  const tabs = h("div", { class: "git-tabs", role: "tablist" });
  const filterRow = h("div", { class: "search-row git-filter" }, filter, newBranch);
  const list = h("div", { class: "side-list", testid: "git-list" });
  const footer = h("div", { class: "git-footer" });
  const commit = createCommitView(api, host, run, onBranch, onOpen);
  const log = createLogView(api, onOpen);
  const element = h(
    "section",
    { class: "side-view git", "aria-label": "Git", testid: "git", hidden: true },
    sync,
    message,
    tabs,
    filterRow,
    list,
    commit.element,
    log.element,
    footer,
    h("label", { class: "git-account" }, h("span", { text: "Account" }), accountSelect),
  );

  const time = (iso: string): HTMLElement =>
    h("span", { class: "git-time", title: formatDateTime(iso), text: formatRelative(iso) });

  // ---------- actions ----------

  /** Resolves to whether it worked. */
  async function run(action: GitAction, label: string): Promise<boolean> {
    const current = target;
    if (busy || !current) return false;
    busy = label;
    error = null;
    render();
    let failure: string | null = null;
    try {
      await api.runGit(current, action, account);
    } catch (thrown) {
      failure = errorMessage(thrown);
    }
    busy = null;
    // The user may have gone to another project meanwhile.
    if (current === target) error = failure;
    else if (failure) failures.set(JSON.stringify(current), failure);
    render();
    onChanged();
    await load();
    return failure === null;
  }

  /** Uncommitted changes go along to another branch, so say so first. */
  function leaveBranch(name: string, action: GitAction): void {
    const go = async (): Promise<void> => void run(action, `Switching to ${name}…`);
    if (!data?.changed) {
      void go();
      return;
    }
    openConfirmDialog(host, {
      title: `Switch to ${name}?`,
      message: `${plural(data.changed, "file")} with uncommitted changes will come along to ${name}. If they would be overwritten there, git stops and nothing changes.`,
      confirmLabel: "Switch branch",
      confirm: go,
    });
  }

  function chooseBranch(branch: Branch): void {
    const { name, remote } = branch;
    if (busy || !data) return;
    if (!merging) {
      if (name !== data.current) leaveBranch(name, { type: "switch", name, remote });
      return;
    }
    if (name === data.current) return;
    openConfirmDialog(host, {
      title: "Merge branch?",
      message: `Merge ${name} into ${data.current}.`,
      confirmLabel: "Merge",
      confirm: async () => {
        merging = false;
        void run({ type: "merge", name, remote }, `Merging ${name}…`);
      },
    });
  }

  function createBranch(): void {
    if (!data?.repository) return;
    openNameDialog(host, {
      title: "New branch",
      label: "Branch name",
      name: filter.value.trim(),
      submitLabel: "Create branch",
      submit: async (name) => {
        const current = target;
        if (!current) return;
        // Here instead of in run(), so that the dialog can show what is wrong with the name.
        await api.runGit(current, { type: "create", name }, account);
        filter.value = "";
        onChanged();
        await load();
      },
    });
  }

  async function openPage(page: { url: string } | { branch: string }): Promise<void> {
    if (!target) return;
    try {
      await api.openPull(target, page);
    } catch (thrown) {
      error = errorMessage(thrown);
      render();
    }
  }

  // ---------- drawing ----------

  function action(testid: string, text: string, run: () => void, disabled = false): HTMLElement {
    return h("button", {
      type: "button",
      class: "button small",
      testid,
      text,
      disabled: disabled || busy !== null,
      on: { click: run },
    });
  }

  function branchRow(branch: Branch): HTMLElement {
    const current = branch.remote === null && branch.name === data?.current;
    return h(
      "button",
      {
        type: "button",
        class: `change git-row${current ? " active" : ""}`,
        testid: "branch",
        data: { id: `${branch.remote ?? ""}/${branch.name}` },
        "aria-current": current ? "true" : null,
        disabled: busy !== null || (merging && current),
        title: branch.remote ? `${branch.remote}/${branch.name}` : branch.name,
        on: { click: () => chooseBranch(branch) },
      },
      h("span", { class: `git-icon ${current ? "check" : "branch"}`, "aria-hidden": "true" }),
      h("span", { class: "git-name", text: branch.name }),
      branch.remote ? h("span", { class: "git-chip", text: branch.remote }) : null,
      time(branch.updated),
    );
  }

  function branchList(): HTMLElement[] {
    if (!data) return [];
    const wanted = filter.value.trim().toLowerCase();
    const found = data.branches.filter((branch) => branch.name.toLowerCase().includes(wanted));
    const isDefault = (branch: Branch): boolean => branch.name === data?.default;
    const local = found.filter((branch) => !isDefault(branch) && branch.remote === null);
    const recent = local.slice(0, RECENT);
    const other = found.filter((branch) => !isDefault(branch) && !recent.includes(branch));
    const section = (title: string, branches: Branch[]): HTMLElement[] =>
      branches.length ? [h("h2", { text: title }), ...branches.slice(0, MAX_ROWS).map(branchRow)] : [];
    const rows = [
      ...section("Default Branch", found.filter(isDefault)),
      ...section("Recent Branches", recent),
      ...section("Other Branches", other),
    ];
    if (other.length > MAX_ROWS) {
      rows.push(h("p", { class: "changes-note", text: `and ${other.length - MAX_ROWS} more; use the filter` }));
    }
    if (!rows.length) {
      const text = wanted ? `No branch matches “${filter.value.trim()}”.` : "No branches yet. Make a first commit.";
      rows.push(h("p", { class: "changes-note", text }));
    }
    return rows;
  }

  function pullRow(pull: PullRequest): HTMLElement {
    return h(
      "div",
      { class: "space-row" },
      h(
        "button",
        {
          type: "button",
          class: "change git-row pull",
          testid: "pull",
          data: { id: pull.number },
          disabled: busy !== null,
          title: `Check out ${pull.branch}`,
          on: {
            click: () => {
              const { number, branch, fork } = pull;
              leaveBranch(fork ? `pr/${number}` : branch, { type: "checkout_pull", number, branch, fork });
            },
          },
        },
        h("span", { class: "git-icon pull", "aria-hidden": "true" }),
        h(
          "span",
          { class: "agent-text" },
          h("span", { class: "agent-title", text: pull.title }),
          h("span", { class: "agent-project", text: `#${pull.number} by ${pull.author} · ${pull.branch}` }),
        ),
        pull.draft ? h("span", { class: "git-chip", text: "Draft" }) : null,
        time(pull.updated),
      ),
      h(
        "div",
        { class: "space-actions" },
        h("button", {
          type: "button",
          class: "icon-button",
          testid: "pull-open",
          data: { id: pull.number },
          "aria-label": `Open #${pull.number} in the browser`,
          title: "Open in the browser",
          text: "↗",
          on: { click: () => void openPage({ url: pull.url }) },
        }),
      ),
    );
  }

  function pullList(): HTMLElement[] {
    const note = (text: string): HTMLElement[] => [h("p", { class: "changes-note", testid: "pulls-note", text })];
    if (!data?.has_remote) return note("This repository has no remote.");
    if (pullsError) return note(pullsError);
    if (!pulls) return note("Reading pull requests…");
    return pulls.length ? pulls.map(pullRow) : note("No open pull requests.");
  }

  function footerContent(): Array<HTMLElement | string> {
    if (!data?.repository) return [];
    if (view === "pulls") {
      const branch = data.current;
      return [
        action("pull-new", "New Pull Request", () => void openPage({ branch: branch ?? "" }), !branch || !data.published),
        action("pull-refresh", "Refresh", () => void loadPulls()),
      ];
    }
    if (view !== "branches" || !data.current) return [];
    if (merging) {
      return [h("span", { class: "git-hint", text: `Choose the branch to merge into ${data.current}` }), action("merge-cancel", "Cancel", toggleMerge)];
    }
    return [
      h(
        "button",
        {
          type: "button",
          class: "button git-merge",
          testid: "merge-choose",
          disabled: busy !== null || data.merging,
          on: { click: toggleMerge },
        },
        h("span", { class: "git-icon merge", "aria-hidden": "true" }),
        h("span", { class: "git-name" }, "Choose a branch to merge into ", h("strong", { text: data.current })),
      ),
    ];
  }

  function toggleMerge(): void {
    merging = !merging;
    render();
  }

  function sideTab(name: typeof view, label: string): HTMLElement {
    return h("button", {
      type: "button",
      class: `git-tab${view === name ? " active" : ""}`,
      role: "tab",
      testid: `git-${name}`,
      "aria-selected": String(view === name),
      text: label,
      on: {
        click: () => {
          view = name;
          merging = false;
          render();
          if (name === "pulls" && !pulls) void loadPulls();
          if (name === "commit") void commit.load();
          if (name === "history") void log.load();
        },
      },
    });
  }

  function render(): void {
    const focused = focusKey(document.activeElement);
    const usable = data?.repository === true;
    const { has_remote = false, published = false, ahead = 0, behind = 0, current = null } = data ?? {};
    sync.replaceChildren(
      action("git-fetch", "Fetch", () => void run({ type: "fetch" }, "Fetching…"), !has_remote),
      action("git-pull", behind ? `Pull ↓${behind}` : "Pull", () => void run({ type: "pull" }, "Pulling…"), !published),
      action(
        "git-push",
        !published && has_remote ? "Publish branch" : ahead ? `Push ↑${ahead}` : "Push",
        () => void run({ type: "push" }, "Pushing…"),
        !has_remote || !current || (published && ahead === 0),
      ),
    );
    const unfinished = data?.merging
      ? "A merge is not finished. Resolve the conflicts, then commit under Changes, or abort it."
      : data?.rebasing
        ? "A rebase is not finished. Resolve the conflicts, then continue it, or abort it."
        : null;
    message.replaceChildren(
      busy ? h("span", { class: "spinner", "aria-hidden": "true" }) : "",
      h("span", { text: busy ?? error ?? readError ?? unfinished ?? "" }),
      data?.merging ? action("merge-abort", "Abort merge", () => void run({ type: "abort_merge" }, "Aborting…")) : "",
      data?.rebasing ? action("rebase-continue", "Continue rebase", () => void run({ type: "continue_rebase" }, "Rebasing…")) : "",
      data?.rebasing ? action("rebase-abort", "Abort rebase", () => void run({ type: "abort_rebase" }, "Aborting…")) : "",
    );
    const failed = error !== null || readError !== null;
    message.hidden = !busy && !failed && !unfinished;
    message.classList.toggle("error", !busy && failed);
    tabs.replaceChildren(
      sideTab("commit", data?.changed ? `Changes ${data.changed}` : "Changes"),
      sideTab("history", "History"),
      sideTab("branches", "Branches"),
      sideTab("pulls", "Pull Requests"),
    );
    commit.element.hidden = !usable || view !== "commit";
    log.element.hidden = !usable || view !== "history";
    list.hidden = !commit.element.hidden || !log.element.hidden;
    commit.setState({ branch: current, merging: data?.merging === true, busy: busy !== null });
    filterRow.hidden = !usable || view !== "branches";
    newBranch.disabled = busy !== null;
    const what = view === "commit" ? "changes" : "branches";
    const note = !target
      ? `Choose a project to see its ${what}.`
      : !data
        ? `Reading ${what}…`
        : usable
          ? null
          : "This folder is not a git repository.";
    list.replaceChildren(
      ...(note ? [h("p", { class: "changes-note", testid: "git-note", text: note })] : view === "pulls" ? pullList() : branchList()),
    );
    footer.replaceChildren(...footerContent());
    if (document.activeElement === document.body) findByFocusKey(element, focused)?.focus();
  }

  // ---------- reading ----------

  async function load(): Promise<void> {
    const current = target;
    if (!open || !current) return;
    const mine = (turn += 1);
    loading = true;
    try {
      const next = await api.listBranches(current);
      if (mine !== turn) return;
      // Drawing again for nothing could swallow a click that is under way.
      const same = readError === null && JSON.stringify(next) === JSON.stringify(data);
      data = next;
      readError = null;
      if (!same) render();
      if (view === "pulls" && !pulls && !pullsError && !pullsLoading) void loadPulls();
      // Waited for, so that a slow repository does not pile up work.
      if (view === "commit") await commit.load();
      if (view === "history") void log.load();
    } catch (thrown) {
      if (mine !== turn) return;
      readError = errorMessage(thrown);
      render();
    } finally {
      if (mine === turn) loading = false;
    }
  }

  async function loadPulls(): Promise<void> {
    const current = target;
    if (!current || !data?.has_remote) return;
    const mine = (pullsTurn += 1);
    pullsLoading = true;
    pulls = null;
    pullsError = null;
    render();
    try {
      const next = await api.listPulls(current, account);
      if (mine !== pullsTurn) return;
      pulls = next;
    } catch (thrown) {
      if (mine !== pullsTurn) return;
      pullsError = errorMessage(thrown);
    }
    pullsLoading = false;
    render();
  }

  window.setInterval(() => {
    if (!document.hidden && !loading && !busy) void load();
  }, REFRESH_MS);
  render();

  return {
    element,
    show(next) {
      if (JSON.stringify(next) === JSON.stringify(target)) return;
      target = next;
      turn += 1;
      pullsTurn += 1;
      loading = false;
      pullsLoading = false;
      data = null;
      pulls = null;
      pullsError = null;
      error = failures.get(JSON.stringify(next)) ?? null;
      failures.delete(JSON.stringify(next));
      readError = null;
      merging = false;
      filter.value = "";
      commit.show(next);
      log.show(next);
      render();
      void load();
    },
    setOpen(next) {
      open = next;
      element.hidden = !next;
      if (next && !loading) void load();
    },
    refresh: async () => {
      if (!loading && !busy) await load();
    },
  };
}
