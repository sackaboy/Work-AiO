import { foldService, syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, Prec, RangeSet, StateEffect, StateField } from "@codemirror/state";
import { type EditorView, GutterMarker, gutter, keymap } from "@codemirror/view";

import { h } from "../dom";

/** What a line can have in the margin. */
export type MarkKind = "breakpoint" | "bookmark";

const KINDS: MarkKind[] = ["breakpoint", "bookmark"];

class Mark extends GutterMarker {
  constructor(readonly kind: MarkKind) {
    super();
  }

  override toDOM(): HTMLElement {
    const isStop = this.kind === "breakpoint";
    return h("span", { class: `line-${this.kind}`, testid: `line-${this.kind}`, title: isStop ? "Breakpoint" : "Bookmark", text: isStop ? "●" : "⚑" });
  }
}

const MARKS: Record<MarkKind, Mark> = { breakpoint: new Mark("breakpoint"), bookmark: new Mark("bookmark") };

const setMarks = StateEffect.define<{ kind: MarkKind; lines: number[] }>();

const field = StateField.define<Record<MarkKind, RangeSet<Mark>>>({
  create: () => ({ breakpoint: RangeSet.empty, bookmark: RangeSet.empty }),
  update(marks, transaction) {
    let next = marks;
    if (transaction.docChanged && KINDS.some((kind) => marks[kind].size)) {
      const { doc } = transaction.state;
      next = { ...marks };
      for (const kind of KINDS) {
        const lines = new Set<number>();
        // Code that is put in front of a line takes its start along.
        marks[kind].between(0, transaction.startState.doc.length, (from) => void lines.add(doc.lineAt(transaction.changes.mapPos(from, 1)).from));
        next[kind] = RangeSet.of([...lines].sort((a, b) => a - b).map((from) => MARKS[kind].range(from)));
      }
    }
    for (const effect of transaction.effects) {
      if (!effect.is(setMarks)) continue;
      const { doc } = transaction.state;
      const lines = [...new Set(effect.value.lines)].filter((line) => line >= 1 && line <= doc.lines).sort((a, b) => a - b);
      next = { ...next, [effect.value.kind]: RangeSet.of(lines.map((line) => MARKS[effect.value.kind].range(doc.line(line).from))) };
    }
    return next;
  },
});

/** The lines that are marked now. */
export function markedLines(state: EditorState, kind: MarkKind): number[] {
  const lines: number[] = [];
  state.field(field)[kind].between(0, state.doc.length, (from) => void lines.push(state.doc.lineAt(from).number));
  return lines;
}

export const markLines = (view: EditorView, kind: MarkKind, lines: number[]): void => view.dispatch({ effects: setMarks.of({ kind, lines }) });

export interface MarkEvents {
  /** Whether a debugger can stop in this file. */
  canStop(): boolean;
  toggle(kind: MarkKind, line: number): void;
  listBookmarks(): void;
}

/** The margin with breakpoints and bookmarks. A click sets a breakpoint, as in IntelliJ. */
export function lineMarks(events: MarkEvents): Extension {
  const lineAt = (view: EditorView, from: number): number => view.state.doc.lineAt(from).number;
  const atCursor = (kind: MarkKind) => (view: EditorView): boolean => {
    if (kind === "breakpoint" && !events.canStop()) return false;
    events.toggle(kind, lineAt(view, view.state.selection.main.head));
    return true;
  };
  return [
    field,
    gutter({
      class: "cm-marks",
      markers: (view) => KINDS.map((kind) => view.state.field(field)[kind]),
      initialSpacer: () => MARKS.breakpoint,
      domEventHandlers: {
        mousedown(view, block, event) {
          const { button, ctrlKey } = event as MouseEvent;
          // With Ctrl it is a right click on a Mac.
          if (button !== 0 || ctrlKey || !events.canStop()) return false;
          event.preventDefault();
          events.toggle("breakpoint", lineAt(view, block.from));
          return true;
        },
      },
    }),
    // The search has F3 too, and Cmd+G for the same.
    Prec.high(
      keymap.of([
        { key: "Mod-F8", run: atCursor("breakpoint") },
        { key: "F3", run: atCursor("bookmark") },
        { key: "Mod-F3", run: () => (events.listBookmarks(), true) },
      ]),
    ),
  ];
}

/** Go says nothing about folding the fields of a struct, or the methods of an interface. */
export const foldTypes: Extension = foldService.of((state, from, to) => {
  for (let node = syntaxTree(state).resolveInner(to, -1); node.parent; node = node.parent) {
    if (!/^(StructType|InterfaceType)$/.test(node.name)) continue;
    const open = state.sliceDoc(node.from, node.to).indexOf("{");
    const start = node.from + open + 1;
    if (open >= 0 && start > from && start <= to && state.doc.lineAt(node.to).from > to) return { from: start, to: node.to - 1 };
  }
  return null;
});
