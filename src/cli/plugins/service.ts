import { type Completion, type CompletionContext, type CompletionResult, snippet } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import { EditorState, type Extension, type Text } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";

import type { Problem } from "./api";

/** What the program of a plugin says about a file while it is edited. */
export interface FileService {
  /** Null when a newer question took its place, or no plugin checks this file. */
  problems(text: string): Promise<{ problems: Problem[]; again?: number } | null>;
  completions(text: string, offset: number): Promise<Suggestions | null>;
  /** `text` is what the problems were found in. */
  show(problems: Problem[], text: Text, isComplete: boolean): void;
}

export interface Suggestions {
  /** Where the word starts that they stand for. */
  from: number;
  items: Suggestion[];
  /** With another letter there can be others. */
  more: boolean;
}

export interface Suggestion {
  label: string;
  /** Such as `method` or `class`: it chooses the icon. */
  kind: string;
  detail?: string;
  /** What is put in, if that is not the label. `${name}` in it is filled in by the user. */
  template?: string;
  /** What is put in elsewhere, before the cursor, such as an import. */
  edits?: Array<{ from: number; insert: string }>;
  boost?: number;
}

/** After the last key, as in IntelliJ. */
const CHECK_MS = 300;
/** There is nothing to go on with. */
const TEXTS = /Comment|String|TextBlock|CharacterLiteral/;

function completionOf({ label, kind, detail, template, edits, boost }: Suggestion): Completion {
  return {
    label,
    type: kind === "annotation" ? "interface" : kind === "snippet" ? "text" : kind,
    detail,
    boost,
    apply(view, completion, from, to) {
      const moved = edits?.reduce((sum, { insert }) => sum + insert.length, 0) ?? 0;
      if (!template) {
        view.dispatch({
          changes: [...(edits ?? []), { from, to, insert: label }],
          selection: { anchor: from + moved + label.length },
          userEvent: "input.complete",
        });
        return;
      }
      if (edits) view.dispatch({ changes: edits, userEvent: "input.complete" });
      snippet(template)(view, completion, from + moved, to + moved);
    },
  };
}

/** Marks problems while the user types, and suggests how to go on. */
export function fileService(service: FileService): Extension {
  async function suggest(context: CompletionContext): Promise<CompletionResult | null> {
    const { state, pos, explicit } = context;
    const word = context.matchBefore(/[\p{L}\p{N}_$]*/u);
    const start = word?.from ?? pos;
    // Behind a dot at once, but not behind the one of a number.
    const before = state.sliceDoc(state.doc.lineAt(pos).from, pos);
    if (start === pos && !explicit && !(/([^.]\.|::)$/.test(before) && !/(^|[^\p{L}\p{N}_$.])\d[\d_]*\.$/u.test(before))) return null;
    if (TEXTS.test(syntaxTree(state).resolveInner(pos, -1).name)) return null;
    const found = await service.completions(state.doc.toString(), pos).catch(() => null);
    if (!found?.items.length || context.aborted) return null;
    return { from: found.from, options: found.items.map(completionOf), validFor: found.more ? undefined : /^[\p{L}\p{N}_$]*$/u };
  }

  const checking = ViewPlugin.fromClass(
    class {
      timer = 0;
      gone = false;
      /** It is on its way: the next question waits for it, as only the last one counts. */
      busy = false;

      constructor(readonly view: EditorView) {
        this.plan(0);
      }

      update(change: ViewUpdate): void {
        // What another file is like can have changed while this one was not in use.
        if (change.docChanged || (change.focusChanged && change.view.hasFocus)) this.plan(CHECK_MS);
      }

      plan(delay: number): void {
        window.clearTimeout(this.timer);
        this.timer = window.setTimeout(() => void this.check(), delay);
      }

      async check(): Promise<void> {
        if (this.busy) return this.plan(CHECK_MS);
        this.busy = true;
        const { doc } = this.view.state;
        const found = await service.problems(doc.toString()).catch(() => null);
        this.busy = false;
        // Edits have planned another check.
        if (this.gone || !found || doc !== this.view.state.doc) return;
        service.show(found.problems, doc, found.again === undefined);
        if (found.again !== undefined) this.plan(found.again);
      }

      destroy(): void {
        this.gone = true;
        window.clearTimeout(this.timer);
      }
    },
  );
  return [checking, EditorState.languageData.of(() => [{ autocomplete: suggest }])];
}
