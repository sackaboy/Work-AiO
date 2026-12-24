import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";

import { headingsOf, isNote, linkTo, parentOf, type Resolve } from "./links";

export interface Suggestions {
  files(): Array<{ path: string; aliases: string[] }>;
  tags(): string[];
  resolve: Resolve;
  readNote(path: string): Promise<string>;
}

/** Puts `text` between the brackets and goes on behind them. */
function insertLink(text: string) {
  return (view: EditorView, _: Completion, from: number, to: number): void => {
    const closed = view.state.sliceDoc(to, to + 2) === "]]";
    view.dispatch({
      changes: { from, to, insert: closed ? text : `${text}]]` },
      selection: { anchor: from + text.length + 2 },
      userEvent: "input.complete",
    });
  };
}

/** Suggests notes after `[[`, their headings after `#`, and tags. */
export function completeNotes(suggestions: Suggestions, source: () => string) {
  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    const { state, pos } = context;
    if (/Code|Properties/.test(syntaxTree(state).resolveInner(pos, -1).name)) return null;
    const link = context.matchBefore(/\[\[[^[\]\n|]*/);
    if (link) {
      const typed = link.text.slice(2);
      const at = typed.indexOf("#");
      if (at >= 0) {
        const target = typed.slice(0, at);
        const path = suggestions.resolve(source(), target, true);
        if (path === null || !isNote(path)) return null;
        const text = path === source() ? state.doc.toString() : await suggestions.readNote(path);
        const names = [...new Set(headingsOf(text).map((heading) => heading.text))];
        const options = names.map((name) => ({ label: name, apply: insertLink(name.replace(/[#|[\]^]/g, " ").trim()) }));
        return { from: link.from + 2 + at + 1, options, validFor: /^[^[\]|\n]*$/ };
      }
      const options = suggestions.files().flatMap(({ path, aliases }): Completion[] => {
        const text = linkTo(suggestions.resolve, source(), path);
        const detail = parentOf(path);
        return [
          { label: text, detail, apply: insertLink(text) },
          ...aliases.map((alias) => ({ label: alias, detail: text, apply: insertLink(`${text}|${alias}`) })),
        ];
      });
      return { from: link.from + 2, options, validFor: /^[^[\]|#\n]*$/ };
    }
    const tag = context.matchBefore(/(?:^|[\s(])#[\p{L}\p{M}\p{N}_/-]*/u);
    if (!tag) return null;
    const start = tag.from + tag.text.indexOf("#");
    // `# ` at the start of a line is a heading, so a sign has to follow.
    if (pos === start + 1 && !context.explicit) return null;
    return { from: start, options: suggestions.tags().map((name) => ({ label: `#${name}` })), validFor: /^#[\p{L}\p{M}\p{N}_/-]*$/u };
  };
}
