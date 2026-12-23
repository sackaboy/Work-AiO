import { type Extension, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap } from "@codemirror/view";

/** What to look for: the declaration, what implements it, or where it is used. */
export type SymbolGoal = "definition" | "implementations" | "usages";

export interface SymbolAt {
  name: string;
  line: number;
  /** `service` in `service.create()`. */
  qualifier: string | null;
}

const NAME = /[\p{L}\p{N}_$]+/gu;

/** The name in the code at a position. */
export function symbolAt(view: EditorView, position: number): (SymbolAt & { from: number; to: number }) | null {
  const line = view.state.doc.lineAt(position);
  for (const found of line.text.matchAll(NAME)) {
    const from = line.from + found.index;
    const to = from + found[0].length;
    if (position < from || position > to || /^\p{N}/u.test(found[0])) continue;
    const before = /([\p{L}\p{N}_$]+)[?!]?\.\s*$/u.exec(line.text.slice(0, found.index));
    return { name: found[0], line: line.number, qualifier: before?.[1] ?? null, from, to };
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
  const run = (goal: SymbolGoal) => (view: EditorView) => {
    const symbol = symbolAt(view, view.state.selection.main.head);
    if (symbol) go(goal, symbol);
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
          go(event.altKey ? "implementations" : "definition", symbol);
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
