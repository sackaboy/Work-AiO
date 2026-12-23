import { errorMessage } from "./api";
import { field, openDialog } from "./dialog";
import { h } from "./dom";
import { subtreeIds } from "./folders";
import { ISSUE_KEY, isHttpUrl } from "./format";
import type { BookmarkInput, BookmarkKind, BookmarkTree } from "./types";

const KIND_LABELS: Record<BookmarkKind, { name: string; target: string; placeholder: string }> = {
  jira_issue: { name: "Jira issue", target: "Issue key", placeholder: "PROJ-123" },
  jira_jql: { name: "Jira JQL query", target: "JQL", placeholder: "assignee = currentUser() AND status = Open" },
  confluence_page: { name: "Confluence page", target: "Page URL", placeholder: "https://wiki.example.com/…" },
  web_page: { name: "Web page", target: "URL", placeholder: "https://example.com/…" },
};

/** Returns an error message, or the cleaned-up input when it is valid. */
export function validateBookmark(input: BookmarkInput): string | BookmarkInput {
  const title = input.title.trim();
  const target = input.target.trim();
  if (!title) return "Title is required";
  if (input.kind === "jira_issue" && !ISSUE_KEY.test(target)) {
    return "Enter a Jira issue key such as PROJ-123";
  }
  if (input.kind === "jira_jql" && !target) return "JQL cannot be empty";
  if ((input.kind === "confluence_page" || input.kind === "web_page") && !isHttpUrl(target)) {
    return "Enter an http(s) URL";
  }
  return { ...input, title, target };
}

export function folderOptions(tree: BookmarkTree, excluded = new Set<number>()): HTMLOptionElement[] {
  return tree.folders
    .filter((folder) => !excluded.has(folder.id))
    .map((folder) => h("option", { value: String(folder.id), text: folder.name }));
}

export function openBookmarkDialog(
  host: HTMLElement,
  tree: BookmarkTree,
  initial: BookmarkInput,
  save: (input: BookmarkInput) => Promise<void>,
): void {
  const title = h("input", { type: "text", testid: "field-title", value: initial.title, autocomplete: "off" });
  const target = h("input", { type: "text", testid: "field-target", value: initial.target, autocomplete: "off" });
  const targetLabel = h("span", { class: "field-label" });
  const kind = h(
    "select",
    { testid: "field-kind" },
    ...(Object.keys(KIND_LABELS) as BookmarkKind[]).map((value) =>
      h("option", { value, text: KIND_LABELS[value].name }),
    ),
  );
  const folder = h(
    "select",
    { testid: "field-folder" },
    h("option", { value: "", text: "No folder" }),
    ...folderOptions(tree),
  );
  kind.value = initial.kind;
  folder.value = initial.folder_id === null ? "" : String(initial.folder_id);

  const syncKind = (): void => {
    const labels = KIND_LABELS[kind.value as BookmarkKind];
    targetLabel.textContent = labels.target;
    target.placeholder = labels.placeholder;
  };
  kind.addEventListener("change", syncKind);
  syncKind();

  const body = h(
    "div",
    { class: "dialog-body" },
    field("Title", title),
    field("Type", kind),
    h("label", { class: "field" }, targetLabel, target),
    field("Folder", folder),
  );

  openDialog(host, {
    title: initial.id === null ? "Add bookmark" : "Edit bookmark",
    body,
    submitLabel: "Save",
    onSubmit: async () => {
      const checked = validateBookmark({
        id: initial.id,
        folder_id: folder.value === "" ? null : Number(folder.value),
        kind: kind.value as BookmarkKind,
        title: title.value,
        target: target.value,
      });
      if (typeof checked === "string") return checked;
      try {
        await save(checked);
        return null;
      } catch (error) {
        return errorMessage(error);
      }
    },
  });
}

export function openNameDialog(
  host: HTMLElement,
  options: {
    title: string;
    label?: string;
    name: string;
    submitLabel: string;
    submit: (name: string) => Promise<void>;
  },
): void {
  const label = options.label ?? "Folder name";
  const name = h("input", { type: "text", testid: "field-name", value: options.name, autocomplete: "off" });
  openDialog(host, {
    title: options.title,
    body: h("div", { class: "dialog-body" }, field(label, name)),
    submitLabel: options.submitLabel,
    onSubmit: async () => {
      const trimmed = name.value.trim();
      if (!trimmed) return `${label} is required`;
      try {
        await options.submit(trimmed);
        return null;
      } catch (error) {
        return errorMessage(error);
      }
    },
  });
}

export function openMoveDialog(
  host: HTMLElement,
  options: {
    title: string;
    tree: BookmarkTree;
    current: number | null;
    excludeFolder?: number;
    submit: (parentId: number | null) => Promise<void>;
  },
): void {
  const excluded = options.excludeFolder === undefined ? new Set<number>() : subtreeIds(options.tree, options.excludeFolder);
  const parent = h(
    "select",
    { testid: "field-parent" },
    h("option", { value: "", text: "Top level" }),
    ...folderOptions(options.tree, excluded),
  );
  parent.value = options.current === null ? "" : String(options.current);
  openDialog(host, {
    title: options.title,
    body: h("div", { class: "dialog-body" }, field("Move to", parent)),
    submitLabel: "Move",
    onSubmit: async () => {
      try {
        await options.submit(parent.value === "" ? null : Number(parent.value));
        return null;
      } catch (error) {
        return errorMessage(error);
      }
    },
  });
}

export function openConfirmDialog(
  host: HTMLElement,
  options: { title: string; message: string; confirmLabel: string; confirm: () => Promise<void> },
): void {
  openDialog(host, {
    title: options.title,
    body: h("p", { class: "dialog-body", testid: "confirm-message", text: options.message }),
    submitLabel: options.confirmLabel,
    submitTestId: "confirm-ok",
    onSubmit: async () => {
      try {
        await options.confirm();
        return null;
      } catch (error) {
        return errorMessage(error);
      }
    },
  });
}
