import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, RangeSet, StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, GutterMarker, gutter, WidgetType } from "@codemirror/view";

import { h } from "../dom";

export interface BlameCommit {
  id: string;
  author: string;
  /** Seconds since 1970. */
  time: number;
  /** First line of the message. */
  subject: string;
}

/** Who wrote the lines of a file. */
export interface Blame {
  commits: BlameCommit[];
  /** How many lines come from a commit, by its place in `commits`, from the first line on. Null is not committed yet. */
  runs: Array<[number, number | null]>;
}

const AUTHORS_KEY = "carson-cli.authors";

/** On until the user turns it off. */
export const showsAuthors = (): boolean => localStorage.getItem(AUTHORS_KEY) !== "off";
export const setShowsAuthors = (on: boolean): void => localStorage.setItem(AUTHORS_KEY, on ? "on" : "off");

/** Declarations that have an author, as the languages of the editor call them. */
const DECLARATIONS = new Set([
  // Java
  "ClassDeclaration", "InterfaceDeclaration", "EnumDeclaration", "RecordDeclaration", "AnnotationTypeDeclaration", "MethodDeclaration", "ConstructorDeclaration",
  // Go
  "FunctionDecl", "MethodDecl", "TypeDecl",
  // TypeScript and JavaScript
  "FunctionDeclaration",
  // Python
  "FunctionDefinition", "ClassDefinition",
  // Rust
  "FunctionItem", "StructItem", "EnumItem", "TraitItem", "ImplItem",
]);
/** What can be written in front of a declaration, and has a line of its own. */
const BEFORE = /^(Modifiers|Annotation|MarkerAnnotation|Decorator|AttributeItem|LineComment|BlockComment|Comment)$/;

const two = (value: number): string => String(value).padStart(2, "0");
const dayOf = (time: number): string => {
  const date = new Date(time * 1000);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
};

/** A commit at the start of each run of lines. Edits move it along with the code. */
class Author extends GutterMarker {
  constructor(readonly commit: BlameCommit | null) {
    super();
  }

  override eq(other: Author): boolean {
    return other.commit === this.commit;
  }

  override toDOM(): HTMLElement {
    const { commit } = this;
    if (!commit) return h("span", { class: "blame new", testid: "blame", title: "Not committed yet" });
    return h(
      "span",
      {
        class: "blame",
        testid: "blame",
        title: `${commit.subject}\n\n${commit.author} · ${new Date(commit.time * 1000).toLocaleString()}\n${commit.id.slice(0, 10)}`,
      },
      h("span", { text: dayOf(commit.time) }),
      h("span", { class: "blame-author", text: commit.author }),
    );
  }
}

class Owner extends WidgetType {
  constructor(readonly text: string) {
    super();
  }

  override eq(other: Owner): boolean {
    return other.text === this.text;
  }

  override toDOM(): HTMLElement {
    return h("span", { class: "code-author", testid: "code-author", text: this.text });
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/** The marker of each line, in the order of the file. */
function markersOf({ commits, runs }: Blame, doc: Text): RangeSet<Author> {
  const authors = commits.map((commit) => new Author(commit));
  const nobody = new Author(null);
  const found = [];
  let line = 1;
  for (const [count, commit] of runs) {
    for (const end = line + count; line < end && line <= doc.lines; line += 1) {
      found.push((commit === null ? nobody : authors[commit]).range(doc.line(line).from));
    }
  }
  return RangeSet.of(found);
}

/**
 * Whose code this is, as IntelliJ tells: who wrote most lines, how many others there are, and `*` when something is not
 * committed yet. Empty lines do not count.
 */
export function ownerOf(doc: Text, markers: RangeSet<Author>, from: number, to: number): string {
  const counts = new Map<string, number>();
  let isChanged = false;
  const known = new Map<number, BlameCommit | null>();
  markers.between(from, to, (at, _end, { commit }) => void known.set(at, commit));
  for (let line = doc.lineAt(from); ; line = doc.line(line.number + 1)) {
    if (line.text.trim()) {
      const commit = known.get(line.from);
      if (commit) counts.set(commit.author, (counts.get(commit.author) ?? 0) + 1);
      else isChanged = true;
    }
    if (line.to >= to || line.number === doc.lines) break;
  }
  if (!counts.size) return "new *";
  const [[first]] = [...counts].sort(([a, many], [b, others]) => others - many || (a < b ? -1 : 1));
  return `${first}${counts.size > 1 ? ` +${counts.size - 1}` : ""}${isChanged ? " *" : ""}`;
}

/** The author behind the first line of each function and class. */
function ownersOf(state: EditorState, markers: RangeSet<Author>): DecorationSet {
  const found = new Map<number, string>();
  syntaxTree(state).iterate({
    enter(node) {
      if (!DECLARATIONS.has(node.name)) return;
      // Not the annotations before it, but the line with its name.
      let start = node.from;
      for (let child = node.node.firstChild; child && BEFORE.test(child.name); child = child.nextSibling) {
        const next = child.nextSibling;
        if (next && state.doc.lineAt(next.from).number > state.doc.lineAt(start).number) start = next.from;
      }
      const line = state.doc.lineAt(start);
      // `record A() {}` in one line with another: the outer one says enough.
      if (!found.has(line.to)) found.set(line.to, ownerOf(state.doc, markers, state.doc.lineAt(node.from).from, node.to));
    },
  });
  return Decoration.set(
    [...found].map(([at, text]) => Decoration.widget({ widget: new Owner(text), side: 2 }).range(at)),
    true,
  );
}

interface Shown {
  markers: RangeSet<Author>;
  owners: DecorationSet;
  /** The margin with the author of each line. */
  annotates: boolean;
  tree: unknown;
}

const setBlame = StateEffect.define<Blame | null>();
const setAnnotates = StateEffect.define<boolean>();

const NOTHING: RangeSet<Author> = RangeSet.empty;

const shown = StateField.define<Shown>({
  create: () => ({ markers: NOTHING, owners: Decoration.none, annotates: false, tree: null }),
  update(value, transaction) {
    let { markers, owners, annotates, tree } = value;
    let isNew = false;
    if (transaction.docChanged) {
      const doc = transaction.newDoc;
      // A marker whose line is gone would stand in the middle of another one.
      markers = markers.map(transaction.changes).update({ filter: (from) => doc.lineAt(from).from === from });
      owners = owners.map(transaction.changes);
    }
    for (const effect of transaction.effects) {
      if (effect.is(setBlame)) {
        markers = effect.value ? markersOf(effect.value, transaction.state.doc) : NOTHING;
        isNew = true;
      } else if (effect.is(setAnnotates)) annotates = effect.value;
    }
    const now = syntaxTree(transaction.state);
    // While typing the names only move along. The tree of a large file also comes piece by piece.
    if (isNew || (now !== tree && !transaction.docChanged && markers.size)) {
      owners = markers.size && showsAuthors() ? ownersOf(transaction.state, markers) : Decoration.none;
      tree = now;
    }
    return markers === value.markers && owners === value.owners && annotates === value.annotates && tree === value.tree
      ? value
      : { markers, owners, annotates, tree };
  },
  provide: (field) => EditorView.decorations.from(field, ({ owners }) => owners),
});

const margin = gutter({
  class: "cm-blame",
  markers: (view) => view.state.field(shown).markers,
  initialSpacer: () => new Author({ id: "", author: "", time: 0, subject: "" }),
});

/** Shows who wrote the code, once `showBlame` was told. */
export const blameView: Extension = [
  shown,
  margin,
  EditorView.editorAttributes.of((view) => ({ class: view.state.field(shown).annotates ? "annotated" : "" })),
];

export const showBlame = (view: EditorView, blame: Blame | null): void => view.dispatch({ effects: setBlame.of(blame) });
export const annotates = (state: EditorState): boolean => state.field(shown).annotates;
export const annotate = (view: EditorView, on: boolean): void => view.dispatch({ effects: setAnnotates.of(on) });
