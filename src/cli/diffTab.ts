import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { unifiedMergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { basicSetup } from "codemirror";

import { errorMessage } from "../api";
import { h } from "../dom";
import type { CliApi, CommitFile, FileVersions, Target } from "./api";
import { look } from "./editor";
import { findInFile } from "./searchPanel";
import type { TerminalPane } from "./terminal";
import { codeColors } from "./theme";

export interface DiffPane extends TerminalPane {
  /** Shows the file as it is now. */
  refresh(): Promise<void>;
}

/** The colours of the short difference in the Git panel. */
const changeColors = EditorView.theme(
  {
    "&.cm-merge-b .cm-changedLine, .cm-insertedLine": { backgroundColor: "#1f3b1d" },
    "&.cm-merge-b .cm-changedText": { background: "#356b2f" },
    ".cm-deletedChunk": { backgroundColor: "#45242e" },
    ".cm-deletedChunk .cm-deletedText": { background: "#7d3445" },
    "&.cm-merge-b .cm-changedLineGutter": { background: "#8be36b" },
    ".cm-deletedLineGutter": { background: "#ff6b81" },
    ".cm-collapsedLines": { color: "#8fa6d6", background: "#2a3145" },
  },
  { dark: true },
);

/**
 * A tab with a whole file, to read: what was added since the last commit, or in `commit`, is
 * green, what was removed is red.
 */
export function createDiffPane(
  api: CliApi,
  target: Target,
  { path, old_path }: Pick<CommitFile, "path" | "old_path">,
  onOpen: () => void,
  commit: string | null = null,
): DiffPane {
  const status = h("span", { class: "editor-status", testid: "diff-status" });
  const openButton = h("button", {
    type: "button",
    class: "button small",
    testid: "diff-open",
    title: "Open the file in a tab to edit it",
    text: "Open file",
    hidden: true,
    on: { click: onOpen },
  });
  const body = h("div", { class: "editor-body" });
  const element = h(
    "div",
    { class: "editor-pane", testid: "diff-tab" },
    h("div", { class: "editor-bar" }, h("span", { class: "editor-path", text: old_path ? `${old_path} → ${path}` : path }), status, openButton),
    body,
  );
  let view: EditorView | null = null;
  let shown: FileVersions | null = null;
  let loading = false;
  let disposed = false;

  // Without colours the file can still be read.
  const language = Promise.resolve(LanguageDescription.matchFilename(languages, path.slice(path.lastIndexOf("/") + 1))?.load()).catch(() => undefined);

  async function newState({ before, after }: FileVersions): Promise<EditorState> {
    return EditorState.create({
      doc: after ?? "",
      extensions: [
        EditorState.readOnly.of(true),
        findInFile(),
        basicSetup,
        look,
        codeColors,
        (await language) ?? [],
        unifiedMergeView({
          original: before ?? "",
          mergeControls: false,
          collapseUnchanged: {},
          // In a file that is new or gone, all of it would be marked twice.
          highlightChanges: before !== null && after !== null,
        }),
        changeColors,
      ],
    });
  }

  async function load(): Promise<void> {
    // A commit stays as it is.
    if (loading || (commit && shown)) return;
    loading = true;
    try {
      const next = await (commit ? api.readCommitVersions(target, commit, path) : api.readVersions(target, path, old_path));
      if (next.before !== shown?.before || next.after !== shown?.after) {
        const state = await newState(next);
        if (disposed) return;
        shown = next;
        // Made anew, as a change in lines that are folded away would stay hidden.
        const top = view?.scrollDOM.scrollTop ?? 0;
        if (view) view.setState(state);
        else view = new EditorView({ state, parent: body });
        view.scrollDOM.scrollTop = top;
        openButton.hidden = next.after === null;
      }
      status.textContent = next.before !== next.after ? "" : commit ? "No difference in the text" : "No changes since the last commit";
      status.classList.remove("error");
    } catch (thrown) {
      status.textContent = errorMessage(thrown);
      status.classList.add("error");
    } finally {
      loading = false;
    }
  }

  return {
    element,
    async start() {
      await load();
      view?.focus();
    },
    focus: () => view?.focus(),
    isBusy: async () => false,
    state: () => "idle",
    refresh: load,
    dispose() {
      disposed = true;
      view?.destroy();
      element.remove();
    },
  };
}
