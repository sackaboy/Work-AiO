import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, type Range, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";

import { h } from "../dom";
import { splitLink } from "./links";
import { type Links, renderNote } from "./reading";

/** The files of the vault changed, so links may lead elsewhere. */
export const linksChanged = StateEffect.define<null>();

export interface LiveOptions {
  links: Links;
  source(): string;
  /** Ticks or unticks the task in a line, counted from 1. */
  toggleTask(line: number): void;
}

/** Counts how often the links changed: what was drawn before is out of date then. */
const revision = StateField.define<number>({
  create: () => 0,
  update: (count, change) => (change.effects.some((effect) => effect.is(linksChanged)) ? count + 1 : count),
});

const touches = ({ selection }: EditorState, from: number, to: number): boolean =>
  selection.ranges.some((range) => range.from <= to && range.to >= from);

/** Shows a part of the note as it reads. A click puts the cursor in its text. */
class Rendered extends WidgetType {
  constructor(
    private readonly options: LiveOptions,
    private readonly text: string,
    private readonly block: boolean,
    private readonly count: number,
  ) {
    super();
  }

  eq(other: Rendered): boolean {
    return other.text === this.text && other.block === this.block && other.count === this.count;
  }

  toDOM(view: EditorView): HTMLElement {
    const { links, source, toggleTask } = this.options;
    const element: HTMLElement = h(this.block ? "div" : "span", { class: this.block ? "live-block" : "live-embed" });
    const position = (): number => view.posAtDOM(element);
    element.append(
      renderNote(links, source(), this.text, {
        resized: () => view.requestMeasure(),
        toggleTask: (line) => toggleTask(view.state.doc.lineAt(position()).number + line),
      }),
    );
    element.addEventListener("mousedown", (event) => {
      if (event.button !== 0 || (event.target as Element).closest("a, input, summary")) return;
      event.preventDefault();
      view.dispatch({ selection: { anchor: position() } });
      view.focus();
    });
    return element;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class Sign extends WidgetType {
  constructor(private readonly kind: "bullet" | "line") {
    super();
  }

  eq(other: Sign): boolean {
    return other.kind === this.kind;
  }

  toDOM(): HTMLElement {
    return h("span", { class: `live-${this.kind}`, "aria-hidden": "true", text: this.kind === "bullet" ? "•" : "" });
  }
}

class TaskBox extends WidgetType {
  constructor(
    private readonly done: boolean,
    private readonly toggle: (line: number) => void,
  ) {
    super();
  }

  eq(other: TaskBox): boolean {
    return other.done === this.done;
  }

  toDOM(view: EditorView): HTMLElement {
    const box = h("input", { type: "checkbox", class: "task-box", testid: "task-box" });
    box.checked = this.done;
    box.addEventListener("mousedown", (event) => event.preventDefault());
    box.addEventListener("click", (event) => {
      event.preventDefault();
      this.toggle(view.state.doc.lineAt(view.posAtDOM(box)).number);
    });
    return box;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/** Tables, diagrams and callouts take whole lines, which only a field may replace. */
function blocks(state: EditorState, options: LiveOptions): DecorationSet {
  const found: Array<Range<Decoration>> = [];
  const count = state.field(revision);
  for (let node = syntaxTree(state).topNode.firstChild; node; node = node.nextSibling) {
    const from = state.doc.lineAt(node.from).from;
    const to = state.doc.lineAt(node.to).to;
    if (touches(state, from, to)) continue;
    const first = state.doc.lineAt(from).text;
    const shown =
      node.name === "Table" ||
      (node.name === "FencedCode" && /^\s*(`{3,}|~{3,})\s*mermaid\s*$/i.test(first)) ||
      (node.name === "Blockquote" && /^\s*>\s*\[![\w-]+\]/.test(first));
    if (!shown) continue;
    found.push(Decoration.replace({ widget: new Rendered(options, state.sliceDoc(from, to), true, count), block: true }).range(from, to));
  }
  return Decoration.set(found);
}

const hidden = Decoration.replace({});
const lineClass = (name: string): Decoration => Decoration.line({ class: name });

function inline(view: EditorView, options: LiveOptions): DecorationSet {
  const { state } = view;
  const found: Array<Range<Decoration>> = [];
  const active = (from: number, to: number): boolean => view.hasFocus && touches(state, from, to);
  const hide = (from: number, to: number): void => {
    if (to > from) found.push(hidden.range(from, to));
  };
  const mark = (from: number, to: number, name: string, attributes: Record<string, string> = {}): void => {
    if (to > from) found.push(Decoration.mark({ class: name, attributes }).range(from, to));
  };
  const lines = (from: number, to: number, name: string): void => {
    for (let at = from; at <= to; ) {
      const line = state.doc.lineAt(at);
      const edge = `${line.from <= from ? " first" : ""}${line.to >= to ? " last" : ""}`;
      found.push(lineClass(name + edge).range(line.from));
      at = line.to + 1;
    }
  };
  const count = state.field(revision);

  for (const range of view.visibleRanges) {
    syntaxTree(state).iterate({
      from: range.from,
      to: range.to,
      enter(node) {
        const { name, from, to } = node;
        const line = state.doc.lineAt(from);
        const onLine = active(line.from, line.to);
        const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(name);
        if (heading) {
          lines(from, to, `live-heading live-h${heading[1]}`);
        } else if (name === "HeaderMark") {
          if (!onLine && node.node.parent?.name.startsWith("ATX")) {
            // The one at the start goes with the space after it.
            const start = from === node.node.parent.from;
            hide(start ? from : from - 1, start ? Math.min(line.to, to + 1) : to);
          }
        } else if (["EmphasisMark", "StrikethroughMark", "HighlightMark", "CodeMark"].includes(name)) {
          const parent = node.node.parent!;
          if (parent.name !== "FencedCode" && !active(parent.from, parent.to)) hide(from, to);
        } else if (name === "InlineCode") {
          mark(from, to, "live-code");
        } else if (name === "Highlight") {
          mark(from, to, "live-highlight");
        } else if (name === "Tag") {
          mark(from, to, `live-tag${active(from, to) ? "" : " live-open"}`, { "data-tag": state.sliceDoc(from + 1, to) });
        } else if (name === "WikiLink") {
          const text = state.sliceDoc(from + 2, to - 2);
          const { target, anchor } = splitLink(text);
          const missing = options.links.resolve(options.source(), target, true) === null ? " missing" : "";
          const attributes = { "data-target": target, "data-anchor": anchor };
          if (active(from, to)) mark(from, to, `live-link${missing}`, attributes);
          else {
            const label = text.indexOf("|") + 1;
            hide(from, from + 2 + label);
            mark(from + 2 + label, to - 2, `live-link live-open${missing}`, attributes);
            hide(to - 2, to);
          }
          return false;
        } else if (name === "Link") {
          const url = node.node.getChild("URL");
          const marks = node.node.getChildren("LinkMark");
          if (!url || marks.length < 2) return;
          // A plugin may not hide the end of a line.
          const shown = !active(from, to) && to <= state.doc.lineAt(marks[1].from).to;
          mark(marks[0].to, marks[1].from, `live-link${shown ? " live-open" : ""}`, { "data-url": state.sliceDoc(url.from, url.to).replace(/^<|>$/g, "") });
          if (shown) {
            hide(from, marks[0].to);
            hide(marks[1].from, to);
          }
        } else if (name === "URL" && !["Link", "Image"].includes(node.node.parent?.name ?? "")) {
          // A mail address would be taken for the name of a note that is to be made.
          if (/^[^:/]+@/.test(state.sliceDoc(from, to))) return;
          mark(from, to, `live-link${active(from, to) ? "" : " live-open"}`, { "data-url": state.sliceDoc(from, to) });
        } else if (name === "WikiEmbed" || name === "Image") {
          // The text of a picture that covers more than one line stays as it is.
          if (active(from, to) || to > line.to) return;
          found.push(Decoration.replace({ widget: new Rendered(options, state.sliceDoc(from, to), false, count) }).range(from, to));
          return false;
        } else if (name === "ListMark") {
          const task = node.node.parent?.getChild("Task");
          if (task) {
            if (!onLine) hide(from, Math.min(line.to, to + 1));
          } else if (!onLine && /^[-*+]$/.test(state.sliceDoc(from, to))) {
            found.push(Decoration.replace({ widget: new Sign("bullet") }).range(from, to));
          }
        } else if (name === "TaskMarker") {
          const done = /x/i.test(state.sliceDoc(from, to));
          if (!onLine) found.push(Decoration.replace({ widget: new TaskBox(done, options.toggleTask) }).range(from, to));
          if (done) mark(to, line.to, "live-done");
        } else if (name === "Blockquote") {
          lines(from, to, "live-quote");
        } else if (name === "QuoteMark") {
          if (!onLine) hide(from, state.sliceDoc(to, to + 1) === " " ? to + 1 : to);
        } else if (name === "HorizontalRule") {
          if (!onLine) found.push(Decoration.replace({ widget: new Sign("line") }).range(from, to));
        } else if (name === "FencedCode" || name === "CodeBlock") {
          lines(from, to, "live-fence");
        } else if (name === "Table") {
          lines(from, to, "live-table");
        } else if (name === "Properties") {
          lines(from, to, "live-properties");
          return false;
        }
      },
    });
  }
  return Decoration.set(found, true);
}

/** Shows formatting while the note is edited; its signs appear where the cursor is. */
export function livePreview(options: LiveOptions): Extension {
  const { links } = options;
  const blockField = StateField.define<DecorationSet>({
    create: (state) => blocks(state, options),
    update(value, change) {
      const parsed = syntaxTree(change.state) !== syntaxTree(change.startState);
      const linked = change.effects.some((effect) => effect.is(linksChanged));
      return change.docChanged || change.selection || parsed || linked ? blocks(change.state, options) : value;
    },
    provide: (field) => EditorView.decorations.from(field),
  });
  const inlinePlugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = inline(view, options);
      }

      update(update: ViewUpdate): void {
        const parsed = syntaxTree(update.state) !== syntaxTree(update.startState);
        const linked = update.state.field(revision) !== update.startState.field(revision);
        if (update.docChanged || update.selectionSet || update.viewportChanged || update.focusChanged || parsed || linked) {
          this.decorations = inline(update.view, options);
        }
      }
    },
    {
      decorations: (plugin) => plugin.decorations,
      eventHandlers: {
        mousedown(event) {
          const place = (event.target as Element).closest<HTMLElement>("[data-target], [data-url], [data-tag]");
          // Where the text of a link is being edited, only ⌘ opens it.
          if (event.button !== 0 || !place || !(place.closest(".live-open") || event.metaKey)) return false;
          event.preventDefault();
          openPlace(links, options.source(), place);
          return true;
        },
      },
    },
  );
  return [revision, blockField, inlinePlugin];
}

function openPlace(links: Links, source: string, { dataset }: HTMLElement): void {
  if (dataset.tag !== undefined) links.openTag(dataset.tag);
  else if (dataset.target !== undefined) links.open(source, { target: dataset.target, anchor: dataset.anchor ?? "" }, true);
  else if (/^[a-z][a-z0-9+.-]*:/i.test(dataset.url!)) links.openUrl(dataset.url!);
  else if (/^www\./i.test(dataset.url!)) links.openUrl(`https://${dataset.url}`);
  else {
    let url = dataset.url!;
    try {
      url = decodeURIComponent(url);
    } catch {
      // Written without codes.
    }
    const at = url.indexOf("#");
    links.open(source, { target: at < 0 ? url : url.slice(0, at), anchor: at < 0 ? "" : url.slice(at + 1) }, false);
  }
}
