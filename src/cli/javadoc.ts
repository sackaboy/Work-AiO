import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, WidgetType } from "@codemirror/view";
import MarkdownIt from "markdown-it";

import { h } from "../dom";

// ---------- what a comment says ----------

/** Of markup, only these are shown as what they are. Of others the text stays. */
const ALLOWED = new Set(
  ("p br b strong i em u s del ins code pre tt kbd samp var ul ol li dl dt dd table caption thead tbody tfoot tr th td " +
    "blockquote h1 h2 h3 h4 h5 h6 hr sub sup small big span div cite dfn abbr a").split(" "),
);
/** Of these nothing is shown. */
const DROPPED = new Set("script style template noscript iframe object embed svg math form input button select textarea link meta title head".split(" "));
const TITLES: Record<string, string> = {
  param: "Parameters",
  return: "Returns",
  throws: "Throws",
  exception: "Throws",
  see: "See also",
  since: "Since",
  author: "Author",
  version: "Version",
  deprecated: "Deprecated",
  apiNote: "API note",
  implSpec: "Implementation requirements",
  implNote: "Implementation note",
};
/** Stand around the number of a piece that is already made, where markup is still read. */
const [OPEN, CLOSE] = ["\uE000", "\uE001"];

const markdown = new MarkdownIt({ html: true });

/** The text without the stars or slashes in front of its lines. */
export function plainDoc(comment: string): { text: string; isMarkdown: boolean } {
  if (comment.trimStart().startsWith("///")) {
    return { text: comment.replace(/^[ \t]*\/\/\/ ?/gm, ""), isMarkdown: true };
  }
  const inner = comment.trim().slice(2).replace(/\*\/$/, "").replace(/^\*+|\*+$/g, "");
  return { text: inner.replace(/^[ \t]*\*+ ?/gm, ""), isMarkdown: false };
}

/** `Map.Entry.getKey()` for `java.util.Map.Entry#getKey()`. */
const nameOf = (reference: string): string => reference.replace(/^(?:[a-z_][\w]*\.)+(?=[A-Z])/, "").replace(/^#/, "").replace("#", ".");

/** Where the bracket ends that opens at `from`. */
function closing(text: string, from: number): number {
  let depth = 0;
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === "{") depth += 1;
    else if (text[at] === "}" && (depth -= 1) === 0) return at;
  }
  return -1;
}

/** One comment, made into elements. Markup in it is never used as it is: it can come from any library. */
class Doc {
  private readonly pieces: Node[] = [];

  constructor(
    private readonly isMarkdown: boolean,
    private readonly openUrl: (url: string) => void,
  ) {}

  private keep(piece: Node): string {
    return `${OPEN}${this.pieces.push(piece) - 1}${CLOSE}`;
  }

  private code = (text: string): string => this.keep(h("code", { text }));

  /** Makes tags such as `{@code a < b}`, whose text is no markup. */
  private inline(text: string): string {
    let made = "";
    let at = 0;
    for (let start = text.indexOf("{@"); start >= 0; start = text.indexOf("{@", at)) {
      const end = closing(text, start);
      if (end < 0) break;
      const [, tag, rest] = /^\{@(\w+)\s?([\s\S]*)$/.exec(text.slice(start, end)) ?? ["", "", ""];
      made += text.slice(at, start) + this.tag(tag, rest);
      at = end + 1;
    }
    return made + text.slice(at);
  }

  private tag(tag: string, rest: string): string {
    const [, reference, label] = /^\s*([^\s(]+(?:\([^)]*\))?)\s*([\s\S]*)$/.exec(rest) ?? ["", "", ""];
    switch (tag) {
      case "code":
        return this.code(rest);
      case "literal":
        return this.keep(document.createTextNode(rest));
      case "link":
        return this.code(label || nameOf(reference));
      case "linkplain":
        return this.keep(document.createTextNode(label || nameOf(reference)));
      case "value":
        return this.code(reference ? nameOf(reference) : "value");
      case "snippet":
        return this.keep(h("pre", {}, h("code", { text: rest.replace(/^[^\n]*?:\s*?\n?/, "") })));
      case "summary":
        return this.inline(rest);
      case "return":
        return `Returns ${this.inline(rest)}`;
      case "index":
      case "systemProperty":
        return this.code(reference);
      case "inheritDoc":
        return this.keep(h("em", { text: "(as in the class above)" }));
      case "docRoot":
        return "";
      default:
        return this.keep(document.createTextNode(rest));
    }
  }

  /** The text with its markup as elements. */
  render(text: string): Node[] {
    let source = this.inline(text);
    if (this.isMarkdown) {
      // `[List#of]` and `[text][List]` name something in the code.
      source = source.replace(/\[([^\]\n]+)\]\[([\w.#]+(?:\([^)\n]*\))?)\]|\[([\w.]*#?[\w.]+(?:\([^)\n]*\))?)\](?![([:])/g, (_all, label, _to, name) =>
        this.code(label ?? nameOf(name as string)),
      );
      source = markdown.render(source);
    }
    // Neither loads nor runs anything.
    const page = new DOMParser().parseFromString(source, "text/html");
    return Array.from(page.body.childNodes).flatMap((node) => this.copy(node));
  }

  private copy(node: Node): Node[] {
    if (node.nodeType === Node.TEXT_NODE) return this.filled(node.textContent ?? "");
    if (!(node instanceof Element)) return [];
    const name = node.localName;
    if (DROPPED.has(name)) return [];
    const children = Array.from(node.childNodes).flatMap((child) => this.copy(child));
    if (name === "img") return [document.createTextNode(node.getAttribute("alt") ?? "")];
    if (!ALLOWED.has(name)) return children;
    const made = document.createElement(name);
    made.append(...children);
    if (name === "a") {
      const url = node.getAttribute("href") ?? "";
      if (!/^https?:\/\//i.test(url)) return children;
      made.className = "doc-link";
      made.title = url;
      made.addEventListener("click", (event) => {
        event.preventDefault();
        this.openUrl(url);
      });
    }
    for (const span of ["colspan", "rowspan"]) {
      const value = Number(node.getAttribute(span));
      if (value > 1 && value < 100) made.setAttribute(span, String(value));
    }
    return [made];
  }

  /** Puts in the pieces that were made before. */
  private filled(text: string): Node[] {
    return text.split(new RegExp(`${OPEN}(\\d+)${CLOSE}`)).flatMap((part, index) => {
      if (index % 2) return this.pieces[Number(part)] ?? [];
      return part ? document.createTextNode(part) : [];
    });
  }
}

/** The text before the tags at the starts of lines, and these. */
function sectionsOf(text: string): { main: string; tags: Array<{ tag: string; text: string }> } {
  const tags: Array<{ tag: string; text: string }> = [];
  const main: string[] = [];
  let depth = 0;
  let isFenced = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) isFenced = !isFenced;
    const found = depth <= 0 && !isFenced ? /^\s*@(\w+)\s*(.*)$/.exec(line) : null;
    if (found) tags.push({ tag: found[1], text: found[2] });
    else if (tags.length) tags.at(-1)!.text += `\n${line}`;
    else main.push(line);
    // An annotation in `{@code …}` is no tag.
    for (const letter of line) depth += letter === "{" ? 1 : letter === "}" ? -1 : 0;
    if (depth < 0) depth = 0;
  }
  return { main: main.join("\n"), tags };
}

/** A doc comment of Java as it is meant to be read: HTML in `/** … *\/`, and Markdown after `///`. */
export function renderDoc(comment: string, openUrl: (url: string) => void): HTMLElement {
  const { text, isMarkdown } = plainDoc(comment);
  const { main, tags } = sectionsOf(text);
  const doc = new Doc(isMarkdown, openUrl);
  const groups = new Map<string, HTMLElement[]>();
  for (const { tag, text } of tags) {
    const title = TITLES[tag] ?? `@${tag}`;
    // The name comes first there: `@param <T> the type`.
    const [, name, rest] = /^(param|throws|exception)$/.test(tag) ? (/^\s*(\S+)\s*([\s\S]*)$/.exec(text) ?? ["", "", ""]) : ["", "", text];
    const isPlain = tag === "see" && !/[<"[]/.test(text);
    const body = isPlain ? [h("code", { text: nameOf(text.trim()) })] : doc.render(rest.trim());
    const item = h("dd", {}, name ? h("code", { text: nameOf(name) }) : null, name && rest.trim() ? " – " : null, ...body);
    groups.set(title, [...(groups.get(title) ?? []), item]);
  }
  return h(
    "div",
    { class: "doc", testid: "doc" },
    ...doc.render(main),
    groups.size ? h("dl", {}, ...[...groups].flatMap(([title, items]) => [h("dt", { text: title }), ...items])) : null,
  );
}

// ---------- in the editor ----------

interface Range {
  from: number;
  to: number;
}

class DocWidget extends WidgetType {
  constructor(
    readonly comment: string,
    readonly column: number,
    readonly openUrl: (url: string) => void,
  ) {
    super();
  }

  override eq(other: DocWidget): boolean {
    return other.comment === this.comment && other.column === this.column;
  }

  override toDOM(view: EditorView): HTMLElement {
    const doc = renderDoc(this.comment, this.openUrl);
    // The editor does not count a margin above or below, and the numbers of the lines would be beside others.
    const element = h("div", { class: "doc-block" }, doc);
    doc.style.marginLeft = `calc(${this.column}ch + 6px)`;
    element.title = "Double-click to see the comment as it is written";
    element.addEventListener("dblclick", (event) => {
      event.preventDefault();
      view.dispatch({ selection: { anchor: view.posAtDOM(element) } });
      view.focus();
    });
    return element;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

/** Whole lines with doc comments, from the start of the first one to the end of the last. */
function docsIn(state: EditorState): Range[] {
  const found: Range[] = [];
  const { doc } = state;
  let last: Range | null = null;
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name !== "BlockComment" && node.name !== "LineComment") return;
      const first = doc.lineAt(node.from);
      const end = doc.lineAt(node.to);
      if (doc.sliceString(first.from, node.from).trim() || doc.sliceString(node.to, end.to).trim()) return;
      const text = doc.sliceString(node.from, Math.min(node.to, node.from + 4));
      if (node.name === "BlockComment") {
        if (/^\/\*\*[^/]/.test(text)) found.push({ from: first.from, to: end.to });
      } else if (/^\/\/\/(?!\/)/.test(text)) {
        if (last && last.to + 1 === first.from) last.to = end.to;
        else found.push((last = { from: first.from, to: end.to }));
      }
    },
  });
  return found;
}

const setRendered = StateEffect.define<boolean>();

interface Docs {
  isOn: boolean;
  tree: unknown;
  docs: Range[];
  shown: DecorationSet;
}

/** Shows doc comments as they are meant to be read, except the one that the cursor is in. */
export function docView(isOn: boolean, openUrl: (url: string) => void): Extension {
  const draw = (state: EditorState, docs: Range[]): DecorationSet =>
    Decoration.set(
      docs
        .filter(({ from, to }) => !state.selection.ranges.some((range) => range.from <= to && range.to >= from))
        .map(({ from, to }) => {
          const comment = state.sliceDoc(from, to);
          const column = /^\s*/.exec(comment)![0].replace(/\t/g, " ".repeat(state.tabSize)).length;
          return Decoration.replace({ widget: new DocWidget(comment, column, openUrl), block: true }).range(from, to);
        }),
    );
  const field: StateField<Docs> = StateField.define<Docs>({
    create: (state) => {
      const docs = isOn ? docsIn(state) : [];
      return { isOn, tree: syntaxTree(state), docs, shown: draw(state, docs) };
    },
    update(value, transaction) {
      const { state } = transaction;
      let on = value.isOn;
      for (const effect of transaction.effects) if (effect.is(setRendered)) on = effect.value;
      const tree = syntaxTree(state);
      if (!on) return value.isOn ? { isOn: false, tree, docs: [], shown: Decoration.none } : value;
      const isSame = value.isOn && tree === value.tree && !transaction.docChanged;
      if (isSame && !transaction.selection) return value;
      const docs = isSame ? value.docs : docsIn(state);
      return { isOn: on, tree, docs, shown: draw(state, docs) };
    },
    provide: (own) => EditorView.decorations.from(own, ({ shown }) => shown),
  });
  return [field, keymap.of([{ key: "Ctrl-Alt-q", run: (view) => (showDocs(view, !view.state.field(field).isOn), true) }])];
}

export const showDocs = (view: EditorView, on: boolean): void => view.dispatch({ effects: setRendered.of(on) });
