import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, RangeSet, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, GutterMarker, gutter, WidgetType } from "@codemirror/view";

import { h } from "../dom";
import type { SymbolAt, SymbolGoal } from "./navigation";

type Go = (goal: SymbolGoal, symbol: SymbolAt) => void;

/** How often the name of an interface, or of one of its methods, is used and implemented. */
export interface Counted {
  name: string;
  line: number;
  usages: number;
  implementations: number;
}

/** Reading the rest of a large file may take this long. */
const PARSE_MS = 200;

/** The interfaces in the code, and the methods of those of Java. */
export function interfacesIn(state: EditorState): Array<{ name: string; line: number }> {
  const found: Array<{ name: string; line: number }> = [];
  (ensureSyntaxTree(state, state.doc.length, PARSE_MS) ?? syntaxTree(state)).iterate({
    enter({ name, node }) {
      if (name !== "InterfaceDeclaration" && !(name === "MethodDeclaration" && node.parent?.name === "InterfaceBody")) return;
      // As the languages Java and TypeScript call it.
      const declared = node.getChild("Definition") ?? node.getChild("TypeDefinition");
      if (declared) found.push({ name: state.sliceDoc(declared.from, declared.to), line: state.doc.lineAt(declared.from).number });
    },
  });
  return found;
}

const countOf = (count: number, one: string): string => `${count || "no"} ${one}${count === 1 ? "" : "s"}`;

class Counts extends WidgetType {
  constructor(
    readonly counted: Counted,
    private readonly go: Go,
  ) {
    super();
  }

  override eq({ counted }: Counts): boolean {
    const { name, usages, implementations } = this.counted;
    return counted.name === name && counted.usages === usages && counted.implementations === implementations;
  }

  override toDOM(view: EditorView): HTMLElement {
    const { name, usages, implementations } = this.counted;
    const element = h("span", { class: "code-counts", testid: "code-counts" });
    const button = (goal: SymbolGoal, text: string): HTMLElement =>
      h("button", {
        type: "button",
        testid: `code-${goal}`,
        text,
        // Edits may have moved it since.
        on: { click: () => this.go(goal, { name, line: view.state.doc.lineAt(view.posAtDOM(element)).number, qualifier: null }) },
      });
    element.append(button("usages", countOf(usages, "usage")));
    if (implementations) element.append(button("implementations", countOf(implementations, "implementation")));
    return element;
  }
}

class Implemented extends GutterMarker {
  constructor(readonly name: string) {
    super();
  }

  override eq(other: Implemented): boolean {
    return other.name === this.name;
  }

  override toDOM(): HTMLElement {
    return h("span", { class: "implemented", testid: "implemented", title: `Go to the implementations of ${this.name}` }, h("span", { text: "I" }), "↓");
  }
}

interface Shown {
  counts: DecorationSet;
  markers: RangeSet<Implemented>;
}

const NOTHING: Shown = { counts: Decoration.none, markers: RangeSet.empty };

const setCounts = StateEffect.define<Shown>();

const shown = StateField.define<Shown>({
  create: () => NOTHING,
  update(value, transaction) {
    let next = value;
    if (transaction.docChanged && value !== NOTHING) {
      const doc = transaction.newDoc;
      next = {
        counts: value.counts.map(transaction.changes),
        // A marker whose line is gone would stand in the middle of another one.
        markers: value.markers.map(transaction.changes).update({ filter: (from) => doc.lineAt(from).from === from }),
      };
    }
    for (const effect of transaction.effects) if (effect.is(setCounts)) next = effect.value;
    return next;
  },
  provide: (field) => EditorView.decorations.from(field, ({ counts }) => counts),
});

/** Shows these counts in place of the ones before. They are about the code that is on screen. */
export function showCounts(view: EditorView, counted: Counted[], go: Go): void {
  if (!counted.length && view.state.field(shown) === NOTHING) return;
  const { doc } = view.state;
  view.dispatch({
    effects: setCounts.of({
      // In front of the author, who has 2.
      counts: Decoration.set(counted.map((item) => Decoration.widget({ widget: new Counts(item, go), side: 1 }).range(doc.line(item.line).to)), true),
      markers: RangeSet.of(
        counted.filter(({ implementations }) => implementations).map(({ name, line }) => new Implemented(name).range(doc.line(line).from)),
        true,
      ),
    }),
  });
}

/** Behind an interface is how often it is used and implemented, once `showCounts` was told. */
export const countsView = (go: Go): Extension => [
  shown,
  gutter({
    class: "cm-implemented",
    markers: (view) => view.state.field(shown).markers,
    domEventHandlers: {
      mousedown(view, block, event) {
        const { button, ctrlKey } = event as MouseEvent;
        // With Ctrl it is a right click on a Mac.
        if (button !== 0 || ctrlKey) return false;
        let name: string | null = null;
        view.state.field(shown).markers.between(block.from, block.from, (_from, _to, marker) => void (name ??= marker.name));
        if (name === null) return false;
        event.preventDefault();
        go("implementations", { name, line: view.state.doc.lineAt(block.from).number, qualifier: null });
        return true;
      },
    },
  }),
];
