import { syntaxTree } from "@codemirror/language";
import { type Extension, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap } from "@codemirror/view";

import { type Declared, declaredAt } from "./declarations";

/** What to look for: the declaration, what implements it, or where it is used. */
export type SymbolGoal = "definition" | "implementations" | "usages";

export interface SymbolAt {
  name: string;
  line: number;
  column?: number;
  /** `service` in `service.create()`. Empty when something else is before the dot, as in `find().create()`. */
  qualifier: string | null;
  /** Where this file declares it, when it is a variable. */
  declared?: Declared | null;
  /** A word of the language, such as `var`. It can stand for a type, but there is nothing to search for. */
  isWord?: boolean;
}

const NAME = /[\p{L}\p{N}_$]+/gu;
/** What is before a dot, which can be at the end of the line above. Two dots are something else. */
const BEFORE = /(?:([\p{L}\p{N}_$]+)|[^.:\s])\s*(?:[?!]?\.|::)\s*$/u;
/** How far to look for it. */
const FAR = 200;
/** Words that lead to a type. */
const TYPE_WORDS = /^(var|this|super)$/;

/** The name in the code at a position. */
export function symbolAt(view: EditorView, position: number): (SymbolAt & { from: number; to: number }) | null {
  const line = view.state.doc.lineAt(position);
  for (const found of line.text.matchAll(NAME)) {
    const from = line.from + found.index;
    const to = from + found[0].length;
    if (position < from || position > to || /^\p{N}/u.test(found[0])) continue;
    const kind = syntaxTree(view.state).resolveInner(from, 1).name;
    // The languages call a keyword what it is.
    const isWord = kind === found[0] || kind === "PrimitiveType";
    if (isWord && !TYPE_WORDS.test(found[0])) return null;
    const before = BEFORE.exec(view.state.sliceDoc(Math.max(0, from - FAR), from));
    return { name: found[0], line: line.number, column: found.index + 1, qualifier: before && (before[1] ?? ""), isWord, from, to };
  }
  return null;
}

const setLink = StateEffect.define<{ from: number; to: number } | null>();
const linkField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(links, transaction) {
    let next = transaction.docChanged ? Decoration.none : links;
    for (const effect of transaction.effects) {
      if (!effect.is(setLink)) continue;
      next = effect.value
        ? Decoration.set([Decoration.mark({ class: "cm-symbol-link" }).range(effect.value.from, effect.value.to)])
        : Decoration.none;
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** Cmd+click goes to the declaration; Cmd+B, Cmd+Option+B and Option+F7 work at the cursor, as in IntelliJ. */
export function codeNavigation(go: (goal: SymbolGoal, symbol: SymbolAt) => void): Extension {
  const atPointer = (view: EditorView, event: MouseEvent) => {
    const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
    return position === null ? null : symbolAt(view, position);
  };
  const link = (view: EditorView, range: { from: number; to: number } | null): void => {
    if (range || view.state.field(linkField).size) view.dispatch({ effects: setLink.of(range) });
  };
  const send = (view: EditorView, goal: SymbolGoal, symbol: SymbolAt & { from: number }): void =>
    go(goal, { ...symbol, declared: symbol.qualifier === null && !symbol.isWord ? declaredAt(view.state, symbol.from, symbol.name) : null });
  const run = (goal: SymbolGoal) => (view: EditorView) => {
    const symbol = symbolAt(view, view.state.selection.main.head);
    if (symbol) send(view, goal, symbol);
    return true;
  };
  return [
    linkField,
    keymap.of([
      { key: "Mod-b", run: run("definition") },
      { key: "Mod-Alt-b", run: run("implementations") },
      { key: "Alt-F7", run: run("usages") },
    ]),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (event.button !== 0 || !event.metaKey) return false;
        const symbol = atPointer(view, event);
        // Otherwise the editor would add a second cursor.
        event.preventDefault();
        if (symbol) {
          view.dispatch({ selection: { anchor: symbol.from }, effects: setLink.of(null) });
          send(view, event.altKey ? "implementations" : "definition", symbol);
        }
        return true;
      },
      mousemove(event, view) {
        link(view, event.metaKey ? atPointer(view, event) : null);
        return false;
      },
      mouseleave: (_event, view) => (link(view, null), false),
      keyup: (event, view) => (event.key === "Meta" && link(view, null), false),
    }),
  ];
}
